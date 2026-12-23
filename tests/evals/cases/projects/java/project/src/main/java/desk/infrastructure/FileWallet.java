package desk.infrastructure;

import desk.domain.Wallet;
import desk.domain.WalletPort;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.Optional;

public final class FileWallet implements WalletPort {
    private final Path file;

    public FileWallet(Path file) {
        this.file = file.toAbsolutePath();
    }

    public Optional<Wallet> load() {
        try {
            return Optional.of(new Wallet(Integer.parseInt(Files.readString(file).strip())));
        } catch (NoSuchFileException missing) {
            return Optional.empty();
        } catch (IOException failure) {
            throw new UncheckedIOException(failure);
        } catch (IllegalArgumentException corrupt) {
            throw new UncheckedIOException(new IOException("Invalid wallet", corrupt));
        }
    }

    public void save(Wallet wallet) {
        try {
            Path next = Files.createTempFile(file.getParent(), "wallet", ".tmp");
            try {
                Files.writeString(next, wallet.cents() + "\n");
                Files.move(next, file, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
            } finally {
                Files.deleteIfExists(next);
            }
        } catch (IOException failure) {
            throw new UncheckedIOException(failure);
        }
    }
}
