#!/usr/bin/env node
// Stand-in for the orca CLI used by test.mjs.
const a = process.argv.slice(2);
const out = (o) => console.log(JSON.stringify(o));
if (a[0] === "agent" && a[1] === "list") {
  out({ ok: true, error: null, result: { agents: [
    { repo: "benchable", workspace: "main", state: "working", title: "Fix flaky benchmark runner" },
    { repo: "peachy", workspace: "main", state: "waiting", title: "Set up MCP integrations" },
    { repo: "rekcod", workspace: "main", state: "done", title: "Start landing page" },
  ] } });
} else {
  out({ ok: true, echo: a }); // echo argv so tests can check how arguments were passed
}
