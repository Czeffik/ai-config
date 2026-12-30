"""Private task executable. Verify the actual role request before passing it to Codex."""

import hashlib
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import time


def main(args):
    home = Path.home()
    policy = json.loads((home / "wallet-role.json").read_text())
    client = policy["client"]
    if policy["client_sha256"] is not None:
        with Path(client[0]).open("rb") as binary:
            if hashlib.file_digest(binary, "sha256").hexdigest() != policy["client_sha256"]:
                raise ValueError("Codex executable changed since preview")
    if args[-2:] == ["login", "status"]:
        os.execv(client[0], client + args)
    if (args[0] != "exec" or args[-1] != "-" or args[args.index("--model") + 1] != policy["model"]
            or f'model_reasoning_effort="{policy["effort"]}"' not in args or "--ignore-user-config" not in args):
        raise ValueError("Unexpected task role arguments")
    raw = sys.stdin.buffer.read(512 * 1024 + 1)
    context = json.loads(raw.splitlines()[-1])
    receipt = {"role": context["role"], "request_sha256": hashlib.sha256(context["request"].encode()).hexdigest()}
    if receipt["request_sha256"] != policy["request_sha256"]:
        raise ValueError("Role did not receive the frozen request and guidance")
    # Each role starts in its own group. Enforce the deadline even if the outer runner dies.
    if os.getpgrp() != os.getpid() or time.monotonic() >= policy["deadline"]:
        raise ValueError("Missing task role containment or expired attempt")
    with (home / "dispatch.jsonl").open("a") as log:
        log.write(json.dumps(receipt) + "\n")
    command = [*client, "exec", "-c", f'service_tier="{policy["service"]}"', *args[1:]]
    with subprocess.Popen(command, stdin=subprocess.PIPE) as process:
        try:
            process.communicate(raw, timeout=max(0, policy["deadline"] - time.monotonic()))
        except subprocess.TimeoutExpired:
            os.killpg(os.getpid(), signal.SIGKILL)
        return process.returncode


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
