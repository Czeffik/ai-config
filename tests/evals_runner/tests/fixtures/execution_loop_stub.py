"""Local actor for the delivery loop; never contacts a model service."""
import json
import sys
from pathlib import Path

request = json.load(sys.stdin)
card = request["card"]["id"]
role = request["role"]
if role == "reviewer":
    marker = Path(request["working_directory"]).parent / "review-marker"
    if len(sys.argv) > 1 and sys.argv[1] == "correction" and not marker.exists():
        marker.write_text("reviewed")
        outcome, result = "correction", {"finding": "revise the local output"}
    else:
        outcome, result = "review", {"evidence": "independent fake review"}
elif card == "A" and not any(d == {"id": "refund", "question": "Refund policy?",
        "answer": "Refund approved", "output": "preserved A output", "attempt": "A-1"}
        for d in request["required_inputs"]["decisions"]):
    outcome, result = "blocker", {"id": "refund", "question": "Refund policy?",
        "consequence": "A and B wait", "recommendation": "Refund", "attempt": "A-1",
        "output": "preserved A output", "affected_ids": ["A"]}
elif card == "B" and not (len(request["required_inputs"]["predecessors"]) == 1
                         and request["required_inputs"]["predecessors"][0]["card"] == "A"
                         and request["required_inputs"]["predecessors"][0]["check"] == "local fake checks pass"
                         and request["required_inputs"]["predecessors"][0]["review"]["reviewer"] == "independent-fake-reviewer"):
    sys.exit(1)
else:
    Path(request["working_directory"], "result-" + card).write_text("corrected output\n" if "review" in request["required_inputs"] else "local fake output\n")
    outcome = "correction" if "review" in request["required_inputs"] else "diff"
    result = {"evidence": "fake diff", "inputs": request["required_inputs"]}
print(json.dumps({"outcome": outcome, "result": result, "model": "fake", "cost": 0}))
