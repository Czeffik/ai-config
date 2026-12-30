# Regenerate the delivery workflow diagram

Edit [the Mermaid source](delivery-workflow.mmd), regenerate [the SVG](delivery-workflow.svg) and commit both files. Keep the three paths aligned with [project tasks](../project-tasks.md), [Java experiments](../ai-runner.md#run-a-local-java-experiment) and [registered delivery](../ai-runner.md#choose-a-delivery-mode). The README embeds the SVG as an image so Markdown viewers can display it without Mermaid support.

From the repository root, run the snippet below in Bash with Python 3, Google Chrome on macOS, and a local copy of `dist/mermaid.min.js` from the Mermaid **11.17.2** npm package. Pass the bundle's path as shown in the first line. The renderer uses Arial for label measurements. The snippet writes the SVG next to its Mermaid source.

```bash
bash -s -- /absolute/path/to/mermaid.min.js <<'BASH'
set -eu
render_dir=$(mktemp -d)
trap 'rm -rf "$render_dir"' EXIT
cp "$1" "$render_dir/mermaid.min.js"
{
  cat <<'HTML'
<!doctype html>
<meta charset="utf-8">
<script src="mermaid.min.js"></script>
<textarea hidden id="source">
HTML
  cat documentation/diagrams/delivery-workflow.mmd
  cat <<'HTML'
</textarea>
<pre id="result"></pre>
<script>
mermaid.initialize({
  startOnLoad: false,
  htmlLabels: false,
  deterministicIds: true,
  deterministicIDSeed: "delivery-workflow",
  flowchart: { rankSpacing: 32, padding: 10 },
  theme: "base",
  themeVariables: {
    fontFamily: "Arial, sans-serif",
    background: "#ffffff",
    primaryColor: "#eaf2ff",
    primaryBorderColor: "#4b678c",
    primaryTextColor: "#172b46",
    lineColor: "#4b678c",
    edgeLabelBackground: "#ffffff"
  }
})
mermaid.render("delivery-workflow", document.querySelector("#source").value)
  .then(({ svg }) => {
    const diagram = new DOMParser().parseFromString(svg, "image/svg+xml").documentElement
    const [, , width, height] = diagram.getAttribute("viewBox").split(" ")
    diagram.setAttribute("width", width)
    diagram.setAttribute("height", height)
    diagram.setAttribute("style", "background-color: #ffffff")
    document.querySelector("#result").textContent = new XMLSerializer().serializeToString(diagram)
  })
</script>
HTML
} > "$render_dir/render.html"

"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --headless --disable-background-networking --no-first-run \
  --user-data-dir="$render_dir/profile" --virtual-time-budget=10000 \
  --dump-dom "file://$render_dir/render.html" > "$render_dir/rendered.html"

python3 - "$render_dir/rendered.html" <<'PYTHON'
from html import unescape
from pathlib import Path
import re
import sys
import xml.etree.ElementTree as ET

page = Path(sys.argv[1]).read_text(encoding="utf-8")
result = re.search(r'<pre id="result">(.*?)</pre>', page, re.DOTALL)
svg = unescape(result[1]) if result else ""
diagram = ET.fromstring(svg)
if diagram.tag != "{http://www.w3.org/2000/svg}svg":
    raise ValueError("Mermaid did not render an SVG")
Path("documentation/diagrams/delivery-workflow.svg").write_text(svg + "\n", encoding="utf-8")
PYTHON
BASH
```

Preview the README after regenerating the image. Check that the labels and arrows are readable in light and dark mode, and update the alternative text if the workflow changed.
