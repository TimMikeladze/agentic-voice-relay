import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, open, readdir, readFile, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { parseDocument, stringify } from "yaml";
import { taskEntrySchema, taskRegistrySchema } from "./state.js";
import type { TaskEntry, TaskInput } from "./state.js";

function hasCode(error: unknown, ...codes: string[]): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code !== undefined && codes.includes(code);
}

export async function readTasks(path: string): Promise<TaskEntry[]> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (hasCode(error, "ENOENT")) return [];
    throw error;
  }

  const document = parseDocument(text, { prettyErrors: false });
  const issue = document.errors[0] ?? document.warnings[0];
  if (issue) throw new Error(`Invalid task registry YAML in ${path}: ${issue.message}`);
  let raw: unknown;
  try {
    raw = document.toJS();
  } catch (error) {
    throw new Error(`Invalid task registry YAML in ${path}`, { cause: error });
  }

  const result = taskRegistrySchema.safeParse(raw);
  if (result.success) return result.data;
  const details = result.error.issues.map(({ path, message }) => (
    path.length ? `${path.join(".")}: ${message}` : message
  )).join("; ");
  throw new Error(`Invalid task registry in ${path}: ${details}`);
}

async function releaseLock(lock: string, owner: string): Promise<void> {
  await rm(join(lock, `${owner}.yaml`), { force: true });
  await rm(join(lock, owner), { force: true });
  try {
    await rmdir(lock);
  } catch (error) {
    // Another writer can replace the empty directory after the owner file is removed.
    if (!hasCode(error, "ENOENT", "ENOTEMPTY", "EEXIST")) throw error;
  }
}

async function recoverLock(lock: string): Promise<void> {
  let files: string[];
  try {
    files = await readdir(lock);
  } catch (error) {
    if (hasCode(error, "ENOENT")) return;
    throw error;
  }

  const ownerPattern = /^owner-([1-9]\d*)-[a-f\d-]+$/;
  const owner = files.find((file) => ownerPattern.test(file));
  if (!owner) return;
  const pid = Number(owner.match(ownerPattern)?.[1]);
  try {
    process.kill(pid, 0);
  } catch (error) {
    if (hasCode(error, "ESRCH")) await releaseLock(lock, owner);
    else if (!hasCode(error, "EPERM")) throw error;
  }
}

async function withTaskLock<T>(path: string, update: (temp: string) => Promise<T>): Promise<T> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const lock = `${path}.lock`;
  const pending = await mkdtemp(`${lock}-`);
  const owner = `owner-${process.pid}-${randomUUID()}`;
  try {
    await writeFile(join(pending, owner), "", { mode: 0o600 });
    const deadline = performance.now() + 5000;
    while (true) {
      try {
        // A nonempty directory publishes its owner atomically and can only replace an empty lock.
        await rename(pending, lock);
        break;
      } catch (error) {
        if (!hasCode(error, "ENOTEMPTY", "EEXIST")) throw error;
        if (performance.now() >= deadline) throw new Error(`Timed out waiting for task registry lock ${lock}`);
        await recoverLock(lock);
        await setTimeout(20);
      }
    }
  } catch (error) {
    await rm(pending, { recursive: true, force: true });
    throw error;
  }

  try {
    return await update(join(lock, `${owner}.yaml`));
  } finally {
    await releaseLock(lock, owner);
  }
}

async function replaceTasks(path: string, temp: string, tasks: TaskEntry[]): Promise<void> {
  const file = await open(temp, "wx", 0o600);
  try {
    await file.writeFile(stringify(tasks), "utf8");
    await file.sync();
  } finally {
    await file.close();
  }
  await rename(temp, path);
}

export async function recordTask(path: string, input: TaskInput): Promise<TaskEntry> {
  const entry = taskEntrySchema.parse({
    ...input,
    id: randomUUID(),
    startedAt: new Date().toISOString(),
  });
  return withTaskLock(path, async (temp) => {
    const tasks = await readTasks(path);
    await replaceTasks(path, temp, [...tasks, entry]);
    return entry;
  });
}

export async function pruneTasks(path: string, ids: ReadonlySet<string>): Promise<void> {
  if (ids.size === 0) return;
  await withTaskLock(path, async (temp) => {
    const tasks = await readTasks(path);
    const remaining = tasks.filter(({ id }) => !ids.has(id));
    if (remaining.length < tasks.length) await replaceTasks(path, temp, remaining);
  });
}
