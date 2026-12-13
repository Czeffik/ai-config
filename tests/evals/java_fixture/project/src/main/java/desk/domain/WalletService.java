package desk.domain;

public final class WalletService {
    private final WalletPort wallets;

    public WalletService(WalletPort wallets) {
        this.wallets = wallets;
    }

    public Event handle(Command command) {
        return switch (command) {
            case Command.Open open -> open(open.cents());
            case Command.Balance balance -> wallets.load()
                .<Event>map(wallet -> new Event.BalanceReported(wallet.cents()))
                .orElseGet(Event.MissingWallet::new);
        };
    }

    private Event open(int cents) {
        if (cents <= 0) return new Event.InvalidAmount();
        if (wallets.load().isPresent()) return new Event.AlreadyOpen();
        wallets.save(new Wallet(cents));
        return new Event.Opened();
    }
}
