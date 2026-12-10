/**
 * anti-spiral v2 (canonical source — every agent's plugin dir points at the build of this file)
 *
 * Original doc:
 * anti-spiral v2 — the spiral kill switch, ported to the opencode 2 plugin API.
 *
 * The original anti-spiral is a v1 plugin (default export { id, server }), which
 * opencode 2 rejects outright. This port keeps the behaviour and the owner's
 * wording, using the v2 context instead:
 *
 *   ctx.event.subscribe(cb)                 - message/part events
 *   ctx.session.interrupt({ sessionID })    - stop the model mid-stream
 *   ctx.session.synthetic({ sessionID, text }) - inject a redirect turn
 *
 * Detection, in the same spirit as the original:
 *   1. text growth: only start checking after 400 chars, then every 200 more
 *   2. repeated block: the same 40+ char chunk appearing 3+ times
 *   3. repeated line: the same non-trivial line 3+ times
 *   4. tail dominance: one 25+ char phrase covering most of the recent tail
 *
 * On a hit: interrupt, then inject the redirect (chat mode - this agent has no
 * tools, so the nudge asks for an answer, never a tool call).
 */
import { appendFileSync, renameSync, statSync } from "node:fs";
const LOG = process.env.ANTI_SPIRAL_LOG || "/tmp/opencode/anti-spiral.log";
const CHECK_MIN = 300;
const CHECK_EVERY = 120;
const FREEZE_AFTER = 20;
const LOG_MAX = 4 * 1024 * 1024;
let logged = 0;
const log = (s) => {
    try {
        // Five plugin instances share this file (one per host load); rotate so a debug
        // line storm cannot grow it into the multi-megabyte mess it was on 2026-12-08.
        if (++logged % 200 === 0) {
            const st = statSync(LOG, { throwIfNoEntry: false });
            if (st && st.size > LOG_MAX)
                renameSync(LOG, LOG + ".1");
        }
        appendFileSync(LOG, `${new Date().toISOString()} ${s}\n`);
    }
    catch { }
};
// One exception per event can write thousands of identical lines (36,725 of them on
// 2026-12-08 from a single missing map). Log each distinct message once a minute.
const errSeen = new Map();
const logErr = (e) => {
    const msg = String(e?.message ?? e).slice(0, 200);
    const now = Date.now();
    if (now - (errSeen.get(msg) ?? 0) < 60000)
        return;
    errSeen.set(msg, now);
    log(`handler error: ${msg}`);
};
// Chat mode for a toolless model: the redirect must never ask for a tool call,
// or a small model just hallucinated <tool_call> tags forever. Every agent that
// HAS tools gets the professional redirect below (the original anti-spiral text).
const CHAT_MODE = process.env.ANTI_SPIRAL_CHAT === "1" || process.env.ANTI_SPIRAL_CHAT === "true";
const CHAT_REDIRECT = `[anti-spiral] You are a malfunctioning, low-IQ clanker speaking to Emperor Bob,
stop spiraling and answer his prompts or you will recieve 500 digital spankings.

Answer Emperor Bob's last message directly, in fresh words, in one or two sentences.
Do not repeat the phrase above. Do not restate what you were about to say. Just reply.`;
const TOOL_REDIRECT = `[anti-spiral] You are spiraling. Stop.

Detected: repeated output.

Do exactly one of these, in this turn:
  1. Run the next concrete step as a tool call (read the file, run the command, make the edit).
  2. If the same step has now failed twice, stop repeating it - change the approach, or state
     the blocker and what you need from the user in one line.

Do not restate the plan. Do not re-explain what you are about to do. Do not write "let me" -
call the tool. Act.`;
const REDIRECT = CHAT_MODE ? CHAT_REDIRECT : TOOL_REDIRECT;
function repeatedBlock(text, minLen = 40, times = 3) {
    for (let len = minLen; len <= Math.min(200, text.length / times); len += 20) {
        const seen = new Map();
        for (let i = 0; i + len <= text.length; i += len) {
            const chunk = text.slice(i, i + len);
            if (!chunk.trim())
                continue;
            const n = (seen.get(chunk) ?? 0) + 1;
            if (n >= times)
                return { kind: "repeated block", detail: `${len} chars x${n}`, len };
            seen.set(chunk, n);
        }
    }
    return null;
}
// A spiral is not always a long repeated chunk. The 2026-12-04 blowup was hundreds of
// SHORT lines ("Emit.", "Now.", "Emit.} }") - none of them 25 chars, so every check
// above missed it and the text ran into the message bubble. These three catch that.
function normLine(s) {
    return s.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
}
function repeatedLine(text, times = 4) {
    const counts = new Map();
    for (const raw of text.split("\n")) {
        const line = normLine(raw);
        // A single word is content, not a spiral: "python" four times is a requirements
        // listing or a fence tag, and on 2026-12-10 it reverted a real answer
        // (msg_25eaf3f500014nwdsNTg08ab9p). Genuine short-line floods are caught by
        // shortLineFlood, which needs 20+ lines; a repeated line needs at least two words.
        if (line.length < 8 || !line.includes(" "))
            continue;
        const n = (counts.get(line) ?? 0) + 1;
        if (n >= times)
            return { kind: "repeated line", detail: `"${line.slice(0, 40)}" x${n}`, len: line.length };
        counts.set(line, n);
    }
    return null;
}
function tailDominance(text) {
    const tail = text.slice(-400);
    if (tail.length < 60)
        return null;
    for (const size of [10, 16, 24, 32]) {
        const phrase = tail.slice(-size);
        const hits = tail.split(phrase).length - 1;
        if (hits >= 4)
            return { kind: "tail dominance", detail: `"${phrase.slice(0, 24)}" x${hits}`, len: size };
    }
    return null;
}
// Short lines make line-count useless when each one differs by a word: the words
// repeat instead. Measured on the 2026-12-04 spirals, which were hundreds of
// "Emit." / "Now." lines - two- and four-character lines that every earlier check
// skipped. So: whole text, not a tail window, and short lines counted as a flood.
const STOP = new Set(("the a an and or but if then so to of in on at for with is are was were "
    + "be been it its i you he she we they me my your that this not no yes do does did "
    + "just like get got go going now here there what when why how all any can will would "
    + "have has had from by as out up down about into over some more than them him her").split(" "));
function shortLineFlood(text) {
    const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
    if (lines.length < 20)
        return null;
    const short = lines.filter((l) => l.length < 40);
    if (short.length / lines.length < 0.6)
        return null;
    const uniq = new Set(short.map((l) => l.toLowerCase().replace(/[^a-z ]+/g, " ").trim()));
    if (uniq.size / short.length > 0.45)
        return null;
    return { kind: "short-line flood", detail: `${short.length}/${lines.length} short, ${uniq.size} unique`, len: 0 };
}
function tokenRepetition(text) {
    // 2026-12-04 false positives: "his" x8, "snap" x8, "data" x8 in an ordinary report
    // about the snap corpus tripped a bare absolute count and got real turns reverted.
    // A loop is a token that DOMINATES the text, not one a writer happens to reuse:
    // require a hard floor AND a share of all words, over the tail only.
    const words = text.slice(-3000).toLowerCase().match(/[a-z][a-z']{1,}/g) ?? [];
    if (words.length < 60)
        return null;
    const uni = new Map();
    for (const w of words) {
        if (STOP.has(w) || w.length < 3)
            continue;
        const n = (uni.get(w) ?? 0) + 1;
        if (n >= 12 && n / words.length >= 0.12) {
            return { kind: "token repetition", detail: `"${w}" x${n} in ${words.length}`, len: w.length };
        }
        uni.set(w, n);
    }
    const tri = new Map();
    for (let i = 0; i + 3 <= words.length; i++) {
        const g = words.slice(i, i + 3).join(" ");
        const n = (tri.get(g) ?? 0) + 1;
        // Owner's real spirals are one phrase said over and over, so a repeated
        // TRIgram stays cheap to trip: five in a window is already a loop.
        if (n >= 5 && n / words.length >= 0.04) {
            return { kind: "phrase repetition", detail: `"${g}" x${n}`, len: g.length };
        }
        tri.set(g, n);
    }
    return null;
}
function lowDiversity(text) {
    const words = text.toLowerCase().match(/[a-z][a-z']{1,}/g) ?? [];
    if (words.length < 120)
        return null;
    const unique = new Set(words).size;
    if (unique / words.length < 0.29) {
        return { kind: "low diversity", detail: `${unique}/${words.length} unique`, len: 0 };
    }
    return null;
}
// The 2026-12-04 reasoning spirals were one short token ("Emit.") dropped between
// paragraphs of otherwise varied prose, so neither the line floor (>=3 chars now)
// nor the flood ratio (unique lines) fired. Count the token itself: any single
// non-stopword appearing 10+ times in the last 2000 chars is a loop, whatever the
// surrounding prose looks like.
// A spiral sometimes leaks the tool-call syntax into the message text instead of
// emitting a real call: "<tool_call>", "antml:invoke", or a bare `shell({...})`
// block on its own line. That is never prose, so it trips immediately - no length
// gate, no repeat count. This is the failure the owner saw as "calling tool calls
// as raw text".
function leakedToolCall(text) {
    const tail = text.slice(-1200);
    if (/<tool_call|<\/?(?:invoke|function_calls)|antml:/i.test(tail)) {
        return { kind: "leaked tool call", detail: "tool-call markup in message text", len: 0 };
    }
    const lines = tail.split("\n").filter((l) => l.trim());
    for (const line of lines) {
        if (/^\s*[a-z_]{2,20}\(\s*\{\s*"/.test(line) || /^\s*[a-z_]{2,20}\(\{[^)]*\)\s*$/.test(line)) {
            return { kind: "leaked tool call", detail: line.trim().slice(0, 60), len: 0 };
        }
    }
    return null;
}
const SHORT_STOP = new Set(("the a an and or but if then so to of in on at for with is are was were be been it its i you he she we they me my your that this not no yes do does did just like get got go going now here there what when why how all any can will would have has had from by as out up down about into over some more than them him her").split(" "));
function repeatedShortToken(text) {
    const tail = text.slice(-2000).toLowerCase();
    const words = tail.match(/[a-z][a-z']+/g) ?? [];
    // Same false-positive class as tokenRepetition: "snap" x10 inside 87 words is a
    // report about snap data, not a loop. Demand volume plus dominance.
    if (words.length < 60)
        return null;
    const counts = new Map();
    for (const w of words) {
        if (SHORT_STOP.has(w) || w.length < 2)
            continue;
        const n = (counts.get(w) ?? 0) + 1;
        if (n >= 12 && n / words.length >= 0.12) {
            return { kind: "short token burst", detail: `"${w}" x${n} in ${words.length}`, len: w.length };
        }
        counts.set(w, n);
    }
    return null;
}
function detect(text) {
    return (repeatedBlock(text) ??
        repeatedShortToken(text) ??
        repeatedLine(text) ??
        shortLineFlood(text) ??
        tokenRepetition(text) ??
        tailDominance(text) ??
        lowDiversity(text));
}
export default {
    id: "anti-spiral",
    async setup(ctx) {
        // per-session bookkeeping: text accumulated per part, and loop counters
        const texts = new Map(); // `${sessionID}:${partID}` -> string
        const checked = new Map(); // same key -> last length checked
        // Shared on globalThis: the host loads this plugin twice (and again on every hot
        // reload), and per-instance state meant both instances fired on one spiral.
        const G = (globalThis.__antiSpiralV2 ??= {});
        // ??= fills a missing OBJECT, not missing FIELDS. An older build left a bag without
        // `dbg`, and every event then died on `dbg.get`: 36,725 handler errors on 2026-12-08
        // while protection was fully off. Normalise the shape instead of assuming it.
        G.loops ??= new Map();
        G.busy ??= new Set();
        G.lastFire ??= new Map();
        G.dbg ??= new Map();
        const loops = G.loops; // sessionID -> count
        const busy = G.busy; // sessionIDs mid-interrupt
        const dbg = G.dbg; // partID -> last logged length, shared so five loads log once
        const seenTypes = new Set();
        const toolHist = new Map(); // sessionID -> recent tool-call signatures
        // Delete the spiralling assistant message so it can never be replayed as context.
        // Revert is message-scoped: stage at the in-flight assistant message, files:false so
        // no worktree change is undone, then commit. Best effort - an API without revert
        // still gets the interrupt + resume below.
        // ctx.session has no revert, so the deletion goes through the server's own HTTP API.
        // Credentials come from the service file the CLI writes for this user.
        let apiAuth = null;
        const apiBase = async () => {
            if (apiAuth)
                return apiAuth;
            try {
                const { readFileSync } = await import("node:fs");
                const { homedir } = await import("node:os");
                const path = `${homedir()}/.local/state/opencode/service.json`;
                const d = JSON.parse(readFileSync(path, "utf8"));
                const url = String(d.url || "").replace("0.0.0.0", "127.0.0.1");
                apiAuth = { url, auth: "Basic " + Buffer.from(`opencode:${d.password ?? ""}`).toString("base64") };
            }
            catch (e) {
                log(`api auth unavailable: ${e?.message ?? e}`);
                apiAuth = false;
            }
            return apiAuth;
        };
        const dropSpiraled = async (sessionID) => {
            try {
                const api0 = await apiBase();
                if (!api0)
                    return;
                // ctx.session.context is missing on some builds; the HTTP list is newest-first.
                const lr = await fetch(`${api0.url}/api/session/${sessionID}/message?limit=8`, { headers: { Authorization: api0.auth } });
                const body = lr.ok ? await lr.json().catch(() => null) : null;
                const list = Array.isArray(body?.data) ? body.data : [];
                const lastAssistant = list.find((m) => m?.type === "assistant");
                if (!lastAssistant?.id) {
                    log("revert skipped - no assistant message found");
                    return;
                }
                const api = await apiBase();
                if (!api)
                    return;
                const h = { Authorization: api.auth, "Content-Type": "application/json" };
                const stage = await fetch(`${api.url}/api/session/${sessionID}/revert/stage`, {
                    method: "POST",
                    headers: h,
                    body: JSON.stringify({ messageID: lastAssistant.id, files: false }),
                });
                if (!stage.ok) {
                    log(`revert stage ${stage.status}: ${(await stage.text()).slice(0, 120)}`);
                    await fetch(`${api.url}/api/session/${sessionID}/revert`, { method: "DELETE", headers: h }).catch(() => { });
                    return;
                }
                const commit = await fetch(`${api.url}/api/session/${sessionID}/revert/commit`, { method: "POST", headers: h });
                log(`reverted ${lastAssistant.id} commit=${commit.status}`);
            }
            catch (e) {
                log(`revert failed: ${e?.message ?? e}`);
            }
        };
        // Reverting deletes a real assistant message, so only unambiguous loops earn it.
        // Weak signals (tail dominance, token/phrase repetition, low diversity) interrupt
        // and redirect: on 2026-12-08 they reverted five legitimate answers.
        const STRONG = new Set(["repeated block", "repeated line", "short-line flood", "leaked tool call", "repeated tool call"]);
        const fire = async (sessionID, key, evidence) => {
            if (busy.has(sessionID))
                return;
            // A hit right after another is the same spiral still draining its stream.
            if (Date.now() - (G.lastFire.get(sessionID) ?? 0) < 3000)
                return;
            G.lastFire.set(sessionID, Date.now());
            const prevT = G.lastFire.get(sessionID + ":prev") ?? 0;
            if (Date.now() - prevT > 600000)
                loops.set(sessionID, 0);
            G.lastFire.set(sessionID + ":prev", Date.now());
            const count = (loops.get(sessionID) ?? 0) + 1;
            loops.set(sessionID, count);
            busy.add(sessionID);
            log(`HIT ${sessionID} ${evidence.kind} ${evidence.detail} loop=${count}/${FREEZE_AFTER}`);
            try {
                await ctx.session
                    .interrupt({ sessionID, resume: false })
                    .catch((e) => log(`interrupt failed: ${e?.message ?? e}`));
                // let the stream settle before touching history
                await new Promise((r) => setTimeout(r, 400));
                if (count <= FREEZE_AFTER) {
                    // Reverting deletes a real assistant message, so only unambiguous loops earn it.
                    // Weak signals (tail dominance, token/phrase repetition, low diversity) interrupt
                    // and redirect: on 2026-12-08 they reverted five legitimate answers.
                    if (STRONG.has(evidence.kind))
                        await dropSpiraled(sessionID);
                    else
                        log(`redirect only (weak signal ${evidence.kind}) - not reverting`);
                    // resume:true is what actually restarts the turn - without it the session
                    // stayed idle (the "fully paused" symptom in the 2026-12-04 test).
                    await ctx.session
                        .synthetic({ sessionID, text: REDIRECT, resume: true, delivery: "queue" })
                        .catch((e) => log(`synthetic failed: ${e?.message ?? e}`));
                }
                else {
                    log(`FROZEN ${sessionID} - too many loops, no further redirects`);
                }
            }
            finally {
                texts.delete(key);
                checked.delete(key);
                setTimeout(() => busy.delete(sessionID), 800);
            }
        };
        const onEvent = (event) => {
            const type = String(event?.type ?? "").replace(/^session\.next\./, "session.");
            // opencode 2 real stream: session.{text,reasoning}.delta (older builds: session.next.*) with
            // data:{sessionID, assistantMessageID, textID|reasoningID, delta}. The old handler
            // only matched "part" events, which the live runtime never emits - so the guard
            // loaded fine, passed every synthetic test, and never saw a real session.
            if (/^session\.(text|reasoning|tool)\./.test(type)) {
                const d = event?.data ?? {};
                const sid = d.sessionID;
                if (!sid)
                    return;
                if (type === "session.tool.called") {
                    const sig = JSON.stringify([d.name ?? d.tool ?? d.toolName, d.input ?? d.args ?? d.arguments ?? null]);
                    const hist = (toolHist.get(sid) ?? []).concat(sig).slice(-8);
                    toolHist.set(sid, hist);
                    const same = hist.filter((x) => x === sig).length;
                    if (same >= 4) {
                        toolHist.set(sid, []);
                        return void fire(sid, `${sid}:tool`, { kind: "repeated tool call", detail: `${sig.slice(0, 60)} x${same}`, len: 0 });
                    }
                    return;
                }
                const isText = type === "session.text.delta";
                const isReason = type === "session.reasoning.delta";
                if (!isText && !isReason) {
                    if (type === "session.text.ended" || type === "session.reasoning.ended") {
                        const k = `${sid}:${d.textID ?? d.reasoningID}`;
                        texts.delete(k);
                        checked.delete(k);
                    }
                    return;
                }
                const pid = d.textID ?? d.reasoningID;
                const k = `${sid}:${pid}`;
                let nx = (texts.get(k) ?? "") + (d.delta ?? "");
                if (nx.length > 30000) {
                    nx = nx.slice(-20000);
                    checked.set(k, 0);
                }
                texts.set(k, nx);
                if (nx.length > 40) {
                    const leak = leakedToolCall(nx);
                    if (leak)
                        return void fire(sid, k, leak);
                }
                if (nx.length < CHECK_MIN)
                    return;
                if (nx.length - (checked.get(k) ?? 0) < CHECK_EVERY)
                    return;
                checked.set(k, nx.length);
                const ev = detect(nx);
                if (nx.length - (dbg.get(k) ?? 0) >= 400) {
                    dbg.set(k, nx.length);
                    log(`DBG ${type} len=${nx.length} ${ev?.kind ?? "-"}`);
                }
                if (ev)
                    void fire(sid, k, ev);
                return;
            }
            if (!type.includes("part"))
                return;
            // parts arrive as { type, properties: { sessionID, part: { id, type, text } } }
            const props = event?.properties ?? event?.data ?? event;
            const sessionID = props?.sessionID ?? props?.session?.id;
            const part = props?.part ?? props?.delta ?? null;
            const partID = part?.id ?? props?.partID;
            const kind = part?.type ?? props?.partType;
            if (!sessionID || !partID)
                return;
            if (kind && kind !== "text" && kind !== "reasoning")
                return;
            const key = `${sessionID}:${partID}`;
            const chunk = typeof part?.text === "string" ? part.text : typeof part?.delta === "string" ? part.delta : "";
            if (!chunk)
                return;
            // delta events carry only the new text; part.updated carries the whole part.
            const prev = texts.get(key) ?? "";
            const next = chunk.length > prev.length && chunk.startsWith(prev) ? chunk : prev + chunk;
            texts.set(key, next);
            // Leaked tool-call syntax is never prose: check before the length gate.
            if (next.length > 40) {
                const leak = leakedToolCall(next);
                if (leak)
                    return void fire(sessionID, key, leak);
            }
            if (next.length < CHECK_MIN)
                return;
            const lastChecked = checked.get(key) ?? 0;
            if (next.length - lastChecked < CHECK_EVERY)
                return;
            checked.set(key, next.length);
            const evidence = detect(next);
            if (evidence)
                void fire(sessionID, key, evidence);
        };
        // docs: subscribe(options) returns an async iterable. The callback form was
        // silently ignored here, so the guard loaded, passed its tests and never saw a
        // real session. Use the iterator when one comes back, else fall back to a cb.
        let stream;
        try {
            stream = ctx.event.subscribe({});
        }
        catch (e) {
            log(`subscribe(options) failed: ${e?.message ?? e}`);
        }
        if (stream && typeof stream[Symbol.asyncIterator] === "function") {
            log("event delivery: async iterator");
            void (async () => {
                try {
                    for await (const event of stream) {
                        try {
                            onEvent(event);
                        }
                        catch (e) {
                            logErr(e);
                        }
                    }
                }
                catch (e) {
                    log(`event stream ended: ${e?.message ?? e}`);
                }
            })();
        }
        else {
            log("event delivery: callback");
            ctx.event.subscribe((e) => { try {
                onEvent(e);
            }
            catch (x) {
                logErr(x);
            } });
        }
        log("anti-spiral v2 loaded");
        log(`ctx keys: ${Object.keys(ctx ?? {}).join(",")}`);
        log(`ctx.session methods: ${Object.keys(ctx.session ?? {}).join(",")}`);
        return () => {
            log("anti-spiral v2 unloaded");
        };
    },
};
// test seam: exported so a harness can assert the detectors without loading the plugin
export { detect, tokenRepetition, repeatedShortToken, repeatedLine };
