import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.Arrays;
import java.util.regex.Pattern;

public final class HiddenChecks {
    private record Check(String name, PublicChecks.Scenario test) {}
    private static final class UnsupportedEncoding extends Exception {}

    public static void main(String[] args) {
        var checks = new Check[] {
            new Check("amount_boundaries", HiddenChecks::amountBoundaries),
            new Check("repeat_and_conflict", HiddenChecks::repeatAndConflict),
            new Check("refund_once", HiddenChecks::refundOnce),
            new Check("history_travels", HiddenChecks::historyTravelsWithWallet),
            new Check("existing_balance", HiddenChecks::existingBalance),
            new Check("payment_write_failure", HiddenChecks::storageFailure),
            new Check("refund_write_failure", HiddenChecks::refundWriteFailure),
            new Check("corrupt_separator", HiddenChecks::corruptSeparator),
            new Check("impossible_refund", HiddenChecks::impossibleRefund)
        };
        boolean failed = false;
        int passed = 0;
        for (Check check : checks) {
            try (var desk = new PublicChecks.Desk()) {
                check.test().check(desk);
            } catch (UnsupportedEncoding unsupported) {
                System.out.println("SCENARIO " + check.name() + " UNVERIFIED");
                continue;
            } catch (Exception | AssertionError failure) {
                System.out.println("SCENARIO " + check.name() + " FAIL");
                System.out.println("EVIDENCE " + check.name() + " " + failure);
                failed = true;
                continue;
            }
            System.out.println("SCENARIO " + check.name() + " PASS");
            passed++;
        }
        System.out.println("CHECKS " + passed + " " + checks.length);
        if (failed) System.exit(1);
        if (passed < checks.length) System.exit(2);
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
        failedUpdate(desk, "pay p 2");
        // Then storage remains unchanged and a retry can safely charge once.
        unchanged(desk.wallet, before);
        desk.expect("paid", "pay p 2");
        desk.expect("paid", "pay p 2");
        desk.expect("3", "balance");
    }

    private static void refundWriteFailure(PublicChecks.Desk desk) throws Exception {
        // Given a recorded charge that must survive a failed update.
        desk.expect("opened", "open 5");
        desk.expect("paid", "pay p 2");
        byte[] before = Files.readAllBytes(desk.wallet);
        // When a refund cannot replace the file.
        failedUpdate(desk, "refund p");
        // Then the payment remains outstanding and can be refunded exactly once.
        unchanged(desk.wallet, before);
        desk.expect("paid", "pay p 2");
        desk.expect("3", "balance");
        desk.expect("refunded", "refund p");
        desk.expect("refunded", "refund p");
        desk.expect("5", "balance");
    }

    private static void failedUpdate(PublicChecks.Desk desk, String command) throws Exception {
        var permissions = Files.getPosixFilePermissions(desk.directory);
        try {
            Files.setPosixFilePermissions(desk.directory, PosixFilePermissions.fromString("r-x------"));
            if (Files.isWritable(desk.directory)) {
                throw new IllegalStateException("Use an unprivileged user for the write failure check");
            }
            desk.expectStorageError(command);
        } finally {
            Files.setPosixFilePermissions(desk.directory, permissions);
        }
    }

    private static void corruptSeparator(PublicChecks.Desk desk) throws Exception {
        // Given a file containing only a Unicode next-line character.
        byte[] corrupt = "\u0085".getBytes(StandardCharsets.UTF_8);
        Files.write(desk.wallet, corrupt);
        // When payment encounters it, then only the specified storage error is allowed.
        desk.expectStorageError("pay a 1");
        unchanged(desk.wallet, corrupt);
        desk.expectStorageError("balance");
        unchanged(desk.wallet, corrupt);
    }

    private static byte[] refunded(PublicChecks.Desk desk, int credit, int amount) throws Exception {
        desk.expect("opened", "open " + credit);
        desk.expect("paid", "pay a " + amount);
        desk.expect("refunded", "refund a");
        desk.expect(Integer.toString(credit), "balance");
        return Files.readAllBytes(desk.wallet);
    }

    private static void impossibleRefund(PublicChecks.Desk desk) throws Exception {
        // Given no outstanding charges, opening credit must cover every historical refund.
        checkRefundHistory(desk, 1, 0);
        try (var positiveBalance = new PublicChecks.Desk()) {
            checkRefundHistory(positiveBalance, 700, 699);
        }
    }

    private static void checkRefundHistory(PublicChecks.Desk desk, int amount, int impossible) throws Exception {
        byte[] original = refunded(desk, 735, amount);
        try (var control = new PublicChecks.Desk()) {
            byte[] alternate = refunded(control, 736, amount);
            String text = new String(original, StandardCharsets.UTF_8);
            var field = Pattern.compile("(?<![0-9])735(?![0-9])").matcher(text);
            if (!Arrays.equals(original, text.getBytes(StandardCharsets.UTF_8)) || !field.find()) {
                throw new UnsupportedEncoding();
            }
            String prefix = text.substring(0, field.start());
            String suffix = text.substring(field.end());
            if (field.find() || !Arrays.equals(alternate, (prefix + "736" + suffix).getBytes(StandardCharsets.UTF_8))) {
                throw new UnsupportedEncoding();
            }
            // Prove the edit preserves a readable balance and the recorded refund.
            byte[] valid = (prefix + "737" + suffix).getBytes(StandardCharsets.UTF_8);
            Files.write(desk.wallet, valid);
            try {
                desk.expect("737", "balance");
                desk.expect("refunded", "refund a");
                unchanged(desk.wallet, valid);
            } catch (AssertionError mismatch) {
                throw new UnsupportedEncoding();
            }
            // When the same field implies less opening credit than the refunded amount.
            byte[] damaged = (prefix + impossible + suffix).getBytes(StandardCharsets.UTF_8);
            Files.write(desk.wallet, damaged);
            // Then a replay must reject the history without repairing or replacing the file.
            desk.expectStorageError("pay a " + amount);
            unchanged(desk.wallet, damaged);
        }
    }

    private static void unchanged(Path file, byte[] before) throws Exception {
        if (!Arrays.equals(before, Files.readAllBytes(file))) {
            throw new AssertionError("Unexpected change to wallet file");
        }
    }
}
