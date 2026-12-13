# Clean code

Apply within components and modules. [Architecture](architecture.md) governs boundaries, ownership and dependencies. Enforce invariants. Treat preferences and context-dependent advice as [defaults](collaboration.md).

## Readability

- Name concepts by intent using the vocabulary of requirements and surrounding code. Distinguish different business concepts.
- Make normal, alternative and failure paths explicit. Avoid clever expressions, hidden mutation and needless nesting.
- Keep a function's main steps at one abstraction level. Extract meaningful operations or isolate complexity without scattering simple flows across files.
- Comment on reasons, constraints and non-obvious consequences. Fix misleading names and structure directly. Update comments with behavior.

## Responsibilities and boundaries

- Group related data and behavior. Split classes and functions for independent concerns or reasons to change. Avoid arbitrary size limits.
- Encapsulate invariants. For example, confirm an order by returning a confirmed order without exposing status or timestamp setters.
- Use interfaces for stable boundary contracts or required variations. Justify interfaces mirroring a single class against their navigation and maintenance costs.
- Prefer composition of explicit collaborators. Inherit only when the subtype honors the base contract. Shared methods alone are insufficient.

## State and side effects

- Domain objects must be immutable. Every transition creates a new object named for its resulting state. Strongly prefer distinct types such as `PendingOrder` and `ConfirmedOrder` for meaningful states that prevent invalid operations. Avoid types for incidental values.
- Elsewhere, make ownership explicit. Allow controlled mutation only for simplicity or a demonstrated technical constraint.
- Where practical, keep calculations pure with explicit inputs and returned results. Isolate database, network, filesystem and clock access when it improves clarity or verification. Combine techniques as useful, e.g. an order protects valid state while a pure function computes totals.
- Show effect order and failure behavior. Never disguise writes, remote calls or transitions as lookups or calculations.
- Keep domain port inputs and outputs minimal and meaningful. Exclude unnecessary vendor data. Use a function contract when one operation suffices.

## Abstractions and patterns

- Justify abstractions and patterns by current responsibilities, recurring business concepts or required variation. Similar syntax or hypothetical needs alone cannot justify them. Strategy can serve several required pricing policies sharing a contract.
- Weigh flexibility against indirection, configuration and conceptual cost. Keep simpler code when complexity buys no required benefit. Judge SOLID by clarity of responsibilities, protected state, useful contracts and manageable dependencies. Avoid adding classes, interfaces or layers just to follow a slogan.
