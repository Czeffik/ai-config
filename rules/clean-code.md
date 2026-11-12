# Clean code

Scope: implementation within a component or module. Required invariants, including immutable domain objects, are standards; explicit preferences and context-dependent design advice remain defaults under the [collaboration agreement](collaboration.md). [Architecture](architecture.md) owns relationships between meaningful parts of the solution: boundaries, ownership, and dependency direction. This file owns how code expresses behavior within those boundaries.

Assess readability, object-oriented design, functional techniques, and design patterns together. Choose the simplest implementation within the required architecture that makes behavior, valid state, and effects understandable and maintainable. Navigation cost does not waive the three-part source structure. Naming a principle or pattern is not a justification; explain the concrete problem it solves and the complexity it introduces.

## Readability

- Use names that express domain meaning and intent. Keep vocabulary consistent with the requirements and surrounding code; distinguish concepts that have different business meanings.
- Make the normal path, alternatives, and failure cases easy to follow. Prefer explicit control flow over clever expressions, hidden state changes, or unnecessary nesting.
- Keep each function's main steps at a consistent level of abstraction. Extract a helper when its name communicates a meaningful operation or isolates complexity; avoid forcing readers through several files to understand a straightforward operation.
- Write comments for reasons, constraints, and non-obvious consequences. Improve misleading names or structure instead of adding comments that narrate the code. Keep comments accurate when behavior changes.

## Responsibilities and boundaries

- Group behavior and data that serve one coherent responsibility. Split a function or class when it combines independent concerns or hides unrelated reasons for change, rather than to satisfy an arbitrary size limit.
- Use encapsulation to protect meaningful invariants. For example, confirming a pending order can return a new confirmed order instead of exposing setters for status and confirmation time.
- Introduce an interface when callers need a stable contract across a meaningful boundary or when required implementations vary. A one-to-one interface that only repeats a concrete class's methods needs a specific benefit to justify the extra navigation and maintenance.
- Prefer composition when behavior can be assembled from collaborators with explicit responsibilities. Use inheritance when a subtype can honor the base type's behavioral contract; sharing a few methods alone is not enough.

## State and side effects

- Domain objects must be immutable. Each state change creates a new object, named for its resulting state. Strongly prefer distinct types such as `PendingOrder` and `ConfirmedOrder` when they express meaningful states and prevent invalid operations; do not create a new type for every incidental field value.
- Outside the domain, make ownership and mutation clear. Use mutation only when it is controlled and justified by simpler code or a demonstrated technical constraint.
- Keep calculations pure where practical: explicit inputs, returned results, and no hidden changes to external state. Separate them from database, network, filesystem, clock, and other external interactions when that makes behavior easier to understand and verify.
- Combine techniques when they serve different needs. An order class can protect valid business state while a pure function calculates its total from line items and pricing inputs. Neither object orientation nor functional programming needs to govern every part of the implementation.
- Make the order of effects and behavior on failure visible. Do not hide a write, remote call, or state transition behind a name that suggests a simple lookup or calculation.
- Express domain port inputs and outputs as small, meaningful contracts. Include only required information; do not copy a vendor response into the domain simply because it is convenient. Use a function-shaped contract when one operation is sufficient.

## Abstractions and patterns

- Introduce an abstraction for a concrete responsibility, repeated business concept, or required variation. Similar syntax alone does not prove that two pieces of code represent the same concept.
- Apply a design pattern when its structure solves an actual problem. For example, a strategy can help when several required pricing policies share a stable contract; one simple calculation does not need a strategy hierarchy for hypothetical future policies.
- Balance flexibility against the cost of indirection, configuration, and additional concepts. Keep straightforward code when an abstraction would make readers work harder without addressing a current requirement.
- Evaluate principles such as SOLID through their consequences for this code: clearer responsibilities, protected state, useful contracts, and manageable dependencies. Do not turn a slogan into a requirement for more classes, interfaces, or layers.
