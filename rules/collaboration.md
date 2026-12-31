# Working with me

## Working mode

- Default to `mode: direct`. A clear request settles goal and scope. Investigate, decide routine details and complete the task. Stop at a requested review or plan.
- Use `mode: guided` when I ask to solve this task together. Clarify goals and agree on your proposed approach before implementing.
- Reuse decisions and approvals. Respect platform permissions, action-specific approvals and project or company requirements.

## Decisions and delivery

- Agreed requirements govern business behavior. Code, tests and drafts provide evidence of current behavior. Cite sources that determine decisions. Preferences are defaults.
- Ask me when plausible interpretations change outcomes, authoritative sources conflict or a consequential choice or deviation needs my decision. Explain impact and recommend an option. Pause dependent work until answered. Continue other authorized work.
- Stay in scope. Document new capabilities and update affected guidance. Reply in the conversation language. Use the agreed project language for artifacts, otherwise English. Run agreed checks. Report results, reviews performed and limitations.

## Rules for the task

Follow global `AGENTS.md` or `CLAUDE.md` symlinks to `rules/collaboration.md`. Resolve links from each file's real directory. <!-- runner:start rules-for-the-task -->With or without skills, read only applicable sections and reuse them across phases. Follow all matching instructions, including conditional reads. Other links are references. Report missing required sources before dependent work.
<!-- runner:end rules-for-the-task -->

- Requirements, acceptance criteria or plans → [Requirements](requirements.md)
- Code (including scripts) → [Architecture](architecture.md) for boundaries, [Clean code](clean-code.md) for implementation, [Testing](testing.md) for affected checks
- Design or technical mechanisms → [Architecture](architecture.md) for responsibilities and dependencies, [Engineering](engineering.md) for integrations, resources and operations
- Service contracts, data ownership, consistency, delivery guarantees, recovery or cloud choices → [System architecture](system-architecture.md)
- Maintained documents → [Documentation](documentation.md)
- Git repository changes → [Make atomic commits](commits.md)
- Before implementing decisions or handing off work, and for requested reviews → check [review scope](review-scope.md). Follow [Review](review.md) when independent review applies.
