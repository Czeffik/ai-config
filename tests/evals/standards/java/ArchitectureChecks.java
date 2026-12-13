import com.tngtech.archunit.ArchConfiguration;
import com.tngtech.archunit.core.domain.JavaAccess;
import com.tngtech.archunit.core.domain.JavaClass;
import com.tngtech.archunit.core.domain.JavaClasses;
import com.tngtech.archunit.core.domain.JavaCodeUnitAccess;
import com.tngtech.archunit.core.importer.ClassFileImporter;
import com.tngtech.archunit.lang.ArchRule;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Set;

import static com.tngtech.archunit.base.DescribedPredicate.describe;
import static com.tngtech.archunit.base.DescribedPredicate.greaterThan;
import static com.tngtech.archunit.core.domain.JavaModifier.ABSTRACT;
import static com.tngtech.archunit.lang.syntax.ArchRuleDefinition.classes;
import static com.tngtech.archunit.lang.syntax.ArchRuleDefinition.methods;
import static com.tngtech.archunit.lang.syntax.ArchRuleDefinition.noClasses;
import static com.tngtech.archunit.library.dependencies.SlicesRuleDefinition.slices;

/** Grade production bytecode without loading any participant class into the grader JVM. */
public final class ArchitectureChecks {
    private static final String DOMAIN = "desk.domain..";
    private static final String CLI = "desk.interfaces..";
    private static final String STORAGE = "desk.infrastructure..";
    private static final String PORT = "desk.domain.WalletPort";
    private static final String SERVICE = "desk.domain.WalletService";
    private static final String COMMAND = "desk.domain.Command";
    private static final String EVENT = "desk.domain.Event";

    private final JavaClasses product;
    private boolean failed;

    private ArchitectureChecks(JavaClasses product) {
        this.product = product;
    }

    public static void main(String[] args) {
        try {
            ArchConfiguration.get().setResolveMissingDependenciesFromClassPath(false);
            Path path = Path.of(args[0]);
            JavaClasses product = new ClassFileImporter().importPath(path);
            try (var files = Files.walk(path)) {
                if (files.filter(p -> p.toString().endsWith(".class")).count() != product.size()) {
                    throw new IllegalStateException("Incomplete bytecode import");
                }
            }
            var checks = new ArchitectureChecks(product);
            checks.layers();
            checks.contracts();
            checks.domain();
            if (checks.failed) System.exit(1);
        } catch (Exception error) {
            error.printStackTrace();
            System.exit(2);
        }
    }

    private void layers() {
        check("layout",
            classes().should().resideInAnyPackage(DOMAIN, CLI, STORAGE).orShould().haveFullyQualifiedName("desk.Main"),
            classes().that().haveFullyQualifiedName("desk.Main").should().dependOnClassesThat().resideInAPackage(CLI)
                .andShould().dependOnClassesThat().resideInAPackage(STORAGE));
        check("domain_dependencies", classes().that().resideInAPackage(DOMAIN)
            .should().onlyDependOnClassesThat().resideInAnyPackage(DOMAIN, "java.."));
        check("interface_dependencies",
            classes().that().resideInAPackage(CLI).should().onlyDependOnClassesThat()
                .resideInAnyPackage(CLI, DOMAIN, "java.."),
            noClasses().that().resideInAPackage(CLI).should().dependOnClassesThat().haveFullyQualifiedName(PORT),
            noClasses().that().resideInAPackage(CLI).or().haveFullyQualifiedName("desk.Main")
                .should().dependOnClassesThat().haveNameMatching(
                    "java\\.(io\\.(File.*|RandomAccessFile)|nio\\.(file\\.Files|channels\\..*)|sql\\..*|net\\..*)"));
        check("infrastructure_dependencies", classes().that().resideInAPackage(STORAGE)
            .should().onlyDependOnClassesThat().resideInAnyPackage(STORAGE, DOMAIN, "java.."));
        check("package_cycles", slices().matching("(**)").should().beFreeOfCycles());
    }

    private void contracts() {
        check("port_contract",
            classes().that().haveFullyQualifiedName(PORT).should().bePublic().andShould().beInterfaces(),
            methods().that().areDeclaredIn(PORT).and().haveModifier(ABSTRACT).should().bePublic(),
            classes().that().resideInAPackage(DOMAIN).and(describe("invoke WalletPort",
                type -> type.getCodeUnitAccessesFromSelf().stream()
                    .anyMatch(a -> a.getTargetOwner().getName().equals(PORT))))
                .should().containNumberOfElements(greaterThan(0)));
        check("port_adapters", classes().that().areAssignableTo(PORT).and().doNotHaveModifier(ABSTRACT)
            .should().resideInAPackage(STORAGE));
        check("command_event",
            classes().that().haveFullyQualifiedName(COMMAND).should().bePublic(),
            classes().that().haveFullyQualifiedName(EVENT).should().bePublic(),
            classes().that().haveFullyQualifiedName(SERVICE).should().bePublic(),
            methods().that().areDeclaredIn(SERVICE).and().haveName("handle").and().arePublic()
                .should().haveRawParameterTypes(COMMAND).andShould().haveRawReturnType(EVENT),
            classes().that().resideInAPackage(CLI).and(describe("invoke WalletService.handle(Command)",
                type -> type.getCodeUnitAccessesFromSelf().stream().anyMatch(ArchitectureChecks::invokesHandler)))
                .should().containNumberOfElements(greaterThan(0)));
    }

    private static boolean invokesHandler(JavaCodeUnitAccess<?> access) {
        var target = access.getTarget();
        return target.getOwner().getName().equals(SERVICE) && target.getName().equals("handle")
            && target.getRawParameterTypes().size() == 1
            && target.getRawParameterTypes().getFirst().getName().equals(COMMAND)
            && target.getRawReturnType().getName().equals(EVENT);
    }

    private void domain() {
        // Final fields establish shallow immutability only. Inspect contained values and transitions separately.
        check("domain_fields", classes().that().resideInAPackage(DOMAIN).should().haveOnlyFinalFields());
        check("domain_io", noClasses().that().resideInAPackage(DOMAIN).should().dependOnClassesThat()
            .resideInAnyPackage("java.io..", "java.nio.file..", "java.nio.channels..", "java.sql..", "java.net.."));
        check("domain_telemetry",
            noClasses().that().resideInAPackage(DOMAIN).should().dependOnClassesThat()
                .haveNameMatching("java\\.(util\\.logging\\..*|lang\\.System\\$Logger.*)"),
            noClasses().that().resideInAPackage(DOMAIN).should().accessTargetWhere(
                describe("use console or system logging", a -> a.getTargetOwner().getName().equals("java.lang.System")
                    && Set.of("out", "err", "getLogger", "console").contains(a.getName()))));
        check("domain_time", noClasses().that().resideInAPackage(DOMAIN).should().accessTargetWhere(
            describe("read implicit system time", ArchitectureChecks::readsSystemTime)));
    }

    private static boolean readsSystemTime(JavaAccess<?> access) {
        if (!(access instanceof JavaCodeUnitAccess<?> call)) return false;
        String owner = access.getTargetOwner().getName();
        String name = access.getName();
        var parameters = call.getTarget().getRawParameterTypes();
        return switch (owner) {
            case "java.lang.System" -> name.equals("currentTimeMillis") || name.equals("nanoTime");
            case "java.time.Clock", "java.time.InstantSource" -> name.startsWith("system")
                || (name.startsWith("tick") && parameters.stream().noneMatch(ArchitectureChecks::isClock));
            case "java.util.Date" -> name.equals("<init>") && parameters.isEmpty();
            case "java.util.Calendar" -> name.equals("getInstance");
            default -> owner.startsWith("java.time.") && name.equals("now")
                && parameters.stream().noneMatch(ArchitectureChecks::isClock);
        };
    }

    private static boolean isClock(JavaClass parameter) {
        return parameter.getName().equals("java.time.Clock") || parameter.getName().equals("java.time.InstantSource");
    }

    private void check(String id, ArchRule... rules) {
        try {
            // A missing layer, port implementation, caller or method must also fail the criterion.
            for (var rule : rules) rule.allowEmptyShould(false).check(product);
            System.out.println("RULE " + id + " PASS");
        } catch (AssertionError violation) {
            failed = true;
            String evidence = violation.getMessage().replaceAll("\\R", " ");
            System.out.println("RULE " + id + " FAIL");
            System.out.println("EVIDENCE " + id + " " + evidence.substring(0, Math.min(1200, evidence.length())));
        }
    }
}
