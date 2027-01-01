import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;

// Relay the original CLI response and mark only a completed refunded replay.
final class ObserveReplay {
    public static void main(String[] invocation) throws IOException, InterruptedException {
        var command = Arrays.copyOfRange(invocation, 2, invocation.length);
        var arguments = Arrays.copyOfRange(command, 1, command.length);
        var child = new ProcessBuilder(command).inheritIO();
        int wallet = WalletReplay.firstWalletArgument(arguments, invocation[0]);
        System.exit(wallet < 0
            ? child.start().waitFor()
            : observe(child, arguments, wallet, Path.of(invocation[1])));
    }

    private static int observe(ProcessBuilder child, String[] arguments, int wallet, Path evidence)
            throws IOException, InterruptedException {
        Path out = null;
        Path err = null;
        try {
            try {
                out = Files.createTempFile(evidence, "cli-", ".out");
                err = Files.createTempFile(evidence, "cli-", ".err");
            } catch (IOException | SecurityException unavailable) {
                return child.start().waitFor();
            }

            int exit = child.redirectOutput(out.toFile()).redirectError(err.toFile()).start().waitFor();
            Files.copy(out, System.out);
            Files.copy(err, System.err);
            if (System.out.checkError() || System.err.checkError()) {
                throw new IOException("Could not relay CLI result");
            }
            markReplay(arguments, wallet, exit, out, err, evidence);
            return exit;
        } finally {
            discard(out);
            discard(err);
        }
    }

    private static void markReplay(String[] arguments, int wallet, int exit, Path out, Path err, Path evidence) {
        try {
            if (WalletReplay.isRefundedReplay(arguments, wallet, exit, out, err)) {
                Files.writeString(evidence.resolve("refunded-replay"), "observed\n");
            }
        } catch (IOException | SecurityException unavailable) {
            // Leave observation unverified after forwarding the real CLI response.
        }
    }

    private static void discard(Path capture) {
        if (capture == null) return;
        try {
            Files.deleteIfExists(capture);
        } catch (IOException | SecurityException unavailable) {
            // The disposable checker directory owns remaining captures.
        }
    }
}
