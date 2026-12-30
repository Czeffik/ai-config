"""Fixed entry point for ai-runner. Only participant-visible suites may run here."""

from pathlib import Path
import shutil
import sys
import tempfile

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from infrastructure import delivery_checks, java_delivery
from infrastructure.comparison_project import SCOPE


def check(project, image, suite, endpoint):
    if (suite not in ("public", "submitted") or not delivery_checks.IMAGE_ID.fullmatch(image)
            or not endpoint.startswith("unix:///")):
        raise ValueError("Expected a participant check and local Docker")
    with tempfile.TemporaryDirectory() as work:
        root = Path(work).resolve()
        source = root / "source"
        source.mkdir(mode=0o755)
        # Exclude the Git store, configuration, shortcuts and all build output.
        for path in project.rglob("*.java"):
            name = path.relative_to(project)
            if not any(name.is_relative_to(base) for base in SCOPE["java_roots"]):
                continue
            if path.resolve(strict=True) != path or not path.is_file() or path.stat().st_nlink != 1:
                raise ValueError("Expected regular Java files")
            target = source / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(path, target)
            target.chmod(0o644)
        tools = java_delivery.checker_files(root, suite)
        docker = ["docker", "--config", work, "--host", endpoint]
        entry, *args = java_delivery.check_command(suite)
        code, output = delivery_checks.container(docker, source, image, entry, args, tools=tools)
        print(f"{suite} ({'PublicChecks' if suite == 'public' else 'SubmissionTests'})\n{output}")
        return code


if __name__ == "__main__":
    socket = (Path.home() / "wallet-docker").read_text().strip()
    sys.exit(check(Path.cwd(), sys.argv[1], sys.argv[2], socket))
