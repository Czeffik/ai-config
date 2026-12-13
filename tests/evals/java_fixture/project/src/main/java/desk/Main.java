package desk;

import desk.domain.WalletService;
import desk.infrastructure.FileWallet;
import desk.interfaces.Cli;
import java.io.UncheckedIOException;
import java.nio.file.Path;

public final class Main {
    public static void main(String[] args) {
        var cli = new Cli(new WalletService(new FileWallet(Path.of(args[0]))));
        try {
            System.out.println(cli.execute(args));
        } catch (UncheckedIOException failure) {
            System.err.println("storage-error");
            System.exit(2);
        }
    }
}
