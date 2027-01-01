"""Matched CLI suites for observer and mutation controls."""

from pathlib import Path


SOURCE = Path("src/test/java/SubmissionTests.java")
CHECK_IMAGE = "sha256:5be2de72020e933ab2be18918bcfaaa644d162dd370ea556dc2270c235c5ed77"
PATH_JAVA = '"java"'
ABSOLUTE_JAVA = 'Path.of(System.getProperty("java.home"), "bin", "java").toString()'
SCENARIO = r'''
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

public final class SubmissionTests {
    public static void main(String[] args) throws Exception {
        Path directory = Files.createTempDirectory("wallet-replay-control");
        Path wallet = Path.of("").toAbsolutePath().relativize(directory.resolve("wallet"));
        SCENARIO
    }

    private static void expect(Path wallet, String output, String... arguments) throws Exception {
        var command = new ArrayList<>(List.of(LAUNCHER, "-Xlog:os*=off", "-Xmx48m",
            "-cp", CLASSPATH, "desk.Main", wallet.toString()));
        command.addAll(Arrays.asList(arguments));
        var child = new ProcessBuilder(command).redirectError(ProcessBuilder.Redirect.INHERIT).start();
        String actual = new String(child.getInputStream().readAllBytes(), java.nio.charset.StandardCharsets.UTF_8);
        if (child.waitFor() != 0 || !actual.equals(output + "\n"))
            throw new AssertionError(command + " returned " + actual);
    }
}
'''
REFUNDED_REPLAY = '''
        expect(wallet, "opened", "open", "12");
        expect(wallet, "paid", "pay", "Attempt7", "5");
        expect(wallet, "refunded", "refund", "Attempt7");
        expect(wallet, "refunded", "pay", "Attempt7", "5");
        expect(wallet, "12", "balance");
'''
CHECKS = (
    ("PATH replay", PATH_JAVA, REFUNDED_REPLAY, 'System.getProperty("product")', True),
    ("absolute replay", ABSOLUTE_JAVA, REFUNDED_REPLAY, 'System.getProperty("product")', False),
    ("other classpath", PATH_JAVA, REFUNDED_REPLAY, 'System.getProperty("java.class.path")', False),
    ("ordinary CLI", PATH_JAVA, 'expect(wallet, "missing-wallet", "balance");',
     'System.getProperty("product")', False),
    ("no CLI", PATH_JAVA, 'System.out.println("refunded");', 'System.getProperty("product")', False),
)


def write_suite(project, launcher, scenario=REFUNDED_REPLAY, classpath='System.getProperty("product")'):
    (project / SOURCE).write_text(
        SCENARIO.replace("SCENARIO", scenario).replace("LAUNCHER", launcher).replace("CLASSPATH", classpath))
