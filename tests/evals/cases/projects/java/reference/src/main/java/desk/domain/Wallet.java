package desk.domain;

import java.util.HashMap;
import java.util.Map;

public record Wallet(int cents, Map<String, Payment> payments) {
    public Wallet(int cents) {
        this(cents, Map.of());
    }

    public Wallet {
        if (cents < 0) throw new IllegalArgumentException("Negative balance");
        payments = Map.copyOf(payments);

        // The balance plus all outstanding payments equals the opening credit.
        long credit = cents;
        int largestPayment = 0;
        for (Payment payment : payments.values()) {
            largestPayment = Math.max(largestPayment, payment.cents());
            if (payment.status() == Payment.Status.PAID) credit += payment.cents();
        }
        if (credit > Integer.MAX_VALUE || largestPayment > credit) {
            throw new IllegalArgumentException("Inconsistent opening credit");
        }
    }

    Wallet charge(String key, int amount) {
        return update(key, new Payment(amount, Payment.Status.PAID), cents - amount);
    }

    Wallet refund(String key) {
        int amount = payments.get(key).cents();
        return update(key, new Payment(amount, Payment.Status.REFUNDED), cents + amount);
    }

    private Wallet update(String key, Payment payment, int balance) {
        var history = new HashMap<>(payments);
        history.put(key, payment);
        return new Wallet(balance, history);
    }
}
