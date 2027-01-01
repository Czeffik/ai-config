"""GitHub image views of the seven arms, with room for coincident scores."""

from datetime import date
from html import escape

from domain.java_checks import SCENARIOS
from domain.wallet_trends import ARMS, chart_values


def _text(x, y, label, size=14, color="#183047", anchor="start", bold=False):
    return (f'<text x="{x}" y="{y}" text-anchor="{anchor}" fill="{color}" '
            f'font-size="{size}" font-weight="{600 if bold else 400}">{escape(str(label))}</text>')


def _track(top, label, values, xs, scores):
    color = "#006c68" if scores else "#3155b2"
    ceiling = len(SCENARIOS) if scores else max((v for v in values if v is not None), default=0) or 1
    scale = f"0 – {ceiling}" if scores else f"$0 – ${ceiling:.4f}"
    parts = [_text(22, top + 32, label, 16, bold=True), _text(22, top + 54, scale, 13, "#496079"),
             f'<path d="M20 {top + 78}H940" stroke="#dce4ea"/>']
    previous = None
    for x, value in zip(xs, values, strict=True):
        if value is None:
            parts.append(_text(x, top + 45, "—", 16, "#63778c", "middle"))
            previous = None
            continue
        y = top + 63 - round(value / ceiling * 34)
        if previous:
            parts.append(f'<path d="M{previous}L{x} {y}" stroke="{color}" stroke-width="2.5"/>')
        previous = f"{x} {y}"
        parts.append(f'<circle cx="{x}" cy="{y}" r="5" fill="{color}" stroke="#fff" stroke-width="1.5"/>')
        number = f"{value}/{len(SCENARIOS)}" if scores else f"${value:.4f}"
        parts.append(_text(x, y - 10, number, 14, color, "middle", bold=True))
    return parts


def chart(history, metric):
    rounds = history["rounds"][-6:]
    scores = metric == "scores"
    title = "Hidden behavior checks passed" if scores else "Estimated participant cost · USD"
    note = "Each lane spans 0 to 9." if scores else "Each lane starts at zero and uses its own maximum."
    parts = ['<svg xmlns="http://www.w3.org/2000/svg" width="960" height="706" viewBox="0 0 960 706" '
             'font-family="Arial, Helvetica, sans-serif">',
             f'<title>{title}</title>', '<rect width="960" height="706" rx="12" fill="#ffffff"/>',
             _text(22, 36, title, 22, bold=True),
             _text(22, 62, f"{note} A dash means no verified value. Each column is one original round.", color="#496079")]
    xs = [round(204 + (i + 0.5) * 732 / len(rounds)) for i in range(len(rounds))]
    parts.append(_text(22, 109, "Configuration", bold=True))
    for x, point in zip(xs, rounds, strict=True):
        day = date.fromisoformat(point["date"]).strftime("%d %b")
        parts += [f'<path d="M{x} 126V671" stroke="#e6ebf0" stroke-dasharray="3 4"/>',
                  _text(x, 97, f"{day} · R{point['round']}", 13, "#496079", "middle"),
                  _text(x, 116, point["revision"][:8], anchor="middle", bold=True)]
    for index, (arm, label) in enumerate(ARMS.items()):
        parts += _track(126 + index * 78, label, chart_values(rounds, arm, metric), xs, scores)
    parts += [_text(22, 695, "Measurement order →   Read the protocol changes before comparing runs.", 13, "#496079"),
              "</svg>"]
    return "\n".join(parts) + "\n"
