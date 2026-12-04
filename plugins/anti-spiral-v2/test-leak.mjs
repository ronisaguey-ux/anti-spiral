// The other 2026-12-04 failure: the model wrote a tool call as message text
// (`shell({...})`) instead of emitting a real call. That must trip at ~40 chars,
// long before any repeat count, and prose with a mention of a function must not.
import plugin from "./index.js";

function drive(text, chunk = 60) {
  let sub = null;
  const hits = [];
  const ctx = {
    event: { subscribe: (cb) => { sub = cb; } },
    session: {
      interrupt: async () => hits.push("interrupt"),
      synthetic: async () => hits.push("synthetic"),
      context: async () => [],
    },
  };
  return plugin.setup(ctx).then(() => {
    for (let i = 0; i < text.length; i += chunk) {
      sub({
        type: "message.part.updated",
        properties: { sessionID: "s2", part: { id: "q1", type: "text", text: text.slice(0, i + chunk) } },
      });
    }
    return new Promise((r) => setTimeout(() => r(hits), 250));
  });
}

const raw = 'Fine, I will just do it.\nshell({"command":"ls -la ~/Downloads","timeout":60000})';
const markup = "Working on it.\n<tool_call>read the file</tool_call>";
const prose = "The shell command is what actually runs, and once it returns I read the tail of the output before deciding what changed.";

const a = await drive(raw);
const b = await drive(markup);
const c = await drive(prose);
console.log(JSON.stringify({ raw: a, markup: b, prose: c }));
const ok = a.includes("interrupt") && b.includes("interrupt") && c.length === 0;
console.log(ok ? "PASS" : "FAIL");
process.exit(ok ? 0 : 1);
