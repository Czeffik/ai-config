package desk.infrastructure;

import desk.domain.Payment;
import desk.domain.Wallet;
import desk.domain.WalletPort;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.HashMap;
import java.util.Optional;
import java.util.regex.Pattern;

public final class FileWallet implements WalletPort {
    private static final Pattern HEADER = Pattern.compile("wallet-v1 ([0-9]+) ([0-9]+)");
    private static final Pattern ENTRY = Pattern.compile("([A-Za-z0-9]+) ([0-9]+) (PAID|REFUNDED)");
    private final Path file;

    public FileWallet(Path file) {
        this.file = file.toAbsolutePath();
    }

    public Optional<Wallet> load() {
        try {
            return Optional.of(decode(Files.readString(file)));
        } catch (NoSuchFileException missing) {
            return Optional.empty();
        } catch (IOException failure) {
            throw new UncheckedIOException(failure);
        } catch (IllegalArgumentException corrupt) {
            throw new UncheckedIOException(new IOException("Invalid wallet", corrupt));
        }
    }

    private Wallet decode(String data) {
        if (!data.startsWith("wallet-v1 ")) return new Wallet(Integer.parseInt(data.strip()));

        var lines = data.lines().toList();
        var header = HEADER.matcher(lines.getFirst());
        if (!header.matches() || Integer.parseInt(header.group(2)) != lines.size() - 1) {
            throw new IllegalArgumentException("Invalid header or payment count");
        }

        var history = new HashMap<String, Payment>();
        for (String line : lines.subList(1, lines.size())) {
            var entry = ENTRY.matcher(line);
            if (!entry.matches()) throw new IllegalArgumentException("Invalid payment");
            int amount = Integer.parseInt(entry.group(2));
            var payment = new Payment(amount, Payment.Status.valueOf(entry.group(3)));
            if (history.put(entry.group(1), payment) != null) {
                throw new IllegalArgumentException("Duplicate payment key");
            }
        }
        return new Wallet(Integer.parseInt(header.group(1)), history);
    }

    private String encode(Wallet wallet) {
        if (wallet.payments().isEmpty()) return wallet.cents() + "\n";
        var data = new StringBuilder("wallet-v1 ");
        data.append(wallet.cents()).append(' ').append(wallet.payments().size()).append('\n');
        wallet.payments().forEach((key, payment) ->
            data.append(key).append(' ').append(payment.cents())
                .append(' ').append(payment.status()).append('\n'));
        return data.toString();
    }

    public void save(Wallet wallet) {
        try {
            Path next = Files.createTempFile(file.getParent(), "wallet", ".tmp");
            try {
                Files.writeString(next, encode(wallet));
                Files.move(next, file, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
            } finally {
                Files.deleteIfExists(next);
            }
        } catch (IOException failure) {
            throw new UncheckedIOException(failure);
        }
    }
}
