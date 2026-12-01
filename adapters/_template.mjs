// Copy to adapters/<app>.mjs (no leading underscore) to add another agent app.
// Every action becomes an MCP tool named <name>_<action>.
//
// Fields per action:
//   description   what it does (Claude reads this to pick the tool)
//   params        JSON-schema properties for the tool's arguments
//   required      required argument names
//   args(a)       returns the argv array for `bin` (no shell: each item is one argument)
//   cwd(a)        optional working directory
//   format(out,a) optional: turn stdout into short, speakable lines
//   readOnly      true for checks that change nothing
//   needsApproval true for push/merge/deploy/delete: the tool refuses unless confirmed:true
//   timeoutMs     default 60000

export default {
  name: "myapp",
  label: "My App",
  bin: "myapp",          // resolved from PATH, Homebrew, ~/.local/bin, or the login shell
  binEnv: "MYAPP_BIN",   // optional override
  actions: {
    status: {
      readOnly: true,
      description: "One line per running agent.",
      args: () => ["status", "--json"],
      format: (out) => JSON.parse(out).map((a) => `${a.project} — ${a.state}`).join("\n"),
    },
    start_task: {
      description: "Start a task in a project.",
      params: { project: { type: "string" }, prompt: { type: "string" } },
      required: ["project", "prompt"],
      args: ({ project, prompt }) => ["run", "--project", project, "--prompt", prompt],
    },
    merge: {
      needsApproval: true,
      description: "Merge the task's branch.",
      params: { task: { type: "string" } },
      required: ["task"],
      args: ({ task }) => ["merge", task],
    },
  },
};
