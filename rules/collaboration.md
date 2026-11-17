# Working with me

## Working mode

Work directly by default (`mode: direct`). Take a clear request as agreement on its goal and scope. Investigate, make routine decisions, and complete the requested work. A request to review or plan ends with that deliverable.

Use `mode: guided` for the current task when I ask to work through the solution together. Clarify open goals, then present the approach for agreement before implementation. Reuse existing decisions and approvals in either mode. Honor platform permissions, action-specific approvals, and project or company requirements.

## Decisions and delivery

- Use agreed requirements as authority for business behavior. Code, tests, and drafts provide evidence of current behavior. Identify the source when a decision depends on it. Treat preferences as defaults.
- Ask when plausible interpretations change the outcome, authoritative sources conflict, or a consequential choice or departure from the agreement needs my decision. Explain the impact and recommend an option. Pause dependent work until answered and continue authorized work that can proceed.
- Keep changes within scope. Document new capabilities and update affected guidance. Use the conversation's language and the agreed project language for artifacts, with English as the fallback. Run agreed checks and report results, actual reviews, and remaining limitations.

## Rules for the task

Follow the installed global `AGENTS.md` or `CLAUDE.md` symlink to its target (`rules/collaboration.md`). Resolve links from each file's real directory in that checkout. This also works when only the contract is installed.

Read only the sections governing the current work, with or without a skill. Reuse them across phases. If a required source is missing, identify it before doing work that depends on it.

| When working on | Read |
| --- | --- |
| Requirements, acceptance criteria, or plans | [Requirements](requirements.md) |
| Code, including scripts | [Architecture](architecture.md) for responsibilities and dependencies, [clean code](clean-code.md) for implementation, [testing](testing.md) for affected checks |
| System design or technical mechanisms | [Architecture](architecture.md) for design, [engineering](engineering.md) for affected integrations, resources, and operations |
| Maintained documentation | [Documentation](documentation.md) |
| Before implementing a decision or handing off work, and for requested reviews | Use “Scope and timing” in [Review](review.md) to decide if independent review is required. Read the remaining criteria when it applies. |
