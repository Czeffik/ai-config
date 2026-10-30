# Documentation

## Architecture documentation

- Use Markdown with Mermaid diagrams. Follow [architecture rules](architecture.md) for required views and decisions; keep concrete system documentation in its project repository.
- Give each diagram a clear scope and view. Keep names and boundaries consistent across views, distinguish external systems, and label relationships with their meaning and direction. Identify the environment in deployment views.
- Use Mermaid diagram forms that express the relevant C4 concepts clearly, such as flowcharts, class diagrams, and sequence diagrams. Preserve the abstraction level even when the renderer does not provide dedicated C4 notation.
- Keep code views focused on types and relationships needed to explain the component, rather than copying every field or method. Add a legend when symbols or styles need explanation.
- Explain consequential choices and their tradeoffs alongside the diagrams. Distinguish agreed design from proposals and link to the requirements it serves. Follow project conventions for recording decisions; no additional ADR format is mandated here.
- Update affected diagrams and explanations when an agreed design changes. Check Mermaid rendering in the target renderer when creating or editing diagrams, and disclose any unavailable rendering check.
