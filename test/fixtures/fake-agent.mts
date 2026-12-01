#!/usr/bin/env node
import { basename } from "node:path";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
if (args[0] === "-p") {
  console.log(JSON.stringify({ result: `answer to: ${args[1]} (cwd ${basename(process.cwd())})` }));
} else if (args[0] === "exec") {
  console.error("progress...");
  console.log(`final: ${args.at(-1)}`);
} else {
  console.log(`Task: ${args[0]}`);
  console.log("Do you want to proceed? (y/n)");
  for await (const line of createInterface({ input: process.stdin })) {
    console.log(`got: ${line}`);
    for (let step = 1; step <= 8; step++) console.log(`step ${step}`);
    console.log("working on it");
  }
}
