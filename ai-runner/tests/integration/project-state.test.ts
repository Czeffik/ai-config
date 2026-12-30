import { readFileSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  createTaskDirectory,
  loadTask,
  taskWriter,
} from "../../src/infrastructure/config/project-state.js";
import { replaceTaskSnapshot } from "../fixtures/project-checkpoint.js";
import { plannedTask } from "../fixtures/project-task.js";
import { createWorkspace } from "../fixtures/workspace.js";

it.for([
  ["v1 replacement queue", { version: 1, queue: [{ summary: "Archived" }] }],
  ["v2 without a launcher pin", { launcher: undefined }],
  ["v2 with a replacement queue", { queue: [] }],
  ["v2 with an invalid launcher pin", { launcher: {} }],
  ["v2 with a prose evidence request", { evidenceRequests: ["What passed?"] }],
  ["unknown version", { version: 3 }],
] as const)(
  "rejects %s without changing the saved snapshot or opening a writer",
  ([, fields], { onTestFinished }) => {
    // given: an archived payload with a valid digest in a private SQLite store
    const store = createWorkspace("project-state-", (root) => {
      const id = createTaskDirectory(root);
      const directory = join(root, id);
      return { id, directory };
    });
    onTestFinished(store.dispose);
    const task = plannedTask({ id: store.id });
    {
      using writer = taskWriter(store.directory, true);
      writer.save(task);
    }
    expect(loadTask(store.directory)).toEqual(task);
    replaceTaskSnapshot(store.directory, { ...task, ...fields });
    unlinkSync(join(store.directory, "writer.sqlite"));
    const database = join(store.directory, "task.sqlite");
    const bytes = readFileSync(database);

    // when: a reader or writer opens the archived checkpoint
    // then: both report the format error before mutating the store
    const unsupported = "Unsupported task snapshot format";
    expect(() => loadTask(store.directory)).toThrow(unsupported);
    expect(() => {
      using writer = taskWriter(store.directory, false);
      void writer;
    }).toThrow(unsupported);
    expect(readFileSync(database)).toEqual(bytes);
    expect(readdirSync(store.directory)).toEqual(["task.sqlite"]);
  },
);
