import * as z from "zod";
import { stringify } from "yaml";

export const adapterInventorySchema = z.array(z.strictObject({
  adapter: z.string(),
  label: z.string().optional(),
  bin: z.string(),
  actions: z.array(z.string()),
}));

export type AdapterInventory = z.infer<typeof adapterInventorySchema>;

export function serializeAdapterInventory(inventory: AdapterInventory): string {
  return stringify(adapterInventorySchema.parse(inventory));
}

export interface TmuxSession {
  name: string;
  alive: boolean;
  path: string | undefined;
  created?: string;
  pane?: string;
}

export type TmuxSessionStatus = "exited" | "waiting on you" | "running";

const taskLocationSchema = z.discriminatedUnion("transport", [
  z.strictObject({
    transport: z.literal("orca"),
    terminal: z.string(),
    environment: z.string().optional(),
    worktreeId: z.string().optional(),
  }),
  z.strictObject({
    transport: z.literal("orca-chat"),
    sessionId: z.string(),
    environment: z.string().optional(),
    worktreeId: z.string().optional(),
  }),
  z.strictObject({
    transport: z.literal("tmux"),
    session: z.string(),
    created: z.string().optional(),
    socket: z.string().min(1).optional(),
  }),
]);

export const taskEntrySchema = z.strictObject({
  id: z.string().min(1),
  name: z.string(),
  app: z.string().min(1),
  project: z.string(),
  worktreePath: z.string(),
  agent: z.string(),
  prompt: z.string(),
  startedAt: z.iso.datetime({ offset: true }),
  session: taskLocationSchema,
});

export const taskRegistrySchema = z.array(taskEntrySchema).refine(
  (tasks) => new Set(tasks.map(({ id }) => id)).size === tasks.length,
  "Task IDs must be unique",
);

export type TaskLocation = z.infer<typeof taskLocationSchema>;
export type TaskEntry = z.infer<typeof taskEntrySchema>;
export type TaskInput = Omit<TaskEntry, "id" | "startedAt">;
