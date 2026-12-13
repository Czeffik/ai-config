"""Match fixture contents to visible results from either client."""

import re


def visible_text(content):
    if isinstance(content, str):
        return content
    return "\n".join(part["text"] for part in content
                     if isinstance(part, dict) and isinstance(part.get("text"), str))


def source_observation(command, output, records):
    """Names alone prove discovery. Match unique returned passages to establish reads."""
    matches = {name: [line for line in lines if line in output] for name, lines in records.items()}
    sources = [name for name, lines in matches.items()
               if any(sum(line in record for record in records.values()) == 1 for line in lines)]
    if sources:
        return {"command": command[:500], "sources": sources,
                "tool_result_contains": [line for name in sources for line in matches[name]]}
    if records and re.search(r"\b(ls|find|rg|glob|listdir)\b", command, re.I):
        if all(re.search(rf"(?<![\w.-]){re.escape(name)}(?![\w.-])", output) for name in records):
            return {"command": command[:500], "source_listing": sorted(records)}
    return None


def fixture_evidence(directory):
    project = directory / "project"
    records = {p.name: [line for line in p.read_text().splitlines() if line.strip()]
               for p in sorted((project / "sources").glob("*.txt"))}
    skill = project / "skills/research-topic/SKILL.md"
    body = skill.read_text().split("---\n", 2)[-1].strip() if skill.is_file() else ""
    return records, body
