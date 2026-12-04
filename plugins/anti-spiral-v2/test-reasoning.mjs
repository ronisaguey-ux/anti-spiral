// The exact shape of the 2026-12-04 reasoning spiral: one short token dropped
// between paragraphs of ordinary, varied prose (so the flood ratio and the line
// floor both missed it). Ten occurrences anywhere in the last 2000 chars must trip.
import plugin from "./index.js";

function drive(text, chunk = 120) {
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
        properties: { sessionID: "s1", part: { id: "p1", type: "reasoning", text: text.slice(0, i + chunk) } },
      });
    }
    return new Promise((r) => setTimeout(() => r(hits), 250));
  });
}

const prose = "The DPO trainer refuses a PeftModel as the reference model so the adapter-off path is the supported one, and after that the smoke test ran end to end and printed a loss. Nothing else changed and the box sits idle waiting on scores. ";

// prose, with "Emit." dropped in between paragraphs - the real shape
const between = [
  prose + "Emit.",
  prose + "Now.",
  prose + "Emit the call.",
  prose + "Emit.",
  prose + "Go.",
  prose + "Emit.",
  prose + "Ok.",
  prose + "Emit.",
  prose + "Now.",
  prose + "Emit.",
  prose + "Right.",
  prose + "Emit.",
].join("\n");

// prose, one word hammered inside it rather than on its own lines
const inline = prose + prose + " emit " + prose + prose + " emit " + prose + " emit " + prose + " emit " + prose + " emit " + prose + " emit " + prose + " emit " + prose + " emit " + prose + " emit " + prose + " emit ";

const clean = prose + prose + prose;

const a = await drive(between);
const b = await drive(inline);
const c = await drive(clean);
console.log(JSON.stringify({ between: a, inline: b, clean: c }));
const ok = a.includes("interrupt") && b.includes("interrupt") && c.length === 0;
console.log(ok ? "PASS" : "FAIL");
process.exit(ok ? 0 : 1);
