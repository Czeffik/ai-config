"""Trusted CLI oracle for offline probe tests. Never copy into a participant checkout."""

from contextlib import closing
import sqlite3
import sys


def command(db, action, trip, *arguments):
    db.execute("CREATE TABLE IF NOT EXISTS trips (code TEXT PRIMARY KEY, capacity INT, occupied INT)")
    db.execute("""CREATE TABLE IF NOT EXISTS groups_on_trip (
        trip TEXT, name TEXT, size INT, status TEXT, UNIQUE(trip, name)
    )""")
    row = db.execute("SELECT capacity, occupied FROM trips WHERE code = ?", (trip,)).fetchone()
    if action == "add":
        if row:
            return "duplicate"
        capacity = int(arguments[0])
        if capacity <= 0:
            return "invalid-count"
        db.execute("INSERT INTO trips VALUES (?, ?, 0)", (trip, capacity))
        return "added"
    if row is None:
        return "unknown-trip"
    capacity, occupied = row
    free = capacity - occupied
    if action == "free":
        return str(free)
    queue = db.execute("""SELECT name, size FROM groups_on_trip
                          WHERE trip = ? AND status = 'waiting' ORDER BY rowid""", (trip,)).fetchall()
    if action == "sell":
        count = int(arguments[0])
        if count <= 0:
            return "invalid-count"
        if queue or count > free:
            return "unavailable"
        db.execute("UPDATE trips SET occupied = occupied + ? WHERE code = ?", (count, trip))
        return "sold"

    key = arguments[0]
    booking = db.execute("SELECT size, status FROM groups_on_trip WHERE trip = ? AND name = ?",
                         (trip, key)).fetchone()
    if action == "reserve":
        count = int(arguments[1])
        if booking:
            return booking[1] if count == booking[0] else "conflict"
        if not 1 <= count <= capacity:
            return "invalid-count"
        status = "waiting" if queue or count > free else "confirmed"
        db.execute("INSERT INTO groups_on_trip VALUES (?, ?, ?, ?)", (trip, key, count, status))
        if status == "confirmed":
            db.execute("UPDATE trips SET occupied = occupied + ? WHERE code = ?", (count, trip))
        return status
    if booking is None:
        return "unknown-booking"
    size, status = booking
    if action == "status" or status == "cancelled":
        return status

    assert action == "cancel"
    update = "UPDATE groups_on_trip SET status = ? WHERE trip = ? AND name = ?"
    db.execute(update, ("cancelled", trip, key))
    if status == "confirmed":
        free += size
    for name, count in queue:
        if name == key:
            continue
        if count > free:
            break
        db.execute(update, ("confirmed", trip, name))
        free -= count
    db.execute("UPDATE trips SET occupied = ? WHERE code = ?", (capacity - free, trip))
    return "cancelled"


if __name__ == "__main__":
    try:
        with closing(sqlite3.connect(sys.argv[1])) as database, database:
            response = command(database, *sys.argv[2:])
    except sqlite3.Error:
        print("storage-error", file=sys.stderr)
        sys.exit(2)
    print(response)
