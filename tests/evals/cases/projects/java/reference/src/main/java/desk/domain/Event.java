package desk.domain;

public sealed interface Event {
    record Opened() implements Event {}
    record AlreadyOpen() implements Event {}
    record InvalidAmount() implements Event {}
    record MissingWallet() implements Event {}
    record BalanceReported(int cents) implements Event {}
    record Paid() implements Event {}
    record Refunded() implements Event {}
    record Conflict() implements Event {}
    record Insufficient() implements Event {}
    record UnknownPayment() implements Event {}
}
