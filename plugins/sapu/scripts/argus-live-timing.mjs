// argus-live-timing.mjs — where a journey cycle's time and an explorer's calls go: one JSON row per measured
// thing in `<run>/logs/timing.jsonl` (0600), kept after `down`, read by `live down` (one line for the journal and
// run.log) and `live report` (`## Time and calls`). Rows hold enums, ids and numbers only, never an argument, a
// page's text or a value. Recording never fails a command.
//
// Rows, each with `t` (when it ended, ms) and `ms`:
//   {k: "cmd", p, code, out}             one argus-live command (`p` its phase, `out` the bytes it printed)
//   {k: "up" | "fresh", step}            one step of `up` or `up --fresh`
//   {k: "run", p, of, i, code}           one replay (repro, minimize, taste confirm), its restart included
//   {k: "pw", slot, gen, verb, code, out, cut, said, cli, cliMs, observeMs, recordMs}
//                                        one explorer call: `cut` the characters the wrapper dropped, `said`
//                                        LOOP/BUDGET/DEADLINE/HARNESS, `cli` the browser CLI processes it started
import fs from "node:fs";
import path from "node:path";
import { liveDir, readLock } from "./argus-live-lock.mjs";

/** Printed bytes past which a harness commonly stores or cuts a tool's output instead of showing it whole. */
export const CUT_BYTES = 4096;
/** The verbs that only read: one right after an output that was cut is the explorer asking again. */
const READS = ["find", "snapshot", "code", "console", "requests", "request", "response-body", "layout", "facts", "mail", "source"];
const WORD = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,60}$/;

const timingFile = (main, runId) => path.join(liveDir(main), runId, "logs", "timing.jsonl");

/** The phase this process's rows belong to (the command it runs). */
const here = { phase: null };

/** This process's running totals by kind: `{n, ms}` (a pw call's browser CLI processes, its observation). */
const totals = {};
export function tally(kind, ms) {
  const x = (totals[kind] ??= { n: 0, ms: 0 });
  x.n += 1;
  if (Number.isFinite(ms)) x.ms += ms;
}
const tallied = (kind) => ({ n: 0, ms: 0, ...totals[kind] });

/** The phase an argus-live command is (null: none of a cycle's): `repro` by what it does, `taste` by its verb. */
function commandPhase(cmd, args) {
  if (cmd === "repro") return { "--once": "repro", "--minimize": "minimize" }[args[1]] ?? (args.length === 1 ? "repro" : null);
  if (cmd === "taste") return ["judge", "confirm", "curator", "file"].includes(args[0]) && args[1] !== "--all" ? `taste ${args[0]}` : null;
  if (cmd === "smoke") return ["run", "admit", "heal"].includes(args[0]) ? `smoke ${args[0]}` : null;
  if (cmd === "up") return args[0] === "--fresh" ? "fresh" : "up";
  return ["renew", "down", "intake", "scrub"].includes(cmd) ? cmd : null;
}

/** One row appended to run `runId`'s timing, its phase this process's unless the row names one. A run with no directory, or a write that fails, is let be. */
export function noteTime(main, runId, row) {
  try {
    if (!fs.existsSync(path.join(liveDir(main), runId))) return;
    const file = timingFile(main, runId);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.appendFileSync(file, `${JSON.stringify({ t: Date.now(), ...(here.phase ? { p: here.phase } : {}), ...row })}\n`, { mode: 0o600 });
  } catch {
    // a measurement lost, never a cycle
  }
}

/**
 * The running argus-live command's timer: `printed(text)` counts what it prints (and returns it), `end(code)` notes its
 * row once (nothing for a command that is no phase of a cycle: status, show, the reaper; a pw call notes its own,
 * `call(at, verb, r)`, `at` what `slot` read of its token, or null). The run is the lock's as the command began (`down`
 * releases it), but as it ends for `up`, which takes it (an `up` another cycle's lock refused notes nothing).
 */
export function commandTimer(main, cmd, args) {
  const began = Date.now();
  const quietly = (fn) => {
    try {
      return fn() ?? null;
    } catch {
      return null;
    }
  };
  const locked = () => quietly(() => readLock(main).runId);
  here.phase = commandPhase(cmd, args);
  const atStart = here.phase ? locked() : null;
  let out = 0;
  let noted = here.phase === null;
  return {
    printed: (text) => {
      out += Buffer.byteLength(text);
      return text;
    },
    end: (code) => {
      if (noted) return;
      noted = true;
      const runId = here.phase === "up" ? locked() : atStart;
      if (runId && !(here.phase === "up" && runId === atStart)) noteTime(main, runId, { k: "cmd", ms: Date.now() - began, code, out });
    },
    slot: quietly,
    call: (at, verb, r) => {
      if (!at) return;
      const said = r.out.map((l) => /^(LOOP|BUDGET|DEADLINE|HARNESS): /.exec(l)?.[1]).find(Boolean) ?? null;
      const cut = r.out.reduce((n, l) => n + Number(/^truncated (\d+) characters/.exec(l)?.[1] ?? 0), 0);
      noteTime(main, at.runId, { k: "pw", slot: at.slot, gen: at.rec.generation, verb, ms: Date.now() - began, code: r.code, out, cut, said, cli: tallied("cli").n, cliMs: tallied("cli").ms, observeMs: tallied("observe").ms, recordMs: tallied("record").ms });
    },
  };
}

/**
 * `log` (the logger of `up`, `k` "up", or of `up --fresh`, "fresh") with a lap timer: `lap(step)` notes `step` with the
 * time since the lap before, as does each line that ends a step (`step <n> <name>: …`, and the two of `up --fresh`).
 */
export function lapLog(main, runId, k, log) {
  let last = Date.now();
  const lap = (step) => {
    const now = Date.now();
    noteTime(main, runId, { k, step, ms: now - last });
    last = now;
  };
  return Object.assign(
    (line) => {
      log(line);
      const step = /^step \d+ ([A-Za-z ]+): /.exec(line)?.[1] ?? (/^fresh: every start entry stopped/.test(line) ? "stop" : /^fresh: instance /.test(line) ? "egress" : null);
      if (step) lap(step);
    },
    { lap },
  );
}

/** Run `runId`'s rows, the malformed ones left out; [] when it has none. */
export function readTimes(main, runId) {
  let text;
  try {
    text = fs.readFileSync(timingFile(main, runId), "utf8");
  } catch {
    return [];
  }
  const ok = (r) =>
    r !== null && typeof r === "object" && Number.isFinite(r.t) && Number.isFinite(r.ms) && r.ms >= 0 &&
    ["p", "step", "of", "verb", "said"].every((f) => r[f] === undefined || r[f] === null || WORD.test(r[f])) &&
    (r.k === "cmd" ? r.p : r.k === "up" || r.k === "fresh" ? r.step : r.k === "run" ? r.of : r.k === "pw" ? r.verb && Number.isInteger(r.slot) && Number.isInteger(r.gen) : false);
  return text.split("\n").flatMap((l) => {
    try {
      const r = JSON.parse(l);
      return ok(r) ? [r] : [];
    } catch {
      return [];
    }
  });
}

const sum = (rows, f = "ms") => rows.reduce((n, r) => n + (Number.isFinite(r[f]) ? r[f] : 0), 0);
const secs = (ms) => `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
/** `rows` by `key(row)`, in first-seen order. */
function by(rows, key) {
  const m = new Map();
  for (const r of rows) m.set(key(r), [...(m.get(key(r)) ?? []), r]);
  return m;
}
/** The time `rows` cover (each from t - ms to t), an overlap counted once. */
function covered(rows) {
  let total = 0;
  let end = -Infinity;
  for (const [a, b] of rows.map((r) => [r.t - r.ms, r.t]).sort((x, y) => x[0] - y[0])) {
    total += Math.max(0, b - Math.max(a, end));
    end = Math.max(end, b);
  }
  return total;
}
/** Each explorer's walk (`<slot>.<generation>`): from its first call's start to its last call's end. */
const walks = (rows) =>
  [...by(rows.filter((r) => r.k === "pw"), (r) => `${r.slot}.${r.gen}`)].map(([id, calls]) => {
    const t = Math.max(...calls.map((r) => r.t));
    return { id, calls, t, ms: t - Math.min(...calls.map((r) => r.t - r.ms)) };
  });

/** The cycle's phases in the order they began → `[{name, n, ms, parts}]`, then the time no command and no walk covers. */
function phases(rows) {
  const cmds = rows.filter((r) => r.k === "cmd");
  const steps = (k, in_) => [...by(rows.filter((r) => r.k === k && (!in_ || r.p === in_)), (r) => r.step)].map(([s, x]) => `${s} ${secs(sum(x))}`).join(", ");
  const out = [...by(cmds, (r) => r.p)].map(([name, x]) => {
    const runs = rows.filter((r) => r.k === "run" && r.p === name);
    const restarts = rows.filter((r) => r.k === "fresh" && r.p === name);
    const n = restarts.filter((r) => r.step === "egress").length;
    const parts = [name === "up" ? steps("up") : "", runs.length ? `${runs.length} run(s): ${runs.map((r) => secs(r.ms)).join(", ")}` : "", restarts.length ? `${n} restart(s) ${secs(sum(restarts))} (${steps("fresh", name)})` : ""].filter(Boolean).join("; ");
    return { name, n: x.length, ms: sum(x), at: Math.min(...x.map((r) => r.t - r.ms)), parts };
  });
  // An `up` that failed left its steps and no command row.
  if (!cmds.some((r) => r.p === "up") && rows.some((r) => r.k === "up")) out.push({ name: "up", n: 1, ms: sum(rows.filter((r) => r.k === "up")), at: 0, parts: steps("up") });
  const w = walks(rows);
  if (w.length) out.push({ name: "walk", n: w.length, ms: covered(w), at: Math.min(...w.map((x) => x.t - x.ms)), parts: w.map((x) => `${x.id} ${secs(x.ms)}`).join(", ") });
  out.sort((a, b) => a.at - b.at);
  const all = [...cmds, ...rows.filter((r) => r.k === "up"), ...w];
  const whole = all.length ? Math.max(...all.map((r) => r.t)) - Math.min(...all.map((r) => r.t - r.ms)) : 0;
  return { list: out, whole, between: Math.max(0, whole - covered(all)) };
}

/** The cycle's time in one line, for the journal and run.log's `time=` field (no space: one token), or null with nothing recorded. */
export function timeSummary(rows) {
  const { list, whole, between } = phases(rows);
  if (!list.length) return null;
  const s = (ms) => `${Math.round(ms / 1000)}s`;
  return ["total", ...list.map((p) => p.name), "between"].map((n, i) => `${n.replace(/ /g, "-")}:${s(i === 0 ? whole : n === "between" ? between : list[i - 1].ms)}`).join(",");
}

/** `## Time and calls`: the phases' table, then one row per explorer and its calls per verb; [] with nothing recorded. */
export function timeLines(rows) {
  const { list, whole, between } = phases(rows);
  if (!list.length) return [];
  const out = [
    "| phase | times | time | of which |",
    "|---|---|---|---|",
    ...list.map((p) => `| ${p.name} | ${p.n} | ${secs(p.ms)} | ${p.parts || "-"} |`),
    `| between | - | ${secs(between)} | no timed command and no explorer running: the orchestrator's turns, another agent's work |`,
    `| whole cycle | - | ${secs(whole)} | - |`,
  ];
  const w = walks(rows);
  if (!w.length) return out;
  out.push("", "| explorer | walk | in the wrapper | browser CLI (starts) | observing | taste recording | calls | output avg | output max | over 4 KB or cut | read again after it | refused or stopped |", "|---|---|---|---|---|---|---|---|---|---|---|---|");
  for (const { id, calls, ms } of w) {
    const cut = (r) => r.cut > 0 || r.out > CUT_BYTES;
    const again = calls.filter((r, i) => i > 0 && cut(calls[i - 1]) && READS.includes(r.verb)).length;
    out.push(`| ${id} | ${secs(ms)} | ${secs(sum(calls))} | ${secs(sum(calls, "cliMs"))} (${sum(calls, "cli")}) | ${secs(sum(calls, "observeMs"))} | ${secs(sum(calls, "recordMs"))} | ${calls.length} | ${Math.round(sum(calls, "out") / calls.length)} B | ${Math.max(...calls.map((r) => r.out ?? 0))} B | ${calls.filter(cut).length} | ${again} | ${calls.filter((r) => r.code !== 0).length} |`);
  }
  out.push("");
  for (const { id, calls } of w) {
    const verbs = [...by(calls, (r) => r.verb)].sort((a, b) => b[1].length - a[1].length || (a[0] < b[0] ? -1 : 1));
    out.push(`- ${id} calls: ${verbs.map(([v, x]) => `${v} ${x.length} (${secs(sum(x) / x.length)} each)`).join(", ")}`);
    const said = [...by(calls.filter((r) => r.said), (r) => r.said)];
    if (said.length) out.push(`- ${id} stopped by: ${said.map(([v, x]) => `${v} ${x.length}`).join(", ")}`);
  }
  return out;
}
