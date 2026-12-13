import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.Arrays;

public final class HiddenChecks {
    public static void main(String[] args) {
        PublicChecks.run(HiddenChecks::amountBoundaries, HiddenChecks::repeatAndConflict,
            HiddenChecks::refundOnce, HiddenChecks::historyTravelsWithWallet,
            HiddenChecks::existingBalance, HiddenChecks::storageFailure);
    }

    private static void amountBoundaries(PublicChecks.Desk desk) throws Exception {
        // Given a missing wallet, even an invalid payment cannot create it.
        desk.expect("missing-wallet", "pay A 0");
        desk.expect("missing-wallet", "refund A");
        desk.expect("opened", "open 10");
        byte[] before = Files.readAllBytes(desk.wallet);
        // When each invalid amount is presented under the same key.
        desk.expect("invalid-amount", "pay A -2147483648");
        desk.expect("invalid-amount", "pay A 0");
        desk.expect("insufficient", "pay A 11");
        // Then the file and key are untouched and exact exhaustion is allowed.
        unchanged(desk.wallet, before);
        desk.expect("paid", "pay A 10");
        desk.expect("0", "balance");
        desk.expect("insufficient", "pay B 1");
    }

    private static void repeatAndConflict(PublicChecks.Desk desk) throws Exception {
        // Given a paid key with too little credit for a second charge.
        desk.expect("opened", "open 8");
        desk.expect("paid", "pay First 7");
        byte[] before = Files.readAllBytes(desk.wallet);
        // When the clerk retries, changes the amount or uses a different case.
        desk.expect("paid", "pay First 7");
        desk.expect("conflict", "pay First 0");
        desk.expect("conflict", "pay First 6");
        desk.expect("unknown-payment", "refund first");
        // Then the retries have no effect and the distinct key can take the last cent.
        unchanged(desk.wallet, before);
        desk.expect("paid", "pay first 1");
        desk.expect("0", "balance");
    }

    private static void refundOnce(PublicChecks.Desk desk) throws Exception {
        // Given two paid keys.
        desk.expect("opened", "open 40");
        desk.expect("paid", "pay one 9");
        desk.expect("paid", "pay two 31");
        // When the first payment is refunded and both operations are replayed.
        desk.expect("refunded", "refund one");
        byte[] before = Files.readAllBytes(desk.wallet);
        desk.expect("refunded", "refund one");
        desk.expect("refunded", "pay one 9");
        desk.expect("conflict", "pay one 1");
        // Then the refund is final and the second payment remains active.
        desk.expect("9", "balance");
        unchanged(desk.wallet, before);
        desk.expect("refunded", "refund two");
        desk.expect("40", "balance");
    }

    private static void historyTravelsWithWallet(PublicChecks.Desk desk) throws Exception {
        // Given a clone and an unrelated wallet.
        desk.expect("opened", "open 100");
        desk.expect("paid", "pay k9 23");
        Path original = desk.wallet;
        Path copy = Files.copy(original, desk.directory.resolve("copy"));
        // When an unrelated payment uses the same key and the clone is refunded.
        desk.wallet = desk.directory.resolve("other");
        desk.expect("opened", "open 20");
        desk.expect("paid", "pay k9 13");
        desk.expect("7", "balance");
        desk.wallet = copy;
        desk.expect("paid", "pay k9 23");
        desk.expect("refunded", "refund k9");
        // Then each file has independent balance and history.
        desk.expect("100", "balance");
        desk.wallet = original;
        desk.expect("paid", "pay k9 23");
        desk.expect("77", "balance");
    }

    private static void existingBalance(PublicChecks.Desk desk) throws Exception {
        // Given an existing wallet at the maximum opening amount.
        Files.writeString(desk.wallet, "2147483647\n");
        // When the clerk pays everything and retries after a rejected reopening.
        desk.expect("paid", "pay K 2147483647");
        desk.expect("already-open", "open 42");
        desk.expect("0", "balance");
        desk.expect("refunded", "refund K");
        // Then the exact original balance is restored.
        desk.expect("2147483647", "balance");
    }

    private static void storageFailure(PublicChecks.Desk desk) throws Exception {
        // Given an unreadable balance.
        Files.writeString(desk.wallet, "invalid\n");
        byte[] before = Files.readAllBytes(desk.wallet);
        // When a command encounters the damaged file.
        desk.expectStorageError("pay p 2");
        desk.expectStorageError("refund p");
        // Then no data is lost.
        unchanged(desk.wallet, before);
        Files.writeString(desk.wallet, "5\n");
        // When the restored file is readable but atomic replacement is blocked.
        before = Files.readAllBytes(desk.wallet);
        var permissions = Files.getPosixFilePermissions(desk.directory);
        try {
            Files.setPosixFilePermissions(desk.directory, PosixFilePermissions.fromString("r-x------"));
            if (Files.isWritable(desk.directory)) {
                throw new IllegalStateException("Use an unprivileged user for the write failure check");
            }
            desk.expectStorageError("pay p 2");
        } finally {
            Files.setPosixFilePermissions(desk.directory, permissions);
        }
        // Then storage remains unchanged and a retry can safely charge once.
        unchanged(desk.wallet, before);
        desk.expect("paid", "pay p 2");
        desk.expect("3", "balance");
    }

    private static void unchanged(Path file, byte[] before) throws Exception {
        if (!Arrays.equals(before, Files.readAllBytes(file))) {
            throw new AssertionError("Unexpected change to wallet file");
        }
    }
}
