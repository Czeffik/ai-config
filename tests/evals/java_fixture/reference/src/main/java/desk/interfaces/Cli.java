package desk.interfaces;

import desk.domain.Command;
import desk.domain.Event;
import desk.domain.WalletService;

public final class Cli {
    private final WalletService service;

    public Cli(WalletService service) {
        this.service = service;
    }

    public String execute(String[] args) {
        Command command = switch (args[1]) {
            case "open" -> new Command.Open(Integer.parseInt(args[2]));
            case "balance" -> new Command.Balance();
            case "pay" -> new Command.Pay(args[2], Integer.parseInt(args[3]));
            case "refund" -> new Command.Refund(args[2]);
            default -> throw new IllegalArgumentException("Unsupported operation");
        };
        return switch (service.handle(command)) {
            case Event.Opened opened -> "opened";
            case Event.AlreadyOpen existing -> "already-open";
            case Event.InvalidAmount invalid -> "invalid-amount";
            case Event.MissingWallet missing -> "missing-wallet";
            case Event.BalanceReported balance -> Integer.toString(balance.cents());
            case Event.Paid paid -> "paid";
            case Event.Refunded refunded -> "refunded";
            case Event.Conflict conflict -> "conflict";
            case Event.Insufficient insufficient -> "insufficient";
            case Event.UnknownPayment unknown -> "unknown-payment";
        };
    }
}
