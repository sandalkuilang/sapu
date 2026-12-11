// argus-live-chain.mjs — a journey cycle's fixed sequences, each one command: every turn of the orchestrator re-reads its
// whole context, so a step no judgement decides is not worth a turn of its own.
//   begin         the map merged, SELECT, the charters' shared fields, a slot minted per pick, each pick's map entry
//   prove         per candidate renew, repro and, reproduced, minimize, the RED test and the saved values
//   confirm --all every judge row and probe, in the judge's order
//   close         the Curator's return, taste filing, the visits, down, the report
// Each step is the argus-live command itself, in a process of its own: no gate is asked here, and none is answered here.
// A step's exit code (and the verdict line its command prints last) decides; a page's text never does.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadLive } from "./argus-live-config.mjs";
import { liveDir, readLock } from "./argus-live-lock.mjs";
import { readJourneys } from "./argus-live-map.mjs";
import { readRun } from "./argus-live-run.mjs";
import { titleKey } from "./argus-live-tastecfg.mjs";

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), "argus-live.mjs");
const quiet = (fn) => {
  try {
    return fn() ?? null;
  } catch {
    return null;
  }
};

/** One argus-live command run in `main` → `{code, lines}`: what it printed, its verdict (stdout's when it ran, a refusal's or a failure's on stderr) last. */
export const command = (main) => (args) =>
  new Promise((ok) => {
    const p = spawn(process.execPath, [CLI, ...args], { cwd: main, stdio: ["ignore", "pipe", "pipe"] });
    const text = { stdout: "", stderr: "" };
    for (const k of ["stdout", "stderr"]) p[k].setEncoding("utf8").on("data", (d) => (text[k] += d));
    const end = (code) => ok({ code, lines: (code === 0 || code === 3 ? `${text.stderr}\n${text.stdout}` : `${text.stdout}\n${text.stderr}`).split("\n").filter(Boolean) });
    p.on("error", (e) => end(2, (text.stderr += `failed: ${e.message}`)));
    p.on("close", (code) => end(code ?? 2));
  });

/** What a command said itself: its lines before the first fence (a fence holds page text). */
const own = (lines) => {
  const at = lines.findIndex((l) => l.startsWith("<<<"));
  return at < 0 ? lines : lines.slice(0, at);
};

/**
 * `begin [--merge <slot>] --cycle <n> …` (select's own words): `map-check --merge` (a refused merge keeps the old map and
 * goes on), `select`, the fields every charter shares (live.json's and taste.json's), then per pick, in its order, its
 * slot, from 2 or past the highest one minted, and its map entry. Exit 1 when SELECT refuses or a slot is not minted.
 */
export async function begin(main, { merge = null, words }, { say, own: told = say, step = command(main) }) {
  const tell = (r) => (r.lines.forEach((l) => say(l)), r);
  if (merge !== null) tell(await step(["map-check", "--merge", merge]));
  const s = tell(await step(["select", ...words]));
  if (s.code !== 0) return 1;
  const run = quiet(() => readRun(main));
  const cfg = quiet(() => loadLive(main).config) ?? {};
  const { prohibited, viewports, locales, settle_ms, test_id_attribute } = cfg;
  const start = cfg.start?.map((e) => ({ name: e.name, cmd: e.cmd }));
  const triggers = Object.entries(cfg.triggers ?? {}).map(([name, x]) => (x?.seed === true ? `${name} (seed)` : name));
  const ai = quiet(() => JSON.parse(fs.readFileSync(path.join(main, ".argus", "taste.json"), "utf8")).ai) ?? undefined;
  told(`charter ${JSON.stringify({ wrapper: CLI, worktree: run?.worktree, prohibited, start, triggers, viewports, locales, settle_ms, test_id_attribute, ai })}`);
  let slot = Math.max(1, ...Object.keys(run?.slots ?? {}).map(Number));
  let code = 0;
  for (const l of s.lines) {
    const m = /^select (\S+) score \S+ accounts (.*?)(?: stakes \S+)?$/.exec(l);
    if (!m) continue;
    const minted = tell(await step(["slot", String((slot += 1)), "--journey", m[1], "--accounts", m[2]]));
    if (minted.code !== 0) code = 1;
    const j = quiet(() => readJourneys(main).journeys.find((x) => x.id === m[1]));
    if (j) told(`entry ${JSON.stringify({ id: j.id, title: j.title, money: j.money, goal: j.goal, steps: j.steps.map((x) => ({ ...x, sources: (x.sources ?? []).map((a) => `${a.file}:${a.line}`) })) })}`);
  }
  return code;
}

/** Every candidate of run `runId`'s returns, as refs (`<slot>.<generation>.<k>`), by slot then generation. */
function candidates(main, runId) {
  const dir = path.join(liveDir(main), runId, "returns");
  const ids = (quiet(() => fs.readdirSync(dir)) ?? []).map((f) => /^(\d+)\.(\d+)\.json$/.exec(f)).filter(Boolean).sort((a, b) => a[1] - b[1] || a[2] - b[2]);
  return ids.flatMap(([f, s, g]) => (quiet(() => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")).candidates) ?? []).map((_, k) => `${s}.${g}.${k + 1}`));
}

/** The last fence of `lines` whole (a final's `expected` and `observed`), by its closing line's nonce, which no page text knows; [] without one. */
function lastFence(lines) {
  const end = lines.findLastIndex((l) => /^PAGE-\S+>>>$/.test(l));
  const start = end < 0 ? -1 : lines.lastIndexOf(`<<<${lines[end].slice(0, -3)}`, end);
  return start < 0 ? [] : lines.slice(start, end + 1);
}

/**
 * `prove [<ref>…]` (no ref: every candidate of the cycle's returns; a ref left out is named): one at a time, as its commands
 * decide: `renew`, `repro` (two of two) and, only for one reproduced, its final as observed, then `renew`, `repro
 * --minimize`, `--test` and `--saved`. A refused renew or a failed restart ends the candidates, each left named `not
 * reproduced: deadline|harness`. A run's own step lines stay in the candidate's records. Exit 1 when something was cut short.
 */
export async function prove(main, given, { say, step = command(main) }) {
  const runId = quiet(() => readLock(main).runId);
  if (!runId) throw new Error("refused: no journey cycle is running");
  const all = candidates(main, runId);
  const refs = given.length ? given : all;
  for (const r of all) if (!refs.includes(r)) say(`${r}: not given`);
  if (!refs.length) say("prove: no candidate");
  /** Renewed, or the reason it was refused in one word, said. */
  const renewed = async () => {
    const r = await step(["renew"]);
    if (r.code === 0) return null;
    r.lines.forEach((l) => say(l));
    return /\bdeadline\b/.test(r.lines.at(-1) ?? "") ? "deadline" : "harness";
  };
  let why = null;
  for (const [i, ref] of refs.entries()) {
    why = await renewed();
    if (!why) {
      const r = await step(["repro", ref]);
      const verdict = r.lines.at(-1) ?? `exit ${r.code}`;
      say(`${ref}: ${verdict}`);
      // Only repro's own verdict, its last line, on its own exit: page text can say anything.
      if (r.code === 3 && /^REPRODUCED /.test(verdict)) {
        lastFence(r.lines).forEach((l) => say(l));
        why = await renewed();
        if (!why) for (const l of (await step(["repro", ref, "--minimize"])).lines.slice(-2)) say(`${ref}: ${l}`);
        for (const f of ["--test", "--saved"]) for (const l of (await step(["repro", ref, f])).lines) say(`${ref}: ${l}`);
      } else if (r.code === 2 && /up --fresh failed/.test(verdict)) why = "harness";
      if (!why) continue;
      for (const x of refs.slice(i + 1)) say(`${x}: not reproduced: ${why}`);
    } else for (const x of refs.slice(i)) say(`${x}: not reproduced: ${why}`);
    break;
  }
  return why ? 1 : 0;
}

/** Run `runId`'s judge.json, or null. */
const judgeOf = (main, runId) => quiet(() => JSON.parse(fs.readFileSync(path.join(liveDir(main), runId, "taste", "judge.json"), "utf8")));

/** Cross-screen rules: the next cycle's judge confirms their rows (taste confirm refuses them). */
const CROSS = /^consistent\.|^feedback\.skeleton-peers$/;

/**
 * `taste confirm --all`: the run's undecided rows in the judge's order (judge.json, read again each time: a replay
 * decides its screen's other rows too), then the probes, then the rows a replay measured first; `renew` before each. It
 * ends when the pass's time is spent or a renew is refused (exit 1); a row the harness failed on goes undecided.
 */
export async function confirmAll(main, { say, step = command(main) }) {
  const runId = quiet(() => readLock(main).runId);
  if (!runId) throw new Error("refused: no journey cycle is running");
  const read = () => judgeOf(main, runId);
  if (!read()) throw new Error(`refused: taste confirm: cycle ${runId} has no judge rows (taste judge first, or the taste pass is off)`);
  const done = new Set();
  const next = (j) => {
    const open = j.rows.filter((r) => r.confirmed === null && !CROSS.test(r.rule));
    return [...open.filter((r) => !r.probe).map((r) => r.row), ...(j.probes ?? []).map((p) => p.ref), ...open.filter((r) => r.probe).map((r) => r.row)].find((x) => !done.has(x));
  };
  let code = 0;
  for (let ref = next(read()); ref && code === 0; ref = next(read() ?? { rows: [] })) {
    done.add(ref);
    const n = await step(["renew"]);
    if (n.code !== 0) {
      n.lines.forEach((l) => say(l));
      done.delete(ref);
      code = 1;
      break;
    }
    const r = await step(["taste", "confirm", ref]);
    own(r.lines).forEach((l) => say(l));
    if (/the taste pass's time this cycle is spent/.test(r.lines.at(-1) ?? "")) {
      done.delete(ref);
      code = 1;
    }
  }
  const end = read();
  const rows = (end?.rows ?? []).filter((r) => !CROSS.test(r.rule));
  const unrun = (end?.probes ?? []).map((p) => p.ref).filter((p) => !done.has(p));
  const n = (c) => rows.filter((r) => r.confirmed === c).length;
  say(`taste confirm: ${n(true)} confirmed, ${n(false)} not confirmed, ${n(null)} not decided${unrun.length ? `, probes not run: ${unrun.join(", ")}` : ""}`);
  return code;
}

/**
 * `close --run <runId> --cycle <n> [--curator <file>] [--visit <id>[=<url>,…]]…`, once the issues are filed: `taste
 * curator` (a refused return stops here, the cycle still up: close again with it fixed, or without it), `taste file`, a
 * `visit` per journey (with the taste issues filed on its own rows), `down` and, over the ledger it completed, `report`. A step that fails is said and the rest goes on.
 * Only the cycle named: another one's lock is refused before anything runs; one already down is closed from its records.
 * Exit 1 when a step failed.
 */
export async function close(main, { run, cycle, curator = null, visits = [] }, { say, step = command(main) }) {
  const holder = () => quiet(() => readLock(main).runId);
  if (holder() !== null && holder() !== run) throw new Error(`refused: close: cycle ${holder()} is running, not ${run}`);
  let code = 0;
  const tell = async (args) => {
    const r = await step(args);
    r.lines.forEach((l) => say(l));
    if (r.code !== 0) code = 1;
    return r;
  };
  if (holder() === run) await tell(["renew"]);
  if (curator !== null && (await tell(["taste", "curator", path.resolve(curator)])).code !== 0) return 1;
  const filed = (await tell(["taste", "file", "--run", run])).lines.map((l) => /^filed: (\S+) (\S+) \(/.exec(l)).filter(Boolean);
  const rows = judgeOf(main, run)?.rows ?? [];
  const taste = (id) => filed.filter(([, , key]) => rows.some((r) => r.journey === id && titleKey(r.rule, r.screen) === key)).map(([, url]) => url);
  for (const v of visits) await tell(["visit", v.id, "--cycle", cycle, ...[...v.filed, ...taste(v.id)].flatMap((u) => ["--filed", u])]);
  if (holder() === run) await tell(["down"]);
  else say(`cycle ${run} was down already`);
  await tell(["report", "--run", run]);
  return code;
}

/** Waits for the running `up` to have set its run's worktree → the worktree; refused once that `up` is gone, or without one in time. */
export async function worktreeOf(main, { pollMs = 1000, startMs = 60_000, waitMs = 10 * 60_000 } = {}) {
  let held = null;
  for (const t0 = Date.now(); ; await new Promise((ok) => setTimeout(ok, pollMs))) {
    const lock = quiet(() => readLock(main));
    const runId = lock && lock.deadline * 1000 > Date.now() ? lock.runId : null;
    const rec = runId && quiet(() => readRun(main));
    const wt = rec && rec.runId === runId ? rec.worktree : null;
    if (wt) return wt;
    if (held && runId !== held) throw new Error(`refused: cycle ${held} ended before it had a worktree`);
    held = runId ?? held;
    if (Date.now() - t0 > (held ? waitMs : startMs)) throw new Error(held ? `refused: cycle ${held} has no worktree yet` : "refused: no journey cycle is running");
  }
}

/**
 * The chain `words` (an argus-live command line) spells → what runs it, `(io) => exit code`; null when it is no chain; a
 * malformed one calls `usage`.
 */
export function chainOf(main, words, usage) {
  const [cmd, ...rest] = words;
  if (cmd === "taste" && rest.join(" ") === "confirm --all") return (io) => confirmAll(main, io);
  if (cmd === "prove") return rest.every((r) => /^[1-9][0-9]?\.[1-9][0-9]?\.[1-9][0-9]?$/.test(r)) ? (io) => prove(main, rest, io) : usage();
  if (cmd === "begin") {
    const at = rest.indexOf("--merge");
    if (at < 0) return (io) => begin(main, { words: rest }, io);
    return /^[1-9][0-9]?$/.test(rest[at + 1] ?? "") ? (io) => begin(main, { merge: rest[at + 1], words: rest.toSpliced(at, 2) }, io) : usage();
  }
  if (cmd !== "close") return null;
  const o = { visits: [] };
  for (let i = 0; i < rest.length; i += 2) {
    const [flag, v] = [rest[i], rest[i + 1]];
    const visit = flag === "--visit" && /^([a-z0-9-]+)(?:=(\S+))?$/.exec(v ?? "");
    if (visit) o.visits.push({ id: visit[1], filed: visit[2]?.split(",") ?? [] });
    else if (flag === "--run" && /^\d{14}-[0-9a-f]{8}$/.test(v ?? "") && !o.run) o.run = v;
    else if (flag === "--cycle" && /^[1-9][0-9]{0,8}$/.test(v ?? "") && !o.cycle) o.cycle = v;
    else if (flag === "--curator" && v && !o.curator) o.curator = v;
    else return usage();
  }
  return o.run && o.cycle ? (io) => close(main, o, io) : usage();
}
