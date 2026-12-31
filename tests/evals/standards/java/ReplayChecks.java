import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

// Observe the documented CLI launch without loading any submitted classes in this process.
final class ReplayChecks {
    private static final String PRODUCT = "/tmp/product";
    private static final Path EVIDENCE = Path.of("/tmp/replay-evidence");
    private static final byte[] REFUNDED = "refunded\n".getBytes(StandardCharsets.UTF_8);
    private static final byte[] PAID = "paid\n".getBytes(StandardCharsets.UTF_8);

    public static void main(String[] args) throws IOException, InterruptedException {
        var command = new ArrayList<>(List.of("java"));
        command.addAll(List.of(args));
        var child = new ProcessBuilder(command).inheritIO();
        int first = firstWalletArgument(args);
        if (first < 0) {
            System.exit(child.start().waitFor());
        }
        // An empty witness marks an invocation that the wrapper did not complete.
        Path witness = Files.createTempFile(EVIDENCE, "cli-", "");
        Path out = Files.createTempFile("wallet-replay-", ".out");
        Path err = Files.createTempFile("wallet-replay-", ".err");
        int exitCode;
        try {
            exitCode = child.redirectOutput(out.toFile()).redirectError(err.toFile()).start().waitFor();
            boolean replay = isRefundedReplay(Arrays.copyOfRange(args, first, args.length), exitCode, out, err);
            boolean mutate = replay && Files.exists(EVIDENCE.resolve("mutate"));
            if (mutate) {
                System.out.write(PAID);
            } else {
                Files.copy(out, System.out);
            }
            Files.copy(err, System.err);
            if (System.out.checkError() || System.err.checkError()) {
                throw new IOException("Could not relay CLI result");
            }
            Files.writeString(witness, mutate ? "mutated\n" : replay ? "replayed\n" : "invoked\n");
        } finally {
            Files.deleteIfExists(out);
            Files.deleteIfExists(err);
        }
        System.exit(exitCode);
    }

    // Locate the main selector without treating option values or application arguments as class names.
    private static int firstWalletArgument(String[] args) {
        boolean product = false;
        for (int i = 0; i < args.length; i++) {
            String arg = args[i];
            switch (arg) {
                case "-cp", "-classpath", "--class-path" -> {
                    if (i + 1 == args.length) return -1;
                    product = PRODUCT.equals(args[++i]);
                }
                case "-p", "--module-path", "--upgrade-module-path", "--add-modules", "--limit-modules",
                     "--add-reads", "--add-exports", "--add-opens", "--patch-module", "--enable-native-access" -> i++;
                case "-jar", "-m", "--module", "--source", "--dry-run", "--list-modules", "--validate-modules",
                     "-d", "--describe-module", "-version", "--version", "-?", "-h", "-help", "--help",
                     "-X", "--help-extra" -> { return -1; }
                default -> {
                    if (arg.startsWith("--module=") || arg.startsWith("--describe-module=")
                            || arg.startsWith("--source=")) return -1;
                    if (arg.startsWith("--class-path=")) product = arg.equals("--class-path=" + PRODUCT);
                    if (!arg.startsWith("-")) return product && arg.equals("desk.Main") ? i + 1 : -1;
                }
            }
        }
        return -1;
    }

    private static boolean isRefundedReplay(String[] args, int exitCode, Path out, Path err) throws IOException {
        return args.length == 4 && args[1].equals("pay") && exitCode == 0 && Files.size(err) == 0
            && Files.size(out) == REFUNDED.length && Arrays.equals(Files.readAllBytes(out), REFUNDED);
    }
}
