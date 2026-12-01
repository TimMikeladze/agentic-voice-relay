import type { Adapter } from "../../adapters/_types.js";

export default {
  name: "legacy",
  bin: "unused",
  actions: {
    ping: { description: "Check legacy discovery", run: () => "pong" },
  },
} satisfies Adapter;
