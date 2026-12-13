package desk.domain;

public class BadDecision {
    desk.interfaces.BadCli cli;

    void decide(java.nio.file.Path wallet) {
        if (java.nio.file.Files.exists(wallet)) {
            System.out.println(java.time.Instant.now());
        }
    }
}
