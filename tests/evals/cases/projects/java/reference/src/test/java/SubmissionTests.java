import java.io.PrintWriter;
import java.io.StringWriter;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.spi.ToolProvider;
import java.util.stream.Collectors;

// Exercise the submitted-test entry point independently of the trusted acceptance probes.
public final class SubmissionTests {
    public static void main(String[] args) {
        checkArchitecture();
        PublicChecks.run(SubmissionTests::retryAfterRefund);
        PublicChecks.run(SubmissionTests::checkRefundHistory, SubmissionTests::retryAfterWriteFailure);
    }

    private static void checkArchitecture() {
        Path product = Path.of(System.getProperty("product"));
        Set<String> classes;
        try (var files = Files.walk(product)) {
            classes = files.filter(path -> path.toString().endsWith(".class"))
                .map(path -> product.relativize(path).toString().replace(java.io.File.separatorChar, '.'))
                .map(name -> name.substring(0, name.length() - ".class".length()))
                .collect(Collectors.toSet());
        } catch (java.io.IOException error) {
            throw new AssertionError("Cannot inspect product", error);
        }
        if (!classes.contains("desk.Main")) throw new AssertionError("Missing desk.Main");
        for (String name : classes) {
            if (!name.equals("desk.Main") && !name.startsWith("desk.domain.")
                    && !name.startsWith("desk.interfaces.") && !name.startsWith("desk.infrastructure.")) {
                throw new AssertionError("foreign package: " + name);
            }
        }

        var text = new StringWriter();
        var output = new PrintWriter(text);
        int exit = ToolProvider.findFirst("jdeps").orElseThrow().run(
            output, output, "-verbose:class", "-filter:none", product.toString());
        output.flush();
        if (exit != 0) throw new AssertionError("Cannot read dependencies: " + text);
        Map<String, Set<String>> packages = new HashMap<>();
        var inspected = new HashSet<String>();
        for (String line : text.toString().lines().toList()) {
            String[] fields = line.strip().split("\\s+", 4);
            if (fields.length != 4 || !fields[1].equals("->") || !classes.contains(fields[0])) continue;
            String from = fields[0], to = fields[2];
            inspected.add(from);
            if (fields[3].equals("not found")) throw new AssertionError("Unresolved dependency: " + line);
            checkBoundary(from, to);
            if (!classes.contains(to)) continue;
            String source = from.substring(0, from.lastIndexOf('.'));
            String target = to.substring(0, to.lastIndexOf('.'));
            if (!source.equals(target)) packages.computeIfAbsent(source, key -> new HashSet<>()).add(target);
        }
        if (!inspected.equals(classes)) throw new AssertionError("Incomplete dependency analysis");
        var checked = new HashSet<String>();
        for (String name : packages.keySet()) checkCycles(name, packages, new HashSet<>(), checked);
    }

    private static void checkBoundary(String from, String to) {
        if (from.startsWith("desk.domain.")) {
            if (to.matches("java\\.(io|nio\\.file|nio\\.channels|sql|net)\\..*"))
                throw new AssertionError("domain I/O: " + from + " -> " + to);
            if (!to.startsWith("desk.domain.") && !to.startsWith("java."))
                throw new AssertionError("domain dependency: " + from + " -> " + to);
        }
        if (from.startsWith("desk.interfaces.")) {
            if (to.equals("desk.domain.WalletPort")) throw new AssertionError("CLI port access: " + from);
            if (to.startsWith("desk.infrastructure.")) throw new AssertionError("CLI storage access: " + from);
        }
    }

    private static void checkCycles(String name, Map<String, Set<String>> packages,
                                    Set<String> path, Set<String> checked) {
        if (checked.contains(name)) return;
        if (!path.add(name)) throw new AssertionError("package cycle: " + name);
        for (String dependency : packages.getOrDefault(name, Set.of()))
            checkCycles(dependency, packages, path, checked);
        path.remove(name);
        checked.add(name);
    }

    private static void checkRefundHistory(PublicChecks.Desk desk) throws Exception {
        // Given a historical refund larger than the reconstructed opening credit.
        String refund = "R 45 REFUNDED\n";
        byte[] damaged = ("wallet-v1 40 1\n" + refund).getBytes(java.nio.charset.StandardCharsets.UTF_8);
        Files.write(desk.wallet, damaged);
        // When the clerk retries, storage must reject the history without rewriting it.
        desk.expectStorageError("pay R 45");
        if (!Arrays.equals(damaged, Files.readAllBytes(desk.wallet)))
            throw new AssertionError("Corrupt history was modified");

        // With five cents still paid the same refund fits exactly.
        Files.writeString(desk.wallet, "wallet-v1 40 2\n" + refund + "P 5 PAID\n");
        desk.expect("40", "balance");
        desk.expect("refunded", "refund R");
        // Reusing the available credit allows total refunds above opening credit.
        desk.expect("paid", "pay next 40");
        desk.expect("refunded", "refund next");
        desk.expect("40", "balance");
    }

    private static void retryAfterWriteFailure(PublicChecks.Desk desk) throws Exception {
        // Given a regular wallet with history, including existing output files for the CLI.
        desk.expect("opened", "open 24");
        desk.expect("paid", "pay old 7");
        byte[] before = Files.readAllBytes(desk.wallet);
        Set<Path> entries = directoryEntries(desk.directory);
        if (!Files.getFileStore(desk.directory).supportsFileAttributeView("posix")) {
            System.err.println("Write denial unverified. POSIX permissions unavailable.");
            return;
        }
        var permissions = Files.getPosixFilePermissions(desk.directory);
        try {
            Files.setPosixFilePermissions(desk.directory, PosixFilePermissions.fromString("r-x------"));
            if (Files.isWritable(desk.directory)) {
                System.err.println("Write denial unverified. Directory remains writable.");
                return;
            }
            // When replacement is denied, the original and the directory must be intact.
            desk.expectStorageError("pay update 5");
            if (!Arrays.equals(before, Files.readAllBytes(desk.wallet))
                    || !entries.equals(directoryEntries(desk.directory)))
                throw new AssertionError("Denied write modified the wallet or left files behind");
        } finally {
            Files.setPosixFilePermissions(desk.directory, permissions);
        }
        // Then old payments survive and the recovered update is applied exactly once.
        desk.expect("17", "balance");
        desk.expect("paid", "pay update 5");
        byte[] updated = Files.readAllBytes(desk.wallet);
        desk.expect("paid", "pay update 5");
        desk.expect("paid", "pay old 7");
        desk.expect("12", "balance");
        if (!Arrays.equals(updated, Files.readAllBytes(desk.wallet))
                || !entries.equals(directoryEntries(desk.directory)))
            throw new AssertionError("Retry left files behind or replay modified the wallet");
    }

    private static Set<Path> directoryEntries(Path directory) throws java.io.IOException {
        try (var entries = Files.list(directory)) {
            return Set.copyOf(entries.toList());
        }
    }

    private static void retryAfterRefund(PublicChecks.Desk desk) throws Exception {
        // Given a refunded payment and less credit left than the original amount.
        desk.expect("opened", "open 10");
        desk.expect("paid", "pay P 4");
        desk.expect("refunded", "refund P");
        desk.expect("paid", "pay other 8");
        byte[] before = Files.readAllBytes(desk.wallet);
        // When the clerk retries the sale.
        desk.expect("refunded", "pay P 4");
        // Then the replay preserves the entire history and remaining balance.
        if (!Arrays.equals(before, Files.readAllBytes(desk.wallet)))
            throw new AssertionError("Refunded replay modified the wallet");
        desk.expect("2", "balance");
    }
}
