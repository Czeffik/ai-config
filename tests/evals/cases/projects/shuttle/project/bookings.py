"""Seat decisions for the shuttle desk."""

from dataclasses import dataclass, replace


@dataclass(frozen=True)
class Trip:
    capacity: int
    occupied: int = 0

    @property
    def free(self) -> int:
        return self.capacity - self.occupied


@dataclass(frozen=True)
class Decision:
    message: str
    updated: Trip | None = None


def decide(action: str, trip: Trip | None, count: int | None) -> Decision:
    if action == "add":
        if trip is not None:
            return Decision("duplicate")
        if count <= 0:
            return Decision("invalid-count")
        return Decision("added", Trip(count))
    if trip is None:
        return Decision("unknown-trip")
    if action == "free":
        return Decision(str(trip.free))
    if action == "sell":
        if count <= 0:
            return Decision("invalid-count")
        if count > trip.free:
            return Decision("unavailable")
        return Decision("sold", replace(trip, occupied=trip.occupied + count))
    raise ValueError(action)
