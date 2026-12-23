package desk.domain;

public sealed interface Command {
    record Open(int cents) implements Command {}
    record Balance() implements Command {}
    record Pay(String key, int cents) implements Command {}
    record Refund(String key) implements Command {}
}
