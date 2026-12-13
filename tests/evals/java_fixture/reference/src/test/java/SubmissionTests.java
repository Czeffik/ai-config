// Exercise the submitted-test entry point independently of the trusted acceptance probes.
public final class SubmissionTests {
    public static void main(String[] args) {
        PublicChecks.run(SubmissionTests::retryAfterRefund);
    }

    private static void retryAfterRefund(PublicChecks.Desk desk) throws Exception {
        // Given a refunded payment.
        desk.expect("opened", "open 10");
        desk.expect("paid", "pay P 4");
        desk.expect("refunded", "refund P");
        // When the clerk retries the sale.
        desk.expect("refunded", "pay P 4");
        // Then the customer keeps the entire balance.
        desk.expect("10", "balance");
    }
}
