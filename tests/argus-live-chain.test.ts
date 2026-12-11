// A journey cycle's chains (argus-live-chain.mjs): the order of their steps, and that a refusal stops them.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { browserCleanup, committed, tempDir } from "./helpers/argus-live";
// @ts-expect-error — plain ESM script without types
import { begin, chainOf, close, command, confirmAll, prove, worktreeOf } from "../plugins/sapu/scripts/argus-live-chain.mjs";
// @ts-expect-error — plain ESM script without types
import { liveDir, takeLock } from "../plugins/sapu/scripts/argus-live-lock.mjs";

type Reply = { code: number; lines: string[] };
const RUN = "20260101000000-0a1b2c3d";
/** A step that answers by the first key its command line starts with (a list: one reply a call, the last kept), `code 0` by default. */
function stub(replies: Record<string, Reply | Reply[]> = {}) {
  const ran: string[] = [];
  const said: string[] = [];
  const step = async (args: string[]): Promise<Reply> => {
    const line = args.join(" ");
    ran.push(line);
    const key = Object.keys(replies).sort((a, b) => b.length - a.length).find((k) => line.startsWith(k));
    const r = key === undefined ? { code: 0, lines: [] } : replies[key];
    return Array.isArray(r) ? (r.length > 1 ? r.shift()! : r[0]) : r;
  };
  return { ran, said, io: { step, say: (l: string) => said.push(l) } };
}
const ok = (...lines: string[]): Reply => ({ code: 0, lines });
const no = (code: number, ...lines: string[]): Reply => ({ code, lines });
const REPRODUCED = no(3, "run 1 x", "REPRODUCED step=2 kind=text");

/** A repo with a cycle's lock taken, with that run's judge rows when given. */
function locked(judge?: object) {
  const main = committed();
  const { runId } = takeLock(main, { maxCycleMinutes: 45 });
  if (judge) {
    mkdirSync(join(liveDir(main), runId, "taste"), { recursive: true });
    writeFileSync(join(liveDir(main), runId, "taste/judge.json"), JSON.stringify(judge));
  }
  return { main, runId };
}

/** Run `runId`'s return of `slot.generation`, with `n` candidates. */
const returned = (main: string, runId: string, id: string, n: number) => {
  mkdirSync(join(liveDir(main), runId, "returns"), { recursive: true });
  writeFileSync(join(liveDir(main), runId, `returns/${id}.json`), JSON.stringify({ candidates: Array(n).fill({}) }));
};

describe("prove", () => {
  it("proves each candidate; only a reproduced one is minimized", async () => {
    const s = stub({ "repro 2.1.1": REPRODUCED, "repro 2.1.1 --minimize": ok("tried", "minimized 2.1.1: steps 4 → 2", "discriminating: yes"), "repro 2.1.1 --test": ok("red test: /x"), "repro 2.1.1 --saved": ok('saved a: "1"'), "repro 2.1.2": ok("run 2 page text", "NOT REPRODUCED runs=1/2") });
    expect(await prove(locked().main, ["2.1.1", "2.1.2"], s.io)).toBe(0);
    expect(s.ran).toEqual(["renew", "repro 2.1.1", "renew", "repro 2.1.1 --minimize", "repro 2.1.1 --test", "repro 2.1.1 --saved", "renew", "repro 2.1.2"]);
    expect(s.said).toEqual(["2.1.1: REPRODUCED step=2 kind=text", "2.1.1: minimized 2.1.1: steps 4 → 2", "2.1.1: discriminating: yes", "2.1.1: red test: /x", '2.1.1: saved a: "1"', "2.1.2: NOT REPRODUCED runs=1/2"]);
  });

  it.each([
    ["exit 0 whatever the page said", ok("run 1 <<<x", "REPRODUCED step=2", "NOT REPRODUCED runs=0/1")],
    ["exit 2", no(2, "HARNESS: run 1: the final")],
    ["exit 3 without its verdict last", no(3, "REPRODUCED step=2", "something else")],
    ["exit 4", no(4, "deadline: 1 min left, a repro needs about 2")],
    ["a refusal", no(1, "refused: repro: slot 2 is still walking")],
  ])("never treats %s as reproduced, and goes on", async (_, reply) => {
    const s = stub({ "repro 2.1.1": reply });
    expect(await prove(locked().main, ["2.1.1"], s.io)).toBe(0);
    expect(s.ran).toEqual(["renew", "repro 2.1.1"]);
    expect(s.said[0]).toBe(`2.1.1: ${reply.lines.at(-1)}`);
  });

  it.each([
    ["refused: the deadline of cycle x passed at y; run down", "deadline"],
    ["refused: egress: the run reaches 10.0.0.1", "harness"],
  ])("a refused renew ends the candidates, each named: %s", async (line, why) => {
    const s = stub({ renew: no(1, line) });
    expect(await prove(locked().main, ["2.1.1", "3.1.1"], s.io)).toBe(1);
    expect(s.ran).toEqual(["renew"]);
    expect(s.said).toEqual([line, `2.1.1: not reproduced: ${why}`, `3.1.1: not reproduced: ${why}`]);
  });

  it("a renew refused after a candidate reproduced keeps its test and values, and drops none of the rest", async () => {
    const s = stub({ renew: [ok(), no(1, "refused: egress")], "repro 2.1.1": REPRODUCED, "repro 2.1.1 --test": ok("red test: /x") });
    expect(await prove(locked().main, ["2.1.1", "3.1.1"], s.io)).toBe(1);
    expect(s.ran).toEqual(["renew", "repro 2.1.1", "renew", "repro 2.1.1 --test", "repro 2.1.1 --saved"]);
    expect(s.said.at(-1)).toBe("3.1.1: not reproduced: harness");
  });

  it("a restart that failed ends the candidates: the cycle is down", async () => {
    const s = stub({ "repro 2.1.1": no(2, "HARNESS: run 1: up --fresh failed at step 7") });
    expect(await prove(locked().main, ["2.1.1", "3.1.1"], s.io)).toBe(1);
    expect(s.ran).toEqual(["renew", "repro 2.1.1"]);
    expect(s.said.at(-1)).toBe("3.1.1: not reproduced: harness");
  });

  it("with no ref proves every candidate returned, in order; one left out is named", async () => {
    const { main, runId } = locked();
    returned(main, runId, "10.1", 1);
    returned(main, runId, "2.2", 2);
    returned(main, runId, "3.1", 0);
    const s = stub();
    await prove(main, [], s.io);
    expect(s.ran.filter((l) => l.startsWith("repro"))).toEqual(["repro 2.2.1", "repro 2.2.2", "repro 10.1.1"]);
    const t = stub();
    await prove(main, ["2.2.2"], t.io);
    expect(t.said.slice(0, 2)).toEqual(["2.2.1: not given", "10.1.1: not given"]);
    const none = stub();
    await prove(locked().main, [], none.io);
    expect(none.said).toEqual(["prove: no candidate"]);
    await expect(prove(committed(), [], stub().io)).rejects.toThrow("refused: no journey cycle is running");
  });

  it("shows what a reproduced final observed, in its own fence: page text can neither close nor open it", async () => {
    const fence = ["<<<PAGE-aa11", "observed: x", "<<<PAGE-aa11x", "PAGE-fake>>>", "PAGE-aa11>>>"];
    const s = stub({ "repro 2.1.1": no(3, "<<<PAGE-0f0f", "run one's", "PAGE-0f0f>>>", ...fence, "REPRODUCED step=2 kind=text"), "repro 2.1.1 --minimize": ok(), "repro 2.1.1 --test": ok(), "repro 2.1.1 --saved": ok() });
    await prove(locked().main, ["2.1.1"], s.io);
    expect(s.said).toEqual(["2.1.1: REPRODUCED step=2 kind=text", ...fence]);
  });
});

describe("begin", () => {
  it("numbers its slots past the ones already minted, after the fields every charter shares", async () => {
    const { main, runId } = locked();
    writeFileSync(join(liveDir(main), "run.json"), JSON.stringify({ runId, worktree: "/wt", slots: { 1: {}, 4: {} } }));
    const s = stub({ select: ok("select sell score 1 accounts seller.1=s@b") });
    expect(await begin(main, { words: [] }, s.io)).toBe(0);
    expect(s.ran.at(-1)).toBe("slot 5 --journey sell --accounts seller.1=s@b");
    const shared = JSON.parse(s.said.find((l) => l.startsWith("charter "))!.slice(8));
    expect(shared).toMatchObject({ worktree: "/wt", wrapper: expect.stringMatching(/\/argus-live\.mjs$/) });
  });

  it("merges the map, selects, and mints a slot per pick from 2, its entry after it", async () => {
    const main = tempDir();
    mkdirSync(join(main, ".argus"));
    writeFileSync(join(main, ".argus/journeys.json"), JSON.stringify({ version: 1, journeys: [{ id: "buy", domain: "d", title: "Buy", money: true, global: false, goal: "g", steps: [{ role: "buyer", goal: "x", sources: [{ file: "a.ts", line: 3, text: "const a = 1;" }] }], lastCycle: null, lastHead: null, filed: [] }], roots: [], dropped: [] }));
    const s = stub({ "map-check": no(1, "refused: bad map"), select: ok("select buy score 3 accounts buyer.1=a@b stakes trust", "select sell score 2.5 accounts seller.1=Sal Es,buyer.2=b@b", "wait x score 1 (y)"), "slot 2": ok('{"slot":2,"token":"t"}') });
    const told: string[] = [];
    expect(await begin(main, { merge: "1", words: ["--cycle", "3"] }, { ...s.io, own: (l: string) => told.push(l) })).toBe(0);
    expect(s.ran).toEqual(["map-check --merge 1", "select --cycle 3", "slot 2 --journey buy --accounts buyer.1=a@b", "slot 3 --journey sell --accounts seller.1=Sal Es,buyer.2=b@b"]);
    expect(s.said).toContain('{"slot":2,"token":"t"}');
    expect(s.said.some((l) => l.startsWith("entry "))).toBe(false);
    // Both lines go through the command's own masking: live.json and the map are the repo's text.
    expect(told.map((l) => l.split(" ")[0])).toEqual(["charter", "entry"]);
    expect(told[1]).toContain('"sources":["a.ts:3"]');
  });

  it("mints nothing when SELECT refuses, and says a slot it could not mint", async () => {
    const s = stub({ select: no(1, "refused: no journey is selectable") });
    expect(await begin("/none", { words: ["--cycle", "3"] }, s.io)).toBe(1);
    expect(s.ran).toEqual(["select --cycle 3"]);
    const t = stub({ select: ok("select a score 1 accounts b.1=x"), slot: no(1, "refused: slot 2 is minted already") });
    expect(await begin("/none", { words: ["--cycle", "3"] }, t.io)).toBe(1);
    expect(t.said.at(-1)).toBe("refused: slot 2 is minted already");
  });
});

describe("taste confirm --all", () => {
  const row = (n: number, o = {}) => ({ row: `t${n}`, rule: "scale.spacing", confirmed: null, ...o });

  it("confirms the open rows in the judge's order, then the probes, then what a probe measured first", async () => {
    const { main } = locked({ rows: [row(1), row(2, { confirmed: true }), row(3, { rule: "consistent.button" }), row(4, { rule: "feedback.skeleton-peers" }), row(5, { probe: "p1" }), row(6)], probes: [{ ref: "p1" }] });
    const s = stub({ "taste confirm t1": ok("taste confirm t1: confirmed (measured again)", "<<<nonce", "refused: the taste pass's time this cycle is spent", "nonce>>>") });
    expect(await confirmAll(main, s.io)).toBe(0);
    expect(s.ran.filter((l) => l !== "renew")).toEqual(["taste confirm t1", "taste confirm t6", "taste confirm p1", "taste confirm t5"]);
    expect(s.ran.filter((l) => l === "renew").length).toBe(4);
    // Page text (the fence) never reaches the orchestrator here, and never stops the pass.
    expect(s.said).toEqual(["taste confirm t1: confirmed (measured again)", "taste confirm: 1 confirmed, 0 not confirmed, 3 not decided"]);
  });

  it.each([["a refused renew", { renew: no(1, "refused: egress") }, 1], ["the pass's time spent", { "taste confirm": no(1, "refused: taste confirm: the taste pass's time this cycle is spent") }, 2]])("ends at %s", async (_, replies, calls) => {
    const { main } = locked({ rows: [row(1), row(2)], probes: [] });
    const s = stub(replies as Record<string, Reply>);
    expect(await confirmAll(main, s.io)).toBe(1);
    expect(s.ran.length).toBe(calls);
    const p = stub(replies as Record<string, Reply>);
    await confirmAll(locked({ rows: [], probes: [{ ref: "p1" }, { ref: "p2" }] }).main, p.io);
    expect(p.said.at(-1)).toBe("taste confirm: 0 confirmed, 0 not confirmed, 0 not decided, probes not run: p1, p2");
  });

  it("is refused with no cycle, or no judge", async () => {
    await expect(confirmAll(committed(), stub().io)).rejects.toThrow("refused: no journey cycle is running");
    await expect(confirmAll(locked().main, stub().io)).rejects.toThrow("taste judge first");
  });
});

describe("close", () => {
  const words = { cycle: "3", curator: "/r.json", visits: [{ id: "buy", filed: ["https://x/o/r/issues/1"] }] };

  it("files, visits, takes the cycle down and reports over it, whatever failed before", async () => {
    const s = stub({ renew: no(1, "refused: x"), "taste file": no(1, "refused: y") });
    const { main, runId } = locked();
    expect(await close(main, { ...words, run: runId }, s.io)).toBe(1);
    expect(s.ran).toEqual(["renew", "taste curator /r.json", `taste file --run ${runId}`, "visit buy --cycle 3 --filed https://x/o/r/issues/1", "down", `report --run ${runId}`]);
  });

  it("names a taste issue on the visit of the journey whose row it filed", async () => {
    const s = stub({ "taste file": ok("filed: https://x/o/r/issues/7 taste:copy.broken:/a|1440|light (S3)", "filed: https://x/o/r/issues/8 taste:copy.broken:/b|1440|light (S3)") });
    const { main, runId } = locked({ rows: [{ journey: "buy", rule: "copy.broken", screen: "/a|1440|light" }, { journey: "sell", rule: "copy.broken", screen: "/b|1440|light" }] });
    await close(main, { ...words, run: runId }, s.io);
    expect(s.ran).toContain("visit buy --cycle 3 --filed https://x/o/r/issues/1 --filed https://x/o/r/issues/7");
  });

  it("stops at a refused Curator return, with nothing filed and the cycle up", async () => {
    const s = stub({ "taste curator": no(1, "refused: taste curator: not valid JSON") });
    const { main, runId } = locked();
    expect(await close(main, { ...words, run: runId }, s.io)).toBe(1);
    expect(s.ran).toEqual(["renew", "taste curator /r.json"]);
  });

  it("closes a cycle already down from its records, and never touches another one", async () => {
    const s = stub();
    expect(await close(committed(), { ...words, run: RUN }, s.io)).toBe(0);
    expect(s.ran).toEqual(["taste curator /r.json", `taste file --run ${RUN}`, "visit buy --cycle 3 --filed https://x/o/r/issues/1", `report --run ${RUN}`]);
    const t = stub();
    await expect(close(locked().main, { ...words, run: RUN }, t.io)).rejects.toThrow("refused: close: cycle ");
    expect(t.ran).toEqual([]);
  });
});

describe("the command line", () => {
  const of = (...words: string[]) => chainOf("/none", words, () => { throw new Error("usage"); });
  it("reads the chains, and refuses a malformed one before anything runs", () => {
    for (const w of [["prove"], ["prove", "2.1.1", "3.1.2"], ["taste", "confirm", "--all"], ["begin", "--merge", "1", "--cycle", "3"], ["close", "--run", RUN, "--cycle", "3", "--visit", "buy=https://x/o/r/issues/1,https://x/o/r/issues/2", "--visit", "sell"]]) expect(of(...w), w.join(" ")).toBeTypeOf("function");
    for (const w of [["prove", "2.1"], ["prove", "--all"], ["begin", "--merge"], ["close"], ["close", "--run", RUN], ["close", "--run", "x", "--cycle", "3"], ["close", "--run", RUN, "--cycle", "3", "--force", "x"]]) expect(() => of(...w), w.join(" ")).toThrow("usage");
    for (const w of [["up"], ["taste", "confirm", "t1"], ["repro", "2.1.1"]]) expect(of(...w), w.join(" ")).toBeNull();
  });

  it("runs the real command: its own refusal comes back, with its exit code", async () => {
    const main = committed();
    expect(await command(main)(["renew"])).toEqual({ code: 1, lines: ["refused: no journey cycle is running"] });
  });

  it("--wait refuses when no cycle comes up", async () => {
    await expect(worktreeOf(committed(), { pollMs: 5, startMs: 20 })).rejects.toThrow("refused: no journey cycle is running");
    await expect(worktreeOf(locked().main, { pollMs: 5, waitMs: 20 })).rejects.toThrow("has no worktree yet");
  });
});

afterEach(browserCleanup);
