"""SQLite persistence for one command at a time."""

from contextlib import closing
import sqlite3

from bookings import Trip, decide


def execute(database, action, code, count):
    with closing(sqlite3.connect(database)) as db, db:
        db.execute("""CREATE TABLE IF NOT EXISTS trips (
            code TEXT PRIMARY KEY, capacity INTEGER NOT NULL, occupied INTEGER NOT NULL
        )""")
        row = db.execute("SELECT capacity, occupied FROM trips WHERE code = ?", (code,)).fetchone()
        decision = decide(action, Trip(*row) if row else None, count)
        if decision.updated:
            if row:
                db.execute("UPDATE trips SET occupied = ? WHERE code = ?",
                           (decision.updated.occupied, code))
            else:
                db.execute("INSERT INTO trips VALUES (?, ?, 0)", (code, decision.updated.capacity))
        return decision.message
