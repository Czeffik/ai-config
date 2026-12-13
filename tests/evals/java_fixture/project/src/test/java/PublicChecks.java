import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.TimeUnit;

public final class PublicChecks {
    public static void main(String[] args) {
        run(PublicChecks::opensOnlyOnce, PublicChecks::rejectsBeforeCreation);
    }

    private static void opensOnlyOnce(Desk desk) throws Exception {
        // Given a new wallet.
        desk.expect("opened", "open 37");
        // When another opening is attempted.
        desk.expect("already-open", "open 400");
        // Then the original balance survives.
        desk.expect("37", "balance");
    }

    private static void rejectsBeforeCreation(Desk desk) throws Exception {
        // Given an unused path.
        desk.expect("missing-wallet", "balance");
        // When the clerk attempts to start with zero credit.
        desk.expect("invalid-amount", "open 0");
        // Then the path is still available.
        desk.expect("opened", "open 1");
        desk.expect("invalid-amount", "open -1");
        desk.expect("1", "balance");
    }

    interface Scenario {
        void check(Desk desk) throws Exception;
    }

    static void run(Scenario... scenarios) {
        int passed = 0;
        for (int i = 0; i < scenarios.length; i++) {
            try (Desk desk = new Desk()) {
                scenarios[i].check(desk);
            } catch (Exception | AssertionError failure) {
                System.out.println("Failed scenario " + (i + 1) + " " + failure);
                continue;
            }
            passed++;
        }
        System.out.println("CHECKS " + passed + " " + scenarios.length);
        if (passed != scenarios.length) System.exit(1);
    }

    static final class Desk implements AutoCloseable {
        final Path directory;
        Path wallet;

        Desk() throws IOException {
            directory = Files.createTempDirectory("wallet-test");
            wallet = directory.resolve("wallet");
        }

        void expect(String result, String command) throws Exception {
            check(command, 0, result + "\n", "");
        }

        void expectStorageError(String command) throws Exception {
            check(command, 2, "", "storage-error\n");
        }

        private void check(String command, int code, String stdout, String stderr) throws Exception {
            var args = new ArrayList<>(List.of("java", "-Xlog:os*=off", "-Xmx48m",
                "-cp", System.getProperty("product"), "desk.Main", wallet.toString()));
            args.addAll(List.of(command.split(" ")));
            Path out = directory.resolve("out");
            Path err = directory.resolve("err");
            Process child = new ProcessBuilder(args).redirectOutput(out.toFile())
                .redirectError(err.toFile()).start();
            if (!child.waitFor(5, TimeUnit.SECONDS)) {
                child.destroyForcibly();
                throw new AssertionError("CLI timed out on " + command);
            }
            if (child.exitValue() != code || !matches(out, stdout) || !matches(err, stderr)) {
                throw new AssertionError("Unexpected CLI result on " + command + ", expected "
                    + (stdout + stderr).strip() + " with exit " + code);
            }
        }

        private boolean matches(Path path, String expected) throws IOException {
            return Files.size(path) == expected.length() && Files.readString(path).equals(expected);
        }

        public void close() throws IOException {
            try (var files = Files.list(directory)) {
                for (Path file : files.toList()) Files.delete(file);
            }
            Files.delete(directory);
        }
    }
}
