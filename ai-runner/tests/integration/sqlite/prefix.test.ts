import { expect, it } from "vitest";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import { temporaryHome } from "./fixtures.js";

it("returns the exact key and its descendants in serialized identity order", () => {
  // given: an escaped run ID, a nested prefix and neighboring identities
  using temp = temporaryHome();
  using store = openStorage(temp.home);
  const run = 'Łódź🚀,"\\]-%_\u0000';
  const prefix = [run, null, -2];
  store.write((tx) => {
    tx.insert("event", prefix, "exact");
    tx.insert("event", [...prefix, 2], "two");
    tx.insert("event", [...prefix, 10], "ten");
    tx.insert("event", [...prefix, "z", 1], "deep");
    tx.insert("event", [run, null, -20], "adjacent integer");
    tx.insert("event", [run, null, -2.5], "adjacent decimal");
    tx.insert("event", [run, "null", -2], "string");
    tx.insert("event", [run + "a", null, -2], "another run");
    tx.insert("other", prefix, "another collection");
  });

  // when: the prefix ends with a negative number
  const rows = store.inspect((tx) => tx.all("event", prefix));

  // then: descendants precede the exact key and numeric keys sort as JSON text
  expect(rows).toEqual(["deep", "ten", "two", "exact"]);
  expect(Object.isFrozen(rows)).toBe(true);
});

it("keeps an empty prefix collection-wide and isolates missing and exact keys", () => {
  // given: a collection containing the empty identity and adjacent string keys
  using temp = temporaryHome();
  using store = openStorage(temp.home);
  store.write((tx) => {
    tx.insert("event", [], "root");
    tx.insert("event", ["run-10"], "neighbor");
    tx.insert("event", ["run-1", "child"], "child");
    tx.insert("other", [], "other root");
  });

  // when: reading through the same collection with different scopes
  const result = store.read((tx) => ({
    implicit: tx.all("event"),
    empty: tx.all("event", []),
    descendant: tx.all("event", ["run-1"]),
    exact: tx.all("event", ["run-10"]),
    absent: tx.all("event", ["run"]),
  }));

  // then: only the unscoped reads include the empty identity
  expect(result).toEqual({
    implicit: ["child", "neighbor", "root"],
    empty: ["child", "neighbor", "root"],
    descendant: ["child"],
    exact: ["neighbor"],
    absent: [],
  });
});
