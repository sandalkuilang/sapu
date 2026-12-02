---
name: journey
description: Use when walking the repo's web app through its real UI as every role its business journeys need, when listing those journeys, or when keeping their committed smoke suite — argus's journey lane, on an isolated instance argus starts itself, never the owner's servers. One invocation = one bounded cycle: the catalog refreshed while the instance comes up, the top journeys walked by sapu:ui-explorer agents, every candidate reproduced two of two by a script before anything is filed. Needs `.argus/live.json` and the argus profile (/sapu:init writes them). Triggers: "/sapu:journey", "run a journey cycle", "walk the workflows as every role", "list the journeys", "/sapu:journey smoke".
---

# JOURNEY — argus's journey lane

A door, not a methodology: a journey cycle is an argus cycle ([SKILL.md](${CLAUDE_PLUGIN_ROOT}/skills/argus/SKILL.md)) with the lane fixed to `journey`, its phases run per [journeys.md](${CLAUDE_PLUGIN_ROOT}/skills/argus/journeys.md). The map's product read says, from the code alone, what the app is for and what its users lose most; it steers every charter, score and report. Its first question on a screen is whether the UI is world-class (easy to use, elegant, modern); working correctly is its floor. Every argus gate holds; this file adds none and loosens none.

**Fast.** Every call re-sends the whole context: send independent tool calls and agent dispatches in one message, chain shell steps in one command (`&&`), read a file once, await background work by its notification, and write one status line per step with nothing between calls. No step and no check is dropped for speed.

**Policy.** First `node "${CLAUDE_PLUGIN_ROOT}/scripts/sapu-contract.mjs" allowed argus`, then `node "${CLAUDE_PLUGIN_ROOT}/scripts/sapu-contract.mjs" allowed journey` (exit 1 on either = stop and quote it). When the policy has `fileIssues: false` or `traces: "none"`, `${CLAUDE_PLUGIN_ROOT}/skills/sapu/policy.md` governs filing and every GitHub write, as it does for argus.

**Step 1** is argus's: read the profile `<profiles>/argus.md` (missing → stop and tell the user to run `/sapu:init`). No `.argus/live.json` → stop and tell the user to run `/sapu:init` with the journey lane enabled.

Run it from the main session only, never inside `/sapu:inspector` or a subagent: the cycle dispatches agents of its own. The orchestrator never removes `labels.needsOwner` (default `argus:needs-owner`) and never closes an issue as not planned: both are the owner's rulings.

**`live <cmd>`** below stands for `node "${CLAUDE_PLUGIN_ROOT}/scripts/argus-live.mjs" <cmd>`, run from the main checkout. `live up`, `live repro` and `live down` run in the background, as journeys.md says.

## Forms

| Form | Does |
|---|---|
| `list` | the catalog only; starts no app. `live map-check --list`: with `refresh: none`, print its catalog and stop. A refresh due (or `refused: no journey is selectable` with one due) → rebuild: `live up --map`, `live slot 1 --map`, one map-mode `sapu:ui-explorer` (journeys.md's map charter), `live map-check --merge 1`, `live down`, then `live map-check --list` and print it |
| `list --rebuild` | `list`, rebuilding the map even when no refresh is due |
| `seed --issue <n>` | `list --rebuild` from a trusted issue: `live up --map`, once `live status --json` shows its `worktree` `live seed --issue <n>`, `live slot 1 --map --seed`, one map-mode explorer (journeys.md's map charter with `seed: <kind> <ref>`), `live map-check --merge 1`, `live down`, then `list`'s print; the journeys it added are marked `seeded` |
| `seed --doc <file>:<a>-<b>` | the same from lines a to b of a file tracked at HEAD (`live seed --doc <file>:<a>-<b>`) |
| no argument | one journey cycle, autonomous, never stopping to ask: journeys.md's steps 1 to 10, SELECT picking up to `limits.max_parallel_journeys` within `limits.max_cycle_minutes` |
| `<id> [<id>…]` | one cycle on the named journeys: step 3 runs `live select --cycle <n> --ids <id>,…` and prints the journeys they displaced |
| `show` | start (or name) the watcher only, no cycle. `show` or `--follow` among other words: the watcher, then the rest as their own form |
| `smoke` | one smoke cycle, autonomous, per [smoke.md](${CLAUDE_PLUGIN_ROOT}/skills/journey/smoke.md): the committed suite's pass, CI triage, heals, admissions, proposals and baselines; its advisory `taste` project and job |

One invocation = one bounded cycle; a pass over the whole catalog is that many invocations. A cycle needs nothing from the conversation (its state is `.argus/`): when the session already holds earlier cycles, end the report with `next cycle: /clear first` (every turn re-reads the whole context). The report's catalog line is `map-check`'s own (`catalog: <k> journeys, <d> dropped`).

**Watching.** At the start of every invocation that will run `live up` (a cycle, `smoke`, `seed`), right after Policy and Step 1 and before anything else, start `cd <main checkout> && node <real path> show --follow` yourself in the background (the real path from `realpath "${CLAUDE_PLUGIN_ROOT}/scripts/argus-live.mjs"`). For `list`, start it right before `live up --map`: only `map-check --list` says whether it rebuilds. It is idempotent, one watcher per repo: when one already runs, its URL is printed and the command exits 0, so use the URL its first line `show: watching on http://localhost:<port>` gives, give it to the owner at once and open it in the session's browser pane when there is one. The URL answers from the start and lands on the dashboard by itself once a cycle's browser is up (a map run has none), then follows every cycle, and an instance restart (`repro`, `--minimize`) does not end it: it reattaches by itself. Run `show --follow` (background) again right before each `live up` of the invocation: a live watcher only prints its URL, and one that stopped meanwhile starts anew, which a session that reused another session's watcher would never learn from a `show: stopped …` of its own.

**Only the instance.** Asked to walk on the owner's own servers or data, for any reason: say why not in one line (no reset, no two-of-two repro, writes into shared data) and offer a `reset` fixture plus `seed_check` ([live.md](${CLAUDE_PLUGIN_ROOT}/skills/journey/live.md)). Never walk it yourself (browser pane, curl, a script), never file from it.

## The report

argus's report (SKILL.md §5, §6), opening with `live report`'s `## Product read` (per stake: how it stood, what no instrument judged, the next move), then led by the taste and usability scorecard (`live report`'s next section), plus: the bad-moments read (journeys read, moments the code survives, issues filed); the catalog line; `taste file`'s lines; `select`'s `select`, `wait` and `displaced` lines; per explored journey its status, coverage and candidates; per candidate its verdict (`REPRODUCED`, `runs=1/2`, harness), its class and severity, and the URL `scrub` filed or the reason it was not filed; the `down` report. It ends with the next picks: `select`'s `wait` lines, as ROTATE pins them.
