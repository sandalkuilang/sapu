<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/img/hero-dark.svg">
    <img src="docs/img/hero.svg" alt="sapu — a plugin marketplace for Claude Code" width="440">
  </picture>
</p>

<h3 align="center">Sweep your GitHub backlog clean.</h3>

<p align="center">
  A Claude Code plugin that turns open PRs and issues into tested, reviewed, merged work,<br>
  driven by a per-repo contract.
</p>

<p align="center">
  <a href="LICENSE"><img src="docs/img/badges/license.svg" alt="License: MIT"></a>
  <img src="docs/img/badges/claude-code.svg" alt="Claude Code plugin">
  <img src="docs/img/badges/node.svg" alt="Node 22.18 or newer">
  <a href="plugins/senior-dev-team/README.md"><img src="docs/img/badges/senior-dev-team.svg" alt="senior-dev-team: 8 agents"></a>
</p>

<p align="center">
  <a href="#quick-start"><b>Quick start</b></a> &nbsp;·&nbsp;
  <a href="#how-it-works-in-30-seconds">How it works</a> &nbsp;·&nbsp;
  <a href="#the-skills">Skills</a> &nbsp;·&nbsp;
  <a href="#senior-dev-team">senior-dev-team</a> &nbsp;·&nbsp;
  <a href="#safety-model">Safety</a> &nbsp;·&nbsp;
  <a href="docs/usage.md">Docs</a>
</p>

<br>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/img/overview-dark.svg">
    <img src="docs/img/overview.svg" alt="How the sapu engine, the per-repo contract, the optional machine config and the senior-dev-team specialists fit together, and which skill calls which" width="100%">
  </picture>
</p>

## Why sapu

<table>
  <tr>
    <td width="33%" valign="top">
      <img src="docs/img/icons/sweep.svg" width="40" height="40" alt=""><br>
      <b>It finishes the job.</b><br>
      Every open PR is reviewed, fixed or closed. Every issue ends <i>merged</i>, <i>skipped</i> or <i>blocked</i>, each with a reason.
    </td>
    <td width="33%" valign="top">
      <img src="docs/img/icons/review.svg" width="40" height="40" alt=""><br>
      <b>A second pair of eyes, always.</b><br>
      The agent that writes a PR is never the one that reviews it.
    </td>
    <td width="33%" valign="top">
      <img src="docs/img/icons/gate.svg" width="40" height="40" alt=""><br>
      <b>Green or it does not ship.</b><br>
      Workers never merge. One merge script does, after the gate passes.
    </td>
  </tr>
</table>

## How it works in 30 seconds

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/img/flow-dark.svg">
  <img src="docs/img/flow.svg" alt="/sapu in five steps: scope lock, drain open PRs, one lane per issue, review by an agent that is not the author with fix cycles, and a merge only on a green gate through sapu-merge.sh, one PR at a time. Every issue ends merged, skipped or blocked, each with a reason." width="100%">
</picture>

## What you get

<table>
  <tr>
    <td width="33%" valign="top">

#### 🧹 One command, clean backlog.

`/sapu` drains every open PR, then works every issue in parallel lanes, one Workflow call per issue, as many at once as the machine carries.

</td>
    <td width="33%" valign="top">

#### 🔍 Independent review.

Every PR is reviewed by an agent that is not its author: the `qa` specialist (by default `senior-dev-team:senior-qa-reviewer`) at Opus/medium on every tier (Opus/high with `tuning.reviewEffort: "high"`), an adversarial Opus pair on 🔴 (a Phase A PR that only changes tests is reviewed by the orchestrator itself).

</td>
    <td width="33%" valign="top">

#### 🚦 Merge only on green.

Workers never merge; one merge script does, after the gate passes, and logs every gate run so a flaky test is proven, never assumed.

</td>
  </tr>
  <tr>
    <td width="33%" valign="top">

#### 📜 Zero repo knowledge in the plugin.

Each repo brings its own contract: account, gate commands, protected data.

</td>
    <td width="33%" valign="top">

#### 🛡️ Safe by default.

Guard hook on subagents' shell, file and MCP tools, scope lock per machine, trusted-author checks for public repos.

</td>
    <td width="33%" valign="top">

#### 🧽 Tidies up only what is proven done.

Per the repo's policy (end of the sweep, every session, or never), sapu deletes only its own branches that are proven merged, with their clean worktrees, and keeps each deleted tip under `refs/sapu-trash/` for 14 days.

</td>
  </tr>
</table>

## Quick start

**1 · Add the marketplace**

```bash
claude plugin marketplace add sandalkuilang/sapu
```

**2 · Install sapu in the repo that opts in**

```bash
claude plugin install sapu@sapu --scope project
```

A new install also installs its dependency [senior-dev-team](#senior-dev-team) at the same scope. Upgrading from a version before 2.6.0? `update` does not add new dependencies: run `claude plugin install senior-dev-team@sapu --scope user` once. From a version before 2.13.0, read [what changes](docs/usage.md#upgrading-from-a-version-before-2130) first; from a version before 2.12.0, 2.11.0 or 2.10.0, read [those](docs/usage.md#upgrading-from-a-version-before-2120) [notes](docs/usage.md#upgrading-from-a-version-before-2110) [too](docs/usage.md#upgrading-from-a-version-before-2100).

**3 · Start a new session in that repo, then**

```
/sapu:init     # scans the repo, writes a draft contract; review it and merge it through a PR
/sapu          # sweep the backlog
```

> [!NOTE]
> Needs a GitHub remote, real tests to use as the merge gate, and a `CLAUDE.md`. Full steps: [Install and use](docs/usage.md).

## The skills

| Skill | Job |
|---|---|
| `/sapu:sapu` | **Orchestrator.** Drains every open PR, then works every issue in parallel lanes until the backlog is clean. |
| `/sapu:forge` | One issue → one tested, reviewed PR, merged through the merge script when its risk tier allows. |
| `/sapu:argus` | Autonomous QA against the local dev app. |
| `/sapu:journey` | **Judges whether your UI is world-class, not only whether it works.** It first works out for itself, from your code alone, what your app is for, who depends on it and what they lose most when it fails (speed, reliability, security, the integrity of their records); that product read then steers what it walks and opens every report with how each of those stood, unasked. For each journey it also imagines the bad moments a small test instance never shows (a full database, a flood of orders, a dead payment gateway, a dishonest user) and traces them through your code. Ease of use, elegance and modernity are its first purpose: every cycle measures each screen it walks against your own design tokens and your best screens (an outside bar drawn from public pages of well-regarded sites and from open-source apps run locally is built in, with no calibrated band until a maintainer measures them), and its report opens with a taste and usability scorecard. Walks your app's business journeys through the real UI as every role, on an isolated instance of its own; files only what a script reproduced twice. `/sapu:journey smoke` also builds a regression net: a generated Playwright suite in your repo that your CI runs on every pull request, with reviewed screenshot baselines and checks for layout, locales, accessibility, links and taste (a separate, advisory job until you promote a rule); the lane times performance in its own Chrome, never in CI. Every change to it reaches you as a pull request. What changes when you update: [upgrade notes](docs/usage.md#upgrading-from-a-version-before-2120). |
| `/sapu:momus` | Release-readiness audit. |
| `/sapu:nemesis` | Red team against the local dev app (explicitly authorized targets only). |
| `/sapu:inspector` | Runs momus → argus → nemesis in sequence, each on its own model and effort, with one combined summary. |
| `/sapu:dream` | Forward-looking research: current engineering practice and rising repos, then falsifiable hypotheses and near-term experiments for this project; read-only. |
| `/sapu:init` | Sets up the repo contract so that the skills above can run. |

Short aliases (`/sapu`, `/forge`, …) are created by `/sapu:init`. A picture tour of every skill: [How the agents work](docs/agents.md).

## The journey lane

`/sapu:journey` walks your app's journeys through the real UI on an instance of its own, judges every screen it reaches for taste and usability, and files only what a script reproduced twice.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/img/journey-dark.svg">
  <img src="docs/img/journey.svg" alt="One journey cycle: argus's journey lane checks the catalog, brings up an isolated instance of its own, picks the top journeys, walks each with a ui-explorer agent through the browser wrapper only, reproduces every candidate two of two on a fresh instance, minimizes it into a RED test, classifies it, files it only after scrub finds no secret the run saw, tears the instance down and records the visit; an explorer that reached the goal of a journey charted for the smoke suite also returns a path, which the lane admits, once it held at every width and on a used instance, before it is proposed as a pull request; the lane also judges the taste and usability of every screen the explorers reached, with the Curator agent, which can only Read the run's taste files and return one answer, giving verdicts, replays each row on a fresh instance and files only what it measures again, at most a capped number of issues, and its report opens with a scorecard." width="100%">
</picture>

`/sapu:journey smoke` turns the walked journeys into a Playwright suite your CI runs with no LLM; every change to it reaches you as a pull request.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/img/smoke-dark.svg">
  <img src="docs/img/smoke.svg" alt="The smoke cycle: the journey lane captures a path from an explorer, admits it once it held at every width and on a used instance, and proposes it as a generated suite in a pull request that the owner reviews and merges; CI runs the suite per browser project on every pull request, with a separate taste job whose scorecard is advisory unless the owner promotes a rule to gating, and uploads its results; the lane reads those results, decides whether a break is a flake, a UI change or a bug, and proposes a quarantine, a heal or a baseline, or files a regression, again as a pull request." width="100%">
</picture>

The whole lane, step by step: [How the agents work](docs/agents.md#journey--the-users-side-of-the-workflows).

## senior-dev-team

[senior-dev-team](plugins/senior-dev-team/README.md) is a second plugin in this marketplace: eight senior specialist agents (product manager, architect, full-stack developer, database engineer, UI/UX designer, QA analyst and QA reviewer, technical writer). sapu depends on it, so installing sapu installs it too.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/img/senior-dev-team-dark.svg">
  <img src="docs/img/senior-dev-team.svg" alt="The eight senior-dev-team agents and how sapu dispatches them by role: qa reviews every PR, a qa plus domain-specialist Opus pair reviews the red tier, and a scoped /inspector run adds a read-only team review" width="100%">
</picture>

sapu calls its specialists by role and uses these agents by default; a repo can map any role to its own agent ([Specialist agents](docs/usage.md#specialist-agents)).

| Role | Default agent |
|---|---|
| `qa` | `senior-dev-team:senior-qa-reviewer` |
| `architect` | `senior-dev-team:senior-software-architect` |
| `db` | `senior-dev-team:senior-fullstack-database-engineer` |
| `developer` | `senior-dev-team:senior-fullstack-developer` |
| `ux` | `senior-dev-team:senior-ui-ux-designer` |
| `writer` | `senior-dev-team:senior-technical-writer` |
| `product` | `senior-dev-team:product-manager` |

To use the team in every project, without sapu, install it on its own at user scope (the default):

```bash
claude plugin marketplace add sandalkuilang/sapu
```

```bash
claude plugin install senior-dev-team@sapu
```

## How it works

The plugin is an **engine**: skills, the worker agents, a guard hook and a merge script; its reviewers come from senior-dev-team. It keeps no knowledge of any particular repo. Every repo fact lives in that repo's **contract** (`.claude/sapu.json` + `.claude/sapu/*.md`, or a local copy outside the repo), in the format of [`plugins/sapu/CONTRACT.md`](plugins/sapu/CONTRACT.md).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/img/sapu-dark.svg">
  <img src="docs/img/sapu.svg" alt="The sapu orchestrator: Step 0 scope lock and one sweep per repo, Phase A drains PRs, Phase B runs one Workflow lane per issue with a read-only scout and a fresh builder, qa review or the red pair and fix cycles (two; up to five on red while they converge) and a handoff past the step budget, a merge queue through sapu-merge.sh, then the end-of-session state page, and the finish with a final gate, cleanup per policy and the report, engine defects filed on the plugin's repo" width="100%">
</picture>

## Safety model

| Layer | What it enforces |
|---|---|
| **Merge script** | `sapu-merge.sh` is the only way sapu merges: only a PR that `sapu-contract.mjs pr-trust` passes, only after a green gate, pinned to the gated commit. The gate runs from the base branch's copy, so a PR cannot relax it; a PR that removes or renames what that gate names is judged by its own copy only when the orchestrator passes `--gate-change "<steps>: <why>"` after the 🔴 review, every step red on the base copy (and every green one the PR's copy drops) is named and gone or green there, and the merge comment quotes the reason and the gate diff. A repo can opt in to gate on the argus smoke suite's CI run as well (`gate.smokeCheck`). |
| **Guard hook** | Checks every subagent's shell, file, search and MCP tool calls: no direct push to the main branch, no merge, no touching the dev database or `.env` files, no writing into the main checkout or into the plugins they run under. |
| **Scope lock** | `sapu-contract.mjs check` refuses to run in a checkout outside the roots the machine config allows, with the wrong account, or with a moved `HOME`; a second `/sapu` session on the same repo stops at its Step 0. |
| **Trust checks** | In public repos, sapu works only issues and PRs from trusted authors (or accepted by a trusted account). |
| **Journey lane** | Runs on an instance of its own (worktree, ports, data and HOME), never on your servers. Its explorer agent runs nothing but the lane's browser wrapper and reads page text only as fenced data. A finding is filed only after a script reproduced it twice and `scrub` found no secret the run saw in it. Secrets come only from your gitignored env file: a secret written into `.argus/live.json` is refused. The smoke suite changes your repo only through pull requests you merge, and its CI workflow runs read-only with pinned actions. The Curator, the agent that judges the lane's screenshots, has no tool but Read, confined to its own run's taste files. |

> [!IMPORTANT]
> The guard hook reads commands, not intent: built to stop honest mistakes, it is not a sandbox. It guards **subagents only**: a skill you start yourself runs at the top level, unguarded, with your gh token (the main session is checked only for the checkout it dispatches agents from and for a GitHub token written into a command line). Details: [Safety and trust](docs/security.md) and [what is enforced, and by what](docs/usage.md#day-to-day).

## Docs

| | |
|---|---|
| [Install and use](docs/usage.md) | Setup, day-to-day commands, the smoke suite, the taste and usability pass, requirements and limits, cleanup, updating, rolling back, a new machine, common problems |
| [Safety and trust](docs/security.md) | Where sapu may run, machine config, public repositories, the journey lane, the smoke suite, the taste pass and its calibration |
| [How the agents work](docs/agents.md) | One diagram per skill |
| [Contributing](docs/contributing.md) | Repo layout, the gate, rule guard, versioning |
| [Contract format](plugins/sapu/CONTRACT.md) | What a repo's contract holds |

## License

MIT. See [LICENSE](LICENSE).
