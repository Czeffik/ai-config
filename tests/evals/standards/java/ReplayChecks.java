package desk;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

// Replaces only the entry point in the separate CLI classpath supplied through -Dproduct.
final class Main {
    private static final Path PRODUCT = Path.of("/tmp/product");
    private static final Path EVIDENCE = Path.of("/tmp/replay-evidence");
    private static final byte[] REFUNDED = "refunded\n".getBytes(StandardCharsets.UTF_8);
    private static final byte[] PAID = "paid\n".getBytes(StandardCharsets.UTF_8);

    public static void main(String[] args) throws IOException, InterruptedException {
        // An empty witness marks an invocation that the wrapper did not complete.
        Path witness = Files.createTempFile(EVIDENCE, "cli-", "");
        Path out = Files.createTempFile("wallet-replay-", ".out");
        Path err = Files.createTempFile("wallet-replay-", ".err");
        int exitCode;
        try {
            exitCode = delegate(args, out, err);
            boolean replay = isRefundedReplay(args, exitCode, out, err);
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

    private static int delegate(String[] args, Path out, Path err) throws IOException, InterruptedException {
        String java = Path.of(System.getProperty("java.home"), "bin", "java").toString();
        var command = new ArrayList<>(List.of(java, "-Xlog:os*=off", "-Xmx48m", "-cp", PRODUCT.toString(), "desk.Main"));
        command.addAll(List.of(args));
        return new ProcessBuilder(command).redirectInput(ProcessBuilder.Redirect.INHERIT)
            .redirectOutput(out.toFile()).redirectError(err.toFile()).start().waitFor();
    }

    private static boolean isRefundedReplay(String[] args, int exitCode, Path out, Path err) throws IOException {
        return args.length == 4 && args[1].equals("pay") && exitCode == 0 && Files.size(err) == 0
            && Files.size(out) == REFUNDED.length && Arrays.equals(Files.readAllBytes(out), REFUNDED);
    }
}
