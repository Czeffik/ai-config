"""Draft the public Wallet page from verified collections, without exporting participant text."""

from string import Template
import re

from domain.comparison import RELEASE_CRITERIA
from domain.experiment_report import TIMES
from domain.java_checks import RULES, SCENARIOS
from domain.parsing import parse_answer
from domain.pricing import RATES
from domain.wallet_trends import ARMS, behavior_score, complete_workflows, extend_history
from infrastructure.artifacts import SUITE
from infrastructure.experiment_store import atomic, collected_blocks, encode, private_root
from infrastructure.experiment_task import PHASES
from infrastructure.wallet_recipe import validate_pair
from interfaces.wallet_charts import chart


MISSING = "—"
VERDICTS = {"pass", "fail", "unverified", "error", "reported", "skipped"}
STOPS = {"completed", "review_failed", "approval-withheld", "blocked", "timeout", "error",
         "needs_decision", "no-output", "interrupted", "budget-exhausted", "budget-unverified",
         "environment-error", "reported-access-concern"}
SETTINGS = ({"openai"}, set(RATES), {"low", "medium", "high"}, {"standard", "priority", "default"})
TOKEN_FIELDS = ("input", "cached_input", "output", "reasoning", "tokens", "responses")


def _table(headers, rows):
    return "\n".join("| " + " | ".join(str(cell) for cell in row) + " |"
                     for row in (headers, ["---"] * len(headers), *rows))


def _number(value):
    if type(value) is int:
        return f"{value:,}"
    if type(value) is float:
        return f"{value:,.3f}"
    return MISSING


def _identifier(value):
    if not isinstance(value, str) or not re.fullmatch(r"(?:[a-f0-9]{40}|(?:sha256:)?[a-f0-9]{64})", value):
        raise ValueError("Invalid measurement fingerprint")
    return f"`{value}`"


def _known(value, allowed=VERDICTS):
    return value if value in allowed else MISSING


def _cost(usage):
    value = usage.get("cost_usd")
    known = value if value is not None else usage.get("known_cost_usd")
    if known is None:
        return MISSING
    if not re.fullmatch(r"[0-9]+(?:\.[0-9]+)?", known):
        raise ValueError("Invalid USD estimate")
    return known if value is not None else known + "*"


def _count(usage, key):
    value = _number(usage.get(key))
    return value + ("*" if value != MISSING and key in usage.get("partial_fields", []) else "")


def _counts(usage):
    return [_count(usage, key) for key in TOKEN_FIELDS]


def _label(row):
    return ARMS[row["variant"]] + f" · R{row['round']}"


def _results(rows):
    for row in rows:
        score = behavior_score(row)
        yield (_label(row), _known(row["workflow"]["stop"], STOPS),
               f"{score}/{len(SCENARIOS)}" if score is not None else MISSING,
               _known((row["product"] or {}).get("status")), _known(row["release"]["status"]),
               _number(row["active_seconds"]), _count(row["usage"], "tokens"), _cost(row["usage"]))


def _checks(rows):
    def matrix(title, names, select):
        return _table([title, *(ARMS[a["variant"]] for a in rows)],
                      [(key.replace("_", " "), *(_known(select(a).get(key)) for a in rows)) for key in names])

    def suite(row, name):
        return (row["product"] or {}).get("checks", {}).get(name, {})

    def grades(row):
        product = row["product"] or {}
        replay = product.get("regression", {})
        return {"public": suite(row, "public").get("status"), "submitted": suite(row, "submitted").get("status"),
                "replay": replay.get("status"), "write coverage": replay.get("write_failure", {}).get("status"),
                **row["release"]["gates"]}

    def witnesses(row):
        regression = (row["product"] or {}).get("regression", {})
        baseline = regression.get("baseline", {})
        mutation = regression.get("refunded_replay", {})
        writes = regression.get("write_failure", {}).get("observed", {})
        return (ARMS[row["variant"]], _number(baseline.get("invocations")), _number(baseline.get("replays")),
                _number(mutation.get("mutations")), *(_number(writes.get(key)) for key in ("denied", "retried", "replayed")))

    return "\n\n".join([
        matrix("Business scenario", SCENARIOS, lambda a: suite(a, "hidden").get("scenarios", {})),
        matrix("Architecture rule", RULES, lambda a: suite(a, "architecture").get("rules", {})),
        matrix("Checks and release gates", ("public", "submitted", "replay", "write coverage",
                                             "delivery", "product", "workflow", "required_commits", "handoff"), grades),
        _table(("Submitted tests", "CLI calls", "Refunded replays", "Replay mutations", "Writes denied",
                "Retries", "Replays after retry"), [witnesses(a) for a in rows]),
        matrix("Independent review", (*RELEASE_CRITERIA, "decision"),
               lambda a: {**a["release"]["independent"], "decision": a["release"]["decision"]}),
    ])


def _accounting(rows):
    timing = _table(("Configuration", "Wall s", "Decision s", "Approval s", "Active s", "Grading s",
                     "Clarifications", "Corrections", "Commits"),
                    [(_label(a), *(_number(a[k]) for k in TIMES), _number(a.get("dialogue", {}).get("revisions")),
                      _number(a["workflow"]["corrections"]), _number(a["capture"].get("commits"))) for a in rows])
    tokens = _table(("Configuration", "Starts", "Input", "Cached", "Output", "Reasoning", "Total", "Responses",
                     "Priced starts", "Est. USD"),
                    [(_label(a), _count(a["usage"], "calls"), *_counts(a["usage"]),
                      _number(a["usage"]["priced_calls"]), _cost(a["usage"])) for a in rows])
    return f"{timing}\n\n{tokens}"


def _sessions(rows):
    def observed(session):
        settings = session.get("observed") or {}
        return " / ".join(_known(settings.get(key), allowed) for key, allowed in
                          zip(("provider", "model", "effort", "service_tier"), SETTINGS, strict=True))

    def role(session):
        name = session["role"]
        if name and re.fullmatch(r"/root/(?:card|review)[0-9]+", name):
            return name.removeprefix("/root/")
        return _known(name, {*PHASES, "root", "worker", "reviewer", "coordinator"})

    return _table(("Configuration", "Phase", "Role", "Observed provider / model / effort / tier", "Seconds",
                   "Input", "Cached", "Output", "Reasoning", "Total", "Responses", "Est. USD"),
                  [(_label(a), _known(s["phase"], {*PHASES.values(), "implementation", "review"}),
                    role(s), observed(s),
                    _number(s["seconds"]), *_counts(s["usage"]), _cost(s["usage"]))
                   for a in rows for s in a["sessions"]])


def _protocol(workflows, models):
    shared = workflows["shared"]
    config = workflows["config"]
    budget = config["budgets"]
    approval = config["approval"]
    operator = (f"Operator dialogue allowed up to {config['operator']['max_revisions']} clarifications per attempt"
                if "operator" in config else "No operator dialogue")
    policies = (f"{operator}. Skills plan approval was {approval['skills_plan']}. Task approval was delegated. "
                f"Limits were {budget['task_calls']} role starts, {budget['call_seconds']} s per call and "
                f"{budget['attempt_seconds']} s per original.")
    threshold = budget["task_token_threshold"]
    policies += (f" The task token threshold was {threshold:,}." if threshold is not None
                 else " No task token threshold applied.")
    policies += (" Human release sign-off was required." if approval["human_release"]
                 else " No human release sign-off was required.")
    rates = _table(("Requested model · low effort · default tier", "Uncached input", "Cached input", "Output"),
                   [(model, rates["uncached_input"], rates["cached_input"], rates["output"])
                    for model, rates in config["price"]["rates"].items()])
    prices = (f"Estimates use the {config['price']['date']} API rates in USD per million tokens. "
              "Requested settings fill gaps in observations. Actual charges and external grading, operator "
              "and assessor costs are unknown.")
    pins = {"Workflows": workflows["plan_sha256"], "Models": models["plan_sha256"],
            "Shared": workflows["shared_sha256"], "Grader": workflows["grader_sha256"],
            "Runtime": workflows["runtime_sha256"], "Prices": workflows["price_sha256"],
            "Starter commit": shared["base"], "Starter tree": shared["tree"], "Task": shared["files"]["TASK.md"],
            "JDK": shared["environment"]["image"], "Task checker": shared["environment"]["task_image"]}
    return "\n\n".join((policies, prices, rates, _table(("Input", "Fingerprint"),
                                                      [(k, _identifier(v)) for k, v in pins.items()])))


def render(template, workflows, models, measured):
    rows = [*workflows["attempts"], *models["attempts"]]
    revision = workflows["plan"]["task_runtime"]["revision"]
    checks = []
    for n in range(1, workflows["plan"]["config"]["rounds"] + 1):
        ordered = {a["variant"]: a for a in rows if a["round"] == n}
        checks.append(f"### Round {n}\n\n" + _checks([ordered[name] for name in ARMS]))
    protocol = _protocol(workflows["plan"], models["plan"])
    if "remaining_plan" in workflows:
        arms = ", ".join(ARMS[name] for name in workflows["remaining_arms"])
        protocol += (f"\n\nA separate block launched {arms} for the first time with the same inputs. "
                     f"Its plan fingerprint was {_identifier(workflows['remaining_plan'])}.")
    return Template(template).substitute(
        date=measured.isoformat(), short=revision[:8], revision=revision, originals=len(rows),
        passed=sum((a["product"] or {}).get("status") == "pass" for a in rows),
        accepted=sum(a["release"]["status"] == "pass" for a in rows),
        results=_table(("Configuration", "Workflow", "Score", "Product", "Release", "Active s", "Tokens",
                        "Est. USD"), _results(rows)),
        checks="\n\n".join(checks), usage=_accounting(rows), sessions=_sessions(rows),
        protocol=protocol)


def draft(args):
    """Only verified live originals enter a draft. The agent reviews it before copying public files."""
    source = SUITE / "report"
    directories = [args.workflows, args.models]
    if args.remaining:
        directories.append(args.remaining)
    workflows, models, *extra = collected_blocks(*directories)
    validate_pair(workflows["plan"], models["plan"])
    if extra:
        remaining, = extra
        validate_pair(workflows["plan"], remaining["plan"])
        workflows = complete_workflows(workflows, remaining)
    for block in (workflows, models):
        plan = block["plan"]
        for key in ("price", "approval", "operator"):
            if plan["shared"].get(key) != plan["config"].get(key):
                raise ValueError(f"Frozen Wallet {key} differs from the configuration")
        if any(plan["shared"]["budgets"][k] != v for k, v in plan["config"]["budgets"].items()):
            raise ValueError("Frozen Wallet budgets differ from the configuration")
    history = extend_history(parse_answer((source / "history.json").read_text()), workflows, models, args.date)
    files = {"readme.md": render((SUITE / "report-template.md").read_text(), workflows, models, args.date),
             "history.json": encode(history)}
    for metric in ("scores", "usd", "tokens"):
        files[f"{metric}.svg"] = chart(history, metric)
    output = private_root(args.directory, create=True)
    for name, content in files.items():
        atomic(output / name, content)
