package desk.domain;

import java.util.Optional;

public interface WalletPort {
    Optional<Wallet> load();
    void save(Wallet wallet);
}
