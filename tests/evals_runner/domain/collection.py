"""Validate a saved decision batch before collecting its attempts."""


def validate_protocol(data, expected_protocol):
    if expected_protocol != data["protocol"]:
        raise ValueError("Regrade with the original benchmark and participant settings")


def validate_batch(records, count):
    if len(records) != count or any(record is None for record in records):
        raise ValueError("Incomplete batch. Use --collect BATCH --publish to refresh evidenced results.")
    return records


def validate_attempt(case, condition, record):
    if (case.suite, case.name, condition) != (record["suite"], record["case"], record["condition"]):
        raise ValueError("Inconsistent attempt order or conditions")
