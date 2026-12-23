"""Order archived snapshots chronologically."""

def snapshot_order(path):
    # Older snapshot names contain only a UTC second and a random suffix.
    name = path.parent.name
    second, _, suffix = name.partition("Z-")
    fraction, _, _ = suffix.partition("-")
    return second, fraction if fraction.isdigit() and len(fraction) == 6 else "000000", name
