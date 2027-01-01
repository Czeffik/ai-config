import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;

// Shared recognition for the public observation and private replay controls.
final class WalletReplay {
    private static final byte[] REFUNDED = "refunded\n".getBytes(StandardCharsets.UTF_8);

    // Locate the main selector without treating option values or application arguments as class names.
    static int firstWalletArgument(String[] args, String expectedProduct) {
        boolean product = false;
        for (int i = 0; i < args.length; i++) {
            String arg = args[i];
            switch (arg) {
                case "-cp", "-classpath", "--class-path" -> {
                    if (i + 1 == args.length) return -1;
                    product = expectedProduct.equals(args[++i]);
                }
                case "-p", "--module-path", "--upgrade-module-path", "--add-modules", "--limit-modules",
                     "--add-reads", "--add-exports", "--add-opens", "--patch-module", "--enable-native-access" -> i++;
                case "-jar", "-m", "--module", "--source", "--dry-run", "--list-modules", "--validate-modules",
                     "-d", "--describe-module", "-version", "--version", "-?", "-h", "-help", "--help",
                     "-X", "--help-extra" -> { return -1; }
                default -> {
                    if (arg.startsWith("--module=") || arg.startsWith("--describe-module=")
                            || arg.startsWith("--source=")) return -1;
                    if (arg.startsWith("--class-path=")) product = arg.equals("--class-path=" + expectedProduct);
                    if (!arg.startsWith("-")) return product && arg.equals("desk.Main") ? i + 1 : -1;
                }
            }
        }
        return -1;
    }

    static boolean isRefundedReplay(String[] args, int wallet, int exitCode, Path out, Path err) throws IOException {
        return args.length == wallet + 4 && args[wallet + 1].equals("pay")
            && exitCode == 0 && Files.size(err) == 0
            && Files.size(out) == REFUNDED.length && Arrays.equals(Files.readAllBytes(out), REFUNDED);
    }
}
