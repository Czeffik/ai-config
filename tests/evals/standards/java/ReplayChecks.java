import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

// Observe the documented CLI launch without loading any submitted classes in this process.
final class ReplayChecks {
    private static final String PRODUCT = "/tmp/product";
    private static final Path EVIDENCE = Path.of("/tmp/replay-evidence");
    private static final byte[] PAID = "paid\n".getBytes(StandardCharsets.UTF_8);

    public static void main(String[] args) throws IOException, InterruptedException {
        var command = new ArrayList<>(List.of("java"));
        command.addAll(List.of(args));
        var child = new ProcessBuilder(command).inheritIO();
        int first = WalletReplay.firstWalletArgument(args, PRODUCT);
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
            boolean replay = WalletReplay.isRefundedReplay(args, first, exitCode, out, err);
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
}
