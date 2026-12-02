import { afterEach, beforeEach, expect, test } from "bun:test";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { parse } from "yaml";
import type { TaskInput } from "../state.js";
import { pruneTasks, readTasks, recordTask } from "../task-registry.js";

const exec = promisify(execFile);
const registryModule = new URL("../dist/task-registry.js", import.meta.url).href;
const input: TaskInput = {
  name: "Fix CI",
  app: "orca",
  project: "agentic-voice-relay",
  worktreePath: "/tmp/bridge-fix",
  agent: "codex",
  prompt: "Check the test logs.\nKeep the existing fixtures.",
  session: {
    transport: "orca",
    terminal: "terminal-1",
    environment: "primary",
    worktreeId: "worktree-1",
  },
};

let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "ab-tasks-"));
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

test("reading a missing registry leaves the filesystem untouched", async () => {
  const path = join(directory, "state", "tasks.yaml");

  expect(await readTasks(path)).toEqual([]);
  await pruneTasks(path, new Set());
  expect(await readdir(directory)).toEqual([]);
});

test("records successful sends as individual rows in private YAML", async () => {
  const path = join(directory, "state", "tasks.yaml");
  const first = await recordTask(path, input);
  const second = await recordTask(path, input);

  expect(first).toEqual({ ...input, id: expect.any(String), startedAt: expect.any(String) });
  expect(new Date(first.startedAt).toISOString()).toBe(first.startedAt);
  expect(first.id).not.toBe(second.id);
  expect(parse(await readFile(path, "utf8"))).toEqual([first, second]);
  expect(await readTasks(path)).toEqual([first, second]);
  expect((await stat(path)).mode & 0o777).toBe(0o600);
  expect((await stat(dirname(path))).mode & 0o777).toBe(0o700);
});

test.each(["- [unclosed", "- id: invalid\n  app: wrong\n"])(
  "rejects invalid state without overwriting it (%s)",
  async (invalid) => {
    const path = join(directory, "tasks.yaml");
    await writeFile(path, invalid, { mode: 0o600 });

    await expect(readTasks(path)).rejects.toThrow(path);
    await expect(recordTask(path, input)).rejects.toThrow(path);
    await expect(pruneTasks(path, new Set(["invalid"]))).rejects.toThrow(path);
    expect(await readFile(path, "utf8")).toBe(invalid);
    expect(await readdir(directory)).toEqual(["tasks.yaml"]);
  },
);

test("keeps concurrent records from other processes when pruning a snapshot", async () => {
  const path = join(directory, "tasks.yaml");
  const first = await recordTask(path, input);
  const gone = await recordTask(path, { ...input, name: "Gone" });
  const runWorker = (source: string, args: string[]) => exec("node", [
    "--input-type=module", "--eval",
    `import { recordTask, pruneTasks } from ${JSON.stringify(registryModule)}; ${source}`,
    path, ...args,
  ]);
  const workers = ["A", "B", "C"].map((name) => runWorker(
    "await Promise.all(process.argv.slice(2).map((input) => recordTask(process.argv[1], JSON.parse(input))));",
    ["1", "2", "3"].map((number) => JSON.stringify({ ...input, name: name + number })),
  ));
  await Promise.all([
    ...workers,
    runWorker("await pruneTasks(process.argv[1], new Set(process.argv.slice(2)));", [gone.id]),
    recordTask(path, { ...input, name: "Local" }),
  ]);

  const tasks = await readTasks(path);
  expect(tasks).toContainEqual(first);
  expect(tasks.map(({ name }) => name).sort()).toEqual([
    "A1", "A2", "A3", "B1", "B2", "B3", "C1", "C2", "C3", "Fix CI", "Local",
  ]);
  expect(await readdir(directory)).toEqual(["tasks.yaml"]);
});

test("recovers the registry after a writer exits before publishing its update", async () => {
  const path = join(directory, "tasks.yaml");
  const first = await recordTask(path, input);

  await expect(exec("node", [
    "--input-type=module", "--eval", `
      import fs from "node:fs/promises";
      import { syncBuiltinESMExports } from "node:module";
      const rename = fs.rename;
      fs.rename = async (from, to) => {
        if (to === process.argv[1]) process.kill(process.pid, "SIGKILL");
        await rename(from, to);
      };
      syncBuiltinESMExports();
      const { recordTask } = await import(${JSON.stringify(registryModule)});
      await recordTask(process.argv[1], JSON.parse(process.argv[2]));
    `, path, JSON.stringify({ ...input, name: "Interrupted" }),
  ])).rejects.toMatchObject({ signal: "SIGKILL" });
  expect(await readTasks(path)).toEqual([first]);

  const second = await recordTask(path, input);
  expect(await readTasks(path)).toEqual([first, second]);
  expect(await readdir(directory)).toEqual(["tasks.yaml"]);
});
