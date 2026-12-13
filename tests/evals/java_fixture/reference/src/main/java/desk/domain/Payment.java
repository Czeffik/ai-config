package desk.domain;

import java.util.Objects;

public record Payment(int cents, Status status) {
    public enum Status { PAID, REFUNDED }

    public Payment {
        if (cents <= 0) throw new IllegalArgumentException("Invalid payment amount");
        Objects.requireNonNull(status);
    }
}
