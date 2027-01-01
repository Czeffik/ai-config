"""Self-contained GitHub plots with one linear scale and a value key per metric."""

from collections import defaultdict
from datetime import date
from decimal import Decimal
from html import escape
from math import ceil

from domain.java_checks import SCENARIOS
from domain.wallet_trends import ARMS, chart_values


TITLES = {"scores": "Behavior checks passed", "usd": "Estimated participant cost · USD",
          "tokens": "Total tokens · input + output"}
# Each configuration has the same color and symbol on every chart.
STYLES = {
    "plain": ("#1165c4", "M-5 0a5 5 0 1 0 10 0a5 5 0 1 0 -10 0"),
    "rules": ("#00836b", "M-5 -5H5V5H-5Z"),
    "skills": ("#b73770", "M0 -7L7 0 0 7 -7 0Z"),
    "serial": ("#52637a", "M-6 -4H6L0 6Z"),
    "parallel": ("#a26100", "M0 -6L6 5H-6Z"),
    "sol": ("#7743ce", "M-6 0L-3 -5H3L6 0 3 5H-3Z"),
    "astra": ("#d34a1c", "M-2 -6H2V-2H6V2H2V6H-2V2H-6V-2H-2Z"),
}
TOP, BASE = 90, 360


def _text(x, y, label, size=14, color="#183047", anchor="start", bold=False):
    return (f'<text x="{x}" y="{y}" text-anchor="{anchor}" fill="{color}" '
            f'font-size="{size}" font-weight="{600 if bold else 400}">{escape(str(label))}</text>')


def _value(metric, value):
    if value is None:
        return "—"
    if metric == "scores":
        return f"{value}/{len(SCENARIOS)}"
    if metric == "tokens":
        return f"{value:,.0f}"
    return f"${value:.4f}" if value == 0 else f"${value:f}"


def _ticks(metric, series):
    if metric == "scores":
        lowest = min((v for values in series.values() for v in values if v is not None), default=0)
        return list(range(max(0, int(lowest) - 1), len(SCENARIOS) + 1))
    peak = max((v for values in series.values() for v in values if v is not None), default=0) or Decimal(1)
    target = peak / 8
    unit = Decimal(10) ** target.adjusted()
    step = next(m * unit for m in (1, 2, 5, 10) if m * unit >= target)
    if metric == "tokens":
        step = max(1, step)
    return [step * i for i in range(ceil(peak / step) + 1)]


def _axes(metric, ticks, xs, rounds):
    yield f'<rect x="{xs[-1] - 61}" y="73" width="122" height="589" rx="8" fill="#eff5fb"/>'
    for i, tick in enumerate(ticks):
        y = BASE - (BASE - TOP) * i / (len(ticks) - 1)
        label = f"${tick:.2f}" if metric == "usd" and ticks[1] >= Decimal("0.01") else _value(metric, tick)
        if i == 0:
            yield f'<line id="baseline" x1="142" y1="{BASE}" x2="982" y2="{BASE}" stroke="#8b9aaa"/>'
        else:
            yield f'<path d="M142 {y:g}H982" stroke="#dce4ec"/>'
        yield _text(126, round(y + 5, 2), label, color="#435770", anchor="end")
    for x, point in zip(xs, rounds, strict=True):
        day = date.fromisoformat(point["date"]).strftime("%d %b")
        yield f'<path d="M{x} {TOP}V{BASE}" stroke="#cdd8e4" stroke-dasharray="3 4"/>'
        yield _text(x, 391, f"{day} · R{point['round']}", 14, "#425672", "middle")
        yield _text(x, 413, point["revision"][:8], 15, anchor="middle", bold=True)
    yield _text(24, 413, "Configuration", 15, bold=True)
    yield '<path d="M22 428H982" stroke="#b6c4d2"/>'


def _marker(x, y, arm):
    color, shape = STYLES[arm]
    return (f'<path d="{shape}" transform="translate({x} {y})" fill="{color}" '
            'stroke="#fff" stroke-width="1.2"/>')


def _plot(xs, series, ticks):
    points, segments = defaultdict(list), defaultdict(list)
    for arm, values in series.items():
        previous = None
        for x, value in zip(xs, values, strict=True):
            if value is None:
                previous = None
                continue
            point = (x, BASE - (BASE - TOP) * (value - ticks[0]) / (ticks[-1] - ticks[0]))
            points[point].append(arm)
            if previous:
                segments[previous, point].append(arm)
            previous = point

    # Alternate colors along exactly coincident segments, without offsetting the data.
    for ((x1, y1), (x2, y2)), arms in segments.items():
        for i, arm in enumerate(arms):
            dash = (f' stroke-dasharray="9 {9 * (len(arms) - 1)}" stroke-dashoffset="{-9 * i}"'
                    if len(arms) > 1 else "")
            yield (f'<line data-arm="{arm}" x1="{x1}" y1="{y1:.3f}" x2="{x2}" y2="{y2:.3f}" '
                   f'stroke="{STYLES[arm][0]}" stroke-width="2.8"{dash}/>')
    for (x, y), arms in points.items():
        if len(arms) == 1:
            yield _marker(x, f"{y:.3f}", arms[0])
            continue
        # A divided marker shows every configuration at the tied value.
        yield f'<circle cx="{x}" cy="{y:.3f}" r="9" fill="#fff"/>'
        for i, arm in enumerate(arms):
            yield (f'<circle cx="{x}" cy="{y:.3f}" r="4" fill="none" stroke="{STYLES[arm][0]}" '
                   f'stroke-width="8" pathLength="{len(arms)}" stroke-dasharray="1 {len(arms) - 1}" '
                   f'stroke-dashoffset="{-i}"/>')


def _legend(metric, xs, series):
    for i, (arm, label) in enumerate(ARMS.items()):
        y = 449 + 32 * i
        color = STYLES[arm][0]
        yield f'<path d="M24 {y}h30" stroke="{color}" stroke-width="2.8"/>'
        yield _marker(39, y, arm)
        yield _text(64, y + 5, label, 15)
        for x, v in zip(xs, series[arm], strict=True):
            yield _text(x, y + 5, _value(metric, v), 15, "#183047" if v is not None else "#72849a",
                        "middle", bold=x == xs[-1])


def chart(history, metric):
    rounds = history["rounds"][-6:]
    series = {arm: chart_values(rounds, arm, metric) for arm in ARMS}
    ticks = _ticks(metric, series)
    xs = [round(257 + i * 661 / (len(rounds) - 1)) for i in range(len(rounds))] if len(rounds) > 1 else [555]
    title = TITLES[metric]
    return "\n".join([
        '<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="682" viewBox="0 0 1000 682" '
        'font-family="Arial, Helvetica, sans-serif">',
        f'<title>{title}</title>', '<rect width="1000" height="682" rx="12" fill="#fff"/>',
        _text(24, 35, title, 23, bold=True),
        _text(24, 59, "Original rounds in measurement order. Split markers show ties. A dash means no complete reading.",
              15, "#435770"),
        *_axes(metric, ticks, xs, rounds), *_plot(xs, series, ticks), *_legend(metric, xs, series),
        "</svg>", "",
    ])
