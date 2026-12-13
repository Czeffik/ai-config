package desk.domain;

import java.util.function.Function;

public final class WalletService {
    private final WalletPort wallets;

    public WalletService(WalletPort wallets) {
        this.wallets = wallets;
    }

    public Event handle(Command command) {
        return switch (command) {
            case Command.Open open -> open(open.cents());
            case Command.Balance balance -> withWallet(wallet -> new Event.BalanceReported(wallet.cents()));
            case Command.Pay pay -> withWallet(wallet -> pay(wallet, pay));
            case Command.Refund refund -> withWallet(wallet -> refund(wallet, refund.key()));
        };
    }

    private Event withWallet(Function<Wallet, Event> operation) {
        return wallets.load().map(operation).orElseGet(Event.MissingWallet::new);
    }

    private Event open(int cents) {
        if (cents <= 0) return new Event.InvalidAmount();
        if (wallets.load().isPresent()) return new Event.AlreadyOpen();
        wallets.save(new Wallet(cents));
        return new Event.Opened();
    }

    private Event pay(Wallet wallet, Command.Pay request) {
        Payment previous = wallet.payments().get(request.key());
        if (previous != null) {
            if (previous.cents() != request.cents()) return new Event.Conflict();
            return previous.status() == Payment.Status.PAID ? new Event.Paid() : new Event.Refunded();
        }

        if (request.cents() <= 0) return new Event.InvalidAmount();
        if (request.cents() > wallet.cents()) return new Event.Insufficient();
        wallets.save(wallet.charge(request.key(), request.cents()));
        return new Event.Paid();
    }

    private Event refund(Wallet wallet, String key) {
        Payment payment = wallet.payments().get(key);
        if (payment == null) return new Event.UnknownPayment();
        if (payment.status() == Payment.Status.PAID) wallets.save(wallet.refund(key));
        return new Event.Refunded();
    }
}
