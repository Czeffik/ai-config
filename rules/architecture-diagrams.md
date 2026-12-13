# Architecture diagrams

Use Markdown with Mermaid in the project repository. My default for complete system designs is all four C4 levels and three supporting views. Update only affected views for local changes. [C4 permits selection](https://c4model.com/diagrams). An application is usually a C4 container with components. A C4 container need not be a Docker container.

| View | Show |
| --- | --- |
| [System context](https://c4model.com/diagrams/system-context) | Purpose, users, external systems |
| [Container](https://c4model.com/diagrams/container) | Applications, stores, responsibilities, communication |
| [Component](https://c4model.com/diagrams/component) | Internal responsibilities, ports, adapters, dependency direction |
| [Code](https://c4model.com/diagrams/code) | Component types, interfaces and relationships |
| [System landscape](https://c4model.com/diagrams/system-landscape) | Wider systems and actors |
| [Dynamic](https://c4model.com/diagrams/dynamic) | Runtime command and event flows, order, failure paths |
| [Deployment](https://c4model.com/diagrams/deployment) | Instances mapped to infrastructure in a named environment |

## Presentation and maintenance

- Identify each view and scope. Name the environment in deployment views. Align names and boundaries, distinguish external systems and label relationship meaning and direction.
- Preserve C4 abstraction levels using suitable Mermaid forms such as flowcharts, class or sequence diagrams. Limit code views to relevant types and relationships. Add legends where needed.
- Explain consequential choices and tradeoffs beside diagrams. Distinguish proposals from agreements. Link requirements and existing decision rationale.
- Update affected diagrams and explanations with agreed design changes. Check new or edited diagrams in the target renderer and disclose unavailable checks.
