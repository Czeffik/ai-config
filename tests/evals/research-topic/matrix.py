"""Run both routing conditions for each starting model. Each cell consumes model usage."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import subprocess
import sys

models = ("gpt-6.2-astra", "gpt-6.2-sol", "gpt-6-astra", "gpt-6.1-terra", "gpt-6-luna")
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--jobs", type=int, default=1, choices=range(1, 6),
                    help="Number of model pairs running concurrently")
args = parser.parse_args()


def run_pair(pair):
    index, model = pair
    conditions = ("present", "absent") if index % 2 == 0 else ("absent", "present")
    success = True
    for condition in conditions:
        print(f"Starting {model}, recommendation {condition}", flush=True)
        result = subprocess.run([sys.executable, str(Path(__file__).with_name("run.py")),
                                 "routing", "--model", model, "--effort", "medium",
                                 "--recommendation", condition])
        success = success and result.returncode == 0
    return success


with ThreadPoolExecutor(max_workers=args.jobs) as pool:
    outcomes = list(pool.map(run_pair, enumerate(models)))
sys.exit(0 if all(outcomes) else 1)
