// Regression test for the 2026-12-04 escalations: short-line floods ("Emit." /
// "Now.") and token repetition past the old 500-char tail window.
import plugin from "./index.js";

function drive(text, chunk = 80) {
  let sub = null;
  const hits = [];
  const ctx = {
    event: { subscribe: (cb) => { sub = cb; } },
    session: { interrupt: async () => hits.push("interrupt"), synthetic: async () => hits.push("synthetic") },
  };
  return plugin.setup(ctx).then(() => {
    for (let i = 0; i < text.length; i += chunk) {
      sub({
        type: "message.part.updated",
        properties: { sessionID: "s1", part: { id: "p1", type: "text", text: text.slice(0, i + chunk) } },
      });
    }
    return new Promise((r) => setTimeout(() => r(hits), 250));
  });
}

// 1. the exact shape that escaped: many tiny lines, a few long ones, no 40+ char repeat
const tiny = Array.from({ length: 160 }, (_, i) =>
  ["Emit.", "Now.", "Go.", "Emit.", "Do it.", "Emit the call."][i % 6]
).join("\n");

// 2. one word hammered across a long paragraph, spread past 500 chars
const hammered = Array.from({ length: 60 }, (_, i) => `Emit thing ${i} and then emit again, emit.`).join(" ");

// 3. ordinary long prose must stay silent
const prose = `The DPO trainer needed a trl 1.19 fix: it refuses a PeftModel as the reference model, so the
adapter-off path is the supported one. After that the smoke test ran end to end and the loss printed,
which was the only thing I wanted from it. Nothing else changed, and the box is idle waiting on scores.
The corpus work is separate: 12k rows, snapchat at four times weight, median reply 51 characters.`;

const a = await drive(tiny);
const b = await drive(hammered);
const c = await drive(prose);
console.log(JSON.stringify({ tiny: a, hammered: b, prose: c }));
const ok = a.includes("interrupt") && b.includes("interrupt") && c.length === 0;
console.log(ok ? "PASS" : "FAIL");
process.exit(ok ? 0 : 1);
