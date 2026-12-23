"""Publish completed trend reports atomically."""

from pathlib import Path
from tempfile import TemporaryDirectory

from domain.trends import suite_means


def publish(path, batch, render):
    """Replace the report only after the complete Markdown has been written."""
    path = Path(path)
    if suite_means(batch["attempts"]) is None:
        raise ValueError("Cannot publish an incomplete evaluation")
    content = render(batch, path.read_text() if path.exists() else "")
    with TemporaryDirectory(dir=path.parent) as directory:
        temporary = Path(directory) / path.name
        temporary.write_text(content)
        temporary.replace(path)
