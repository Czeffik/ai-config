package desk.domain;

public record Wallet(int cents) {
    public Wallet {
        if (cents < 0) throw new IllegalArgumentException("Negative balance");
    }
}
