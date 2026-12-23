package desk.domain;

public sealed interface Command {
    record Open(int cents) implements Command {}
    record Balance() implements Command {}
}
