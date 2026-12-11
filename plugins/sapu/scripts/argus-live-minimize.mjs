// argus-live-minimize.mjs — what the repro runner's two of two leads to (spec §10 "Minimize", "Issue body
// additions"; decision 10): `minimize` drops the expects nothing stands on, keeps that only when a run still
// fails its final the same way, and runs the negative control; `redTestFile` writes the Playwright test a sapu worker uses as its RED
// test; `savedValues` shows what a run read as scrub would let it leave. Beside the runner, above it.
import fs from "node:fs";
import path from "node:path";
import { expandConfig, loadLive } from "./argus-live-config.mjs";
import { readSeen, secretHits } from "./argus-live-ledger.mjs";
import { readLock } from "./argus-live-lock.mjs";
import { redTest } from "./argus-live-redtest.mjs";
import { nextRun, reproRef, runNeedMs, runOnce, runRecords, walkingRefusal, writePrivate } from "./argus-live-repro.mjs";
import { readRun } from "./argus-live-run.mjs";
import { redactIds, scrubSecrets, verdictOf } from "./argus-live-scrub.mjs";
import { changesState, idleExpects, parseRepro, provingExpect } from "./argus-live-steps.mjs";

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** The expectation kinds of a final that assert a bad thing is absent: failing one without the key step means the bad thing shows without it. */
const ABSENT_KINDS = ["hidden", "no-error", "layout", "taste"];

/** The most runs one minimize spends: the confirm of the shorter list, the negative control, and two more of it when a step that stood on the key step broke it. */
const MAX_RUNS = 4;

/** The repo's live config, expanded with the running cycle's ports (the static checks read it). */
function liveOf(main) {
  const { config, errors, secrets } = loadLive(main);
  if (!config || errors.length) throw new Error(`failed: .argus/live.json: ${errors.join("; ")}`);
  const rec = readRun(main);
  return expandConfig(config, { ports: { ...((rec && rec.ports) ?? {}) }, secrets });
}

/**
 * Candidate `ref`'s repro minimized (spec §10 "Minimize"; decision 10) → `{code: 0, lines}`, in two runs of
 * `once`, four at most (`run-<i>.json` numbered after the candidate's records; `limits.minimize_runs` may only
 * lower it). Its base is the newest run of the whole list that reproduced (refused without one): its
 * `changed` names the click-family steps that changed state, and how it failed its final (`expected`,
 * `observed`, `shownSha256`) is what the shorter list must match.
 *
 * Run 1, the confirm: the list without its idle expects (`idleExpects`, all at once; none, or a list the
 * static checks refuse: no run). `min.json` (0600; the context element first) is written only when it exits 3
 * failing the final the same way; else the whole list is the one filed. Dropping actions one at a time is not
 * tried: each try is a whole restart, and most broke the path the next step stands on.
 *
 * Run 2, the negative control, for a candidate with a `key_step` (the step the claim is about): the list that
 * will be filed (the shorter one when confirmed, else the whole) without the key step and the expect that
 * proves it (never the final). When only one run may be spent, it is this one. It ends the lines
 * with one verdict. The run exits 0: `discriminating: the outcome does not show without
 * step <n>`; it exits 3 failing the final as the reproducing run did (dynamic text aside): for a final asserting a
 * bad thing is absent (`hidden`, `no-error`, `layout`, `taste`) `not discriminating: the outcome shows
 * without step <n>` (the orchestrator does not file it as is), for any other kind (the final waits for an
 * effect the key step should make) `control uninformative: the outcome is an effect step <n> should make,
 * missing without it too` (filed as before). Else `control undecided: <why>` (stopped down or
 * deadline, the static checks refuse the list, the run exited 2, or the final failed another way).
 * For a final that asserts absence, whose verdict decides filing, a control that broke at a step (exit 2) runs
 * again, twice at most, without that step and its account's next ones up to a `goto` (they stood on the page
 * the key step led to): exit 3 the same way is `not discriminating` still; anything else leaves it undecided.
 *
 * `minimize.json` `{runs, max, stopped, from, to, confirmed, dropped: [n…], key_step?, control?}` (`dropped`: the
 * expects the confirm ran without; `control` `"shows"|"discriminates"|"uninformative"|"undecided"`) always. Before
 * each run the lock must still name the candidate's run (else `stopped down`) with the longest run so far, a
 * minute at least, left before its deadline (else `stopped deadline`): a stop before
 * any run is exit 2; the control alone stopped leaves the confirmed result and exit 0. Lines: `confirm: exit <k>`, `control: exit
 * <k>`, then `minimized <ref>: steps <a> → <b>, runs <k>/<max>, stopped no|budget|down|deadline, confirmed
 * yes|no`; never a page's text. → `{code: 0|2, lines}`.
 */
export async function minimize(main, ref, { once = runOnce, max = null, say = () => {}, ...opts } = {}) {
  const { runId, candidate, slotRec, dir } = reproRef(main, ref);
  const walking = walkingRefusal(main, runId);
  if (walking) throw new Error(walking);
  const records = runRecords(dir);
  const base = records.filter((r) => isObj(r.rec) && r.rec.exit === 3 && !r.rec.reduced).at(-1);
  if (!base) throw new Error(`refused: repro: ${ref} has no reproducing run (repro ${ref} first)`);
  const live = liveOf(main);
  const budget = Math.min(MAX_RUNS, max ?? (live.limits && live.limits.minimize_runs) ?? MAX_RUNS);
  const at = { accounts: slotRec.accounts, live };
  const list = candidate.repro;
  const parsed = parseRepro(list, at);
  // Each element of the list (the context left out) → the numbers its steps carry: a parallel group's members each count.
  const items = Array.isArray(list) && isObj(list[0]) && Object.hasOwn(list[0], "context") ? list.slice(1) : list;
  const grouped = (item) => isObj(item) && Array.isArray(item.parallel);
  let n = 0;
  const numbers = items.map((item) => (grouped(item) ? item.parallel.map(() => (n += 1)) : [(n += 1)]));
  /** The list holding the steps numbered in `keep`, the context element first. */
  const listOf = (keep) => [
    { context: parsed.context },
    ...items.flatMap((item, j) => {
      if (!grouped(item)) return keep.has(numbers[j][0]) ? [item] : [];
      const members = item.parallel.filter((_, x) => keep.has(numbers[j][x]));
      return members.length ? [{ ...item, parallel: members }] : [];
    }),
  ];
  /** `r` failed its final as the reproducing run did: the expectation and what was observed (dynamic text, `shownSha256`, aside). */
  const sameOutcome = (r) => Boolean(r && r.code === 3 && isObj(r.result) && r.result.expected === base.rec.expected && r.result.observed === base.rec.observed);
  const sameFinal = (r) => sameOutcome(r) && r.result.shownSha256 === base.rec.shownSha256;
  const changed = Array.isArray(base.rec.changed) ? base.rec.changed : [];
  const key = parsed.steps.some((s) => s.n === candidate.key_step) ? candidate.key_step : null;
  const lines = [];
  const emit = (l) => {
    lines.push(l);
    say(l);
  };
  fs.rmSync(path.join(dir, "min.json"), { force: true });
  let next = nextRun(dir);
  // Each run needs the cycle and time: the longest run so far (a minute at least) before the lock's deadline.
  const need = runNeedMs(dir);
  /** Why no run may start now: `down` (the lock names no run, or another), `deadline` (too little of it left), else null. */
  const cannotRun = () => {
    let lock = null;
    try {
      lock = readLock(main);
    } catch {
      lock = null;
    }
    if (!lock || lock.runId !== runId) return "down";
    return lock.deadline * 1000 - Date.now() < need ? "deadline" : null;
  };
  const whole = new Set(parsed.steps.map((s) => s.n));
  let keep = whole;
  let runs = 0;
  let stopped = "no";
  let confirmed = false;
  const cutShort = () => stopped === "down" || stopped === "deadline";
  const refuses = (l) => {
    try {
      parseRepro(l, at);
      return false;
    } catch (e) {
      if (!/^refused: /.test(e.message)) throw e;
      return true;
    }
  };
  // An expect the static checks need (the `no-error` before an interrupted-flow final) stays.
  const dropped = idleExpects(parsed.steps, { changed }).filter((x) => !refuses(listOf(new Set([...whole].filter((y) => y !== x)))));
  const shorter = new Set([...whole].filter((x) => !dropped.includes(x)));
  if (dropped.length && !refuses(listOf(shorter))) {
    if (budget < (key === null ? 1 : 2)) stopped = "budget";
    else stopped = cannotRun() ?? stopped;
    if (stopped === "no") {
      runs += 1;
      const c = await once(main, ref, { ...opts, list: listOf(shorter), i: next++ });
      confirmed = sameFinal(c);
      if (confirmed) keep = shorter;
      emit(`confirm: exit ${c.code}`);
    }
  }
  // The negative control: what will be filed, without the key step and the expect proving it, must no longer fail its final the same way.
  let control = null;
  let why = null;
  if (key !== null) {
    if (!cutShort() && runs < budget) stopped = cannotRun() ?? stopped;
    const present = parsed.steps.filter((s) => keep.has(s.n));
    const changes = new Set(changed.filter((x) => keep.has(x)));
    const without = new Set(keep);
    without.delete(key);
    // The proving expect goes with the key step, never the final: a repro whose final proves the key step still runs.
    if (changesState(present.find((s) => s.n === key), changes)) {
      const prove = provingExpect(present, key, changes);
      if (prove !== null && prove !== parsed.steps.at(-1).n) without.delete(prove);
    }
    if (cutShort()) why = `stopped ${stopped}`;
    else if (runs >= budget) why = "no run left";
    else if (refuses(listOf(without))) why = `the static checks refuse the repro without step ${key}`;
    else {
      const run = async () => {
        runs += 1;
        const r = await once(main, ref, { ...opts, list: listOf(without), i: next++ });
        emit(`control: exit ${r.code}`);
        return r;
      };
      let c = await run();
      const absent = ABSENT_KINDS.includes(String(base.rec.expected).split(":")[0]);
      let cut = false;
      while (absent && c.code === 2 && runs < budget && !cannotRun()) {
        const kept = parsed.steps.filter((s) => without.has(s.n));
        const broke = kept[((c.result && c.result.step) ?? 0) - 1];
        if (!broke || broke === parsed.steps.at(-1)) break;
        const goto = kept.find((s) => s.n > broke.n && s.as === broke.as && s.do === "goto");
        for (const s of kept.slice(0, -1)) if (s.n >= broke.n && s.as === broke.as && !(goto && s.n >= goto.n)) without.delete(s.n);
        if (refuses(listOf(without))) break;
        cut = true;
        c = await run();
      }
      if (c.code === 0 && cut) why = `only the run without step ${key} and the steps standing on it passes`;
      else if (c.code === 0) control = "discriminates";
      else if (c.code !== 3) why = `the run without step ${key} exited ${c.code}`;
      else if (!(cut ? sameFinal(c) : sameOutcome(c))) why = `the final failed another way without step ${key}`;
      else control = absent ? "shows" : "uninformative";
    }
    control ??= "undecided";
  }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (confirmed) writePrivate(path.join(dir, "min.json"), `${JSON.stringify(listOf(keep))}\n`);
  const from = parsed.steps.length;
  writePrivate(path.join(dir, "minimize.json"), `${JSON.stringify({ runs, max: budget, stopped, from, to: keep.size, confirmed, dropped, ...(key === null ? {} : { key_step: key, control }) })}\n`);
  emit(`minimized ${ref}: steps ${from} → ${keep.size}, runs ${runs}/${budget}, stopped ${stopped}, confirmed ${confirmed ? "yes" : "no"}`);
  if (control === "shows") emit(`not discriminating: the outcome shows without step ${key}`);
  else if (control === "uninformative") emit(`control uninformative: the outcome is an effect step ${key} should make, missing without it too`);
  else if (control === "discriminates") emit(`discriminating: the outcome does not show without step ${key}`);
  else if (control !== null) emit(`control undecided: ${why}`);
  return { code: cutShort() && runs === 0 ? 2 : 0, lines };
}

/**
 * Candidate `ref`'s RED test (spec §10 "Issue body additions") written to `red.spec.ts` (0600) in its
 * records → the file's absolute path, only once its `verdict.json` says reproduced (two of two): from `min.json` when the last minimize confirmed it, else from the
 * whole list `repro.json` holds (refused without one), parsed against the slot's allocation, its journey
 * the slot's, its oracle the final's, `SETTLE` the run's settle_ms.
 */
export function redTestFile(main, ref) {
  const { runId, slotRec, dir } = reproRef(main, ref);
  const word = verdictOf(main, runId, ref);
  if (word !== "reproduced") throw new Error(`refused: repro: ${ref} did not reproduce two of two (${word}); repro ${ref} first`);
  const read = (f) => {
    try {
      return JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
    } catch {
      return null;
    }
  };
  const m = read("minimize.json");
  const min = isObj(m) && m.confirmed === true ? read("min.json") : null;
  const whole = read("repro.json");
  const list = Array.isArray(min) ? min : isObj(whole) ? whole.repro : null;
  if (!Array.isArray(list)) throw new Error(`refused: repro: ${ref} has no records (repro ${ref} first)`);
  const live = liveOf(main);
  const { context, steps } = parseRepro(list, { accounts: slotRec.accounts, live });
  const text = redTest({ journey: slotRec.journey, oracle: steps.at(-1).final, ref, context, steps, settleMs: live.settle_ms ?? 10_000 });
  const file = path.resolve(dir, "red.spec.ts");
  writePrivate(file, text);
  return file;
}

/**
 * `repro <ref> --saved` (Phase 5's issue body): the values the candidate's newest reproducing run of its whole
 * list read (`run-<i>.json` `saved`) as scrub would let them leave → `{code, out}`: scrub's refusal for the
 * run (scrubSecrets: a ledger gone, damaged or incomplete; exit 1), else per value `saved <name>: <JSON
 * string>`, its long unknown tokens redacted as scrub redacts them (the run's seen ids stay), or `saved
 * <name>: *** (<class>)` for one holding a secret (secretHits; a value that could not be checked: `***
 * (unchecked)`). Refused without such a run.
 */
export function savedValues(main, ref, { env = process.env } = {}) {
  const { runId, dir } = reproRef(main, ref);
  const base = runRecords(dir).filter((r) => isObj(r.rec) && r.rec.exit === 3 && !r.rec.reduced).at(-1);
  if (!base) throw new Error(`refused: repro: ${ref} has no reproducing run (repro ${ref} first)`);
  const { secrets, refusal } = scrubSecrets(main, { runId, env });
  if (refusal) return { code: 1, out: [refusal] };
  const seen = readSeen(main, runId);
  const out = Object.entries(isObj(base.rec.saved) ? base.rec.saved : {}).map(([k, v]) => {
    const name = /^[a-z][a-z0-9_]{0,39}$/.test(k) ? k : "(name not shown)";
    let hits;
    try {
      hits = secretHits(String(v), secrets);
    } catch {
      return `saved ${name}: *** (unchecked)`;
    }
    return hits.length ? `saved ${name}: *** (${hits[0].cls})` : `saved ${name}: ${JSON.stringify(redactIds(String(v), seen).text)}`;
  });
  return { code: 0, out };
}
