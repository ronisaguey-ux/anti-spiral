// Focused checks for the v2 detector (dist/plugin-v2.mjs).
//
// The full harness in src/test/anti-spiral.test.ts drives the v1 plugin; these
// cases pin the repeated-line rule that reverted a real answer on 2026-12-10
// (msg_25eaf3f500014nwdsNTg08ab9p) after seeing the word "python" four times.

import { detect } from "../dist/plugin-v2.mjs"

let pass = 0
let fail = 0

function check(name, got, want) {
  const g = JSON.stringify(got)
  const w = JSON.stringify(want)
  if (g === w) {
    pass++
    console.log(`  ok   ${name}`)
  } else {
    fail++
    console.log(`  FAIL ${name} got=${g} want=${w}`)
  }
}

// A fence tag, a requirements listing, a column of `python` in a log: one word
// four times is content. shortLineFlood still covers the real 20+ line floods.
check("a single word repeated 4x is not a spiral", detect("python\npython\npython\npython"), null)
check("a single word repeated 30x is never a repeated line", detect("python\n".repeat(30))?.kind === "repeated line", false)

// The rule still has to catch the loop it exists for.
const loop = detect("the retries all fail the same way so stop retrying it\n".repeat(4))
check("a repeated sentence is still a spiral", loop?.kind, "repeated line")

// Ordinary varied prose stays untouched.
const prose = [
  "Opened the config and changed the retry count to three.",
  "The suite passed after I rebuilt the binary for the third time.",
  "Read the log, found the handler throwing on a missing map, and fixed the shape.",
  "Two agents reported the same gap, so the fix landed in the shared module.",
  "Timers restarted; the next tick is due in ten minutes.",
  "Disk sits at seventy percent after the archive run.",
].join("\n")
check("varied prose is untouched", detect(prose), null)

console.log(`\n── ${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
