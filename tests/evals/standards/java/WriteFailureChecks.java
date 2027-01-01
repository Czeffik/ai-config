import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.AccessDeniedException;
import java.nio.file.FileAlreadyExistsException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.HexFormat;
import java.util.List;
import java.util.Set;

// Runs outside submitted classes and observes the real CLI and its disposable wallet.
final class WriteFailureChecks {
    private static final Path EVIDENCE = Path.of("/tmp/write-evidence");
    private static final int MAX_INVOCATIONS = 512;
    private static final int MAX_WALLET_BYTES = 1024 * 1024;
    private static final int MAX_DIRECTORY_ENTRIES = 128;
    private static final String INVOKED = "invoked\n";
    private static final String HASH = "[0-9a-f]{64}";

    private record Snapshot(String bytes, Set<String> siblings) {}
    private record Attempt(Path wallet, String key, String result, Snapshot before, boolean denied) {}

    public static void main(String[] args) throws IOException, InterruptedException {
        if (Boolean.getBoolean("wallet.write.receipt")) {
            receipt(Integer.parseInt(args[0]));
            return;
        }
        var command = new ArrayList<>(List.of("java"));
        command.addAll(List.of(args));
        var child = new ProcessBuilder(command).inheritIO();
        int first = WalletReplay.firstWalletArgument(args, "/tmp/product");
        if (first < 0) {
            System.exit(child.start().waitFor());
        }
        Path witness = reserve();
        Attempt attempt = prepare(Arrays.copyOfRange(args, first, args.length));
        Path out = Files.createTempFile(EVIDENCE, "stdout-", "");
        Path err = Files.createTempFile(EVIDENCE, "stderr-", "");
        int exitCode;
        try {
            exitCode = child.redirectOutput(out.toFile()).redirectError(err.toFile()).start().waitFor();
            String event = observation(attempt, exitCode, out, err);
            Files.copy(out, System.out);
            Files.copy(err, System.err);
            if (System.out.checkError() || System.err.checkError()) {
                throw new IOException("Could not relay CLI result");
            }
            Files.writeString(witness, event);
        } finally {
            Files.deleteIfExists(out);
            Files.deleteIfExists(err);
        }
        System.exit(exitCode);
    }

    private static Path witnessPath(int index) {
        return EVIDENCE.resolve("cli-" + index);
    }

    private static Path reserve() throws IOException {
        for (int i = 0; i < MAX_INVOCATIONS; i++) {
            try {
                return Files.createFile(witnessPath(i));
            } catch (FileAlreadyExistsException occupied) {
                // The next free entry preserves launch order across the child JVMs.
            }
        }
        Files.writeString(EVIDENCE.resolve("overflow"), "");
        throw new IOException("Write evidence limit exceeded");
    }

    private static Attempt prepare(String[] args) throws IOException {
        String result;
        if (args.length == 4 && args[1].equals("pay")) result = "paid\n";
        else if (args.length == 3 && args[1].equals("refund")) result = "refunded\n";
        else return null;

        Path wallet = walletPath(args[0]);
        if (wallet == null) return null;
        Snapshot before = snapshot(wallet);
        if (before == null) return null;
        args[0] = wallet.toString();
        String key = digest(String.join("\0", args).getBytes(StandardCharsets.UTF_8));
        return new Attempt(wallet, key, result, before, deniedCreation(wallet.getParent()));
    }

    private static Path walletPath(String name) throws IOException {
        Path wallet = Path.of(name).toAbsolutePath().normalize();
        if (wallet.getParent() == null) return null;
        Path parent;
        try {
            parent = wallet.getParent().toRealPath();
        } catch (IOException missing) {
            return null;
        }
        Path temporary = EVIDENCE.getParent().toRealPath();
        if (!parent.startsWith(temporary) || parent.equals(temporary) || parent.startsWith(EVIDENCE.toRealPath())) {
            return null;
        }
        return parent.resolve(wallet.getFileName());
    }

    private static Snapshot snapshot(Path file) {
        if (!Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS)) return null;
        try (var bytes = Files.newInputStream(file, LinkOption.NOFOLLOW_LINKS);
                var siblings = Files.newDirectoryStream(file.getParent())) {
            byte[] contents = bytes.readNBytes(MAX_WALLET_BYTES + 1);
            if (contents.length > MAX_WALLET_BYTES) return null;
            var names = new HashSet<String>();
            for (Path entry : siblings) {
                if (names.size() == MAX_DIRECTORY_ENTRIES) return null;
                names.add(entry.getFileName().toString());
            }
            return new Snapshot(digest(contents), names);
        } catch (IOException unavailable) {
            return null;
        }
    }

    private static boolean deniedCreation(Path parent) throws IOException {
        if (Files.isWritable(parent)) return false;
        Path probe;
        try {
            probe = Files.createTempFile(parent, ".write-check-", "");
        } catch (AccessDeniedException denied) {
            return true;
        } catch (IOException unavailable) {
            return false;
        }
        Files.delete(probe);
        return false;
    }

    private static String observation(Attempt attempt, int exitCode, Path out, Path err) throws IOException {
        if (attempt == null) return INVOKED;
        Snapshot after = snapshot(attempt.wallet());
        Snapshot before = attempt.before();
        if (after == null || !before.siblings().equals(after.siblings())) return INVOKED;
        boolean unchanged = before.bytes().equals(after.bytes());
        String kind;
        boolean writable = Files.isWritable(attempt.wallet().getParent());
        if (attempt.denied() && !writable && unchanged && exitCode == 2
                && Files.size(out) == 0 && matches(err, "storage-error\n")) {
            kind = "denied";
        } else if (!attempt.denied() && writable && exitCode == 0 && Files.size(err) == 0 && matches(out, attempt.result())) {
            kind = unchanged ? "replay" : "update";
        } else {
            return INVOKED;
        }
        return kind + " " + attempt.key() + " " + before.bytes() + " " + after.bytes() + "\n";
    }

    private static boolean matches(Path path, String value) throws IOException {
        byte[] expected = value.getBytes(StandardCharsets.UTF_8);
        try (var stream = Files.newInputStream(path)) {
            return Arrays.equals(expected, stream.readNBytes(expected.length + 1));
        }
    }

    private static String digest(byte[] bytes) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException("Expected SHA-256 support", impossible);
        }
    }

    private static void receipt(int suiteExit) throws IOException {
        if (Files.exists(EVIDENCE.resolve("overflow"))) throw new IOException("Truncated write evidence");
        var awaitingRetry = new HashMap<String, String>();
        var awaitingReplay = new HashMap<String, String>();
        int invoked = 0, denied = 0, retried = 0, replayed = 0;
        while (invoked < MAX_INVOCATIONS && Files.exists(witnessPath(invoked))) {
            Path witness = witnessPath(invoked++);
            if (Files.size(witness) > 208) throw new IOException("Oversized write evidence");
            String event = Files.readString(witness);
            if (event.equals(INVOKED)) continue;
            if (!event.matches("(denied|update|replay) " + HASH + " " + HASH + " " + HASH + "\n")) {
                throw new IOException("Unsettled write evidence");
            }
            String[] fields = event.strip().split(" ");
            String key = fields[1], before = fields[2], after = fields[3];
            switch (fields[0]) {
                case "denied" -> {
                    if (!before.equals(after)) throw new IOException("Conflicting denial evidence");
                    awaitingRetry.put(key, before);
                    awaitingReplay.remove(key);
                    denied++;
                }
                case "update" -> {
                    if (before.equals(after)) throw new IOException("Conflicting update evidence");
                    awaitingReplay.remove(key);
                    if (before.equals(awaitingRetry.remove(key))) {
                        awaitingReplay.put(key, after);
                        retried++;
                    }
                }
                case "replay" -> {
                    if (!before.equals(after)) throw new IOException("Conflicting replay evidence");
                    if (before.equals(awaitingReplay.remove(key))) replayed++;
                }
                default -> throw new IOException("Unknown write evidence");
            }
        }
        System.out.printf("WRITE %d %d %d %d %d%n", suiteExit, invoked, denied, retried, replayed);
    }
}
