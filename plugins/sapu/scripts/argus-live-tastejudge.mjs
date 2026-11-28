// argus-live-tastejudge.mjs — the taste pass's judge (spec §20.3, §20.4): every recorded screen's rules against
// the witnesses (the owner's frame, the app's best peer, the archetype's band), `<run>/taste/judge.json`, the best
// known path in `.argus/taste-state.json`, and the confirmation replay that makes a row two of two. Taste proposes,
// measurement decides (aesthetics.md §1): a row exists only where a number crossed a threshold, and a `bar` row only
// where the corpus band and an internal witness both agree.
import fs from "node:fs";
import path from "node:path";
import { rulesFor as aiRules } from "./argus-live-aiux.mjs";
import { loadLive } from "./argus-live-config.mjs";
import { crossRules, pathCost, rulesFor as easeRules } from "./argus-live-ease.mjs";
import { fence } from "./argus-live-fence.mjs";
import { liveDir, readLock, RUN_ID } from "./argus-live-lock.mjs";
import { readJourneys } from "./argus-live-map.mjs";
import { pathSha } from "./argus-live-perf.mjs";
import { tempBeside } from "./argus-live-proc.mjs";
import { walkedPath } from "./argus-live-return.mjs";
import { confirmSink, firstRows, probePlan } from "./argus-live-tastesink.mjs";
import { runOnce } from "./argus-live-repro.mjs";
import { budgetNote, confirming, noteReplayFailed, replayFailed, spendTaste, tasteDir, tasteSpent } from "./argus-live-session.mjs";
import { loadSmoke } from "./argus-live-smokecfg.mjs";
import { rulesFor as tasteRules } from "./argus-live-taste.mjs";
import { BRIEF_FILE, CURATOR_FILE, curatorBrief, tasteSeverity, loadBar, loadTaste, PASS_OFF, readCuratorFile, readTasteState, routeMatches, SCREEN_KEY, STALE_MONTHS, staleBands, TASTE_BUDGET_MS, TASTE_FILE, tasteOff, titleKey, tokensPx, widthBucket, writeTasteState } from "./argus-live-tastecfg.mjs";

export { confirmSink, MEDIA_RULES } from "./argus-live-tastesink.mjs";

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const KEBAB = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const round = (n) => Math.round(n * 100) / 100;
const writePrivate = (file, obj) => fs.renameSync(tempBeside(file, `${JSON.stringify(obj, null, 2)}\n`, 0o600), file);
const judgeFile = (main, runId) => path.join(tasteDir(main, runId), "judge.json");

/** A band is a witness only with this many sites and pages (decision 16); below, it is `thin` and shown only. */
const WITNESS_BAND = { sites: 5, n: 15 };
/** A peer comparison needs this many screens of the archetype in the cycle, the judged one included (decision 19). */
/** A count compares a screen with at least this many other peer screens (decision 19, as the phase-end review set it). */
const PEERS_AT_LEAST = 3;
/** The starting severity of a confirmed row (aesthetics.md §7; F's filing may raise it): broken on its face S3, coherence and the bar S4, a cost of 10 s or more S3. */
/** A row's severity: the pass's one table (-tastecfg tasteSeverity), as filing rates it. */
const severityOf = (row) => tasteSeverity(row).severity;

// ---------------------------------------------------------------------------------------------------
// The run's records.

/** `run` (null: the newest run that recorded a screen) checked → its id; refused when it recorded none. */
function pickRun(main, run, verb) {
  if (run !== null && run !== undefined) {
    if (typeof run !== "string" || !RUN_ID.test(run)) throw new Error(`refused: ${verb}: --run takes a run id`);
    if (!fs.existsSync(tasteDir(main, run))) throw new Error(`refused: ${verb}: run ${run} recorded no screen`);
    return run;
  }
  let names = [];
  try {
    names = fs.readdirSync(liveDir(main)).filter((n) => RUN_ID.test(n) && fs.existsSync(tasteDir(main, n)));
  } catch {
    names = [];
  }
  if (!names.length) throw new Error(`refused: ${verb}: no run recorded a screen`);
  return names.sort().at(-1);
}

/** Every screen run `runId`'s slots recorded (`<run>/taste/<slot>/screens.jsonl`), in slot then file order → `{screens, bad}` (`bad` the lines of another shape). */
function readScreens(main, runId) {
  const base = tasteDir(main, runId);
  const screens = [];
  let bad = 0;
  const slots = fs
    .readdirSync(base)
    .filter((n) => /^[1-9][0-9]{0,3}$/.test(n))
    .sort((a, b) => Number(a) - Number(b));
  for (const slot of slots) {
    let text = "";
    try {
      text = fs.readFileSync(path.join(base, slot, "screens.jsonl"), "utf8");
    } catch {
      continue;
    }
    for (const l of text.split("\n").filter(Boolean)) {
      let s = null;
      try {
        s = JSON.parse(l);
      } catch {
        s = null;
      }
      const ok = isObj(s) && s.v === 1 && typeof s.journey === "string" && KEBAB.test(s.journey) && typeof s.key === "string" && SCREEN_KEY.test(s.key) && s.key === `${s.route}|${s.width}|${s.theme}`;
      if (ok) screens.push(s);
      else bad += 1;
    }
  }
  return { screens, bad };
}

/**
 * Each journey's explorer path in run `runId` (`<run>/returns/<slot>.<generation>.json`) → Map(id → list): the path the
 * lowest slot walked, its generations joined as walkedPath joins them (a re-walk after done or aborted replaces): a handoff's partial path, then the steps the
 * next generations added, so a journey that ended in a handoff still replays what it walked.
 */
function explorerPaths(main, runId) {
  const dir = path.join(liveDir(main), runId, "returns");
  const out = new Map();
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => /^[1-9][0-9]{0,3}\.[1-9]\.json$/.test(f));
  } catch {
    return out;
  }
  for (const slot of [...new Set(files.map((f) => Number(f.split(".")[0])))].sort((a, b) => a - b)) {
    const { journey, path: list } = walkedPath(dir, slot);
    if (journey !== null && list.length && !out.has(journey)) out.set(journey, list);
  }
  return out;
}

/**
 * The suite's admitted paths by journey (held at every width, so a held path), when the repo opted into the suite:
 * each `<dir>/journeys/<id>.json` `{journey: <id>, path}` (as -smoke reads them; a file of another shape is no held path).
 */
function heldPaths(main) {
  const { smoke } = loadSmoke(main);
  const out = new Map();
  if (!smoke) return out;
  const at = path.join(main, smoke.dir, "journeys");
  let names = [];
  try {
    names = fs.readdirSync(at).filter((f) => /^[a-z0-9]+(-[a-z0-9]+)*\.json$/.test(f));
  } catch {
    return out;
  }
  for (const f of names) {
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(at, f), "utf8"));
      if (isObj(raw) && raw.journey === f.slice(0, -5) && Array.isArray(raw.path)) out.set(raw.journey, raw.path);
    } catch {
      // not a held path
    }
  }
  return out;
}

/**
 * The Curator's leads for run `runId`'s judge (decision 17: a perception the next pass measures first): those of the
 * newest Curator return at or before the run, only when it validates whole (validateCurator) → `{run, leads, fault}`.
 */
function curatorLeads(main, runId, bar) {
  let names = [];
  try {
    names = fs.readdirSync(liveDir(main)).filter((n) => RUN_ID.test(n) && n <= runId && fs.existsSync(path.join(liveDir(main), n, CURATOR_FILE)));
  } catch {
    names = [];
  }
  const run = names.sort().at(-1);
  if (!run) return { run: null, leads: [], fault: null };
  const { value, fault } = readCuratorFile(path.join(liveDir(main), run), bar);
  return { run, leads: value ? value.leads : [], fault };
}

/** Run `runId`'s judge.json, or null. */
function readJudge(main, runId) {
  try {
    const j = JSON.parse(fs.readFileSync(judgeFile(main, runId), "utf8"));
    return isObj(j) && j.version === 1 && Array.isArray(j.rows) ? j : null;
  } catch {
    return null;
  }
}

/**
 * The owner's design tokens (live.json `tokens`: a CSS or JSON file in the repo, as the a11y token check reads it) in
 * px as the taste probe's scale (tokensPx), or null: they outrank the frame in the lane as in the suite.
 */
export function laneTokens(main) {
  try {
    const src = (loadLive(main).config ?? {}).tokens;
    const kind = isObj(src) && typeof src.css === "string" ? "css" : isObj(src) && typeof src.json === "string" ? "json" : null;
    if (!kind) return null;
    const file = path.resolve(main, src[kind]);
    if (path.relative(main, file).startsWith("..")) return null;
    return tokensPx(kind, fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------------
// The judge.

/** A finding as the probes return it, `{rule, key, measured, expected}` (lane 0's shape), checked → the finding or null. */
function finding(f) {
  if (!isObj(f) || typeof f.rule !== "string" || typeof f.key !== "string" || f.key === "" || f.key.length > 300 || /[\r\n]/.test(f.key)) return null;
  const value = (v) => isNum(v) || (typeof v === "string" && v.length <= 200);
  if (!value(f.measured)) return null;
  return { rule: f.rule, key: f.key, measured: f.measured, expected: value(f.expected) ? f.expected : null };
}

/** Screen `s`'s archetype (decision 16): the owner's glob, else `data` for a table of 10 rows or more in `main`, else `app`, inferred. */
function archetypeOf(s, cfg) {
  const declared = Object.entries(cfg.archetypes).find(([glob]) => routeMatches(glob, s.route));
  if (declared) return { name: declared[1], inferred: false };
  return s.rows >= 10 ? { name: "data", inferred: false } : { name: "app", inferred: true };
}

/**
 * A rule the ease probe compares across the cycle's screens (crossRules: the consistency family, and a load behind a
 * spinner where a peer screen uses a skeleton): no replay re-measures it, the next cycle's judge reporting it again does.
 */
const crossScreen = (rule) => rule.family === "consistent" || rule.id === "feedback.skeleton-peers";

/**
 * A row one replay can measure beside the other rows of its screen: a screen rule that needs no armed fault and no drive
 * (not `states.error`, not `ai.*`), never a cross-screen or an efficiency row. Such rows of one journey's screen are one
 * confirmation group: `taste confirm` replays the path once and measures every rule of the group.
 */
const groupable = (rule) => Boolean(rule) && !crossScreen(rule) && rule.family !== "efficiency" && rule.family !== "ai" && rule.id !== "states.error" && rule.id !== "states.recovery";
const groupOfRow = (r, rule) => (groupable(rule) ? `${r.journey}\n${r.screen}` : `${r.journey}\n${r.screen}\n${r.rule}\n${r.key}`);

/** Any band of `metric` for archetype `a` at a screen of `width` (its width bucket), thin or not, else undefined. */
const anyBand = (bar, a, metric, width) => bar.archetypes[a.name]?.widths?.[widthBucket(width)]?.[metric];
/** The band of `metric` for archetype `a` at `width`, when it is a witness: enough sites and pages, an archetype not inferred. */
function bandOf(bar, a, metric, width) {
  const b = anyBand(bar, a, metric, width);
  if (!b) return { band: null, shown: null };
  if (a.inferred || b.sites < WITNESS_BAND.sites || b.n < WITNESS_BAND.n) return { band: null, shown: `${a.name} ${widthBucket(width)} ${metric} ${a.inferred ? "inferred" : "thin"}` };
  return { band: b, shown: null };
}

/** Does the band agree that `m` is beyond the outside range? max-type: above p90; min-type: under p10; range: outside [p10, p90]. */
function bandAgrees(threshold, m, band) {
  if (!isNum(m)) return false;
  if ("max" in threshold) return m > band.p90;
  if ("min" in threshold) return m < band.p10;
  if ("range" in threshold) return m < band.p10 || m > band.p90;
  return false;
}

/**
 * Recorded screen `s`'s own number under `metric`, as calibration measured each corpus page (the probes' `metrics`:
 * the census of the screen's scheme, its reduced-motion pass, the ease screen kind), or null. A bar row's band compares
 * this, never one element's value: a row's `measured` may be a label or a single motion, a band counts per page.
 */
function screenMetric(s, metric) {
  const t = isObj(s.taste) ? s.taste : {};
  const own = t.media && t.media.colorScheme === "dark" ? t.dark : t.light;
  for (const o of [own, t.reduce, s.ease]) if (isObj(o) && isObj(o.metrics) && isNum(o.metrics[metric])) return o.metrics[metric];
  return null;
}

/** Recorded screen `s`'s element count (the census of its scheme), or null. */
function elementsOf(s) {
  const t = isObj(s.taste) ? s.taste : {};
  const own = t.media && t.media.colorScheme === "dark" ? t.dark : t.light;
  return isObj(own) && isNum(own.elements) ? own.elements : null;
}

/** The owner's frame as a witness of a duration (decision 5): `motion.duration` outside the frame's durations. */
function frameWitness(rule, m, cfg, bar) {
  const f = cfg.frame ? bar.frames[cfg.frame] : null;
  if (!f || !f.durations || rule.metric !== "animation_ms" || !isNum(m)) return null;
  const [lo, hi] = f.durations.values ? [f.durations.values[0], f.durations.values.at(-1)] : f.durations.range;
  return m < lo || m > hi ? { kind: "frame", value: `${lo}-${hi}`, from: cfg.frame } : null;
}

/** The screen key a row of `rule` names on record `s`: a dark-parity rule the dark screen (when the page is themed), any other the screen's own. */
const rowScreen = (s, rule) => (rule.family === "colour" && rule.id.startsWith("colour.dark-") && s.themed ? `${s.route}|${s.width}|dark` : s.key);

/**
 * Explorer path `list` priced as the best path `best` types (decision 3: the UI's cost, never the data's): each `fill`
 * of a field the best path also fills takes the best path's value, the k-th fill of a field its k-th; a field the best
 * path never fills keeps its own. A copy: the explorer's return is never changed.
 */
function pricedLike(list, best) {
  const field = (s) => JSON.stringify(s.target, (k, v) => (isObj(v) ? Object.fromEntries(Object.keys(v).sort().map((x) => [x, v[x]])) : v));
  const values = new Map();
  for (const s of best) if (isObj(s) && s.do === "fill") values.set(field(s), [...(values.get(field(s)) ?? []), s.value]);
  const used = new Map();
  return list.map((s) => {
    if (!isObj(s) || s.do !== "fill" || !values.has(field(s))) return s;
    const k = used.get(field(s)) ?? 0;
    used.set(field(s), k + 1);
    const own = values.get(field(s));
    return { ...s, value: own[Math.min(k, own.length - 1)] };
  });
}

/** The time from each recorded input to the first change after it, summed over records `list` (decision 3's `wait_ms`), or null with no input. */
function waitOf(list) {
  let ms = 0;
  let inputs = 0;
  for (const s of list) {
    const ev = [...(Array.isArray(s.events) ? s.events : [])].sort((a, b) => a.t - b.t);
    ev.forEach((e, i) => {
      if (e.kind !== "input") return;
      inputs += 1;
      const next = ev.slice(i + 1).find((x) => x.kind === "change" || x.kind === "input");
      if (next && next.kind === "change") ms += next.t - e.t;
    });
  }
  return inputs ? Math.round(ms) : null;
}

/**
 * `taste judge [--run <runId>]` → `{code, lines, masked}`: every screen run `run` (null: the newest that recorded one)
 * recorded, judged into `<run>/taste/judge.json` (0600) `{version: 1, run, bar, rows, journeys}`. Per screen, both
 * probes' rulesFor (the record with `cycle`, the run's other records, so a cross-screen rule can compare), less the
 * owner's `off` rules and the information rules. A rule with a `peer` threshold (decision 19's counts) is a row only
 * when the screen's archetype has 3 screens or more this cycle and its value is beyond max(best × ratio, best + plus) of
 * the best other one — and, where the archetype's band is a witness, beyond the band's percentile too. A screen reads the
 * bands of its width bucket (widthBucket), and a line names the bands calibrated over STALE_MONTHS ago. A `bar` row
 * needs the band (5 sites, 15 pages, an archetype not inferred) agreeing, and an internal witness: a peer screen of its
 * archetype that holds the rule, or the owner's frame (durations); `implicit` and `derived` rows stand on their
 * measurement. A cross-screen (`consistent`) row the previous run's judge also reported is confirmed: two cycles are
 * its two visits. Efficiency (decision 3): each journey's explorer path costed (pathCost), its fills priced with the
 * best path's values (pricedLike); the best known path is
 * the suite's admitted path for the journey when it is shorter than the state's (a held path only), and a path at the
 * rule's ratio of its actions, or its seconds of KLM more, is a row the best path's replay confirms. taste-state.json
 * gets each judged journey's `judged` and `best`. Rows carry over a confirmation from an earlier judge of the run.
 */
export async function tasteJudge(main, { run }, { now = Date.now } = {}) {
  const t0 = now();
  const runId = pickRun(main, run, "taste judge");
  const bar = loadBar();
  const { taste: cfg, errors } = loadTaste(main);
  if (!cfg) throw new Error(`refused: taste judge: ${TASTE_FILE}: ${errors[0]}`);
  if (tasteOff(cfg, bar)) return { code: 0, lines: [`taste judge ${runId}: ${PASS_OFF}`], masked: false };
  const rules = new Map(bar.rules.map((r) => [r.id, r]));
  const off = new Set(cfg.off);
  const scale = { ...cfg, tokens: laneTokens(main) };
  const { screens: recorded, bad } = readScreens(main, runId);
  // A visit that never settled measured a loader, not the screen: no rule judges it, the brief never shows it.
  const screens = recorded.filter((s) => s.unsettled !== true);
  const arch = new Map(screens.map((s) => [s.key, archetypeOf(s, cfg)]));
  let failed = 0;
  let info = 0;
  const found = []; // [{s, rule, f}]
  const keep = (s, raw, cross) => {
    const f = finding(raw);
    const rule = f && rules.get(f.rule);
    // Cross-screen rules come from crossRules alone, efficiency from the paths below.
    if (!rule || off.has(rule.id) || rule.family === "efficiency" || crossScreen(rule) !== cross) return;
    if (rule.info) info += 1;
    else found.push({ s, rule, f });
  };
  // Each recorded screen through the probes' rulesFor: T1's reads `taste` (censusOf's), T2's `route`, `events` and
  // `ease` (its screen kind), the AI probe's `route` and `ai` (on the owner's `ai` routes only); `cycle` holds the run's
  // other recorded screens.
  screens.forEach((s, i) => {
    const view = { ...s, cycle: screens.filter((_, j) => j !== i) };
    for (const fn of [tasteRules, easeRules, aiRules]) {
      let list = [];
      try {
        list = fn(view, bar, scale);
      } catch {
        failed += 1;
        continue;
      }
      for (const raw of Array.isArray(list) ? list : []) keep(s, raw, false);
    }
  });
  // The cross-screen rules over the run's screens (T2's crossRules, each with its archetype): a finding names a
  // screen key, and each journey that recorded that screen gets the row.
  try {
    const cross = crossRules(screens.map((s) => ({ key: s.key, route: s.route, journey: s.journey, archetype: arch.get(s.key).name, events: s.events, ease: s.ease ?? {} })), bar, scale);
    for (const raw of Array.isArray(cross) ? cross : []) {
      const seenJourneys = new Set();
      for (const s of screens.filter((x) => x.key === raw.screen && !seenJourneys.has(x.journey))) {
        seenJourneys.add(s.journey);
        keep(s, raw, true);
      }
    }
  } catch {
    failed += 1;
  }
  // Peer values: per rule, each screen key's largest measured number.
  const values = new Map();
  for (const { s, rule, f } of found) {
    if (!rule.threshold.peer || !isNum(f.measured)) continue;
    const m = values.get(rule.id) ?? new Map();
    m.set(s.key, Math.max(m.get(s.key) ?? -Infinity, f.measured));
    values.set(rule.id, m);
  }
  // A screen's peers: other recorded screens of its archetype (declared, or a table's `data`: an inferred one has
  // none), at the same width and theme; for a count, also of a similar size (elements within ×2, when both counted).
  const [widthOf, themeOf] = [(k) => k.split("|")[1], (k) => k.split("|")[2]];
  const groupOf = (s) => (arch.get(s.key).inferred ? [s.key] : [...arch.entries()].filter(([k, a]) => !a.inferred && a.name === arch.get(s.key).name && widthOf(k) === widthOf(s.key) && themeOf(k) === themeOf(s.key)).map(([k]) => k));
  const sizes = new Map(screens.map((s) => [s.key, elementsOf(s)]));
  const similar = (a, b) => !isNum(sizes.get(a)) || !isNum(sizes.get(b)) || (Math.max(sizes.get(a), sizes.get(b)) <= 2 * Math.min(sizes.get(a), sizes.get(b)));
  const shown = new Set();
  let unwitnessed = 0;
  const rows = [];
  const seen = new Set();
  const push = (r) => {
    const id = `${r.journey}\n${r.rule}\n${r.screen}\n${r.key}`;
    if (!seen.has(id)) (seen.add(id), rows.push(r));
  };
  for (const { s, rule, f } of found) {
    const a = arch.get(s.key);
    const group = groupOf(s);
    const { band, shown: why } = bandOf(bar, a, rule.metric, s.width);
    if (why) shown.add(why);
    const base = { journey: s.journey, rule: rule.id, class: rule.class, screen: rowScreen(s, rule), key: f.key, measured: f.measured, cost: null, confirmed: null };
    if (rule.threshold.peer) {
      const mine = values.get(rule.id) ?? new Map();
      const others = group.filter((k) => k !== s.key && mine.has(k) && similar(k, s.key));
      if (others.length < PEERS_AT_LEAST || !isNum(f.measured)) continue;
      // The median of the peers (the lower middle: a value one of them measured), never the leanest one.
      const sorted = others.map((k) => mine.get(k)).sort((x, y) => x - y);
      const best = sorted[Math.floor((sorted.length - 1) / 2)];
      const [ratio, plus] = rule.threshold.peer;
      let expected = round(Math.max(best * ratio, best + plus));
      if (!(f.measured > expected)) continue;
      // Any band of the archetype, thin too: a screen within the outside median is never a row.
      const any = anyBand(bar, a, rule.metric, s.width);
      if (any && !(f.measured > any.p50)) continue;
      const witnesses = [{ kind: "peer", value: best, from: `the median of ${others.length} peer screens` }];
      if (band) {
        const limit = band[rule.threshold.band ?? "p90"];
        if (!(f.measured > limit)) continue;
        expected = round(Math.max(expected, limit));
        witnesses.push({ kind: "band", value: limit, from: `${a.name} ${rule.threshold.band ?? "p90"}` });
      }
      push({ ...base, expected, witnesses });
      continue;
    }
    if (rule.class !== "bar") {
      push({ ...base, expected: f.expected, witnesses: [] });
      continue;
    }
    // A bar row: the band agreeing, and an internal witness.
    const internal = [];
    const holds = group.filter((k) => k !== s.key && !found.some((x) => x.s.key === k && x.rule.id === rule.id));
    if (group.length >= PEERS_AT_LEAST && holds.length) internal.push({ kind: "peer", value: "holds", from: holds.sort()[0] });
    const frame = frameWitness(rule, f.measured, cfg, bar);
    if (frame) internal.push(frame);
    // The screen's own number (a record made before the probes carried it: the row's, when a number).
    const own = screenMetric(s, rule.metric) ?? (isNum(f.measured) ? f.measured : null);
    if (!band || !bandAgrees(rule.threshold, own, band) || !internal.length) {
      unwitnessed += 1;
      continue;
    }
    push({ ...base, expected: f.expected, witnesses: [{ kind: "band", value: "max" in rule.threshold ? band.p90 : "min" in rule.threshold ? band.p10 : `${band.p10}-${band.p90}`, from: `${a.name} ${rule.metric}` }, ...internal] });
  }

  // Efficiency: each journey's explorer path against the best known held path.
  const state = readTasteState(main);
  const paths = explorerPaths(main, runId);
  const held = heldPaths(main);
  const journeys = {};
  const ids = [...new Set([...screens.map((s) => s.journey), ...paths.keys()])].sort();
  // pathCost's geometry: one M a goal step of the journey's map (every step names its goal), no replay boxes (Kieras'
  // mean P), so an explorer's path and the best path of one journey are priced alike.
  let mapped = [];
  try {
    mapped = readJourneys(main)?.journeys ?? [];
  } catch {
    mapped = [];
  }
  const geometryOf = (id) => {
    const j = mapped.find((x) => x.id === id);
    return j ? { goals: j.steps.length, targets: [] } : { targets: [] };
  };
  const costOf = (list, id) => {
    try {
      const c = pathCost(list, geometryOf(id));
      return isObj(c) && [c.actions, c.typed, c.modals, c.fitts_bits, c.klm_s].every(isNum) ? c : null;
    } catch {
      return null;
    }
  };
  for (const id of ids) {
    const mine = screens.filter((s) => s.journey === id);
    const entry = state.journeys[id] ?? { judged: null, best: null, rows: {} };
    const heldList = held.get(id);
    const heldCost = heldList ? costOf(heldList, id) : null;
    if (heldCost && (!entry.best || heldCost.actions < entry.best.actions || pathSha(heldList) === entry.best.pathSha)) entry.best = { run: runId, actions: heldCost.actions, klm_s: round(heldCost.klm_s), pathSha: pathSha(heldList) };
    const list = paths.get(id);
    const bestList = entry.best && heldList && pathSha(heldList) === entry.best.pathSha ? heldList : null;
    const cost = list ? costOf(bestList ? pricedLike(list, bestList) : list, id) : null;
    // A figure nothing measured is null (the scorecard prints `-`), never 0: recovery counts the fields lost (one
    // states.recovery row each) only where a form case ran; Fitts' bits need the replay's target boxes.
    const recovery = mine.some((s) => isObj(s.ease) && Array.isArray(s.ease.recovery)) ? rows.filter((r) => r.journey === id && r.rule === "states.recovery").length : null;
    const boxes = (geometryOf(id).targets ?? []).length > 0;
    journeys[id] = { screens: new Set(mine.map((s) => s.key)).size, efficiency: cost ? { actions: cost.actions, best: entry.best ? entry.best.actions : null, klm_s: round(cost.klm_s), typed: cost.typed, fitts_bits: boxes ? round(cost.fitts_bits) : null, modals: cost.modals, wait_ms: waitOf(mine), recovery } : null };
    const first = [...mine].sort((x, y) => x.t - y.t)[0];
    if (cost && entry.best && first && pathSha(list) !== entry.best.pathSha) {
      const witnesses = [{ kind: "peer", value: entry.best.actions, from: `best path ${entry.best.run}` }];
      const more = round(cost.klm_s - entry.best.klm_s);
      const actions = rules.get("efficiency.actions");
      const klm = rules.get("efficiency.klm");
      const base = { journey: id, screen: first.key, key: id, witnesses, cost: more > 0 ? more : null, confirmed: null };
      // Information only until proven (the phase-end review): the figures are shown, an efficiency row is never made.
      if (actions && !actions.info && !off.has(actions.id) && entry.best.actions >= 1 && cost.actions >= actions.threshold.ratio * entry.best.actions) push({ ...base, rule: actions.id, class: actions.class, measured: cost.actions, expected: actions.threshold.ratio * entry.best.actions });
      if (klm && !klm.info && !off.has(klm.id) && more >= klm.threshold.plus_s) push({ ...base, rule: klm.id, class: klm.class, measured: round(cost.klm_s), expected: round(entry.best.klm_s + klm.threshold.plus_s) });
    }
    state.journeys[id] = { ...entry, judged: runId };
  }

  // Two cycles are a cross-screen row's two visits; an earlier judge of this run keeps its confirmations, and the rows a
  // replay measured first (`probe`), which no recorded screen holds, with what its replays measured already.
  const prior = readJudge(main, runId);
  const before = new Map((prior?.rows ?? []).map((r) => [`${r.journey}\n${r.rule}\n${r.screen}\n${r.key}`, r.confirmed]));
  for (const r of prior?.rows ?? []) if (typeof r.probe === "string" && rules.has(r.rule) && !off.has(r.rule)) push({ journey: r.journey, rule: r.rule, class: r.class, screen: r.screen, key: r.key, measured: r.measured, expected: r.expected, witnesses: [], cost: null, probe: r.probe });
  // One probe a journey with a path: a replay to its last recorded screen that measures first what the walk does not.
  const probes = ids.filter((id) => paths.has(id) && screens.some((s) => s.journey === id)).map((id, i) => ({ ref: `p${i + 1}`, journey: id, at: screens.filter((s) => s.journey === id).sort((x, y) => x.t - y.t).at(-1).key }));
  const earlier = previousJudge(main, runId);
  // The Curator's leads, when its return validates, are measured first: the rows they name take the first numbers, so
  // a confirmation run in row order under the pass's budget replays them before the rest.
  const lead = curatorLeads(main, runId, bar);
  const led = (r) => lead.leads.some((l) => l.rule === r.rule && l.screen === r.screen);
  // Rows in confirmation groups (one replay a journey's screen), numbered group by group: the groups by their candidate
  // severity (S3 first), then cost, then a Curator lead among them; inside a group by rule and key.
  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const groups = new Map();
  for (const r of rows) {
    const g = groupOfRow(r, rules.get(r.rule));
    const x = groups.get(g) ?? { rank: 9, cost: -1, led: false, first: r };
    x.rank = Math.min(x.rank, severityOf(r) === "S3" ? 0 : 1);
    x.cost = Math.max(x.cost, isNum(r.cost) ? r.cost : -1);
    x.led = x.led || led(r);
    groups.set(g, x);
  }
  const stat = (r) => groups.get(groupOfRow(r, rules.get(r.rule)));
  rows.sort((x, y) => {
    const a = stat(x), b = stat(y);
    return a.rank - b.rank || b.cost - a.cost || Number(b.led) - Number(a.led) || cmp(a.first.journey, b.first.journey) || cmp(a.first.screen, b.first.screen) || cmp(groupOfRow(x, rules.get(x.rule)), groupOfRow(y, rules.get(y.rule))) || cmp(x.rule, y.rule) || cmp(x.key, y.key);
  });
  const out = rows.map((r, i) => {
    const id = `${r.journey}\n${r.rule}\n${r.screen}\n${r.key}`;
    const again = crossScreen(rules.get(r.rule)) && earlier.has(id) ? true : null;
    return { row: `t${i + 1}`, journey: r.journey, rule: r.rule, class: r.class, screen: r.screen, key: r.key, measured: r.measured, expected: r.expected, witnesses: r.witnesses, cost: r.cost, confirmed: before.get(id) ?? again, ...(r.probe ? { probe: r.probe } : {}) };
  });
  for (const r of out) if (r.confirmed === true) keepConfirmed(state, r, runId);
  fs.mkdirSync(tasteDir(main, runId), { recursive: true, mode: 0o700 });
  writePrivate(judgeFile(main, runId), { version: 1, run: runId, bar: bar.version, rows: out, journeys, probes, probed: isObj(prior?.probed) ? prior.probed : { media: [], states: [] } });
  const brief = curatorBrief(runId, bar, screens, arch, out);
  writePrivate(path.join(liveDir(main), runId, BRIEF_FILE), brief);
  writeTasteState(main, state);
  spendTaste(main, runId, "judge", now() - t0);

  const by = (c) => out.filter((r) => r.class === c).length;
  const lines = [`taste judge ${runId}: ${screens.length} screens recorded, ${out.length} rows (implicit ${by("implicit")}, derived ${by("derived")}, bar ${by("bar")}), taste-bar ${bar.version}`];
  if (unwitnessed) lines.push(`not rows: ${unwitnessed} beyond the bar without the corpus band and an internal witness`);
  if (info) lines.push(`information: ${info} findings of information rules (never rows)`);
  if (shown.size) lines.push(`bands shown only: ${shown.size}`);
  const stale = staleBands(bar, now());
  if (stale.length) lines.push(`stale bands: ${stale.map((x) => `${x.archetype} (calibrated ${x.calibrated})`).join(", ")}: over ${STALE_MONTHS} months old; they still witness, and a later sapu release recalibrates them`);
  if (lead.fault) lines.push(`leads: the Curator's return of ${lead.run} is out of shape: its leads are not used`);
  else if (lead.leads.length) lines.push(`leads: ${out.filter(led).length} row(s) named by the ${lead.leads.length} lead(s) of ${lead.run}'s Curator come first`);
  if (failed) lines.push(`harness: a probe's rules failed ${failed} times`);
  if (bad) lines.push(`harness: ${bad} recorded screens of another shape skipped`);
  // A screen key every visit of which still showed a loader after the wait: no shot, so the Curator cannot judge it.
  const settled = new Set(screens.map((s) => s.key));
  const neverSettled = [...new Set(recorded.filter((s) => s.unsettled === true && !settled.has(s.key)).map((s) => s.key))];
  if (neverSettled.length) lines.push(`never settled: ${neverSettled.length} screen(s) still showed a loader on every visit: no shot taken, so the Curator cannot judge them`);
  const secrets = loadLive(main).secrets ?? {};
  if (out.length) lines.push(fence(out.map(rowLine).join("\n"), { secrets }).body);
  if (probes.length) lines.push(`probes: ${probes.map((p) => `${p.ref} ${p.journey}`).join(", ")}: each replays its journey once to measure first what the walk does not (dark parity, reduced motion, a refused form, a failed load)`);
  lines.push(`brief: ${BRIEF_FILE}: ${brief.screens.length} screens, ${brief.screens.reduce((n, x) => n + x.titles.length, 0)} title keys, ${brief.read.length} shots to read`);
  return { code: 0, lines, masked: true };
}

/** A row in words (page text: printed only inside a fence). */
const rowLine = (r) => `${r.row} ${r.journey} ${r.rule} ${r.class} ${r.screen} key=${r.key} measured=${r.measured} expected=${r.expected ?? "-"} witnesses=${r.witnesses.map((w) => `${w.kind}:${w.value}@${w.from}`).join(",") || "-"}${r.confirmed === true ? " confirmed" : r.confirmed === false ? " not-confirmed" : ""}${r.probe ? ` first-measured-in=${r.probe}` : ""}`;

/** The rows of the newest earlier run's judge.json, by identity. */
function previousJudge(main, runId) {
  let names = [];
  try {
    names = fs.readdirSync(liveDir(main)).filter((n) => RUN_ID.test(n) && n < runId).sort();
  } catch {
    names = [];
  }
  for (const n of names.reverse()) {
    const j = readJudge(main, n);
    if (j) return new Set(j.rows.map((r) => `${r.journey}\n${r.rule}\n${r.screen}\n${r.key}`));
  }
  return new Set();
}

/** A confirmed row kept in `state` under its title key (queued until filed; an existing row keeps its state, issue and first run). */
function keepConfirmed(state, r, runId) {
  const j = state.journeys[r.journey] ?? { judged: null, best: null, rows: {} };
  const k = titleKey(r.rule, r.screen);
  const had = j.rows[k];
  j.rows[k] = had ? { ...had, last: runId } : { rule: r.rule, screen: r.screen, class: r.class, severity: severityOf(r), state: "queued", issue: null, first: runId, last: runId };
  state.journeys[r.journey] = j;
}

// ---------------------------------------------------------------------------------------------------
// The confirmation replay (its in-daemon sink: argus-live-tastesink.mjs).

/** Was row `row` measured again by `measured` (the sink's)? A peer-count row: a row of its key beyond its expected; any other: a row of its key. */
function remeasured(row, measured, rule) {
  const mine = measured.rows.filter((r) => r.key === row.key && (r.rule === undefined || r.rule === row.rule));
  if (rule.threshold.peer) return mine.some((r) => isNum(r.measured) && isNum(row.expected) && r.measured > row.expected);
  return mine.length > 0;
}

/**
 * `taste confirm <row>` → `{code, lines, masked}`: judge row `ref` (`t<k>`) of the lock's run replayed in slot `r` on a
 * fresh instance (runOnce in path mode, its records under `<run>/smoke/taste-<row>/`) and measured again; the result
 * written back to judge.json (`confirmed` true or false) and a confirmed row kept in taste-state.json (`queued`). A
 * screen row replays the journey's explorer path through the confirm sink, its prefix only (runOnce's `until`: the
 * replay ends at the step that reached the screen and measured it); an efficiency row replays the journey's
 * best known path (the suite's, by its sha): it is confirmed only when that path no longer holds — while it holds, the
 * longer path was the explorer's detour. A cross-screen row is confirmed by the next cycle's judge, never a replay.
 * A screen group's replay, and a probe's (`p<k>`: its journey's path to its last recorded screen), also measure first
 * what the walk never does (probePlan, confirmSink's `probe`): each row found is added to judge.json with the next
 * free number and `probe: <ref>`, and stays a candidate until its own `taste confirm` measures it again. Exit 0 when
 * the replay decided (or a probe reached its screen, or had nothing left to measure), 2 when the harness failed or the
 * screen was never reached (`confirmed` left null). A plain replay (not an armed one) whose path broke (exit 3, `PATH
 * broke step=<n>`) is cached for the cycle by (journey, mode, the path's sha) with the pages it passed: a later row of
 * that path whose screen it never passed answers `not decided (…, from <ref>'s replay)` at once, with that replay's
 * HARNESS line; a path that held without the screen is cached for that screen. A harness failure (exit 2) is never
 * cached. The first line ends with the budget the confirm took and what the pass has left (budgetNote). Refused: no cycle, a row of another shape or not in the judge, the
 * taste pass's time spent (TASTE_BUDGET_MS), no path.
 */
export async function tasteConfirm(main, ref, { once = runOnce, now = Date.now } = {}) {
  const t0 = now();
  const lock = readLock(main);
  if (!lock) throw new Error("refused: no journey cycle is running");
  const runId = lock.runId;
  if (tasteOff(loadTaste(main).taste)) throw new Error(`refused: taste confirm: ${PASS_OFF}`);
  if (typeof ref !== "string" || !/^[tp][1-9][0-9]{0,4}$/.test(ref)) throw new Error(`refused: taste confirm: ${typeof ref === "string" && /^[\x21-\x7e]{1,20}$/.test(ref) ? ref : "that"} is not a judge row (t<k>) or probe (p<k>)`);
  const judge = readJudge(main, runId);
  if (!judge) throw new Error(`refused: taste confirm: cycle ${runId} has no judge rows (taste judge first)`);
  const probe = ref.startsWith("p") ? (Array.isArray(judge.probes) ? judge.probes : []).find((p) => isObj(p) && p.ref === ref) : null;
  if (ref.startsWith("p") && !probe) throw new Error(`refused: taste confirm: no probe ${ref} in cycle ${runId}'s judge`);
  const row = probe ? null : judge.rows.find((r) => r.row === ref);
  if (!probe && !row) throw new Error(`refused: taste confirm: no row ${ref} in cycle ${runId}'s judge`);
  const bar = loadBar();
  const rule = row ? bar.rules.find((r) => r.id === row.rule) : null;
  if (row && !rule) throw new Error(`refused: taste confirm: ${ref}'s rule is not in taste-bar ${bar.version}`);
  if (rule && crossScreen(rule)) throw new Error(`refused: taste confirm: ${row.rule} compares the cycle's screens: the next cycle's judge confirms it, not a replay`);
  if (tasteSpent(main, runId) >= TASTE_BUDGET_MS) throw new Error("refused: taste confirm: the taste pass's time this cycle is spent");
  // Its confirmation group: the undecided rows one replay measures with it (the rows of its journey's screen; else it alone).
  const rulesById = new Map(bar.rules.map((r) => [r.id, r]));
  const group = !row ? [] : groupable(rule) ? judge.rows.filter((r) => r.row === ref || (r.confirmed === null && groupOfRow(r, rulesById.get(r.rule)) === groupOfRow(row, rule))) : [row];
  const journey = row ? row.journey : probe.journey;
  const cfg = { ...(loadTaste(main).taste ?? {}), tokens: laneTokens(main) };
  // What the replay measures first: a probe's, or a screen group's on its prefix (never an armed, driven or efficiency row's).
  const plan = !row || groupable(rule) ? probePlan({ journey, at: row ? row.screen : probe.at, records: readScreens(main, runId).screens.filter((s) => s.unsettled !== true), judge, cfg }) : null;
  if (probe && !plan) return { code: 0, lines: [`taste confirm ${ref}: nothing to measure first (each recorded screen of ${journey} was measured) ${budgetNote(main, runId, now() - t0)}`], masked: false };
  const state = readTasteState(main);
  let confirmed = null;
  let said;
  let sink = null;
  /** Each group row's verdict once the replay measured: [row, confirmed, said]. */
  let decided = [];
  let replay = [];
  let took = 0;
  /** The replay's own HARNESS line (runOnce's, masked by it), carried into the answer. */
  const ran = (r) => ((replay = (Array.isArray(r.lines) ? r.lines : []).filter((l) => /^HARNESS: /.test(l)).slice(-1)), r);
  try {
    if (rule && rule.family === "efficiency") {
      const best = (state.journeys[row.journey] ?? {}).best;
      const list = best ? [...heldPaths(main)].map(([, l]) => l).find((l) => pathSha(l) === best.pathSha) : null;
      if (!list) throw new Error(`refused: taste confirm: the best path of ${row.journey} is not in the suite`);
      const r = ran(await once(main, null, { path: { id: `taste-${ref}`, list } }));
      if (r.code === 0) [confirmed, said] = [false, "the best path still holds: the longer path was the explorer's detour"];
      else if (r.code === 3) [confirmed, said] = [true, "the best path no longer holds"];
      else said = "harness: the best path's replay failed";
    } else {
      const list = explorerPaths(main, runId).get(journey);
      if (!list) throw new Error(`refused: taste confirm: journey ${journey} returned no path to replay`);
      const [screenAt, sha, mode] = [row ? row.screen : probe.at, pathSha(list), row ? "row" : "probe"];
      let routes = [];
      try {
        routes = JSON.parse(fs.readFileSync(path.join(main, ".argus/journeys.json"), "utf8")).journeys.flatMap((j) => j.steps.map((s) => s.route)).filter((x) => typeof x === "string");
      } catch {
        routes = [];
      }
      const live = loadLive(main).config ?? {};
      const planned = confirmSink(group, { routes, settleMs: live.settle_ms ?? 10_000, bar, cfg, prohibited: live.prohibited ?? [], probe: plan });
      // A plain replay (never an armed one: its fault changes the page) of this path that ended before this screen earlier in the cycle answers for it: no second replay.
      const hit = planned.arm ? null : replayFailed(main, runId, journey, mode, sha, screenAt);
      if (hit) {
        said = `${hit.said}, from ${hit.ref}'s replay`;
        replay = typeof hit.harness === "string" ? [hit.harness] : [];
      } else {
        sink = planned;
        // A prefix replay: the path runs to the step that reached the screen and measured it, never past it.
        const r = ran(await confirming(sink, () => once(main, null, { path: { id: `taste-${ref}`, list }, until: () => sink.measured !== null })));
        if (!sink.measured) {
          const broke = (Array.isArray(r.lines) ? r.lines : []).map((l) => /^PATH broke step=(\d+) kind=\S+$/.exec(l)).find(Boolean);
          said = broke ? `harness: the path broke at step ${broke[1]} before the screen` : r.code === 2 ? "harness: the replay failed before the screen" : "harness: the replay never reached the screen";
          // Cached: a broken path (for every screen it never passed) or a path that held without the screen; never a harness failure (a flaky instance is retried).
          const shape = broke ? { broke: Number(broke[1]), seen: [...sink.seen] } : r.code === 0 || r.code === 3 ? { screen: screenAt } : null;
          if (!sink.arm && shape) noteReplayFailed(main, runId, { journey, mode, sha, ref, said, harness: replay[0] ?? null, ...shape });
        } else if (!row) [confirmed, said] = [true, "measured first"];
        else if (sink.measured.rows === null) said = "harness: the rule's expression failed on the screen";
        else {
          decided = group.map((g) => (remeasured(g, sink.measured, rulesById.get(g.rule)) ? [g, true, "measured again"] : [g, false, "not measured again: the screen holds the rule"]));
          [, confirmed, said] = decided.find(([g]) => g.row === ref);
        }
      }
    }
  } finally {
    took = now() - t0;
    spendTaste(main, runId, "confirm", took);
  }
  if (row && confirmed !== null && !decided.length) decided = [[row, confirmed, said]];
  const first = sink ? firstRows({ ref, journey, sink, bar, cfg }) : { rows: [], probed: { media: [], states: [] } };
  let added = [];
  if (decided.length || first.rows.length || first.probed.media.length || first.probed.states.length) {
    const fresh = readJudge(main, runId) ?? judge;
    for (const [g, c] of decided) {
      const at = fresh.rows.find((r) => r.row === g.row && r.rule === g.rule && r.key === g.key);
      if (at) at.confirmed = c;
    }
    // A row measured first takes the next free number (none renumbered); one the judge already holds is not added again.
    const idOf = (r) => `${r.journey}\n${r.rule}\n${r.screen}\n${r.key}`;
    const have = new Set(fresh.rows.map(idOf));
    let n = Math.max(0, ...fresh.rows.map((r) => Number(String(r.row).slice(1)) || 0));
    added = first.rows.filter((r) => !have.has(idOf(r))).map((r) => ({ row: `t${(n += 1)}`, ...r }));
    fresh.rows.push(...added);
    const was = isObj(fresh.probed) ? fresh.probed : {};
    fresh.probed = { media: [...new Set([...(was.media ?? []), ...first.probed.media])], states: [...new Set([...(was.states ?? []), ...first.probed.states])] };
    writePrivate(judgeFile(main, runId), fresh);
    if (decided.some(([, c]) => c)) {
      const now = readTasteState(main); // re-read: another verb may have written it while the replay ran
      for (const [g, c] of decided) if (c) keepConfirmed(now, g, runId);
      writeTasteState(main, now);
    }
  }
  const word = (c) => (c === true ? "confirmed" : c === false ? "not confirmed" : "not decided");
  const secrets = loadLive(main).secrets ?? {};
  const others = decided.filter(([g]) => g.row !== ref).map(([g, c, why]) => `taste confirm ${g.row}: ${word(c)} (${why}, in ${ref}'s replay)`);
  const head = `${probe ? `taste confirm ${ref}: ${confirmed ? `measured first (${journey}: ${added.length} new row(s))` : `not decided (${said.replace(/^harness: /, "")})`}` : `taste confirm ${ref}: ${word(confirmed)} (${said.replace(/^harness: /, "")})`} ${budgetNote(main, runId, took)}`;
  const fresh = [...(added.length ? [`first measured in ${ref}'s replay: ${added.map((r) => r.row).join(", ")} (candidates: each confirmed by its own taste confirm)`] : [])];
  const shown = [...decided.map(([g, c]) => ({ ...g, confirmed: c })), ...(row && !decided.length ? [{ ...row, confirmed }] : []), ...added];
  const lines = [head, ...others, ...fresh, ...(said.startsWith("harness: ") ? [said, ...replay] : []), ...(shown.length ? [fence(shown.map(rowLine).join("\n"), { secrets }).body] : [])];
  return { code: confirmed === null ? 2 : 0, lines, masked: true };
}
