"""Read source and skill fixtures for evidence analysis."""


def fixture_evidence(directory):
    project = directory / "project"
    records = {p.name: [line for line in p.read_text().splitlines() if line.strip()]
               for p in sorted((project / "sources").glob("*.txt"))}
    skill = project / "skills/research-topic/SKILL.md"
    body = skill.read_text().split("---\n", 2)[-1].strip() if skill.is_file() else ""
    return records, body
