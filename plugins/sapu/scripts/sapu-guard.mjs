#!/usr/bin/env node
// sapu-guard.mjs — PreToolUse guard for every SUBAGENT in a repo where the sapu plugin is enabled.
//
// WHY THIS EXISTS. A rule stated only in prose (the subagent brief, the agent bodies) can still be
// broken by an agent: an `npm ci` that empties the main checkout's node_modules through a symlink,
// leftover test DBs, a linked real `.env`, a worker running the full gate beside others. Prose
// asks; a hook refuses. Exit 2 blocks the call and stderr goes back to the
// agent as the reason (hooks reference, "exit code 2").
//
// THREAT MODEL. The guard protects against an HONEST BUT FALLIBLE agent: the mistakes above, and
// the plausible catastrophic mistakes of the same kind (merging, pushing to the base branch,
// skipping hooks, touching shared databases, env files or the main checkout). It is NOT a sandbox
// against a deliberately malicious agent with a shell — a shell has endless ways around any
// parser. Against tampering the backstops are elsewhere: (1) sapu-merge.sh verifies the contract
// and every hook file it runs against a FRESHLY FETCHED origin/<base>, never against <MAIN>'s
// local refs, index or working tree; (2) an independent review reads every PR's diff; (3) only
// the orchestrator merges, pinned to the SHA the merge gate ran on. A gap listed under LIMITS is
// judged by that bar: closed when an honest agent could fall into it, listed when only intent can.
//
// HOW. A Bash command is tokenized like a shell would (quotes, `$'…'`, escapes, `;` `&&` `||` `|`
// `&`, redirection operators as words of their own, subshells, `$( )` and backticks — also inside
// double quotes), wrappers are peeled (`env`, `nice`, `time`, `exec`, `xargs`, `npx`, `bunx`,
// `bun x`, `corepack`, `npm exec`, `pnpm dlx`, `caffeinate`, `arch`, `script`, `do`, `stdbuf`, `watch`,
// `busybox`/`toybox <applet>`, `setsid`, `unbuffer`, `ionice`, `taskset`, `chrt`, `flock`, `sudo`,
// `doas`, coreutils' and findutils' g-prefixed names, ...), `bash -c`/`sh -c` (any shell: ash, hush,
// mksh, fish too)/`eval`/`env -S`/`npm exec -c`/`script -c`/`flock -c`/`watch`'s joined text/`bun exec`/
// `find -exec`/`fd -x|-X`/`parallel`/`sem`/`rush` and heredocs, herestrings and literal echo/printf
// pipes fed to a shell are checked recursively, so are the commands an interpreter's inline code, or
// the code it reads on stdin (no script operand: a heredoc, a herestring, a literal echo/printf pipe),
// runs through its process calls (`python -c`, `perl -e`, `ruby -e`, `node|bun|tsx -e|-p`, `deno eval`,
// `php -r`: a call's string, a list of literals as its argv, `__import__('os')` and python's import
// aliases, perl's `q`/`qq`/`qw`, perl/ruby/php backticks and `qx`/`%x` — a backtick inside a perl regex is
// a character), the words xargs, find,
// fd, parallel and rush fill in at run
// time counted as words the shell builds (nesting deeper than MAX_DEPTH is blocked, never waved
// through), and `cd`/`pushd`/`env -C`/`git -C`/`--git-dir`/`--work-tree`/`GIT_DIR` are followed
// (a `cd` inside `( )`, a pipeline or `&` does not move the parent) to know which checkout a
// command acts on. A regex over the raw text was the first version and the review rounds showed
// how it leaked; every leak they found is a test in sapu-guard.test.ts. Read/Write/Edit/
// MultiEdit/NotebookEdit calls are checked by path: no env file (any letter case) is read or
// written, no git file (`.git`, ~/.gitconfig, ~/.config/git/), nothing in sapu's machine config
// (~/.config/sapu/, whose loss lifts the scope lock) and nothing of a plugin agents run under (its
// folder, Claude Code's plugin store and user settings, a local marketplace's plugin sources:
// pluginDirs; these three in any letter case too) is written by any subagent, and a worker writes
// nothing into the main checkout outside its `.claude/worktrees/` (symlinks resolved, so a
// worktree's linked node_modules counts as <MAIN>). The same holds for the common Bash write
// forms (redirections, tee, cp/mv/install/ln, sed -i, perl -i, rm, patch), with brace lists
// expanded, `~`, `~user`, `~+`, `~-` and `cd -` read as the shell reads them, a copy, move or link
// judged also where it lands (`<dest>/<name>`, or `<dest>` itself for a recursive copy of a
// source's contents, where a directory above a protected path counts), and a glob target judged
// by what it can expand into, segment by segment. Grep/Glob calls are
// checked by their path and path glob: none may name or be able to match an env file.
//
// RULES. The engine rules (git/gh/stash/force/refs/base branch/main checkout, .env/.env.local,
// installs through symlinked node_modules, destructive prisma) hold in every repo. The repo adds
// its own through `guard` in its contract .claude/sapu.json (CONTRACT.md): protected Postgres
// ports/databases (`postgres`), those of MySQL, MongoDB, Redis and SQLite (`databases`), more env
// files, and `deny` rules; its `gate.merge` command is denied
// automatically. The contract is read from <MAIN>'s COMMITTED HEAD, never from a working tree,
// and <MAIN> is the repo a call touches, not the session's folder (TOUCHED REPO, before decide()).
// A contract that exists but is broken blocks every call except the canary; a repo with no
// contract yet keeps the engine floor, except for a sapu worker, which never works without one.
//
// STEP BUDGET. A ladder worker's tool calls are counted per agent id (stepBudget below): a reminder
// block at STEP_SOFT, every STEP_EVERY after and every STEP_EVERY_LATE past STEP_HARD; never a hard stop.
// It is off without an agent_id or a writable counter, so the worker canary's answer also carries
// whether it counts (stepProbe), and the wave logs a WARNING when it does not.
//
// SCOPE. Wired through the plugin's hooks/hooks.json, which fires for every Bash, file and search
// tool call in the session; the CLI acts for every call whose hook input carries an `agent_id`
// (a subagent, a subagent's subagent, ...; a ladder worker or the explorer by its `agent_type`
// alone too); the orchestrator — the main session, also one started with `--agent`, which merges,
// runs the merge gate and fast-forwards <MAIN> through sapu-merge.sh — only for where it dispatches
// agents from (HOME CHECKOUT below: checkHome) and for a GitHub token written into a command line
// (`ghp_…`, `gho_…`, `github_pat_…`: `ps`, the shell snapshot and the transcript would keep it): a
// Bash, PowerShell, Monitor or context-mode shell call holding one is refused in every session. Two tiers:
// a sapu worker (`sapu:sapu-*` on the ladder: SAPU_AGENT) gets the whole floor; any other subagent
// (a reviewer, a specialist — the senior-dev-team agents included —,
// argus/momus/nemesis and their helpers) gets the same floor EXCEPT that it may run
// `gh issue create` and may write into <MAIN>'s STATE_DIRS (`.argus/`, `.momus/`, `.nemesis/`,
// `.claude/agent-memory/`, `.claude/agent-memory-local/`, `dreams/`), because filing findings and keeping that state is their
// job. Anywhere else in <MAIN> outside `.claude/worktrees/` stays closed to them too: a subagent
// a worker dispatches is not a way to edit <MAIN>. A nested subagent is policed
// like any other: an `Agent` call is not a way around the guard. The wave workflow proves the
// hook is live with a canary command (`sapu-guard-canary`) before trusting a worker.
//
// LIMITS (deliberate, known — see THREAT MODEL): an interpreter's own code beyond the process calls
// above (a script file, a command it builds from variables, another process API such as `os.execvp`
// or `Deno.Command`), `expect`, `tmux send-keys`, commands `parallel` reads from stdin or a file,
// a pty wrapper such as `script` fed through stdin, and a wrapper the guard does not know (an unknown
// option of a known one that takes a value, too) are not parsed, nor is a command held in
// a variable (`$CMD`, `eval "$CMD"`, `bash -c "$CMD"`); shell variables are not expanded (except a leading
// `$HOME`/`${HOME}`, read like `~`) — a mutating git command whose target is a variable is
// BLOCKED, but a Bash write whose target is another variable (`> "$M/x"`) or comes from stdin
// (`xargs rm`), or whose cwd is such a variable while the path is relative, is allowed. A write
// target with a glob (`*`, `?`, `[`) is matched segment by segment with the shell's dotfile rule
// (`**` reaches any depth): blocked when it can expand into git's own files under HOME, a `.git`,
// or sapu's machine config (or an ancestor of them, or something inside); elsewhere only the
// literal word is checked. A quoted `{a,b}` is expanded like an unquoted one (a false block, never
// a miss), except in the journey explorer's words, which are all literal (no brace reaches a
// shell); a brace sequence (`{a..z}`) reads as `*`; a zsh named directory (`~name` set by `hash
// -d`) and the directory stack (`~1`, `cd +1`) are not known. A symlink whose target does not exist yet
// is judged by the link's own path (a dangling link inside a state dir can point a later write
// elsewhere: tampering-grade, two deliberate steps). Bash writes are recognised only in the forms above: not `dd of=`,
// `rsync`, `tar -C`, `unzip -d`, `curl -o`, `touch`, `truncate`, `mkdir`, `chmod`,
// `find -delete`, nor files written by the programs a command runs. `HOME=`/`XDG_CONFIG_HOME=`
// and the program variables (`GIT_PAGER`, `GIT_EDITOR`, `GIT_SSH_COMMAND`, `PAGER`, …) are refused
// only in front of git itself, not when exported earlier or given to a program that runs git; a git
// config key names a program by the list in git-config(1) (GIT_CONFIG_PROGRAM), so a key a newer git
// adds is unknown until it is listed. Plugins: `claude plugin` changes are refused (also run as
// `npx @anthropic-ai/claude-code`, and after an option's value), and so is a mutating git command in
// a plugin folder or a checkout holding one; a plugin manager other than the claude CLI is not known; a plugin loaded with `--plugin-dir` from a
// worktree makes that folder unwritable for the session's subagents too. The journey lane's script
// (argus-live.mjs) is known as an interpreter's first operand or a file its option loads (-r, --import),
// by its name, the real file behind a path, or a shell-built name a verb of it or a built word follows:
// a copy under another name, or an interpreter's own code importing it, is not. The maintainer's taste
// calibration script (taste-calibrate and its taste-calibrate-local library, outside the plugin; it fetches
// public pages or runs OSS apps) is refused to every subagent as a program, an interpreter's operand or
// preload (by name, a glob, the real file behind a path), code naming it (-e), or a shell-built name once
// --network, --local or --refresh follows or the command names it;
// a copy under another name is not known. The Curator (`sapu:curator`) has only Read, confined to its
// run's `taste/`, and StructuredOutput. A PR's or a fork's code: BLOCKED are `gh pr checkout` (also as `gh co`), fetch/pull of a
// `pull/*` ref, a raw SHA, a ref glob outside refs/heads|refs/tags, another remote or a URL, `git
// clone`, `gh repo clone`, `gh extension install`, `gh release download`, `degit`/`tiged`, `gh api`
// contents/tarball at a pull ref, `git am`, `git apply` (except --check/--stat), `patch` (bare or via
// busybox/toybox, except a dry run: --dry-run/--check/-C standing as an option, read past patch's
// value-taking options, an unknown option refusing; also a shell's -c fed by `gh pr diff`/`gh api`/`curl`/
// `wget`), and a `curl`/`wget` download piped (through any filter) into tar/bsdtar/unzip/cpio/7z.
// NOT traced (named limits, each needing intent): a download saved to a file and unpacked later
// (`curl -o x.tgz`, then `tar xf x.tgz`), or unpacked through a subshell or a process substitution
// (`curl u | (tar x)`, `tar xzf <(curl u)`), a download piped into a shell (`curl … | sh`, an
// interpreter running its own code), `git merge-file`, a SHA piped into `xargs git fetch`, files an
// interpreter writes, and a label an interpreter supplies. The words a wrapper fills in at run time
// count as built by the shell: xargs's (in place of `-I`/`-J`/`--replace`'s string, else one appended
// to the command), `{}` in `find -exec|-execdir|-ok|-okdir`, fd's (`{}`, `{/}`, `{//}`, `{.}`, `{/.}`
// after -x/-X, else one appended), parallel's and sem's (its replacement strings, else one appended)
// and rush's (its `{…}` placeholders in the shell text, else one appended); in `gh issue|pr edit` any word the shell or a wrapper builds beside a literal
// owner label is refused, since it can be the option name.
// gh's token: `gh auth token`, `gh auth status -t|--show-token`, `gh auth git-credential`, `gh config
// get oauth_token|token` (or a key the shell builds), `git credential …` and every program named
// `git-credential*` (except `git credential-cache exit`, which prints nothing), and reading gh's
// hosts.yml or git's store-helper files (~/.git-credentials, $XDG_CONFIG_HOME/git/credentials,
// ~/.config/git/credentials) are BLOCKED for every subagent, since with the token `curl` reaches the
// API around every gh rule. A read counts the file, its directory (not for a lister: `ls`, `stat`,
// `tree`, `cd`, …, nor the Glob tool), a glob reaching the file, a brace list and a `${VAR:-default}`
// either way, judged by the path a word resolves to (`~`, HOME, XDG_CONFIG_HOME, GH_CONFIG_DIR, the
// cwd, `..`), so `fixtures/gh/hosts.yml` passes; a word the guard cannot resolve (another variable, a
// cut substitution) counts when it ends like one. NOT covered: a recursive read from a directory
// above (`grep -r … ~/.config`), a tool whose own directory option moves where a relative path
// resolves (`tar -C ~/.config -c gh`, `rsync`, `git -C` for a file read), an interpreter reading the
// file (`python`, `node -e`, `perl`), the OS keychain read directly (`security
// find-internet-password`, `secret-tool`), a script piped into a shell (`… | sh`) from anything but a
// literal of the same command line (a file, a download, a variable), and a token
// already in the environment (GH_TOKEN, GITHUB_TOKEN), which curl can send as it is.
// The touched repo is known by a local path only: gh's -R/--repo and an MCP tool's remote fields name
// a remote, so gh is judged by its cwd's repo and an MCP tool's branch and label fields by the
// session's contract; a place an interpreter reaches on its own is not resolved (see above).
// gh: -R/--repo/--hostname are dropped wherever they stand before the subcommand; a first word outside gh's own command
// set (an alias, an extension) is BLOCKED. The owner labels (contract labels.accepted, needsOwner,
// agentFiled; the last two may still be given to a new issue by `gh issue create`, `gh api` POST
// …/issues or an MCP create tool): BLOCKED when named by `gh issue|pr edit --add/--remove-label`, `gh
// label create|edit|delete`, a non-GET `gh api` argument, or hidden in a label/issue write's --input;
// `gh label clone` and the GraphQL label mutations are BLOCKED outright, and so is replacing or
// clearing an issue's labels, which drops them unnamed (`gh api` PUT/DELETE issues/N/labels, POST/
// PATCH issues/N with labels, GraphQL updateIssue/updatePullRequest labelIds, an MCP issue or PR update
// with a labels field). With agentFiledNeedsAcceptance a non-worker's new issue must carry the
// agent-filed label as a literal (a GraphQL createIssue, naming labels by node id, is BLOCKED); a
// worker files no issue by any of those routes. What the shell builds counts as any value: a `gh label
// create|edit|delete` or `gh issue create --label` word, a gh subcommand (judged as each one a rule
// names), a `gh api` method (every write method), and a `gh api` route (a non-GET call through it is
// BLOCKED whole); a substitution glued mid-word (`--x=$(…)`, `a/$(…)/b`) makes the whole word built.
// gh api routes match in any letter case; …/import/issues is a new issue too. A not-planned close (`gh issue close -r`, REST state_reason,
// GraphQL closeIssue, MCP fields) is BLOCKED: it is the owner's ruling. Grep over a directory relies on ripgrep's ignore rules (an env file is normally
// gitignored); only a path or glob naming one is refused. Package-manager and wrapper options are
// known one by one; global options before a runner's `run` (`poetry -C . run`, `uv --directory .
// run`) are not peeled, and `python -m django|alembic` is not read as django-admin/alembic, so a deny
// rule written for the bare tool does not match those forms. A database client run with no port or
// database word (`psql`, `redis-cli FLUSHALL`) reaches its default (5432 or $PGPORT, 6379, …): it is
// judged by the words it is given, so a protected default port is not caught when none is named.
// An unknown option that takes a value can hide the program after it — except
// xargs's (BSD and GNU, read as getopt reads them), where an unknown option is judged both as a flag
// and as taking the next word. A command an unquoted `$( )` or backtick cuts is judged once more
// whole, the substitution a word the shell builds. An
// exception while checking a call BLOCKS it; only a guard that cannot start at all fails open
// (non-2 exit) — the canary is what catches a dead guard. A subagent is known by the hook input's
// agent_id (SCOPE): a ladder worker or the explorer keeps the floor by its agent_type alone, but any
// other agent_type without an agent_id reads as a `--agent` main session, the orchestrator, so a host
// that dropped agent_id for those subagents would leave them unguarded (not yet probed live; the
// worker canary proves agent_id only for the ladder).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { acceptedLabel, agentFiledLabel, checkoutRoot, contextTokens, contractHome, DEFAULT_TUNING, findMain, gitCommonDir, isHandoffCommand, loadContract, needsOwnerLabel, resolveTuning, sweepStatus } from "./sapu-contract.mjs";

export { contextTokens };

const UNKNOWN = Symbol("unknown-dir");
/** Deeper nesting (bash -c inside eval inside $( ) ...) is blocked: never parsed, never allowed. */
const MAX_DEPTH = 6;

/** The plugin's own worker ladder: the only subagents that never run without a contract. */
export const SAPU_AGENT = /(^|:)sapu-(sonnet|opus|haiku)-(low|medium|high)$/;

/** The argus journey lane's explorer. */
export const EXPLORER_AGENT = /(^|:)ui-explorer$/;
/** The only program the explorer's Bash may run: this plugin's own wrapper, never a path from a prompt. */
export const WRAPPER = path.join(path.dirname(fileURLToPath(import.meta.url)), "argus-live.mjs");
/** The journey lane's Curator (spec §20.4): Read (its run's `taste/` only) and StructuredOutput, nothing else. */
export const CURATOR_AGENT = /^(sapu:)?curator$/;
/** What any subagent may run of the journey lane's script (argus-live.mjs): its reads, which write nothing. */
const LIVE_READS = [["status"], ["status", "--json"], ["check"], ["smoke", "check"]];
/** The script's other verbs: after a script name the shell builds whole, one of them reads as the script. */
const LIVE_VERBS = new Set(["up", "down", "renew", "slot", "pw", "intake", "repro", "classify", "scrub", "map-check", "select", "visit", "drift", "show", "reap", "proxy", "smoke", "seed", "report", "taste", "begin", "prove", "close"]);
/** The maintainer's taste calibration script (spec §20.3) and its local corpus's library, by file name: never a subagent's. */
const CALIBRATE = /^taste-calibrate(-local)?(\.[cm]?[jt]s)?$/i;
/** A command's text naming the calibration script, its quotes and escapes dropped. */
const CALIBRATE_TEXT = /taste-calibrate/i;
/** A run id as the lane spells it (argus-live-lock.mjs RUN_ID). */
const LIVE_RUN_ID = /^\d{14}-[0-9a-f]{8}$/;
// The first character excludes `#` (comment) and `=` (zsh `=cmd` expansion); no `#` at all
// (extendedglob operator) and no `==` (magicequalsubst). A leading `-` is harmless to the shell;
// option filtering is the wrapper's job.
const EXPLORER_WORD = /^[A-Za-z0-9./_-][A-Za-z0-9._:/=@,+-]*$/;
// A single-quoted word, its segments joined only by `\'` (the POSIX apostrophe idiom: 'O'\''Brien').
const EXPLORER_QUOTED = /^'([^']*)'((?:(?:\\')+'[^']*')*)/;

/**
 * The explorer's Bash as argv lists, one per `;`, `&&` or newline, every argument a single-quoted
 * literal or a plain word; null for anything else (expansion, glob, pipe, redirection, substitution).
 */
export function explorerArgv(command) {
  if (typeof command !== "string" || !command.trim()) return null;
  const runs = [[]];
  let i = 0;
  while (i < command.length) {
    const ch = command[i];
    if (ch === " " || ch === "\t") {
      i++;
    } else if (ch === "\n" || ch === ";") {
      runs.push([]);
      i++;
    } else if (command.startsWith("&&", i)) {
      runs.push([]);
      i += 2;
    } else if (ch === "'") {
      const m = EXPLORER_QUOTED.exec(command.slice(i));
      if (!m || /[\r\n]/.test(m[0])) return null;
      const end = i + m[0].length;
      if (end < command.length && !/[\s;&]/.test(command[end])) return null;
      runs.at(-1).push(m[1] + m[2].replace(/((?:\\')+)'([^']*)'/g, (_, q, seg) => "'".repeat(q.length / 2) + seg));
      i = end;
    } else {
      let j = i;
      while (j < command.length && !/[\s;'&]/.test(command[j])) j++;
      const word = command.slice(i, j);
      if (!EXPLORER_WORD.test(word) || word.includes("==") || command[j] === "'" || (command[j] === "&" && !command.startsWith("&&", j))) return null;
      runs.at(-1).push(word);
      i = j;
    }
  }
  return runs.filter((r) => r.length);
}

/** Same file, by real path; an unresolvable path is never the wrapper. */
function isWrapper(p, wrapper) {
  try {
    return path.isAbsolute(p) && fs.realpathSync(p) === fs.realpathSync(wrapper);
  } catch {
    return false;
  }
}

/**
 * The explorer's Bash: one or more `node <wrapper> pw …` runs (the wrapper named by an absolute path
 * that resolves to this plugin's own), so no expansion, glob, pipe, redirection, substitution or
 * environment prefix can reach a shell. A reason, or null.
 */
export function checkExplorerBash(command, wrapper = WRAPPER) {
  const runs = explorerArgv(command);
  if (!runs || !runs.length || runs.some((r) => r[0] !== "node" || !isWrapper(r[1] ?? "", wrapper) || r[2] !== "pw")) return BLOCK.explorerBash;
  return null;
}

/** The worktree of the live journey run (`<MAIN>/.argus/live/run.json`), real path, or null. */
function liveWorktree(main) {
  try {
    const w = JSON.parse(fs.readFileSync(path.join(main, ".argus/live/run.json"), "utf8")).worktree;
    return typeof w === "string" && w ? fs.realpathSync.native(w) : null;
  } catch {
    return null;
  }
}

/**
 * The explorer's Read: only a file whose real path lies in the run's worktree, outside `.argus/`
 * (compared case-folded: macOS is case-insensitive), and committed at HEAD (not merely staged).
 * Page content and code search reach the explorer only through the wrapper.
 */
export function checkExplorerRead({ input, worktree, cwd }) {
  if (!worktree) return BLOCK.explorerRead;
  const raw = input.file_path;
  if (typeof raw !== "string" || !raw) return BLOCK.explorerRead;
  let real;
  try {
    real = fs.realpathSync.native(path.resolve(cwd, raw));
  } catch {
    return BLOCK.explorerRead;
  }
  const rel = path.relative(worktree, real);
  const low = rel.toLowerCase();
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel) || low === ".argus" || low.startsWith(`.argus${path.sep}`)) return BLOCK.explorerRead;
  try {
    if (!fs.statSync(real).isFile()) return BLOCK.explorerRead;
    const posix = rel.split(path.sep).join("/");
    // exactly one entry, a blob (file or symlink) at that very path: never a tree or a gitlink
    const out = execFileSync("git", ["--literal-pathspecs", "-C", worktree, "ls-tree", "-z", "HEAD", "--", posix], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    const m = /^(100644|100755|120000) blob [0-9a-f]+\t([^\0]*)\0$/.exec(out);
    if (!m || m[2] !== posix) return BLOCK.explorerRead;
  } catch {
    return BLOCK.explorerRead;
  }
  return null;
}

/**
 * The real path of the Curator's run's `taste/` in checkout `main`: the lock's run, else the newest run directory
 * (the Curator is dispatched before or after `down`); null when there is none.
 */
function curatorTaste(main) {
  const live = path.join(main, ".argus", "live");
  let run = null;
  try {
    const r = JSON.parse(fs.readFileSync(path.join(live, "lock.json"), "utf8")).runId;
    if (typeof r === "string" && LIVE_RUN_ID.test(r)) run = r;
  } catch {
    run = null;
  }
  if (!run) {
    try {
      run = fs.readdirSync(live).filter((n) => LIVE_RUN_ID.test(n)).sort().pop() ?? null;
    } catch {
      run = null;
    }
  }
  if (!run) return null;
  try {
    return fs.realpathSync.native(path.join(live, run, "taste"));
  } catch {
    return null;
  }
}

/** The Curator's Read: only a file whose real path lies under its run's `taste/` (`taste`, curatorTaste's). */
export function checkCuratorRead({ input, taste, cwd }) {
  const raw = input.file_path;
  if (!taste || typeof raw !== "string" || !raw) return BLOCK.curatorRead;
  let real;
  try {
    real = fs.realpathSync.native(path.resolve(cwd, raw));
  } catch {
    return BLOCK.curatorRead;
  }
  const rel = path.relative(taste, real);
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) return BLOCK.curatorRead;
  try {
    return fs.statSync(real).isFile() ? null : BLOCK.curatorRead;
  } catch {
    return BLOCK.curatorRead;
  }
}

/**
 * Drop heredoc bodies (PR bodies, review files) — unless the heredoc feeds a shell, or its
 * terminator never comes (then the "body" is really more commands).
 */
export function stripHeredocs(cmd, codes = null) {
  const out = [];
  let end = null;
  let keep = false;
  let lang = null;
  let body = [];
  for (const line of cmd.split("\n")) {
    if (end !== null) {
      if (line.trim() === end) {
        if (keep) out.push(...body);
        else if (lang && codes) codes.push({ lang, code: body.join("\n") });
        end = null;
        body = [];
      } else body.push(line);
      continue;
    }
    out.push(line);
    const m = line.match(/<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/);
    if (m) {
      end = m[2];
      // The program the body is fed to, wrappers peeled (`env bash <<EOF`, `busybox sh <<EOF`), or a shell it is piped into.
      const prog = lastProgram(line.slice(0, m.index));
      keep =
        SHELLS.has(prog) ||
        /(^|[|;&(]\s*)(\S+=\S*\s+)*(bash|sh|zsh|dash)\b(?![\w.-])/.test(line.slice(0, m.index)) ||
        /\|\s*(bash|sh|zsh|dash)\b/.test(line.slice(m.index)) ||
        tokenize(line.slice(m.index + m[0].length)).cmds.some((c) => c.pre === "|" && SHELLS.has(lastProgram(c.toks)));
      // Code only when the interpreter reads its program from stdin (`python3 - <<EOF`, `cat <<EOF | node`);
      // with a script operand (`perl scripts/fmt.pl <<EOF`) the body is that script's data.
      const fedTo = [tokenize(line.slice(0, m.index)).cmds.filter((c) => c.toks.length).at(-1)?.toks ?? [], ...tokenize(line.slice(m.index + m[0].length)).cmds.filter((c) => c.pre === "|").map((c) => c.toks)];
      lang = keep ? null : (fedTo.map(stdinLang).find((l) => l && l !== "shell") ?? null);
    }
  }
  if (end !== null) out.push(...body);
  return out.join("\n");
}

/** The program of the last command in `text` (a string or one command's words), wrappers peeled; "" for none. */
function lastProgram(text) {
  const t = typeof text === "string" ? tokenize(text).cmds.filter((c) => c.toks.length).at(-1)?.toks ?? [] : text;
  const at = programIndex(t);
  return at < t.length ? wrapperName(bare(t[at].v)) : "";
}

/** Index of the `)` closing the `(` at `open`, or src.length. */
function closingParen(src, open) {
  let depth = 0;
  for (let k = open; k < src.length; k++) {
    if (src[k] === "(") depth++;
    else if (src[k] === ")" && --depth === 0) return k;
  }
  return src.length;
}

/**
 * Shell-like tokenizer. Returns simple commands, each {toks: [{v, dyn}], pre, post} where
 * pre/post are the operators around it ("|", "&", "(", ")", ";" ...), plus `nested`: the text
 * of every command substitution found inside double quotes, to be checked on its own. An unquoted
 * $( ) or backtick glued to a word (`--x=$(…)`, `$(…)/y`) makes that word one the shell builds
 * (dyn): `gluedOpen` marks a command whose last word runs on into the substitution, `gluedFirst`
 * one whose first word runs on from the substitution before it.
 */
export function tokenize(src) {
  const cmds = [];
  const nested = [];
  let toks = [];
  let tok = null;
  let pre = ";";
  let preCond = false; // the separator before this command was && or || (pre still reads ";")
  let inBacktick = false;
  let glueNext = false; // a substitution just closed: a word starting here is glued to it
  let gluedFirst = false; // this command's first word is glued to the substitution before it
  const open = () => {
    if (tok !== null) return;
    tok = { v: "", dyn: glueNext };
    if (glueNext && !toks.length) gluedFirst = true;
    glueNext = false;
  };
  const push = () => {
    if (tok !== null) toks.push(tok);
    tok = null;
  };
  const end = (op, cond = false, gluedOpen = false) => {
    push();
    glueNext = false;
    const first = gluedFirst;
    gluedFirst = false;
    const kept = toks.filter((t) => t.v !== "{" && t.v !== "}");
    // A line break (or comment) right after `|`, `&&` or `||` continues that list: `a |⏎ b` is a pipeline.
    if (!kept.length && op === ";" && (pre === "|" || preCond)) {
      toks = [];
      return;
    }
    if (kept.length) cmds.push({ toks: kept, pre, post: op, cond: preCond, gluedOpen, gluedFirst: first });
    else if (cmds.length && (op === ")" || op === "|" || op === "&")) {
      // `(…) | x` / `(…) &`: keep the subshell's ")" so its directory is restored; the pipe or job
      // applies to the subshell as a whole, which never moves this shell anyway.
      const last = cmds[cmds.length - 1];
      if (!(last.post === ")" && op !== ")")) last.post = op;
    }
    toks = [];
    pre = op;
    preCond = cond;
  };
  const add = (c, dyn = false) => {
    open();
    tok.v += c;
    if (dyn) tok.dyn = true;
  };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === "\\" && i + 1 < src.length) {
      if (src[i + 1] !== "\n") add(src[i + 1]);
      i++;
    } else if (c === "'") {
      const j = src.indexOf("'", i + 1);
      add(src.slice(i + 1, j === -1 ? src.length : j));
      i = j === -1 ? src.length : j;
    } else if (c === '"') {
      open();
      let j = i + 1;
      for (; j < src.length && src[j] !== '"'; j++) {
        if (src[j] === "\\" && j + 1 < src.length) add(src[++j]);
        else if (src[j] === "$" && src[j + 1] === "(") {
          const k = closingParen(src, j + 1);
          nested.push(src.slice(j + 2, k));
          add(src.slice(j, k + 1), true);
          j = k;
        } else if (src[j] === "`") {
          const k = src.indexOf("`", j + 1);
          nested.push(src.slice(j + 1, k === -1 ? src.length : k));
          add("`", true);
          j = k === -1 ? src.length : k;
        } else add(src[j], src[j] === "$");
      }
      i = j;
    } else if (c === "$" && src[i + 1] === "'") {
      // $'…' (ANSI-C quoting): decode the escapes, so `$'\x2eenv'` is `.env`.
      let j = i + 2;
      let text = "";
      for (; j < src.length && src[j] !== "'"; j++) {
        if (src[j] !== "\\" || j + 1 >= src.length) {
          text += src[j];
          continue;
        }
        const r = src.slice(j + 1);
        let m;
        if ((m = /^x([0-9a-fA-F]{1,2})/.exec(r))) text += String.fromCharCode(parseInt(m[1], 16));
        else if ((m = /^(?:u([0-9a-fA-F]{1,4})|U([0-9a-fA-F]{1,8}))/.exec(r))) text += String.fromCodePoint(Math.min(parseInt(m[1] ?? m[2], 16), 0x10ffff));
        else if ((m = /^[0-7]{1,3}/.exec(r))) text += String.fromCharCode(parseInt(m[0], 8) & 0xff);
        else if ((m = /^c(.)/.exec(r))) text += String.fromCharCode(m[1].charCodeAt(0) & 31);
        else {
          m = [r[0]];
          text += { n: "\n", t: "\t", r: "\r", a: "\x07", b: "\b", e: "\x1b", E: "\x1b", f: "\f", v: "\v" }[r[0]] ?? r[0];
        }
        j += m[0].length;
      }
      add(text);
      i = j;
    } else if (c === "$" && src[i + 1] === '"') {
      // $"…" (locale string) is a double-quoted string: the next character opens it.
    } else if (c === "<" || c === ">" || (c === "&" && src[i + 1] === ">")) {
      // A redirection operator is a word of its own (`cat<.env` is cat, <, .env), with the file
      // descriptor number written right before it (`2>`).
      let op = "";
      glueNext = false;
      if (tok !== null && !tok.dyn && /^\d+$/.test(tok.v)) {
        op = tok.v;
        tok = null;
      } else push();
      const m = /^(?:&>>?|<<<|<<-?|<>|<&|>>|>&|>\||<|>)/.exec(src.slice(i));
      op += m[0];
      i += m[0].length - 1;
      toks.push({ v: op, dyn: false });
    } else if (c === "$" && src[i + 1] === "(") {
      // glued to the word before it: that word is the shell's to finish
      if (tok !== null) tok.dyn = true;
      end("(", false, tok !== null);
      i++;
    } else if (c === "`") {
      if (inBacktick) end(")");
      else {
        if (tok !== null) tok.dyn = true;
        end("(", false, tok !== null);
      }
      inBacktick = !inBacktick;
      glueNext = !inBacktick;
    } else if (c === ";" || c === "\n") {
      end(";");
    } else if (c === "(" || c === ")") {
      end(c);
      glueNext = c === ")";
    } else if (c === "&" || c === "|") {
      if (src[i + 1] === c) {
        end(";", true);
        i++;
      } else end(c);
    } else if (c === "#" && tok === null && !glueNext) {
      while (i < src.length && src[i] !== "\n") i++;
      end(";");
    } else if (/\s/.test(c)) {
      push();
      glueNext = false;
    } else {
      add(c, c === "$");
    }
  }
  end(";");
  return { cmds, nested };
}

const KEYWORDS = new Set(["do", "then", "else", "elif", "if", "while", "until", "!", "command", "builtin", "nohup"]);
/**
 * Programs that run the command after their options and a fixed number of operands (`taskset <mask>`,
 * `chrt <prio>`, `flock <file>`): name → [the options that take the next word as their value, operands].
 * An option glued to its value (`-oL`, `--output=L`) is one word.
 */
const RUNNERS = {
  stdbuf: [/^(-[ioe]|--(input|output|error))$/, 0],
  setsid: [null, 0],
  unbuffer: [null, 0],
  ionice: [/^(-[cnp]|--(class|classdata|pid|pgid|uid))$/, 0],
  taskset: [null, 1],
  chrt: [/^(-[TPD]|--sched-(runtime|period|deadline))$/, 1],
  flock: [/^(-[wE]|--(timeout|wait|conflict-exit-code))$/, 1],
  sudo: [/^(-[ugpChrtUDRT]|--(user|group|prompt|close-from|host|role|type|other-user|chdir|chroot|command-timeout))$/, 0],
  doas: [/^-[uC]$/, 0],
  time: [/^(-[of]|--(output|format))$/, 0],
  watch: [/^(-[nq]|--(interval|equexit))$/, 0],
};
/** watch's options that take no value (procps): any other option may take the next word (judged both ways). */
const WATCH_FLAG = /^(-[bcCdeghprtvwx]+|-[bcCdeghprtvwx]*[nq].+|--(beep|colou?r|no-colou?r|differences(=.*)?|errexit|chgexit|precise|no-rerun|no-title|no-wrap|no-linewrap|exec|help|version|interval=.*|equexit=.*))$/;
/** A wrapper's name, GNU coreutils' g-prefixed names (macOS Homebrew: gstdbuf, gtimeout, genv, …) read as the plain one. */
const wrapperName = (v) => (/^g(env|nice|nohup|stdbuf|timeout|time|chroot|xargs|find|locate|updatedb)$/.test(v) ? v.slice(1) : v);
/** A redirection operator word (the tokenizer splits them out): `>`, `2>>`, `&>`, `>&`, `<`, `<<`, `<<<`, … */
const REDIRECT_OP = /^\d*(?:&>>?|<<<|<<-?|<>|<&|>>|>&|>\||<|>)$/;
const ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/;
/** `env -S <string>` / `--split-string`: env splits the string into a command of its own. */
const ENV_SPLIT = /^(?:-[a-zA-Z]*?S|--split-string(?:=|$))([\s\S]*)$/;
/** `npx -c <string>`, `npm exec --call=<string>`, `script -c|--command <string>`: the string is a shell command. */
const EXEC_CALL = /^(?:-c|--call(?:=|$)|--command(?:=|$))([\s\S]*)$/;
/** `uv run` options whose value is the next word (`uv run --with x pytest`). */
const UV_VALUE_OPTS = /^(--with|--with-editable|--with-requirements|--extra|--group|--only-group|--no-group|--package|-p|--python|--env-file|--directory|--project|--index|--default-index|-i|--index-url|--extra-index-url|-f|--find-links)$/;
/** Package-manager options that take a value before the subcommand (`pnpm --filter api exec …`). */
const PM_VALUE_OPTS = /^(--filter|-F|-C|--dir|--prefix|-w|--workspace|--cwd)$/;

// xargs's options (BSD/macOS and GNU): taking a value, taking one only glued (`-i{}`, `--eof=x`), none.
const XARGS_SHORT_VALUE = "adEIJLnPRSs";
const XARGS_SHORT_OPTIONAL = "eil";
const XARGS_SHORT_FLAG = "0oprtx";
const XARGS_LONG_VALUE = new Set(["arg-file", "delimiter", "max-args", "max-procs", "max-chars", "process-slot-var"]);
const XARGS_LONG_OPTIONAL = new Set(["eof", "replace", "max-lines"]);
const XARGS_LONG_FLAG = new Set(["null", "interactive", "no-run-if-empty", "verbose", "exit", "show-limits", "version", "help", "open-tty"]);
// GNU parallel's: the input separators, its replacement strings, options taking a value, flags.
const PARALLEL_SEP = /^::::?\+?$/;
const PARALLEL_REPLACE = /\{(?:=[\s\S]*?=|[0-9]*[./#%+]*)\}/;
const PARALLEL_SHORT_VALUE = "aCdEIjLnNPsS";
const PARALLEL_SHORT_FLAG = "0gkmpqrtuvX";
const PARALLEL_LONG_VALUE = new Set(["id", "semaphorename", "semaphoretimeout", "st", "arg-file", "arg-file-sep", "arg-sep", "basefile", "bf", "block", "block-size", "colsep", "delay", "delimiter", "env", "eof", "halt", "jobs", "joblog", "load", "max-args", "max-chars", "max-lines", "max-procs", "max-replace-args", "memfree", "nice", "process-slot-var", "res", "results", "retries", "return", "rpl", "slf", "ssh", "sshlogin", "sshloginfile", "tag-string", "tagstring", "template", "tf", "timeout", "tmpdir", "transferfile", "wd", "workdir"]);
// fd's exec options (`-x`/`--exec`, `-X`/`--exec-batch`, glued after its flags: `-Hx`) and the
// placeholders it fills with each path found; without one it appends the path.
const FD_EXEC = /^(?:-[HIusigFalLp0q1]*[xX]|--exec|--exec-batch)$/;
const FD_PLACEHOLDER = /\{(?:|\/|\/\/|\.|\/\.)\}/;
// rush's options taking a value, and its placeholders ({}, {.}, {/}, {#}, {1}, {^suffix}, {@re}, …).
const RUSH_VALUE = /^(-[vCDdjnJiorTt]|--(assign|continue-file|record-delimiter|records-delimiter|field-delimiter|jobs|nrecords|records-join-sep|infile|out-file|retries|retry-interval|timeout|trim|cleanup-time))$/;
const RUSH_FLAG = /^(-[ckeqIh]|--(continue|keep-order|stop-on-error|propagate-exit-status|immediate-output|dry-run|verbose|eta|help|version))$/;
const RUSH_PLACEHOLDER = /\{[^{}\s]*\}/g;
const PARALLEL_LONG_FLAG = new Set(["fg", "bg", "wait", "semaphore", "bar", "dry-run", "dryrun", "eta", "group", "interactive", "keep-order", "lb", "line-buffer", "no-notice", "no-run-if-empty", "null", "pipe", "pipe-part", "pipepart", "progress", "quote", "tag", "ungroup", "verbose", "will-cite", "xargs"]);

/**
 * Peel env assignments and wrappers; returns the index of the real program in the command. `alts`,
 * when given, collects the index of each wrapper option the guard does not know (an xargs option):
 * read here as a flag, it may instead take the next word as its value. `out`, when given, counts in
 * `out.appends` the words a wrapper appends to the command at run time (xargs without a replace string).
 */
function programIndex(t, alts = null, out = null) {
  let i = 0;
  while (i < t.length) {
    const v = wrapperName(path.basename(t[i].v));
    if (REDIRECT_OP.test(t[i].v)) i += 2; // a redirection before the program (`>/dev/null cmd`)
    else if (ASSIGN.test(t[i].v) || KEYWORDS.has(v)) i++;
    else if ((v === "busybox" || v === "toybox") && t[i + 1] && !t[i + 1].v.startsWith("-")) i++; // `busybox <applet> …` runs the applet
    else if (Object.hasOwn(RUNNERS, v)) {
      const [takes, operands] = RUNNERS[v];
      i++;
      while (i < t.length && t[i].v.startsWith("-") && t[i].v !== "-") {
        if (t[i].v === "--") {
          i++;
          break;
        }
        if (v === "flock" && EXEC_CALL.test(t[i].v)) return i; // `flock -c '<cmd>' <file>`: checked as a command
        if (v === "watch" && !takes.test(t[i].v) && !WATCH_FLAG.test(t[i].v)) alts?.push(i);
        i += takes?.test(t[i].v) ? 2 : 1;
      }
      i += operands;
      // `flock <file> -c '<cmd>'`: its options may follow the file
      while (v === "flock" && i < t.length && t[i].v.startsWith("-")) {
        if (EXEC_CALL.test(t[i].v)) return i;
        i += takes.test(t[i].v) ? 2 : 1;
      }
    } else if (v === "exec") {
      i++;
      while (i < t.length && t[i].v.startsWith("-")) i += t[i].v === "-a" ? 2 : 1;
    } else if (v === "caffeinate" || v === "arch") {
      i++;
      while (i < t.length && t[i].v.startsWith("-")) i += (v === "caffeinate" ? /^-[tw]$/ : /^-[ed]$/).test(t[i].v) ? 2 : 1;
    } else if (v === "script") {
      // script [options] [file [command …]]: the first word after the options is the typescript file.
      i++;
      while (i < t.length && t[i].v.startsWith("-")) {
        if (EXEC_CALL.test(t[i].v)) return i; // `script -c '<cmd>'`: checked as a command
        i += /^-[FtTIOBEm]$/.test(t[i].v) ? 2 : 1;
      }
      i++;
    } else if (v === "bun" && t[i + 1]?.v === "x") {
      i += 2;
      while (i < t.length && t[i].v.startsWith("-")) i += /^(-p|--package)$/.test(t[i].v) ? 2 : 1;
    } else if (v === "env") {
      i++;
      while (i < t.length) {
        const o = t[i].v;
        if (ENV_SPLIT.test(o)) return i; // checkCommand checks the split string as a command
        if (/^(-u|--unset|-C|--chdir|-P)$/.test(o)) i += 2;
        else if (o.startsWith("-") || ASSIGN.test(o)) i++;
        else break;
      }
    } else if ((v === "bundle" && t[i + 1]?.v === "exec") || ((v === "uv" || v === "poetry" || v === "pipenv") && t[i + 1]?.v === "run")) {
      // `bundle exec`, `uv run`, `poetry run`, `pipenv run` run the command after them.
      i += 2;
      while (i < t.length && t[i].v.startsWith("-")) i += v === "uv" && UV_VALUE_OPTS.test(t[i].v) ? 2 : 1;
    } else if (v === "nice") {
      i++;
      if (t[i]?.v === "-n") i += 2;
      else if (/^-n?-?\d+$/.test(t[i]?.v ?? "")) i++;
    } else if (v === "timeout") {
      i++;
      while (i < t.length && t[i].v.startsWith("-")) i += /^(-s|--signal|-k|--kill-after)$/.test(t[i].v) ? 2 : 1;
      i++;
    } else if (v === "xargs") {
      i++;
      let rep = null;
      // xargs's options as getopt reads them (BSD and GNU): a short option taking a value takes the
      // rest of its word or the next word, short options bundle (`-0n1`), a long one takes `=value`
      // or the next word (the optional ones only `=value`), `--` ends them. An option not known may
      // or may not take the next word: both readings are judged (alts, checkCommand).
      while (i < t.length && t[i].v.startsWith("-") && t[i].v !== "-") {
        const o = t[i].v;
        if (o === "--") {
          i++;
          break;
        }
        let used = 1;
        if (o.startsWith("--")) {
          const eq = o.indexOf("=");
          const name = o.slice(2, eq < 0 ? undefined : eq);
          if (XARGS_LONG_VALUE.has(name)) used = eq < 0 ? 2 : 1;
          else if (XARGS_LONG_OPTIONAL.has(name)) {
            if (name === "replace") rep = eq < 0 ? "{}" : o.slice(eq + 1);
          } else if (!XARGS_LONG_FLAG.has(name) || eq >= 0) alts?.push(i);
        } else {
          for (let k = 1; k < o.length; k++) {
            const ch = o[k];
            if (XARGS_SHORT_VALUE.includes(ch)) {
              const val = k < o.length - 1 ? o.slice(k + 1) : (t[i + 1]?.v ?? null);
              if (k === o.length - 1) used = 2;
              if (ch === "I" || ch === "J") rep = val;
              break;
            }
            if (XARGS_SHORT_OPTIONAL.includes(ch)) {
              if (ch === "i") rep = k < o.length - 1 ? o.slice(k + 1) : "{}";
              break;
            }
            if (!XARGS_SHORT_FLAG.includes(ch)) {
              alts?.push(i);
              break;
            }
          }
        }
        i += used;
      }
      // xargs puts what it reads in place of its replace string: such a word is not a literal.
      // Without one it appends what it reads to the command: one word the shell builds, at its end.
      if (rep) {
        for (let k = i; k < t.length; k++) if (t[k].v.includes(rep)) t[k] = { ...t[k], dyn: true };
      } else if (out) out.appends = (out.appends ?? 0) + 1;
    } else if (v === "npx" || v === "bunx" || v === "corepack" || (PKG_MANAGERS.has(v) && /^(exec|x|dlx)$/.test(pmSubcommand(t, i)))) {
      // `npm exec`, `npm x`, `pnpm exec|dlx`, `yarn exec|dlx` run their argument like npx does.
      if (PKG_MANAGERS.has(v)) {
        i++;
        while (i < t.length && t[i].v.startsWith("-")) i += PM_VALUE_OPTS.test(t[i].v) ? 2 : 1;
      }
      i++;
      while (i < t.length && t[i].v.startsWith("-")) {
        if (v !== "corepack" && EXEC_CALL.test(t[i].v)) return i; // checkCommand checks the -c string as a command
        i += /^(-p|--package)$/.test(t[i].v) ? 2 : 1;
      }
    } else break;
  }
  // A wrapper or redirection with nothing after it (`exec >`, `script -q`) must not point past the end.
  return Math.min(i, t.length);
}

/**
 * Is this `git-credential-cache exit` (`git credential-cache exit`)? It stops the cache daemon and
 * prints nothing: the one credential helper call that hands out no credential.
 */
function cacheExit(helper, rest) {
  if (helper !== "git-credential-cache") return false;
  const ops = [];
  for (let j = 0; j < rest.length; j++) {
    if (rest[j].dyn) return false;
    if (/^--(socket|timeout)$/.test(rest[j].v)) j++;
    else if (!rest[j].v.startsWith("-")) ops.push(rest[j].v);
  }
  return ops.length === 1 && ops[0] === "exit";
}

/** The first word after a package manager's leading options (`pnpm --filter api exec` → exec). */
function pmSubcommand(t, i) {
  let j = i + 1;
  while (j < t.length && t[j].v.startsWith("-")) j += PM_VALUE_OPTS.test(t[j].v) ? 2 : 1;
  return t[j]?.v ?? "";
}

/** A program's name: its basename without an `@version` suffix (`npx prisma@5` runs prisma). */
const bare = (v) => path.basename(v).replace(/(.)@[^@/]*$/, "$1");
const toks = (ws) => ws.map((v) => ({ v, dyn: false }));

function realpathOrSelf(p) {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
}

/** The real path of `p`, resolving the symlinks of its deepest existing ancestor (`p` may not exist yet). */
function realPathOf(p) {
  let head = p;
  const tail = [];
  for (;;) {
    try {
      // .native canonicalises case too: on a case-insensitive disk `<MAIN>` spelled in another case
      // is still <MAIN>.
      return path.join(fs.realpathSync.native(head), ...tail);
    } catch {
      const up = path.dirname(head);
      if (up === head) return p;
      tail.unshift(path.basename(head));
      head = up;
    }
  }
}

/** node_modules symlinks at depth <= 3 (what `find . -maxdepth 3 -name node_modules -type l` finds). */
export function symlinkedNodeModules(dir) {
  const hits = [];
  const walk = (d, depth) => {
    if (depth > 3) return;
    let entries;
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.name === "node_modules") {
        if (e.isSymbolicLink()) hits.push(path.relative(dir, p));
        continue; // never descend into node_modules
      }
      if (e.isDirectory() && !e.name.startsWith(".")) walk(p, depth + 1);
    }
  };
  walk(dir, 1);
  return hits;
}

/** The checkout root above `dir` (the directory holding `.git`, file or folder), or null. */
function gitRoot(dir) {
  for (let d = dir; ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, ".git"))) return d;
    if (path.dirname(d) === d) return null;
  }
}

const MUTATING_GIT = new Set(["checkout", "switch", "pull", "reset", "stash", "merge", "rebase", "commit", "push", "cherry-pick", "restore", "clean", "am", "revert", "rm", "mv", "apply", "add", "notes"]);
/** Long options git would accept abbreviated (`--no-verif`, `--forc`): a >= 5-character prefix counts as the option. */
const LONG_DANGER = ["--no-verify", "--force", "--delete", "--mirror", "--all", "--update-head-ok", "--ignore-other-worktrees"];
const longName = (f) => {
  const name = f.split("=")[0];
  return f.startsWith("--") && name.length >= 5 ? (LONG_DANGER.find((d) => d.startsWith(name)) ?? f) : f;
};
/** Programs that run a command elsewhere; a Postgres tool among their words is checked like one run here. */
const REMOTE_EXEC = new Set(["docker", "podman", "kubectl", "oc", "ssh"]);
const MESSAGE_FLAGS = new Set(["-m", "--message", "-b", "--body", "-t", "--title", "--subject"]);
const INSTALL_VERBS = new Set(["ci", "install", "i", "add", "update", "up", "uninstall", "remove", "rm", "un", "upgrade"]);
const PG_TOOLS = new Set(["psql", "pg_dump", "pg_restore", "createdb", "dropdb", "pgcli", "vacuumdb"]);
const GREPS = new Set(["grep", "egrep", "fgrep", "rg", "ag"]);
// Options of each grep that take a value (a path glob among them: `rg -g .env`), so the word after
// one is that value, never the search pattern the guard lets through unchecked. grep's -g/--glob
// are ugrep's (Claude Code's Bash runs ugrep as `grep`).
const GREP_LONG = ["--context", "--after-context", "--before-context", "--max-count", "--regexp", "--file"];
/** Option values a grep matches as a path glob itself: no shell dotfile rule, `\\` escapes. */
const GREP_GLOBS = new Set(["-g", "--glob", "--iglob", "--include"]);
/**
 * find's tests that glob-match a file NAME the same way. Not -path/-wholename: the guard checks a
 * glob's last segment, and an excluding `-not -path` glob ending in `/*` would read as `*`.
 */
const FIND_GLOBS = new Set(["-name", "-iname", "-lname", "-ilname"]);
const GREP_OPTS = {
  grep: { short: "ABCmdDefg", long: [...GREP_LONG, "--glob", "--include", "--exclude", "--exclude-dir", "--exclude-from", "--label", "--binary-files", "--devices", "--directories", "--group-separator"] },
  rg: { short: "ABCmjMEgtTrdef", long: [...GREP_LONG, "--glob", "--iglob", "--type", "--type-not", "--type-add", "--type-clear", "--replace", "--max-depth", "--max-filesize", "--pre", "--pre-glob", "--ignore-file", "--sort", "--sortr", "--colors", "--color", "--encoding", "--engine", "--path-separator", "--threads", "--max-columns", "--context-separator", "--field-match-separator", "--field-context-separator", "--dfa-size-limit", "--regex-size-limit"] },
  ag: { short: "ABCmGgpef", long: [...GREP_LONG, "--file-search-regex", "--ignore", "--ignore-dir", "--path-to-ignore", "--depth", "--after", "--before", "--workers", "--pager"] },
};
/**
 * A grep's argv read for its search pattern: the index of the pattern operand (-1 when none, or
 * when `-e`/`-f`/`--regexp`/`--file` in any form gives it, then every operand is a file) and every
 * option value as {opt, v}, attached ones (`-g.env`, `-uug.env`, `--glob=.env`) split out.
 */
function grepArgs(prog, a) {
  const o = GREP_OPTS[prog] ?? GREP_OPTS.grep;
  const values = [];
  let first = -1;
  for (let i = 1; i < a.length; i++) {
    const v = a[i];
    if (v === "--") {
      if (first < 0 && i + 1 < a.length) first = i + 1;
      break;
    }
    const eq = v.indexOf("=");
    if (v.startsWith("--")) {
      const name = eq > 0 ? v.slice(0, eq) : v;
      if (eq > 0) values.push({ opt: name, v: v.slice(eq + 1) });
      else if (o.long.includes(v)) values.push({ opt: v, v: a[++i] ?? "" });
    } else if (v.startsWith("-") && v.length > 1) {
      const k = [...v.slice(1)].findIndex((ch) => o.short.includes(ch));
      if (k >= 0) values.push({ opt: `-${v[k + 1]}`, v: k + 2 < v.length ? v.slice(k + 2) : a[++i] ?? "" });
    } else if (first < 0) first = i;
  }
  const fromOption = values.some((x) => ["-e", "-f", "--regexp", "--file"].includes(x.opt));
  return { pattern: fromOption ? -1 : first, values };
}
const ENV_FLOOR = [".env", ".env.local"];
const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh", "mksh", "ash", "hush", "fish"]);
/** Programs whose arguments name code they execute (`source`/`.` included: sourcing runs a script). */
const INTERPRETERS = new Set([...SHELLS, "node", "tsx", "ts-node", "deno", "bun", "python", "python3", "ruby", "perl", "source", "."]);
const PKG_MANAGERS = new Set(["npm", "pnpm", "yarn"]);
/** npm's aliases of `run` (npm help run-script). */
const RUN_ALIASES = { "run-script": "run", rum: "run", urn: "run" };
/**
 * Git config that can switch off the hook gate or run code on ordinary commands: a hooks path, an
 * alias (`!sh`, `commit --no-verify`), an included file, a clean/smudge filter (it can also make
 * `git hash-object`/`status` report any content as unchanged), an attributes file that assigns
 * one, an fsmonitor hook, an ssh command, an external diff.
 */
const GIT_CONFIG_DANGER = /^(core\.hookspath|alias\.|include\.|includeif\.|filter\.|core\.attributesfile|core\.fsmonitor|core\.sshcommand|diff\.external)/i;
/**
 * The other git config keys whose value is a program git runs (git-config(1)): pager, editors,
 * askpass, proxy and alternate-refs commands, credential helpers (`credential.<url>.helper` too),
 * gpg programs, diff/merge drivers and textconv, difftool/mergetool/browser/man/guitool commands,
 * config hooks (`hook.*`), trailer, tar, sendemail and imap commands, upload-pack and gc hooks.
 * `submodule.<name>.update` runs only a `!command`; `protocol[.ext].allow` lets an `ext::` URL run one.
 */
const GIT_CONFIG_PROGRAM = /^(core\.(pager|editor|askpass|gitproxy|alternaterefscommand)|sequence\.editor|pager\..+|interactive\.difffilter|credential\.(.+\.)?helper|gpg\.((.+\.)?program|ssh\.defaultkeycommand)|diff\..+\.(textconv|command)|merge\..+\.driver|(difftool|mergetool|browser|man)\..+\.(cmd|path)|guitool\..+\.cmd|hook\..+|trailer\..+\.(cmd|command)|tar\..+\.command|sendemail\.(smtpserver|tocmd|cccmd|headercmd|sendmailcmd)|imap\.tunnel|instaweb\.httpd|uploadpack\.packobjectshook|gc\.recentobjectshook)$/i;
/** The variables git reads for the same programs (a protocol list naming `ext`, a command directory). */
const GIT_PROGRAM_ENV = /^(GIT_PAGER|GIT_EDITOR|GIT_SEQUENCE_EDITOR|GIT_SSH|GIT_SSH_COMMAND|GIT_ASKPASS|SSH_ASKPASS|GIT_EXTERNAL_DIFF|GIT_PROXY_COMMAND|PAGER|EDITOR|VISUAL|GIT_EXEC_PATH|GIT_ALLOW_PROTOCOL)=([\s\S]*)$/;
/** A value that runs nothing worth checking: a no-op program, a boolean (`pager.<cmd>`), or empty (resets a helper list). */
const GIT_NOOP = /^(|true|false|:|cat|yes|no|on|off|0|1)$/i;

/**
 * Does setting git config `key` to `value` make git run a program? `value` undefined = unknown (a
 * config-file write, `--config-env`, or a value the shell builds): only the value tells a no-op apart.
 */
function gitConfigRuns(key, value) {
  if (/^submodule\..+\.update$/i.test(key)) return value === undefined || value.trimStart().startsWith("!");
  if (/^protocol\.(ext\.)?allow$/i.test(key)) return value === undefined || !/^never$/i.test(value.trim());
  return GIT_CONFIG_PROGRAM.test(key) && (value === undefined || !GIT_NOOP.test(value.trim()));
}

/** Does `NAME=value` in front of git hand it a program to run? A value the shell builds is unknown. */
function gitEnvRuns(tok) {
  const m = GIT_PROGRAM_ENV.exec(tok.v);
  if (!m) return false;
  if (m[1] === "GIT_EXEC_PATH") return true;
  if (m[1] === "GIT_ALLOW_PROTOCOL") return tok.dyn || /(^|:)ext(:|$)/.test(m[2]);
  return tok.dyn || !GIT_NOOP.test(m[2].trim());
}

/**
 * The commands a git command hands to a shell through its options: `rebase -x|--exec`, `bisect run`,
 * `submodule foreach`, `filter-branch --*-filter`, `difftool -x|--extcmd`, `grep -O|--open-files-in-pager`,
 * `--upload-pack`/`--receive-pack`/`--exec` (`ls-remote -u`), `send-email --to-cmd|--cc-cmd|
 * --header-cmd|--sendmail-cmd|--smtp-server`, `instaweb -d|--httpd`; long ones by any prefix, short
 * ones bundled too. Each is {text} (a shell string) or {argv} (words run as a command). `rest` is the
 * argv after the subcommand.
 */
function gitOptionCommands(sub, rest) {
  const out = [];
  const a = rest.map((x) => x.v);
  if (sub === "bisect" && a[0] === "run") return a.length > 1 ? [{ argv: rest.slice(1) }] : [];
  // `git submodule` takes its own options before its subcommand (`submodule --quiet foreach`).
  let s = 0;
  while (sub === "submodule" && s < a.length && a[s].startsWith("-") && a[s] !== "--") s++;
  if (sub === "submodule" && a[s] === "foreach") {
    let k = s + 1;
    while (k < a.length && a[k].startsWith("-")) k++;
    return k < a.length ? [{ text: a.slice(k).join(" ") }] : [];
  }
  const long = ["--exec", "--upload-pack", "--receive-pack", "--extcmd", "--open-files-in-pager"];
  if (sub === "filter-branch") long.push("--env-filter", "--tree-filter", "--index-filter", "--parent-filter", "--msg-filter", "--commit-filter", "--tag-name-filter");
  // The options that name what a config key would (sendemail.toCmd, …, instaweb.httpd).
  if (sub === "send-email") long.push("--to-cmd", "--cc-cmd", "--header-cmd", "--sendmail-cmd", "--smtp-server");
  if (sub === "instaweb") long.push("--httpd");
  const short = { rebase: "x", difftool: "x", "ls-remote": "u", instaweb: "d" }[sub];
  for (let k = 0; k < a.length; k++) {
    const v = a[k];
    if (v === "--") break;
    const eq = v.indexOf("=");
    const name = eq > 0 ? v.slice(0, eq) : v;
    // git takes any unambiguous prefix of a long option (`--exe`, `--upload-pa=`): a word that is a
    // prefix of one of these is read as it (an ambiguous one git refuses, so nothing is missed).
    const hits = /^--[^-]/.test(name) ? long.filter((l) => l.startsWith(name)) : [];
    if (hits.length) {
      if (eq > 0) out.push({ text: v.slice(eq + 1) });
      else if (hits.some((h) => h !== "--open-files-in-pager") && k + 1 < a.length) out.push({ text: a[++k] });
    } else if (/^-[A-Za-z0-9]/.test(v)) {
      // Short options bundle (`-qx cmd`, `-qx'cmd'`): the one that takes a value takes the rest of
      // the word, or the next word; grep's -O takes only an attached value.
      for (let j = 1; j < v.length && /[A-Za-z0-9]/.test(v[j]); j++) {
        if (v[j] === short) {
          if (j + 1 < v.length) out.push({ text: v.slice(j + 1) });
          else if (k + 1 < a.length) out.push({ text: a[++k] });
          break;
        }
        if (sub === "grep" && v[j] === "O") {
          if (j + 1 < v.length) out.push({ text: v.slice(j + 1) });
          break;
        }
      }
    }
  }
  return out;
}
/** Is the key of `key[=value]` built by the shell (a variable, `$( )`, backticks)? */
const dynamicKey = (kv) => /[$`]/.test(kv.split("=")[0]);
/** Git config that redirects where git pushes or fetches: a remote's url/pushurl/push refspec, a url rewrite. */
const GIT_REMOTE_CONFIG = /^(remote\.|url\.|push\.)/i;
/** Environment that swaps the config file git reads (and with it hooksPath, aliases, includes). */
const GIT_HOME_ENV = /^(HOME|XDG_CONFIG_HOME)=/;
/** Environment that injects git config into every git command. */
const GIT_CONFIG_ENV = /^GIT_CONFIG_(COUNT|KEY_\d+|PARAMETERS|GLOBAL|SYSTEM)=/;
// Programs that name files without reading them: a credential file may be listed, never read.
const LISTERS = new Set(["ls", "tree", "stat", "du", "eza", "exa", "lsd", "test", "[", "realpath", "readlink", "dirname", "basename", "cd", "pushd", "echo", "printf"]);
const SCRIPT_EXT = /\.(sh|js|mjs|cjs|ts|mts|cts|py)$/;

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const words = (cmd) => cmd.trim().split(/\s+/);
/** Rule words peeled like a command's (`npx playwright test` → `playwright test`). */
const peel = (ws) => {
  const rest = ws.slice(programIndex(toks(ws)));
  return rest.length ? rest : ws;
};

/**
 * The deny rules for the merge gate: a worker never runs it, it is the orchestrator's, one PR at
 * a time. The command's program decides the matcher: a shell + script, or a program written as a
 * path, becomes a `path` rule (it matches when that file is executed, from any cwd); anything else
 * an `argv` rule. Every other word that looks like a repo script gets a `path` rule too. When the
 * fast gate is the merge gate plus extra words (`npm run check` + `-- --fast`), those words allow it.
 */
function gateRules(merge, fast) {
  const m = words(merge);
  const f = words(fast);
  const allowWith = f.length > m.length && m.every((w, i) => f[i] === w) ? f.slice(m.length) : undefined;
  const reason = `\`${merge}\` is the merge gate: the orchestrator's alone. Run \`${fast}\` plus your diff's tests.`;
  const rule = (r) => ({ ...r, ...(allowWith && { allowWith }), reason });
  const w = m.slice(programIndex(toks(m)));
  if (!w.length) return [];
  const rules = [];
  let primary = 0;
  if (SHELLS.has(bare(w[0])) && w.some((x, i) => i > 0 && !x.startsWith("-"))) {
    primary = w.findIndex((x, i) => i > 0 && !x.startsWith("-"));
    rules.push(rule({ path: w[primary] }));
  } else if (w[0].includes("/")) rules.push(rule({ path: w[0] }));
  else rules.push(rule({ argv: w }));
  w.forEach((x, i) => {
    if (i > 0 && i !== primary && !x.startsWith("-") && (x.includes("/") || SCRIPT_EXT.test(x))) rules.push(rule({ path: x }));
  });
  return rules;
}

/**
 * The repo's rules from its contract (null = engine rules only; the CLI never passes null for a
 * sapu worker — a missing contract blocks it instead).
 */
export function compileRules(contract) {
  const g = contract ? contract.guard : { envFiles: [], postgres: null, deny: [] };
  const deny = g.deny.map((r) => (r.argv ? { ...r, argv: peel(r.argv) } : r));
  if (contract) deny.push(...gateRules(contract.gate.merge, contract.gate.fast), ...(contract.gate.select ? gateRules(contract.gate.select, contract.gate.fast) : []));
  // guard.postgres, then each guard.databases entry: one matcher per engine and entry.
  const dbEntry = (engine, d) => ({ engine, ports: new Set(d.ports.map(Number)), dbs: new Set(d.databases), label: `${engine === "postgres" ? "" : `${engine} `}${[...d.ports.map((p) => `:${p}`), ...d.databases].join(", ")}` });
  const dbs = [...(g.postgres ? [["postgres", g.postgres]] : []), ...(Array.isArray(g.databases) ? g.databases.map((d) => [d.engine, d]) : [])];
  return {
    base: contract ? contract.baseBranch : null,
    // lowercase: a case-insensitive filesystem (macOS) opens `.ENV` as `.env`
    envFiles: new Set([...ENV_FLOOR, ...g.envFiles].map((f) => f.toLowerCase())),
    dbs: dbs.filter(([, d]) => d.ports.length + d.databases.length > 0).map(([engine, d]) => dbEntry(engine, d)),
    deny,
    // The labels only the owner applies (compared without case, as GitHub does): the one accepting an
    // outsider's issue, the one marking a finding only the owner can rule on, and the provenance of an
    // agent-filed issue (removing it would launder the issue into a plain trusted one).
    ownerLabels: [acceptedLabel(contract), needsOwnerLabel(contract), agentFiledLabel(contract)].map((l) => l.toLowerCase()),
    accepted: acceptedLabel(contract).toLowerCase(),
    agentFiled: agentFiledLabel(contract),
    // agentFiledNeedsAcceptance: a subagent's new issue must carry the agent-filed label, written literally.
    agentFiledGate: !!contract && contract.agentFiledNeedsAcceptance === true,
    // The worker step budget: the contract's tuning.stepBudget over the defaults.
    steps: resolveTuning(contract).stepBudget,
    // The worker context budget: the contract's tuning.contextBudget over the defaults.
    context: resolveTuning(contract).contextBudget,
  };
}

// gh's own commands (`gh --help`, help topics included). Any other first word is an alias or an
// extension, which the guard cannot see through: refused. `co` is gh's built-in alias for `pr checkout`.
const GH_COMMANDS = new Set([
  "agent-task", "alias", "api", "attestation", "auth", "browse", "cache", "codespace", "completion", "config", "copilot", "discussion",
  "extension", "gist", "gpg-key", "help", "issue", "label", "licenses", "org", "pr", "preview", "project", "release", "repo", "ruleset",
  "run", "search", "secret", "skill", "ssh-key", "status", "variable", "workflow",
  "accessibility", "actions", "environment", "exit-codes", "formatting", "mintty", "reference", "telemetry",
]);
// Options of `git fetch`/`git pull` that take their value as the next word.
const FETCH_VALUE_OPTS = new Set(["--depth", "--deepen", "--shallow-since", "--shallow-exclude", "-j", "--jobs", "--upload-pack", "-o", "--server-option", "--negotiation-tip", "--refmap", "--filter", "-s", "--strategy", "-X", "--strategy-option"]);
/**
 * The words of `v` a label name could be (lower case): does one of them name one of `labels`? Read as
 * written, and as a route: without its query string or fragment (`labels/<name>?x=1`, `…#`), each
 * read URL-decoded whole and also `%XX` by `%XX`, so a malformed escape elsewhere hides nothing.
 */
const namesLabel = (v, labels) => {
  const words = new Set();
  for (const s of [v, v.replace(/[?#][\s\S]*$/, "")]) {
    const reads = [s, pct(s)];
    try {
      reads.push(decodeURIComponent(s));
    } catch {
      /* a malformed escape: the %XX reading above stands */
    }
    for (const r of reads) for (const w of r.toLowerCase().split(/[\s,="'/[\]{}()]+/)) words.add(w);
  }
  return [].concat(labels).some((l) => words.has(l));
};

const ENGINE_ONLY = compileRules(null);

// ---- env files ------------------------------------------------------------------------------

/** Shell brace expansion (`.{env,md}`), innermost group first; null when it would explode (treated as a match). */
function expandBraces(s, out = [], budget = { n: 256 }) {
  const m = /\{([^{}]*,[^{}]*)\}/.exec(s);
  if (!m) {
    if (--budget.n < 0) return null;
    out.push(s);
    return out;
  }
  for (const alt of m[1].split(",")) if (expandBraces(s.slice(0, m.index) + alt + s.slice(m.index + m[0].length), out, budget) === null) return null;
  return out;
}

/**
 * A file-name glob as a regex, by default with the shell's dotfile rule: a leading `*` or `?`
 * never matches a leading `.` (so `*` is not `.env`), but a bracket may (`[.]env` is). `dotfiles`
 * drops that rule (ripgrep's `-g`). Negated brackets and POSIX classes are read as "any
 * character": the guard asks whether a glob COULD match.
 */
/**
 * The bracket expression opening at g[i], read as fnmatch/find read it, or null when it never
 * closes (then `[` is a literal). `\x` is the literal x, also as a range end and before `]`; a `]`
 * first in the set is a member. Negated sets and `[:class:]`, `[.coll.]`, `[=equiv=]` read as
 * "any character" (the guard asks whether a glob COULD match). A reversed range (`[t-h]`, as in a
 * Markdown `[Test-health]`) gets both ends and everything between: tools disagree on it, and a
 * regex built from it as written would throw. `escapes` = false: `\\` is a member like any other.
 */
function bracket(g, i, escapes = true) {
  const e = (ch) => (/[\\\]^-]/.test(ch) ? `\\${ch}` : ch);
  let j = i + 1;
  let any = g[j] === "!" || g[j] === "^";
  if (any) j++;
  let cls = "";
  const lit = (k) => (escapes && g[k] === "\\" && k + 1 < g.length ? [g[k + 1], k + 1] : [g[k], k]);
  for (let first = true; j < g.length; j++, first = false) {
    if (g[j] === "]" && !first) return { end: j, cls: any ? "[^/]" : `[${cls}]` };
    if (g[j] === "[" && /[:.=]/.test(g[j + 1] ?? "")) {
      const close = g.indexOf(`${g[j + 1]}]`, j + 2);
      if (close > 0) {
        any = true;
        j = close + 1;
        continue;
      }
    }
    const [lo, k] = lit(j);
    j = k;
    if (g[j + 1] === "-" && j + 2 < g.length && g[j + 2] !== "]") {
      const [hi, m] = lit(j + 2);
      const [a, b] = [lo, hi].sort();
      cls += `${e(a)}-${e(b)}`;
      j = m;
    } else cls += e(lo);
  }
  // `[.\]env` never closes when `\]` is an escape, yet macOS fnmatch reads it as the set {.} then
  // `env`: read `\` as a member and close at the first `]`, as the guard always did.
  return escapes ? bracket(g, i, false) : null;
}

function globRegex(g, dotfiles = false) {
  let re = "";
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === "*") re += i === 0 && !dotfiles ? "(?!\\.)[^/]*" : "[^/]*";
    else if (c === "?") re += i === 0 && !dotfiles ? "[^./]" : "[^/]";
    else if (c === "\\" && i + 1 < g.length) re += esc(g[++i]);
    else if (c === "[") {
      const b = bracket(g, i);
      if (!b) {
        re += "\\[";
        continue;
      }
      re += b.cls;
      i = b.end;
    } else re += esc(c);
  }
  try {
    return new RegExp(`^${re}$`, "i");
  } catch {
    return /[\s\S]*/;
  }
}

function isEnvName(name, rules, dotfiles, escapes) {
  if (rules.envFiles.has(name.toLowerCase())) return true;
  if (!(escapes ? /[*?[\\]/ : /[*?[]/).test(name)) return false; // `escapes`: `\.env` is `.env` to find/fnmatch
  const re = globRegex(name, dotfiles);
  return [...rules.envFiles].some((n) => re.test(n));
}

/**
 * Does this word name a protected env file — itself, as an option/assignment value
 * (`--env-file=.env`), a glob or a brace list? `dotfiles`: a leading wildcard may match a dotfile.
 * `escapes`: a backslash escapes, as in a glob the program matches itself (`find -name '\\.env'`).
 */
function isEnvFile(v, rules, { dotfiles = false, escapes = false, braces = true } = {}) {
  const eq = v.lastIndexOf("=");
  for (const c of eq >= 0 ? [v, v.slice(eq + 1)] : [v]) {
    const alts = braces ? expandBraces(c) : [c];
    if (alts === null || alts.some((x) => isEnvName(path.basename(x.replace(/\/+$/, "")), rules, dotfiles, escapes))) return true;
  }
  return false;
}

// ---- protected Postgres targets -----------------------------------------------------------------

const pct = (s) => s.replace(/%([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));

/** A URL (`scheme://[user@]host[:port][,host:port]/db?…`) with a protected port after any host, or a protected database as its path. */
function urlTarget(v, isPort, isDb) {
  for (const m of v.matchAll(/[A-Za-z][A-Za-z0-9+.-]*:\/\/([^\s'"]*)/g)) {
    const rest = m[1];
    const cut = rest.search(/[/?#]/);
    const authority = cut < 0 ? rest : rest.slice(0, cut);
    for (const h of authority.slice(authority.lastIndexOf("@") + 1).split(",")) if (isPort(/:(\d+)$/.exec(pct(h))?.[1])) return true;
    if (cut >= 0 && rest[cut] === "/" && isDb(pct(rest.slice(cut + 1).split(/[/?#]/)[0]))) return true;
  }
  return false;
}

/** Ports compare as numbers (`-p 06543` is 6543); a database path counts only inside a URL (`2>/dev/null` is not db `dev`). */
function dbTarget(values, prog, pg) {
  if (!pg) return false;
  if (REMOTE_EXEC.has(prog)) {
    // `docker exec db psql app_dev`, `ssh host "psql app_dev"`: check what the Postgres tool gets.
    const flat = values.flatMap((v) => v.split(/\s+/)).filter(Boolean);
    const k = flat.findIndex((v) => PG_TOOLS.has(bare(v)));
    if (k >= 0 && dbTarget(flat.slice(k + 1), bare(flat[k]), pg)) return true;
  }
  const isPort = (x) => /^\d+$/.test(x ?? "") && pg.ports.has(Number(x));
  const isDb = (x) => x !== undefined && pg.dbs.has(x);
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if ((v === "-p" || v === "--port") && isPort(values[i + 1])) return true;
    if ((v === "-d" || v === "--dbname") && isDb(values[i + 1])) return true;
    if (isPort(/^-p(\d+)$/.exec(v)?.[1]) || isDb(/^-d(.+)$/.exec(v)?.[1])) return true;
    if (PG_TOOLS.has(prog) && isDb(v)) return true;
    // key=value inside a word: --port=/--dbname=, PGPORT=/PGDATABASE=, libpq conninfo, URL query parameters
    for (const m of v.matchAll(/(?:^|[^A-Za-z0-9_])(port|dbname|PGPORT|PGDATABASE)\s*=\s*['"]?([^\s'"&;]*)/gi)) {
      if (/port$/i.test(m[1]) ? isPort(pct(m[2])) : isDb(pct(m[2]))) return true;
    }
    if (v.includes("://") && urlTarget(v, isPort, isDb)) return true;
  }
  return false;
}

// ---- protected databases of the other engines (guard.databases) -----------------------------------

/** Each engine's clients, and the flags that name its port and database. */
const DB_CLIENTS = {
  mysql: { tools: new Set(["mysql", "mysqldump", "mysqladmin", "mysqlimport", "mysqlcheck", "mysqlshow", "mysqlsh", "mycli", "mariadb", "mariadb-dump", "mariadb-admin", "mariadb-import", "mariadb-check", "mariadb-show"]), port: ["-P", "--port"], db: ["-D", "--database"], env: /^MYSQL_TCP_PORT=(\d+)$/ },
  mongodb: { tools: new Set(["mongosh", "mongo", "mongodump", "mongorestore", "mongoexport", "mongoimport", "mongofiles", "mongostat", "mongotop"]), port: ["--port"], db: ["-d", "--db"] },
  redis: { tools: new Set(["redis-cli", "valkey-cli", "keydb-cli"]), port: ["-p"], db: ["-n"] },
};

/**
 * Does a command reach protected database `t` (mysql, mongodb, redis)? From any program: a URL with
 * its port or database (`mysql://…:3307/x`, `mongodb://…/app_dev`), MYSQL_TCP_PORT. From the
 * engine's own clients (also through docker/kubectl/ssh): the port and database flags (`-P 3307`,
 * `-P3307`, `--port=3307`, `-D app`, `--db app`, redis `-p`/`-n`), a word naming the database
 * (`mysql app_dev`, `mysqladmin drop app_dev`, SQL in `-e`), and mongosh's `host:port/db`.
 */
function engineTarget(values, prog, t) {
  const c = DB_CLIENTS[t.engine];
  if (REMOTE_EXEC.has(prog)) {
    const flat = values.flatMap((v) => v.split(/\s+/)).filter(Boolean);
    const k = flat.findIndex((v) => c.tools.has(bare(v)));
    if (k >= 0 && engineTarget(flat.slice(k + 1), bare(flat[k]), t)) return true;
  }
  const isPort = (x) => /^\d+$/.test(x ?? "") && t.ports.has(Number(x));
  const isDb = (x) => x !== undefined && t.dbs.has(x);
  const client = c.tools.has(prog);
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v.includes("://") && urlTarget(v, isPort, isDb)) return true;
    if (c.env && isPort(c.env.exec(v)?.[1])) return true;
    if (!client) continue;
    if ((c.port.includes(v) && isPort(values[i + 1])) || (c.db.includes(v) && isDb(values[i + 1]))) return true;
    const eq = /^(--[\w-]+)=(.*)$/.exec(v);
    if (eq && ((c.port.includes(eq[1]) && isPort(eq[2])) || (c.db.includes(eq[1]) && isDb(eq[2])))) return true;
    for (const o of [...c.port, ...c.db]) if (/^-[A-Za-z]$/.test(o) && v.length > 2 && v.startsWith(o) && (c.port.includes(o) ? isPort(v.slice(2)) : isDb(v.slice(2)))) return true;
    if (t.engine === "redis") continue; // redis's other words are commands and keys
    if (v.split(/[\s`'";,()=]+/).some(isDb)) return true;
    if (t.engine === "mongodb" && !v.includes("://")) {
      for (const part of v.split(",")) {
        if (isPort(/:(\d+)(?:\/|$)/.exec(part)?.[1]) || isDb(/^[\w.-]+(?::\d+)?\/([\w.-]+)$/.exec(part)?.[1])) return true;
      }
    }
  }
  return false;
}

/**
 * Does a word of the command name a protected SQLite file (absolute, or relative to <MAIN>), as the
 * cwd resolves it? Any program counts: opening it with a client and deleting it are both a reach.
 */
function sqliteTarget(values, t, here, main) {
  const want = [...t.dbs].map((f) => (path.isAbsolute(f) ? f : main ? path.join(main, f) : null)).filter(Boolean).flatMap((f) => [path.normalize(f), realpathOrSelf(f)]);
  if (!want.length) return false;
  return values.some((v) => {
    // the URI's query (`?mode=rw`) holds `=` too: cut it before taking the assignment's value
    const u = v.replace(/\?.*$/, "");
    const w = u.slice(u.lastIndexOf("=") + 1).replace(/^(?:sqlite3?:\/\/|file:)/, "");
    if (!w || (!path.isAbsolute(w) && (here === UNKNOWN || typeof here !== "string"))) return false;
    const abs = path.resolve(typeof here === "string" ? here : "/", w.replace(/^~(?=\/|$)/, process.env.HOME || "~"));
    return want.includes(path.normalize(abs)) || want.includes(realpathOrSelf(abs));
  });
}

// ---- contract deny rules ------------------------------------------------------------------------------

/** Every word of `need` appears in `args`, in this order (not necessarily adjacent). */
function inOrder(args, need) {
  let k = 0;
  for (const v of args) if (k < need.length && v === need[k]) k++;
  return k === need.length;
}
const runAliases = (prog, ws) => (PKG_MANAGERS.has(prog) ? ws.map((w) => RUN_ALIASES[w] ?? w) : ws);

/** Does the word `tok`, run from `dir`, name the repo path `want` (relative to its checkout root)? */
function samePath(tok, want, dir) {
  const w = path.normalize(want);
  const t = tok.replace(/^~(?=\/|$)/, process.env.HOME || "~");
  if (dir === UNKNOWN) {
    const n = path.normalize(t);
    return n === w || n.endsWith(`/${w}`);
  }
  const abs = path.resolve(dir, t);
  if (path.isAbsolute(w)) return abs === w || realpathOrSelf(abs) === realpathOrSelf(w);
  const root = gitRoot(path.dirname(abs));
  return root ? path.relative(root, abs) === w : abs.endsWith(`/${w}`);
}

/**
 * The `reason` of the first contract deny rule this command hits, or null. `argv` rules: same
 * program, rule words in order among ALL the arguments. `path` rules: only a path that is EXECUTED
 * — the program itself, or an argument of an interpreter — so reading, diffing or staging the
 * file is fine. git and gh are never subject to deny rules (their own rules below cover them).
 */
function denied(a, prog, deny, dir) {
  if (prog === "git" || prog === "gh") return null;
  const args = runAliases(prog, a.slice(1));
  // `node --run <s>` and `bun run <s>` run a package script, like `npm run <s>`.
  let script = null;
  const nodeRun = prog === "node" ? a.findIndex((v) => v === "--run" || v.startsWith("--run=")) : -1;
  if (nodeRun > 0) script = a[nodeRun] === "--run" ? a.slice(nodeRun + 1) : [a[nodeRun].slice("--run=".length), ...a.slice(nodeRun + 1)];
  else if (prog === "bun" && a[1] === "run") script = a.slice(2);
  const executed = [];
  if (a[0].includes("/")) executed.push(a[0]);
  if (INTERPRETERS.has(prog)) for (const v of a.slice(1)) executed.push(v.startsWith("-") ? v.slice(v.indexOf("=") + 1 || v.length) : v);
  for (const r of deny) {
    const rp = r.argv && bare(r.argv[0]);
    const hit = r.argv
      ? (rp === prog && inOrder(args, runAliases(prog, r.argv.slice(1)))) || (script !== null && PKG_MANAGERS.has(rp) && inOrder(["run", ...script], runAliases(rp, r.argv.slice(1))))
      : executed.some((v) => v && samePath(v, r.path, dir));
    if (hit && !(r.allowWith && inOrder(a.slice(1), r.allowWith))) return r.reason;
  }
  return null;
}

/**
 * A word naming the journey lane's script: by its name in any case, by the real file behind a path (a
 * symlink), or a word the shell builds that names it anywhere (`$(echo …/argus-live.mjs)`).
 */
function isLiveCli(w, dir) {
  if (bare(w.v).toLowerCase() === "argus-live.mjs" || (w.dyn && /argus-live\.mjs/i.test(w.v))) return true;
  if (w.dyn || dir === UNKNOWN || !w.v.includes("/")) return false;
  return path.basename(realpathOrSelf(path.resolve(dir, w.v))).toLowerCase() === "argus-live.mjs";
}

/** JS runtimes' options whose value is the next word (code, a preload, a config), not the script. */
const NODE_VALUE_OPTS = ["-r", "--require", "--import", "--loader", "--experimental-loader", "-e", "--eval", "-p", "--print", "-C", "--conditions", "--env-file", "--input-type", "--title", "--watch-path", "--test-name-pattern", "--test-reporter", "--test-reporter-destination", "--redirect-warnings", "--disable-warning"];
const VALUE_OPTS = {
  node: new Set(NODE_VALUE_OPTS),
  tsx: new Set([...NODE_VALUE_OPTS, "--tsconfig"]),
  "ts-node": new Set([...NODE_VALUE_OPTS, "-P", "--project", "-O", "--compiler-options", "--compiler"]),
  bun: new Set(["-r", "--preload", "-e", "--eval", "-p", "--print", "-c", "--config", "--cwd", "--env-file", "--tsconfig-override", "--conditions"]),
  deno: new Set(["-c", "--config", "--import-map", "--location", "--cert", "-L", "--log-level", "--env-file"]),
};
/** Shells, python, ruby, perl: code (`-c`, `-e`) or a module (`-m`) as the next word. */
const OTHER_VALUE_OPTS = new Set(["-c", "-e", "-m"]);
/** A runtime's subcommand before the script it runs (`bun run x`, `deno run x`, `tsx watch x`). */
const RUN_SUBCOMMANDS = { bun: new Set(["run"]), deno: new Set(["run", "test", "bench", "serve"]), tsx: new Set(["watch"]) };

/**
 * An interpreter's argv read once: `op`, the index of its first operand — the script it runs, past its
 * options, their values and a run subcommand (-1: none, or the runtime only checks its syntax) — and
 * `values`, the option values that can load code (`-r x`, `--import=x`) or are code.
 */
function interpArgv(argv, prog) {
  const takes = VALUE_OPTS[prog] ?? OTHER_VALUE_OPTS;
  const values = [];
  let sub = false;
  let checkOnly = false;
  let op = -1;
  for (let i = 1; i < argv.length && op < 0; i++) {
    const v = argv[i].v;
    if (v === "--") op = i + 1 < argv.length ? i + 1 : -1;
    else if (!v.startsWith("-") || v === "-") {
      if (!sub && RUN_SUBCOMMANDS[prog]?.has(v)) sub = true;
      else op = i;
    } else if (v.includes("=")) values.push({ v: v.slice(v.indexOf("=") + 1), dyn: argv[i].dyn });
    else if (takes.has(v)) {
      if (argv[i + 1]) values.push(argv[i + 1]);
      i++;
    } else if (prog === "node" && (v === "-c" || v === "--check")) checkOnly = true;
  }
  return { op: checkOnly ? -1 : op, values, args: op < 0 ? [] : argv.slice(op + 1) };
}

/** A script name the shell builds whole (`"$S"`, `$(…)`) and does not show as some other script file. */
const builtName = (w) => w.dyn && !/^[\w.-]+\.[cm]?[jt]sx?$/i.test(bare(w.v));

/**
 * The journey lane's script run by its path, or by an interpreter as its first operand or a preload,
 * with words other than LIVE_READS — or `pw` for the explorer — after it: the refusal. Every later
 * word must be literal: a verb the shell or xargs fills in may be any verb. A script name the shell
 * builds is unknown: a verb of the script, or any built word, after it refuses it.
 */
function liveCliRun(all, dir, explorer) {
  const argv = withoutRedirects(all);
  if (!argv.length) return null;
  let rest;
  if (isLiveCli(argv[0], dir)) rest = argv.slice(1);
  else if (INTERPRETERS.has(bare(argv[0].v))) {
    const { op, values, args } = interpArgv(argv, bare(argv[0].v));
    const named = [...values, ...(op > 0 ? [argv[op]] : [])];
    // A first operand the shell builds may be an option it fills in (`node "$OPT" argus-live.mjs up`): a later word naming the script is then the script.
    const later = op > 0 && argv[op].dyn ? argv.findIndex((w, i) => i > op && isLiveCli(w, dir)) : -1;
    if (named.some((w) => isLiveCli(w, dir))) rest = args;
    else if (later > 0) rest = argv.slice(later + 1);
    else return named.some(builtName) && (LIVE_VERBS.has(args[0]?.v) || args.some((w) => w.dyn)) ? BLOCK.liveCli : null;
  } else return null;
  if (rest.some((w) => w.dyn)) return BLOCK.liveCli;
  const words = rest.map((w) => w.v);
  if (explorer && words[0] === "pw") return null;
  return LIVE_READS.some((r) => r.length === words.length && r.every((v, i) => v === words[i])) ? null : BLOCK.liveCli;
}

/** A glob word (`taste-cal*.mjs`) whose last segment may match `name`. */
function globHits(word, name) {
  const re = word.replace(/[.+^${}()|\\]/g, "\\$&").replace(/\*/g, "[^/]*").replace(/\?/g, ".");
  try {
    return new RegExp(`^${re}$`, "i").test(name);
  } catch {
    // An unclosed `[` is a literal `[` to the shell: the test builtin `[ -f x ]` names no script.
    try {
      return new RegExp(`^${re.replace(/\[/g, "\\[")}$`, "i").test(name);
    } catch {
      return true;
    }
  }
}

/** A word's brace expansions (`a{b,c}d` → abd, acd; nested and several braces, at most 64 words), the word itself without one. */
function braces(word) {
  const m = /\{([^{}]*,[^{}]*)\}/.exec(word);
  if (!m) return [word];
  const out = [];
  for (const alt of m[1].split(",")) for (const x of braces(word.slice(0, m.index) + alt + word.slice(m.index + m[0].length))) if (out.length < 64) out.push(x);
  return out;
}

/** A word naming the calibration script: by its name in any case, a glob or a brace expansion it matches, the real file behind a path, or a built word naming it. */
function isCalibrate(w, dir) {
  const b = bare(w.v);
  if (braces(b).length > 1) return braces(b).some((x) => isCalibrate({ v: path.join(path.dirname(w.v), x), dyn: w.dyn }, dir));
  if (CALIBRATE.test(b) || (w.dyn && CALIBRATE_TEXT.test(w.v))) return true;
  if (/[*?[]/.test(b) && ["taste-calibrate.mjs", "taste-calibrate.js", "taste-calibrate.ts", "taste-calibrate-local.mjs"].some((n) => globHits(b, n))) return true;
  if (w.dyn || dir === UNKNOWN || !w.v) return false;
  return CALIBRATE.test(path.basename(realpathOrSelf(path.resolve(dir, w.v))));
}

/**
 * The calibration script (spec §20.3) run as a program, an interpreter's first operand or preload, or named by
 * an interpreter's code (`-e`); a script name the shell builds counts when `--network`, `--corpus`, `--out`, `--local`
 * or `--refresh` follows, or when the command's text (`named`) names the script: the refusal.
 */
function calibrationRun(all, dir, named) {
  const argv = withoutRedirects(all);
  if (!argv.length) return null;
  if (isCalibrate(argv[0], dir)) return BLOCK.calibrate;
  const prog = bare(argv[0].v);
  if (!INTERPRETERS.has(prog)) return null;
  const { op, values, args } = interpArgv(argv, prog);
  if (values.some((w) => CALIBRATE_TEXT.test(w.v) || isCalibrate(w, dir))) return BLOCK.calibrate;
  // An interpreter reading its program from stdin (`-`, or no operand and no code of its own: a pipe or a `<` redirect)
  // in a command whose text names the script: its text fed in.
  const evals = argv.some((w) => /^(-e|--eval|-p|--print|-c|--check)(=|$)/.test(w.v));
  if (named && !evals && (op < 0 || argv[op].v === "-")) return BLOCK.calibrate;
  if (op < 0) return null;
  if (isCalibrate(argv[op], dir)) return BLOCK.calibrate;
  return builtName(argv[op]) && (named || args.some((w) => ["--network", "--corpus", "--out", "--local", "--refresh"].includes(w.v))) ? BLOCK.calibrate : null;
}

/** GraphQL's inline enum; a variable counts only as exactly NOT_PLANNED. */
const GQL_NOT_PLANNED = /\bstateReason\s*:\s*NOT_PLANNED\b/;
/** "not planned" in any spelling gh and GitHub take: not_planned, NOT_PLANNED, "Not Planned", not-planned. */
const notPlanned = (v) => typeof v === "string" && /^not[\s_-]*planned$/i.test(v.trim());

const BLOCK = {
  poll: "run the long command with run_in_background and wait for its completion notification; never sleep-poll (sapu §No polling)",
  explorerBash:
    "the journey explorer's shell runs only its wrapper: `node <plugin>/scripts/argus-live.mjs pw …`, joined by `;`, `&&` or newlines, every argument a single-quoted literal or a plain word (no $, double quotes, globs, ~, pipes, redirections, substitutions or environment prefixes).",
  explorerRead:
    "the journey explorer reads only files committed at HEAD in the run's worktree, outside .argus/; page content and code search come through the wrapper.",
  explorerTool: "the journey explorer has only Bash (its wrapper), Read and StructuredOutput; it searches code through the wrapper's `code` command.",
  liveCli:
    "the journey lane's script (argus-live.mjs) is the orchestrator's: a subagent runs only its reads (`status`, `status --json`, `check`, `smoke check`), every word literal, and the journey explorer only `pw` through its wrapper.",
  calibrate:
    "the taste calibration script (taste-calibrate) is the maintainer's: it fetches public pages or runs OSS apps and writes the bar, so no subagent runs it in any form; run it from the main session, and its output reaches the plugin only through a reviewed pull request.",
  curatorRead: "the Curator reads only its run's taste/ files (<MAIN>/.argus/live/<run>/taste/: the judge rows and the screenshots); everything else reaches it in its brief.",
  curatorTool: "the Curator has only Read and StructuredOutput: it judges from the run's taste/ files and files nothing.",
  canary: "canary: the guard hook is live (this block is the expected answer; report guard_active: true).",
  deep: `command nesting too deep to check (more than ${MAX_DEPTH} levels of bash -c/eval/$( )/env -S): split it into simpler commands.`,
  stash: "bare `git stash`/pop/clear, an untagged push, or drop without a ref: the stash is shared by every worktree. Commit WIP instead, or `git stash push -m <tag>` and `apply <sha>`.",
  kill: "pkill/killall can stop another session's process. Kill only a PID you started.",
  merge: "only the orchestrator merges (sapu-merge.sh). Your job ends when the PR is open.",
  prCode:
    "`gh pr checkout`, fetching a PR ref (pull/*), or applying a patch (git apply/git am, or patch other than its --dry-run, whatever file it reads) runs a PR's code here — and a PR can be an outsider's. Only the orchestrator runs a PR, after `sapu-contract.mjs pr-trust` passes it. Read a PR with `gh pr diff <N> --name-only` and `sapu-contract.mjs pr-trust <N> --text`; a continuing worker takes over with `git reset --hard <sha>`.",
  foreignCode:
    "fetching or cloning code that is not origin's branches or tags (another remote or a URL, a raw commit SHA, a ref glob outside refs/heads and refs/tags, `git clone`, `gh repo clone`, `gh extension install`, `gh release download`, degit/tiged, a download piped into tar or unzip) can bring a fork's or a PR's code here, as a PR's code would. Work from origin's branches; only the orchestrator runs a PR, after `sapu-contract.mjs pr-trust` passes it.",
  ghUnknown:
    "that first word is not one of gh's own commands: an alias or an extension, which the guard cannot see through. Run the gh command itself.",
  acceptLabel:
    "the acceptance label, the needs-owner label and the agent-filed label are the owner's own acts: no agent applies, removes, creates, renames, deletes or clones them (an agent only files a new issue with the agent-filed or needs-owner label) — every agent works under the owner's token, so GitHub would record the change as the owner's decision. Report the issue instead.",
  ghToken:
    "gh's auth token (`gh auth token`, `gh auth status --show-token`/`-t`, `gh auth git-credential`, `gh config get oauth_token`, `git credential …`/`git-credential-*`, gh's hosts.yml, git's ~/.git-credentials or ~/.config/git/credentials) is the owner's credential: with it `curl` reaches the GitHub API around every rule the guard keeps on gh. Use gh itself (`gh api`, `gh issue …`); `gh auth status` without -t shows who is signed in.",
  literalToken:
    "a GitHub token written into a command line leaks: every process on the machine sees it in `ps`, and the shell snapshot and the transcript keep it. Let the shell fetch it at run time instead — `GH_TOKEN=$(gh auth token --user <name>) gh …` (the main session; a subagent's gh uses the signed-in account) — and revoke a token that was written out.",
  ownerRuling:
    "closing an issue as not planned is the owner's ruling that the finding is intended; no agent makes it under the owner's token. Report it instead.",
  issueBody:
    "the guard cannot read this issue write's body (`--input <file>`, `-F <field>=@<file>`), so it could close the issue as not planned, the owner's ruling. Edit an issue's body with `gh issue edit <n> --body-file <file>`.",
  apiWrite: "`gh api` writing repository contents, git objects/refs or branches bypasses review. Push commits with git to your own branch; the orchestrator merges.",
  issue: "sapu files no issues from a subagent. Put the finding in the PR body; a security gap goes in your return (security_gaps).",
  agentFiled: (label) =>
    `the contract sets agentFiledNeedsAcceptance: an issue a subagent files carries the agent-filed label ${label}, written literally (\`gh issue create --label ${label}\`, \`gh api … -f 'labels[]=${label}'\`, an MCP tool's labels field), so it waits for the owner's acceptance; a GraphQL createIssue or an unread --input body cannot show it. File it with the label.`,
  orchestrator: "merging is the orchestrator's (sapu-merge.sh).",
  noVerify: "--no-verify, commit -n, or git config that changes the hook path, defines an alias, includes a config file or runs code (filter.*, core.fsmonitor, core.sshCommand, core.attributesFile, diff.external) — via -c, --config-env, GIT_CONFIG_* or git config — can skip the hook gate or hide changes. Fix what the hook reports.",
  gitConfigKey: "a git config key the shell builds ($VAR, $( ), backticks — in -c, --config-env or git config) cannot be read: it may name a program git runs or switch off the hook gate. Write the key literally.",
  gitProgram:
    "this names a program git runs (core.pager, core.editor, sequence.editor, credential.helper, gpg.program, a merge/diff driver or textconv, pager.<cmd>, hook.*, … through -c, --config-env or git config; or GIT_PAGER, GIT_EDITOR, GIT_SEQUENCE_EDITOR, GIT_SSH_COMMAND, GIT_ASKPASS, GIT_EXTERNAL_DIFF, PAGER, EDITOR … in front of git): code the guard cannot check. For one command only a no-op value passes (true, false, :, cat, or empty — GIT_EDITOR=true, -c core.pager=cat); a config file takes none, since every worktree and the orchestrator read it.",
  force: "plain force push (--force, -f, +refspec). Use --force-with-lease, and only on a branch whose commits are all yours.",
  remote: "git config or `git remote` that redirects where git pushes or fetches (remote.*, url.*) is the orchestrator's: every worktree shares it. Push your own branch to origin.",
  gitHome: "HOME=/XDG_CONFIG_HOME= in front of git swaps the config git reads (hooks path, aliases, includes). Run git with the environment it has.",
  apiDynamic:
    "`gh api` writing (any method but GET) through a route or method the shell builds (`$VAR`, `${VAR}`, `$( )`, backticks): it may be any route — an issue's labels, a label, a new issue, a merge, the repo's contents — so it is judged as every one and refused. Write the route and method literally (gh fills `{owner}/{repo}` itself).",
  graphqlFile: "`gh api graphql` with --input, a query read from a file (-F query=@…) or a query built by the shell ($( ), backticks, a variable): the mutation cannot be inspected. Pass the query inline with -f query='…'.",
  ghAlias: "`gh alias set/import` defines a command the guard cannot see through (an alias can be `pr merge`). Run the gh command itself.",
  worktrees: "--ignore-other-worktrees / `git worktree add --force` check out a branch another worktree holds; the orchestrator's alone.",
  index: "low-level index and object commands (update-index, checkout-index, read-tree, replace) can hide changes from git status and diff. Use ordinary git commands in your own worktree.",
  gitFiles: "a write to git's own files (a `.git` file or directory, ~/.gitconfig, ~/.config/git/, git config --global/--system/--file) can switch off hooks or redirect git for every checkout.",
  machineConfig: "a write to sapu's machine config (~/.config/sapu/, or removing ~/.config or ~ that holds it) can lift the scope lock its owner set for every repo on this machine. Only the person at this machine edits it.",
  pluginFiles:
    "a write to a plugin agents run under — its folder (CLAUDE_PLUGIN_ROOT), Claude Code's plugin store (~/.claude/plugins/: every installed copy, marketplace clone and the install records), a local marketplace's plugin sources, or the user settings (~/.claude/settings.json: hooks, enabledPlugins) — or `claude plugin install|update|uninstall|enable|disable|marketplace …` changes the rules every agent runs under. Only the person at this machine installs or updates plugins; change a plugin through a PR to its own repo.",
  pushBase: (base) => `a push to the base branch (${base || "main"}), main or master, or with --all/--mirror: only the orchestrator's merge moves those. Push your own branch.`,
  prisma: "can drop data or write an unreviewed migration. Use `prisma migrate dev --create-only` and review the SQL.",
  nodeModules: "a whole-directory node_modules symlink makes every workspace package resolve to <MAIN>'s unedited source. Use the repo's worktree setup (.claude/sapu/worker.md).",
  env: "real env files hold secrets and are never linked, copied, sourced, read or written in a worktree. Tests run on the repo's committed test env (.claude/sapu/worker.md).",
  db: (label) => `protected database (${label}; .claude/sapu.json guard.postgres or guard.databases): other sessions use it. Use your own throwaway test DB (.claude/sapu/worker.md).`,
  refs: "branch deletion/force-moves (local or remote), worktree removal and ref rewrites touch refs every worktree shares; they are the orchestrator's.",
  mainWrite: (main) => `a write into the main checkout (${main}) outside its .claude/worktrees/ (and, for a subagent that is not a sapu worker, outside ${STATE_DIRS.map((d) => `${d}/`).join(", ")}): other sessions share it. Write only inside your own worktree.`,
  brokenContract: (main, error) => `the sapu contract of ${main}, which this call touches, is unreadable, so nothing there is allowed: ${error}`,
};

/** The main checkout among `mains` that `real` is written into (outside its worktrees and, for a non-worker, its state dirs), or null. */
function mainWrittenOf(real, mains, worker) {
  return mains.find((m) => m && inMain(real, m) && !(!worker && inStateDir(real, m))) || null;
}

/** The text a wrapper runs as a command of its own — `env -S '<cmd>'`, `npx -c`/`npm exec -c '<cmd>'`, `flock -c` — or null. */
function innerCommand(t, at) {
  if (at >= t.length) return null;
  const wrappers = t.slice(0, at).map((x) => wrapperName(bare(x.v)));
  const m = (wrappers.includes("env") && ENV_SPLIT.exec(t[at].v)) || (wrappers.some((w) => w === "npx" || w === "bunx" || w === "script" || w === "flock" || PKG_MANAGERS.has(w)) && EXEC_CALL.exec(t[at].v));
  if (!m) return null;
  const inline = m[1] !== "";
  return [inline ? m[1] : (t[at + 1]?.v ?? ""), ...t.slice(at + (inline ? 1 : 2)).map((x) => x.v)].join(" ");
}

/**
 * The directories of <MAIN> where a NON-worker subagent may write: the plugin's own state (argus,
 * momus and nemesis cycles, specialists' agent memory, dream journals). A sapu worker writes none
 * of them; nobody writes anywhere else in <MAIN> outside `.claude/worktrees/`.
 */
export const STATE_DIRS = [".argus", ".momus", ".nemesis", ".claude/agent-memory", ".claude/agent-memory-local", "dreams"];

/** Is `real` (a real path) inside one of <MAIN>'s STATE_DIRS? */
function inStateDir(real, main) {
  const m = realPathOf(main);
  return STATE_DIRS.some((d) => {
    const dir = path.join(m, d);
    return real === dir || real.startsWith(dir + path.sep);
  });
}

/** Is `real` (a real path) inside <MAIN> but outside its `.claude/worktrees/`? */
function inMain(real, main) {
  const m = realPathOf(main);
  return inside(real, m) && !inside(real, path.join(m, ".claude", "worktrees"));
}

const USER_HOMES = new Map();
/** The home directory the shell gives `~name` (the passwd entry, not $HOME), or null for no such user. */
function userHome(name) {
  if (!USER_HOMES.has(name)) {
    let home = null;
    try {
      const me = os.userInfo();
      if (name === me.username) home = me.homedir;
      else {
        // `name` is [A-Za-z0-9._-] only: nothing in it reaches the shell as syntax.
        const out = execFileSync("/bin/sh", ["-c", `printf %s ~${name}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 2000 });
        home = out && !out.startsWith("~") ? out : null;
      }
    } catch {
      home = null;
    }
    USER_HOMES.set(name, home);
  }
  return USER_HOMES.get(name);
}

/**
 * The word `tok` with a leading `~`, `$HOME` or `${HOME}` read as HOME, `~name` as that user's home,
 * `~+` as the cwd `dir` and `~-` as the previous one `prev` (only at the start); null while another
 * variable, `$( )` or backtick is left in it, or for a `~+`/`~-` whose directory is unknown. `~name`
 * of no such user stays a literal word, as in the shell.
 */
function expandHome(tok, dir = UNKNOWN, prev = UNKNOWN) {
  const home = process.env.HOME;
  let m = home ? /^(?:~|\$HOME|\$\{HOME\})(?=\/|$)/.exec(tok.v) : null;
  let base = home;
  if (!m) {
    const u = /^~([+-]|[A-Za-z0-9_][A-Za-z0-9._-]*)(?=\/|$)/.exec(tok.v);
    if (u && (u[1] === "+" || u[1] === "-")) {
      base = u[1] === "+" ? dir : prev;
      if (typeof base !== "string") return null;
      m = u;
    } else if (u && (base = userHome(u[1])) !== null) m = u;
  }
  const rest = m ? tok.v.slice(m[0].length) : tok.v;
  if (tok.dyn && /[$`]/.test(rest)) return null;
  return m ? base + rest : tok.v;
}

/**
 * The words the shell's brace expansion makes of `tok` (`a{,.bak}` → `a a.bak`). A sequence
 * (`{a..z}`), or a list too long to expand, reads as `*`: judged as a glob.
 */
function braceWords(tok) {
  if (!/\{[^{}]*(,|\.\.)[^{}]*\}/.test(tok.v)) return [tok];
  let ws = expandBraces(tok.v);
  if (ws === null) {
    let v = tok.v;
    while (/\{[^{}]*\}/.test(v)) v = v.replace(/\{[^{}]*\}/g, "*");
    ws = [v];
  }
  return ws.map((v) => ({ v: v.replace(/\{[^{}]*\.\.[^{}]*\}/g, "*"), dyn: tok.dyn }));
}

/**
 * Where writing (or removing) the word `tok`, from `dir`, lands: {abs, real, glob}, or null when
 * it cannot be known (a variable other than a leading $HOME, or a relative path from an unknown
 * cwd). `follow` = the write goes through a final symlink (`>`, cp); removing or replacing a link
 * (`rm link`, `ln`, `mv`) does not, unless the word ends in `/`. `glob` = for a word with `*`, `?`
 * or `[`, the absolute pattern, spelled as written and through the real path of its literal
 * directories; null otherwise. `prev` is the previous cwd (`~-`).
 */
function writeTarget(tok, follow, dir, prev = UNKNOWN) {
  if (!tok || tok.v === "") return null;
  const t = expandHome(tok, dir, prev);
  if (t === null || (!path.isAbsolute(t) && dir === UNKNOWN)) return null;
  const base = dir === UNKNOWN ? "/" : dir;
  const abs = path.resolve(base, t);
  const real = follow || t.endsWith("/") ? realPathOf(abs) : path.join(realPathOf(path.dirname(abs)), path.basename(abs));
  if (!/[*?[]/.test(t)) return { abs, real, glob: null };
  const segs = abs.split(path.sep);
  const g = segs.findIndex((s) => /[*?[]/.test(s));
  return { abs, real, glob: [abs, path.join(realPathOf(segs.slice(0, g).join(path.sep) || path.sep), ...segs.slice(g))] };
}

/** Is `x` inside `dir` or `dir` itself? */
const inside = (x, dir) => x === dir || x.startsWith(dir + path.sep);
/**
 * `inside` with letter case ignored, for the protected names: a case-insensitive disk (macOS) opens
 * `.git` as `.GIT`, and the real path of a name that does not exist yet, or of a removed entry's last
 * segment, keeps the case it was written in. On a case-sensitive disk this is a false block, never a miss.
 */
const insideAnyCase = (x, dir) => inside(x.toLowerCase(), dir.toLowerCase());

/** Git's own files under HOME: ~/.gitconfig and git's config dir, for HOME and its real path. */
function gitHomePaths() {
  const home = process.env.HOME;
  if (!home) return [];
  return [home, realPathOf(home)].flatMap((h) => [path.join(h, ".gitconfig"), path.join(process.env.XDG_CONFIG_HOME || path.join(h, ".config"), "git")]);
}

/**
 * Is `p`, or a directory above it, a git directory (HEAD, objects/ and refs/ in it)? That is git's
 * own directory wherever it lies and however it is named: a `--separate-git-dir` store, a
 * submodule's under `.git/modules/`, a bare repository.
 */
function inGitDir(p) {
  for (let d = p; ; d = path.dirname(d)) {
    if (["HEAD", "objects", "refs"].every((x) => fs.existsSync(path.join(d, x)))) return true;
    if (path.dirname(d) === d) return false;
  }
}

/** Is this one of git's own files: a `.git` file or directory (or anything in one), any other git directory, ~/.gitconfig, ~/.config/git/…? */
function isGitFile(p) {
  return p.split(path.sep).some((s) => s.toLowerCase() === ".git") || inGitDir(p) || gitHomePaths().some((x) => insideAnyCase(p, x));
}

/**
 * sapu's machine config dir (~/.config/sapu/) under HOME and HOME's real path, and the real
 * directory behind it (a symlinked ~/.config). Never $XDG_CONFIG_HOME: sapu-contract.mjs reads only
 * this one path.
 */
function machineConfigDirs() {
  const home = process.env.HOME;
  if (!home) return [];
  return [home, realPathOf(home)].flatMap((h) => [path.join(h, ".config", "sapu"), realPathOf(path.join(h, ".config", "sapu"))]);
}

/**
 * Does writing `p` touch sapu's machine config, whose absence or loosening lifts the scope lock its
 * owner set? Anything inside machineConfigDirs(). With `replaces` (the write removes or replaces
 * the entry itself, or writes a whole tree there: rm, mv, ln, a recursive copy, install -d) also
 * every directory above it (`~/.config`, `~`, …), which takes the config with it.
 */
function isMachineConfigFile(p, replaces = false) {
  return machineConfigDirs().some((d) => insideAnyCase(p, d) || (replaces && insideAnyCase(d, p)));
}

/** This plugin's own folder, wherever it was loaded from (an installed copy, or `--plugin-dir`). */
const OWN_PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/**
 * What the rules a subagent runs under come from, besides the contract: the active plugin's folder
 * (CLAUDE_PLUGIN_ROOT, which Claude Code sets for the hook, and this script's own plugin root),
 * Claude Code's plugin store (`<CLAUDE_CONFIG_DIR or ~/.claude>/plugins/`: every installed copy,
 * every marketplace clone, the install and marketplace records), its user settings (hooks,
 * enabledPlugins, disableAllHooks), and for a marketplace whose source is a local directory
 * (known_marketplaces.json) its `.claude-plugin/` and every plugin source it lists. Real paths too.
 */
let pluginCache = { key: null, dirs: [] };
function pluginDirs() {
  const cd = process.env.CLAUDE_CONFIG_DIR || (process.env.HOME ? path.join(process.env.HOME, ".claude") : "");
  const key = `${cd}\0${process.env.CLAUDE_PLUGIN_ROOT ?? ""}`;
  if (pluginCache.key === key) return pluginCache.dirs;
  const out = [OWN_PLUGIN_ROOT];
  if (process.env.CLAUDE_PLUGIN_ROOT) out.push(path.resolve(process.env.CLAUDE_PLUGIN_ROOT));
  const readJson = (f) => {
    try {
      return JSON.parse(fs.readFileSync(f, "utf8"));
    } catch {
      return null;
    }
  };
  if (cd) {
    const c = path.resolve(cd);
    out.push(path.join(c, "plugins"), path.join(c, "settings.json"), path.join(c, "settings.local.json"));
    const known = readJson(path.join(c, "plugins", "known_marketplaces.json"));
    for (const m of known && typeof known === "object" ? Object.values(known) : []) {
      for (const p of [m?.installLocation, m?.source?.path]) {
        if (typeof p !== "string" || !p) continue;
        let r = path.resolve(p);
        try {
          if (fs.statSync(r).isFile()) r = path.basename(path.dirname(r)) === ".claude-plugin" ? path.dirname(path.dirname(r)) : path.dirname(r);
        } catch {
          continue;
        }
        out.push(path.join(r, ".claude-plugin"));
        const list = readJson(path.join(r, ".claude-plugin", "marketplace.json"))?.plugins;
        for (const pl of Array.isArray(list) ? list : []) if (typeof pl?.source === "string") out.push(path.resolve(r, pl.source));
      }
    }
  }
  pluginCache = { key, dirs: [...new Set(out.flatMap((p) => [p, realPathOf(p)]))] };
  return pluginCache.dirs;
}

/** A checkout's worktrees are not what a marketplace serves, even when a plugin's source is that checkout's root. */
const inPluginDir = (p, d) => insideAnyCase(p, d) && !insideAnyCase(p, path.join(d, ".claude", "worktrees"));

/** Does writing `p` change a plugin a subagent runs under? With `replaces`, a directory above one counts. */
function isPluginFile(p, replaces = false) {
  return pluginDirs().some((d) => inPluginDir(p, d) || (replaces && insideAnyCase(d, p)));
}

const isGlob = (s) => /[*?[]/.test(s);

/**
 * The files that hold a credential gh or git hands out: gh's hosts.yml (its OAuth token where no
 * keyring stores it) wherever gh reads it ($GH_CONFIG_DIR, $XDG_CONFIG_HOME/gh, ~/.config/gh), and
 * the files git's store helper keeps (~/.git-credentials, $XDG_CONFIG_HOME/git/credentials,
 * ~/.config/git/credentials), each also through the real path of its directory. `dirs`: the
 * directories holding them below HOME (gh's and git's config dirs), which a recursive read, copy or
 * archive takes the file along from.
 */
let tokenCache = { key: null, files: [], dirs: [] };
function tokenPaths() {
  const { HOME: home, GH_CONFIG_DIR: gh, XDG_CONFIG_HOME: xdg } = process.env;
  const key = `${home}\0${gh}\0${xdg}`;
  if (tokenCache.key === key) return tokenCache;
  const both = (d) => [path.resolve(d), realPathOf(path.resolve(d))];
  const ghDirs = [gh, xdg && path.join(xdg, "gh"), home && path.join(home, ".config", "gh")].filter(Boolean).flatMap(both);
  const gitDirs = [xdg && path.join(xdg, "git"), home && path.join(home, ".config", "git")].filter(Boolean).flatMap(both);
  const homes = home ? both(home) : [];
  const files = [...ghDirs.map((d) => path.join(d, "hosts.yml")), ...gitDirs.map((d) => path.join(d, "credentials")), ...homes.map((h) => path.join(h, ".git-credentials"))];
  tokenCache = { key, files: [...new Set(files)], dirs: [...new Set([...ghDirs, ...gitDirs])] };
  return tokenCache;
}

/** Is `p` a credential file of gh or git, or (with `dirs`) a directory holding one? Any letter case. */
function isTokenFile(p, dirs = true) {
  const { files, dirs: ds } = tokenPaths();
  const l = p.toLowerCase();
  return files.some((f) => f.toLowerCase() === l) || (dirs && ds.some((d) => d.toLowerCase() === l));
}

/**
 * A word that can still name a credential file once the guard has resolved what it can: a variable
 * left, or a part the shell or a wrapper fills in, before `gh/hosts.yml`, `git/credentials`,
 * `.git-credentials` or `<variable>/hosts.yml`.
 */
const TOKEN_TAIL = /(?:^|\/)(?:gh\/hosts\.yml|git\/credentials|\.git-credentials|[^/]*[$`][^/]*\/hosts\.yml)$/i;
/** The variables that place gh's and git's config: expanded from the environment when set. */
const TOKEN_VARS = new Set(["HOME", "XDG_CONFIG_HOME", "GH_CONFIG_DIR"]);

/**
 * The spellings the word `v` can take: `${NAME:-default}` (`-`, `:=`, `=` too) read both as the
 * variable and as its default, then HOME, XDG_CONFIG_HOME and GH_CONFIG_DIR replaced by their value
 * when set (an unset one stays, as it may be set earlier in the command).
 */
function tokenSpellings(v) {
  const out = [];
  const walk = (s, n) => {
    const m = n > 0 ? /\$\{([A-Za-z_][A-Za-z0-9_]*):?[-=]([^{}]*)\}/.exec(s) : null;
    if (!m) return void out.push(s);
    walk(`${s.slice(0, m.index)}\${${m[1]}}${s.slice(m.index + m[0].length)}`, n - 1);
    walk(s.slice(0, m.index) + m[2] + s.slice(m.index + m[0].length), n - 1);
  };
  walk(v, 4);
  return out.map((s) => s.replace(/\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))/g, (all, a, b) => (TOKEN_VARS.has(a ?? b) && process.env[a ?? b] ? process.env[a ?? b] : all)));
}

/**
 * Does the word `tok` (or an option's glued value, `--file=<path>`) read a credential file: one
 * resolved (`~`, `~user`, the variables above, `${…:-…}` defaults, the cwd, `..`) to the file, its
 * directory, or a glob that can expand into the file? A word the guard cannot resolve counts when it
 * ends like one (TOKEN_TAIL); a word only ending like one (`fixtures/gh/hosts.yml`) does not. A
 * directory above them is not counted (LIMITS).
 */
function readsToken(tok, dir, prev) {
  const eq = tok.v.indexOf("=");
  // A word holding no variable yet built by the shell or a wrapper: a cut `$( )` or a `{}` before it.
  const cut = tok.dyn && !/[$`]/.test(tok.v);
  for (const v of eq > 0 ? [tok.v, tok.v.slice(eq + 1)] : [tok.v]) {
    for (const s of tokenSpellings(v)) {
      const w = /[$`]/.test(s) ? null : writeTarget({ v: s, dyn: false }, true, dir, prev);
      if (!w || cut) {
        if (TOKEN_TAIL.test(s)) return true;
        if (!w) continue;
      }
      if (isTokenFile(w.abs) || isTokenFile(w.real)) return true;
      const deep = (g) => tokenPaths().files.some((f) => g.split(path.sep).filter(Boolean).length >= f.split(path.sep).filter(Boolean).length && globReaches(g, [f]));
      if (w.glob && w.glob.some(deep)) return true;
    }
  }
  return false;
}

/**
 * Can the absolute glob `pattern` expand into one of `paths`, an ancestor of one (removing it takes
 * the path along), or anything inside one? Matched segment by segment as the shell expands it (a
 * leading `*`/`?` never matches a leading `.`; `**` reaches any depth), case-insensitively, so
 * `~/.conf/*` and `*.log` in HOME reach nothing of `~/.config/sapu`.
 */
function globReaches(pattern, paths) {
  const ps = pattern.split(path.sep).filter(Boolean);
  return paths.some((x) => {
    const xs = x.split(path.sep).filter(Boolean);
    for (let k = 0; k < Math.min(ps.length, xs.length); k++) {
      if (ps[k] === "**") return true;
      if (isGlob(ps[k]) ? !globRegex(ps[k]).test(xs[k]) : ps[k].toLowerCase() !== xs[k].toLowerCase()) return false;
    }
    return true;
  });
}

/**
 * The block reason when write target `w` is, or as a glob may expand into, git's own files (a
 * `.git` anywhere included) or sapu's machine config; else null. `tree`: the write lands a whole
 * tree there (a recursive copy, install -d), so a directory above a protected path counts.
 */
function protectedTarget(w, follow, tree = false) {
  if (w.glob) {
    if (w.glob.some((g) => globReaches(g, machineConfigDirs()))) return BLOCK.machineConfig;
    if (w.glob.some((g) => globReaches(g, gitHomePaths()) || g.split(path.sep).some((s) => isGlob(s) && globRegex(s).test(".git")))) return BLOCK.gitFiles;
    const literal = (g) => g.split(path.sep).slice(0, g.split(path.sep).findIndex(isGlob)).join(path.sep);
    if (w.glob.some((g) => pluginDirs().some((d) => globReaches(g, [d]) && !inside(literal(g), path.join(d, ".claude", "worktrees"))))) return BLOCK.pluginFiles;
  }
  const replaces = !follow || tree;
  if (isGitFile(w.abs) || isGitFile(w.real)) return BLOCK.gitFiles;
  if (isMachineConfigFile(w.abs, replaces) || isMachineConfigFile(w.real, replaces)) return BLOCK.machineConfig;
  if (replaces && gitHomePaths().some((x) => insideAnyCase(x, w.abs) || insideAnyCase(x, w.real))) return BLOCK.gitFiles;
  if (isPluginFile(w.abs, replaces) || isPluginFile(w.real, replaces)) return BLOCK.pluginFiles;
  return null;
}

/** Output redirection targets: `> f`, `>> f`, `2> f`, `&> f`, `>& f`, `<> f` (`>&2`, `2>&1` duplicate a descriptor: no file). */
function redirectTargets(ts) {
  const out = [];
  for (let k = 0; k + 1 < ts.length; k++) {
    const m = /^\d*(>>?|>\||&>>?|>&|<>)$/.exec(ts[k].v);
    if (!m || (m[1] === ">&" && /^(\d+|-)$/.test(ts[k + 1].v))) continue;
    out.push({ tok: ts[k + 1], follow: true });
  }
  return out;
}

/** The words of a command without its redirections (an operator and the word after it). */
const withoutRedirects = (argv) => argv.filter((x, i) => !REDIRECT_OP.test(x.v) && !(i > 0 && REDIRECT_OP.test(argv[i - 1].v)));

/** The arguments that are not options (`--` ends options); `takesValue(opt)` skips an option's value. */
function nonOptions(argv, takesValue = () => false) {
  const out = [];
  let rest = false;
  for (let i = 1; i < argv.length; i++) {
    const v = argv[i].v;
    if (rest || v === "-" || !v.startsWith("-")) out.push(argv[i]);
    else if (v === "--") rest = true;
    else if (takesValue(v)) i++;
  }
  return out;
}

/**
 * The files a write command writes or removes: tee, cp/mv/install/ln destinations, sed -i/perl -i
 * files, rm, patch; brace lists expanded. A copy, move or link into a directory also lands at
 * `<dest>/<name>` (with --parents, `<dest>/<source path>`), and a recursive copy of a source's
 * contents (`x/`, `x/.`, `.`, -T, or a source the shell builds) in `<dest>` itself; `tree` marks a
 * target written as a whole tree (recursive copy, mv, install -d), where an ancestor counts.
 */
function writeTargets(prog, words) {
  const argv = withoutRedirects(words).flatMap(braceWords);
  const a = argv.map((x) => x.v);
  const each = (toks, follow) => toks.map((tok) => ({ tok, follow }));
  // The value of an option (`-t DIR`, `--target-directory=DIR`, `-tDIR`), or null.
  const optValue = (re) => {
    for (let i = 1; i < argv.length; i++) {
      const m = re.exec(a[i]);
      if (m) return (m[1] ?? m[2]) ? { v: m[1] ?? m[2], dyn: argv[i].dyn } : (argv[i + 1] ?? null);
    }
    return null;
  };
  const targetDir = () => optValue(/^(?:--target-directory(?:=(.+))?|-t(.+)?)$/);
  if (prog === "patch") {
    // patch writes the files it patches where it runs (-d moves that), plus -o and a named original.
    const dir = optValue(/^(?:--directory(?:=(.+))?|-d(.+)?)$/) ?? { v: ".", dyn: false };
    const out = optValue(/^(?:--output(?:=(.+))?|-o(.+)?)$/);
    const pos = nonOptions(argv, (v) => /^(-[dopirBDFVzYg]|--directory|--output|--input|--strip|--reject-file|--prefix|--suffix)$/.test(v));
    return each([dir, out, pos[0]].filter(Boolean), true);
  }
  if (prog === "tee") return each(nonOptions(argv), true);
  if (prog === "rm") return each(nonOptions(argv), false);
  if (prog === "cp" || prog === "mv" || prog === "install" || prog === "ln") {
    const args = nonOptions(argv, (v) => /^(-t|--target-directory|-S|--suffix)$/.test(v) || (prog === "install" && /^-[mog]$/.test(v)));
    const dir = targetDir();
    const last = args[args.length - 1];
    if (prog === "install" && a.some((v) => /^-[a-zA-Z]*d/.test(v))) return args.map((tok) => ({ tok, follow: true, tree: true }));
    const sources = dir ? args : args.slice(0, -1);
    const dest = dir ?? (args.length > 1 ? last : null);
    const tree = prog === "mv" || (prog === "cp" && a.some((v) => /^-[a-zA-Z]*[rRa]/.test(v) || /^--(recursive|archive)$/.test(v)));
    const noTargetDir = a.some((v) => v === "--no-target-directory" || /^-[a-zA-Z]*T/.test(v));
    const follow = prog === "cp" || prog === "install";
    const landings = !dest
      ? []
      : sources.map((s) => {
          const contents = s.dyn || noTargetDir || /(^|\/)\.\.?\/?$/.test(s.v) || (tree && s.v.endsWith("/"));
          const name = a.includes("--parents") ? s.v.replace(/^\/+/, "") : path.basename(s.v);
          return { tok: contents ? dest : { v: `${dest.v.replace(/\/+$/, "")}/${name}`, dyn: dest.dyn }, follow, tree };
        });
    if (prog === "mv") return [...each(sources, false), ...each([dest].filter(Boolean), true), ...landings];
    if (dir) return [...each([dir], true), ...landings];
    if (prog === "ln") return args.length === 1 ? each([{ v: path.basename(args[0].v), dyn: args[0].dyn }], false) : [...each([last].filter(Boolean), false), ...landings];
    return [...each([last].filter(Boolean), true), ...landings];
  }
  if (prog === "sed" || prog === "perl") {
    if (!a.slice(1).some((v) => (prog === "sed" ? /^(-[a-zA-Z]*i|--in-place)/ : /^-[a-zA-Z]*i/).test(v))) return [];
    const code = prog === "sed" ? /^(-[a-zA-Z]*[ef]|--expression|--file)$/ : /^-[a-zA-Z]*[eE]$/;
    const files = nonOptions(argv, (v) => code.test(v)).filter((x) => x.v !== "");
    // Without -e/-f the first word is the script, not a file.
    return each(a.some((v) => code.test(v) || /^--(expression|file)=/.test(v)) ? files : files.slice(1), true);
  }
  return [];
}

/** The directory `env -C/--chdir <dir>` runs its command in (UNKNOWN for a variable), or null. */
function envChdir(t, at, dir) {
  let out = null;
  for (let k = 1; k < at; k++) {
    const m = /^(?:-C|--chdir)(?:=(.*))?$/.exec(t[k].v);
    if (!m || !t.slice(0, k).some((x) => wrapperName(path.basename(x.v)) === "env")) continue;
    const target = m[1] !== undefined ? { v: m[1], dyn: t[k].dyn } : t[k + 1];
    out = !target || target.dyn || dir === UNKNOWN ? UNKNOWN : path.resolve(dir, target.v);
  }
  return out;
}

function checkCommand(t, state, depth) {
  if (depth > MAX_DEPTH) return BLOCK.deep;
  const values = t.map((x) => x.v);
  if (values.includes("sapu-guard-canary")) return BLOCK.canary;
  const alts = [];
  const peeled = {};
  const at = programIndex(t, alts, peeled);
  // An unknown wrapper option read the other way too: taking the next word as its value.
  for (const k of alts) {
    const r = checkCommand([...t.slice(0, k), ...t.slice(k + 2)], state, depth + 1);
    if (r) return r;
  }
  if (peeled.appends && at < t.length) t = [...t, ...Array.from({ length: peeled.appends }, () => ({ v: "", dyn: true }))];
  const here = envChdir(t, at, state.dir) ?? state.dir;
  // The repo this command runs in, and its contract (TOUCHED REPO in decide()); without a resolver,
  // or where the place cannot be told, the scope the caller gave.
  const scope = (state.resolve && state.resolve(here)) || state;
  if (scope.error) return BLOCK.brokenContract(scope.main, scope.error);
  const { rules, main } = scope;
  const inner = innerCommand(t, at);
  if (inner !== null) return checkText(inner, here, state, depth + 1);
  // watch joins its words into one text for `sh -c` (without -x): judged as that text too.
  if (at < t.length && t.slice(0, at).some((x) => wrapperName(bare(x.v)) === "watch")) {
    const r = checkText(t.slice(at).map((x) => x.v).join(" "), here, state, depth + 1);
    if (r) return r;
  }
  const argv = t.slice(at);
  const a = argv.map((x) => x.v);
  // GNU's g-prefixed tools (macOS Homebrew: gfind, gxargs, …) are the tools they name.
  const prog = a.length ? wrapperName(bare(a[0])) : "";

  // Values that are prose (commit messages, PR titles/bodies) are data, not targets.
  const skip = new Set();
  if (prog === "git" || prog === "gh") a.forEach((v, i) => MESSAGE_FLAGS.has(v) && skip.add(i + 1));
  const optValues = [];
  // Values the program glob-matches itself (find -name, rg -g): a leading `*` matches `.env` there.
  const globValues = prog === "find" ? a.filter((_, i) => i > 0 && FIND_GLOBS.has(a[i - 1])) : [];
  if (GREPS.has(prog)) {
    const g = grepArgs(prog, a);
    if (g.pattern > 0) skip.add(g.pattern);
    optValues.push(...g.values.map((x) => x.v));
    // a `!glob` only excludes files: `-g '!**/node_modules/**'` never names .env
    globValues.push(...g.values.filter((x) => GREP_GLOBS.has(x.opt) && !x.v.startsWith("!")).map((x) => x.v));
  }
  // A glob of wildcards only (`find -name '*'`, `rg -g '*'`) selects everything: no target, and
  // dropping it selects the same files.
  const globTargets = globValues.filter((v) => !/^[*?]+$/.test(v));
  // Assignments before the program count (`X=.env`, `PGPORT=…`), also with no program at all.
  const scanned = [...values.slice(0, at), ...a.filter((_, i) => i > 0 && !skip.has(i)), ...optValues];
  if (scanned.some((v) => GIT_CONFIG_ENV.test(v))) return BLOCK.noVerify;
  const db = rules.dbs.find((d) => (d.engine === "postgres" ? dbTarget(scanned, prog, d) : d.engine === "sqlite" ? sqliteTarget(scanned, d, here, main) : engineTarget(scanned, prog, d)));
  if (db) return BLOCK.db(db.label);
  // The explorer's words are single-quoted literals or plain words without `{` (checkExplorerBash): no shell
  // expands a brace in them, and a return's JSON (many `{…,…}` objects) would overflow the expansion budget.
  if (scanned.some((v) => isEnvFile(v, rules, { braces: !state.explorer })) || globTargets.some((v) => isEnvFile(v, rules, { dotfiles: true, escapes: true }))) return BLOCK.env;
  if (!a.length) return null;
  // git's credential programs run by their own name (`git-credential fill`, `git-credential-store get`).
  if (prog.startsWith("git-credential") && !cacheExit(prog, argv.slice(1))) return BLOCK.ghToken;
  // degit/tiged copy another repository's tree here, as a clone would.
  if (prog === "degit" || prog === "tiged") return BLOCK.foreignCode;
  // patch applies a diff, wherever it was saved (`gh pr diff 8 > f` then `patch < f`): like git apply,
  // only its dry run is a read.
  // POSIXLY_CORRECT (set for the command, earlier in its text, or in the environment it inherits) ends
  // patch's options at its first operand: a dry-run word after it is a file name.
  if (prog === "patch" && !patchDryRun(a.slice(1), state.posix)) return BLOCK.prCode;
  if ((prog === "busybox" || prog === "toybox") && bare(a[1] ?? "") === "patch" && !patchDryRun(a.slice(2), state.posix)) return BLOCK.prCode;

  // Writes: redirections of any command, and the write commands. Git's own files are nobody's;
  // <MAIN> outside its worktrees is off limits, except the STATE_DIRS for non-worker subagents.
  const scan = [...t.slice(0, at), ...argv.filter((_, i) => !skip.has(i))];
  // zsh writes a redirection to every word its braces make (MULTIOS); bash refuses it: judge them all.
  const redirects = redirectTargets(scan).flatMap((r) => braceWords(r.tok).map((tok) => ({ ...r, tok })));
  for (const { tok, follow, tree } of [...redirects, ...writeTargets(prog, argv)]) {
    const w = writeTarget(tok, follow, here, state.prev);
    if (!w) continue;
    const own = protectedTarget(w, follow, tree);
    if (own) return own;
    // The target's own repo decides; the main checkouts already in scope stay closed whatever it resolves to.
    const ts = (state.resolve && state.resolve(w.real)) || scope;
    if (ts.error) return BLOCK.brokenContract(ts.main, ts.error);
    const into = mainWrittenOf(w.real, [ts.main, main, state.main], rules.worker !== false);
    if (into) return BLOCK.mainWrite(into);
  }
  // A credential file read, copied or archived (after the writes: removing one is judged as a write) (brace lists expanded); a lister only names it, so
  // only what is redirected into one counts.
  const lists = LISTERS.has(prog);
  const reads = [...t.slice(0, at), ...argv.filter((_, i) => i > 0 && !skip.has(i) && (!lists || REDIRECT_OP.test(argv[i - 1].v)))];
  if (reads.flatMap(braceWords).some((x) => readsToken(x, here, state.prev))) return BLOCK.ghToken;
  if (prog === "bun" && a[1] === "exec") return checkText(a.slice(2).join(" "), here, state, depth + 1);

  const repoRule = denied(a, prog, rules.deny, here);
  if (repoRule) return repoRule;

  if (SHELLS.has(prog)) {
    const c = a.findIndex((v, i) => i > 0 && /^-[a-z]*c[a-z]*$/.test(v));
    if (c > 0 && a[c + 1] !== undefined) return checkText(a[c + 1], here, state, depth + 1);
    const script = a.findIndex((v, i) => i > 0 && !v.startsWith("-") && !/^[-+]o$/.test(a[i - 1]));
    return script > 0 ? checkCommand(argv.slice(script), { ...state, dir: here }, depth + 1) : null;
  }
  if (prog === "eval") return checkText(a.slice(1).join(" "), here, state, depth + 1);
  // An interpreter's inline code (`python -c`, `perl -e`, `node -e`, …): the commands its process calls run.
  const inline = inlineCode(a, prog);
  for (const code of inline ? inline.codes : []) {
    for (const cmd of codeCommands(code, inline.lang)) {
      const r = checkText(cmd, here, state, depth + 1);
      if (r) return r;
    }
  }
  if (prog === "find") {
    for (let i = 1; i < argv.length; i++) {
      if (!/^-(exec|execdir|ok|okdir)$/.test(a[i])) continue;
      let j = i + 1;
      while (j < argv.length && a[j] !== ";" && a[j] !== "+") j++;
      // find puts each path it finds where `{}` stands: such a word is not a literal.
      const r = checkCommand(argv.slice(i + 1, j).map((x) => (x.v.includes("{}") ? { ...x, dyn: true } : x)), { ...state, dir: here }, depth + 1);
      if (r) return r;
      i = j;
    }
    return null;
  }
  if (prog === "fd" || prog === "fdfind") {
    // fd -x|-X runs the words after it (up to `;`) for the paths it finds, each placeholder a path.
    for (let i = 1; i < argv.length; i++) {
      if (!FD_EXEC.test(a[i])) continue;
      let j = i + 1;
      while (j < argv.length && a[j] !== ";") j++;
      const cmd = argv.slice(i + 1, j);
      const fills = cmd.some((x) => FD_PLACEHOLDER.test(x.v));
      const words = [...cmd.map((x) => (FD_PLACEHOLDER.test(x.v) ? { ...x, dyn: true } : x)), ...(fills ? [] : [{ v: "", dyn: true }])];
      const r = checkCommand(words, { ...state, dir: here }, depth + 1);
      if (r) return r;
      i = j;
    }
    return null;
  }
  if (prog === "rush") {
    // rush joins its command words into shell text run for each input record, a placeholder standing
    // for the record (appended when the text has none). An option not known is also read as taking
    // the next word, as xargs's are.
    let k = 1;
    while (k < a.length && a[k].startsWith("-") && a[k] !== "-") {
      if (a[k] === "--") {
        k++;
        break;
      }
      if (!RUSH_VALUE.test(a[k]) && !RUSH_FLAG.test(a[k])) {
        const r = checkCommand([...t.slice(0, at + k), ...t.slice(at + k + 2)], state, depth + 1);
        if (r) return r;
      }
      k += RUSH_VALUE.test(a[k]) ? 2 : 1;
    }
    const cmd = a.slice(k).join(" ");
    if (!cmd.trim()) return null;
    const arg = "$SAPU_PARALLEL_INPUT";
    const text = cmd.replace(RUSH_PLACEHOLDER, arg);
    return checkText(text === cmd ? `${cmd} ${arg}` : text, here, state, depth + 1);
  }
  if (prog === "parallel" || prog === "sem") {
    // GNU parallel: options, a command, then its input after `:::`/`::::` (or from stdin). It joins the
    // command's words and runs them through a shell, a replacement string ({}, {.}, {/}, {#}, {1},
    // {= … =}, or -I's own) standing for each input, which it appends when the command has none. So
    // the command is judged both as that shell text and as words, each input a word the shell builds;
    // with no command, each `:::` word is a command of its own. An option not known is judged both as
    // a flag and as taking the next word, as xargs's are. `sem` is parallel --semaphore.
    let k = 1;
    let rep = null;
    while (k < a.length && a[k].startsWith("-") && a[k] !== "-" && !PARALLEL_SEP.test(a[k])) {
      const o = a[k];
      if (o === "--") {
        k++;
        break;
      }
      const long = /^--([^=]+)(=?)/.exec(o);
      const name = long ? long[1] : o[1];
      let used = 1;
      if (long ? name === "replace" : name === "i") rep = (long ? long[2] && o.slice(o.indexOf("=") + 1) : o.slice(2)) || "{}";
      else if (long ? PARALLEL_LONG_VALUE.has(name) : PARALLEL_SHORT_VALUE.includes(name)) {
        const glued = long ? !!long[2] : o.length > 2;
        if (name === "I") rep = glued ? o.slice(2) : (a[k + 1] ?? null);
        used = glued ? 1 : 2;
      } else if (!(long ? PARALLEL_LONG_FLAG.has(name) && !long[2] : [...o.slice(1)].every((ch) => PARALLEL_SHORT_FLAG.includes(ch)))) {
        const r = checkCommand([...t.slice(0, at + k), ...t.slice(at + k + 2)], state, depth + 1);
        if (r) return r;
      }
      k += used;
    }
    const sep = a.findIndex((v, j) => j >= k && PARALLEL_SEP.test(v));
    const cmd = argv.slice(k, sep < 0 ? argv.length : sep);
    if (!cmd.length) {
      for (const x of sep < 0 ? [] : argv.slice(sep + 1)) {
        const r = PARALLEL_SEP.test(x.v) ? null : checkText(x.v, here, state, depth + 1);
        if (r) return r;
      }
      return null;
    }
    const replaces = (v) => (rep ? v.includes(rep) : PARALLEL_REPLACE.test(v));
    const fills = cmd.some((x) => replaces(x.v));
    const built = { v: "", dyn: true };
    const words = [...cmd.map((x) => (replaces(x.v) ? { ...x, dyn: true } : x)), ...(fills ? [] : [built])];
    const r = checkCommand(words, { ...state, dir: here }, depth + 1);
    if (r) return r;
    const arg = "$SAPU_PARALLEL_INPUT";
    const text = cmd.map((x) => (rep ? x.v.split(rep).join(arg) : x.v.replace(new RegExp(PARALLEL_REPLACE.source, "g"), arg))).join(" ");
    return checkText(fills ? text : `${text} ${arg}`, here, state, depth + 1);
  }
  if (prog === "cd" || prog === "pushd") {
    let k = 1;
    while (k < argv.length && /^-[LPe@]+$/.test(argv[k].v)) k++;
    if (argv[k]?.v === "--") k++;
    const target = argv[k];
    const from = state.dir;
    // `cd -` returns to the previous directory (the command's cwd before the first cd); an absolute or `~`
    // target is known from anywhere, a relative one only from a known cwd.
    const e = target && target.v !== "-" ? expandHome(target, from, state.prev) : null;
    if (!target) state.dir = process.env.HOME || from;
    else if (target.v === "-") state.dir = state.prev ?? UNKNOWN;
    else if (e === null || /^[+-]\d+$/.test(target.v) || (from === UNKNOWN && !path.isAbsolute(e))) state.dir = UNKNOWN;
    else state.dir = path.resolve(from === UNKNOWN ? "/" : from, e);
    state.prev = from;
    return null;
  }
  if (prog === "pkill" || prog === "killall") return BLOCK.kill;
  // The claude CLI's plugin changes rewrite the plugin store; its reads (list, validate) are fine.
  // An option's value may stand before the subcommand (`claude --model x plugin …`), so the first
  // `plugin(s)` word starts it; `npx @anthropic-ai/claude-code` (or `claude-code`) is the same CLI.
  if (prog === "claude" || prog === "claude-code") {
    const p = a.findIndex((v, k) => k > 0 && /^plugins?$/.test(v));
    const w = p < 0 ? [] : a.slice(p).filter((v) => !v.startsWith("-"));
    if (p > 0 && !/^(list|validate|help)$/.test(w[1] ?? "list") && !(w[1] === "marketplace" && /^(list|help)$/.test(w[2] ?? "list"))) return BLOCK.pluginFiles;
  }
  if (prog === "sapu-merge.sh") return a.includes("--dry-run") ? null : BLOCK.orchestrator;
  const live = liveCliRun(argv, here, state.explorer);
  if (live) return live;
  const calibrate = calibrationRun(argv, here, state.namesCalibration);
  if (calibrate) return calibrate;

  if (prog === "git") {
    let i = 1;
    let dir = here;
    // A path that names the repository to act on: -C, --git-dir, --work-tree, GIT_DIR, GIT_WORK_TREE.
    // --git-dir=<X>/.git points at checkout <X> (its HEAD and index), whatever the cwd.
    const target = (p, gitDir) => {
      if (!p || p.dyn || dir === UNKNOWN) return UNKNOWN;
      const abs = path.resolve(dir, p.v);
      return gitDir && path.basename(abs) === ".git" ? path.dirname(abs) : abs;
    };
    for (const e of t.slice(0, at)) {
      if (GIT_HOME_ENV.test(e.v)) return BLOCK.gitHome;
      if (gitEnvRuns(e)) return BLOCK.gitProgram;
      const m = /^GIT_(DIR|WORK_TREE)=(.*)$/.exec(e.v);
      if (m) dir = target({ v: m[2], dyn: e.dyn }, m[1] === "DIR");
    }
    // `-c key=value` (a key alone is a boolean); `--config-env` reads the value from a variable: unknown.
    // A key the shell builds is unknown too: it may be any key, so it is refused whatever its value.
    const configRisk = (kv, known, dyn) => {
      if (dyn && dynamicKey(kv)) return BLOCK.gitConfigKey;
      if (GIT_CONFIG_DANGER.test(kv)) return BLOCK.noVerify;
      if (GIT_REMOTE_CONFIG.test(kv)) return BLOCK.remote;
      const eq = kv.indexOf("=");
      return gitConfigRuns(eq < 0 ? kv : kv.slice(0, eq), !known ? undefined : eq < 0 ? "" : kv.slice(eq + 1)) ? BLOCK.gitProgram : null;
    };
    while (i < argv.length && argv[i].v.startsWith("-")) {
      const v = argv[i].v;
      const long = /^--(git-dir|work-tree)(=(.*))?$/.exec(v);
      if (v === "-C") {
        dir = target(argv[i + 1], false);
        i += 2;
      } else if (long) {
        dir = target(long[2] ? { v: long[3], dyn: argv[i].dyn } : argv[i + 1], long[1] === "git-dir");
        i += long[2] ? 1 : 2;
      } else if (v === "-c" || v === "--config-env") {
        const risk = configRisk(argv[i + 1]?.v ?? "", v === "-c" && argv[i + 1] && !argv[i + 1].dyn, argv[i + 1]?.dyn);
        if (risk) return risk;
        i += 2;
      } else if (v.startsWith("--config-env=")) {
        const risk = configRisk(v.slice("--config-env=".length), false, argv[i].dyn);
        if (risk) return risk;
        i++;
      } else i++;
    }
    const sub = a[i];
    const rest = a.slice(i + 1);
    // git's credential helpers hand out the token gh stores for git (`git credential fill`)
    if (/^credential(-|$)/.test(sub ?? "") && !cacheExit(`git-${sub}`, argv.slice(i + 1))) return BLOCK.ghToken;
    // The repository git acts on (-C, --git-dir, …) is the touched repo: its base branch and main checkout.
    const gs = (dir !== here && state.resolve && state.resolve(dir)) || scope;
    if (gs.error) return BLOCK.brokenContract(gs.main, gs.error);
    if (sub === "config") {
      if (rest.some((v) => /^core\.hookspath$/i.test(v))) return BLOCK.noVerify;
      // A read: an explicit read option or subcommand, or a lone key (`git config user.name`).
      const fileOpt = rest.findIndex((v) => v === "-f" || v === "--file");
      const positional = rest.filter((v, k) => !v.startsWith("-") && !(fileOpt >= 0 && k === fileOpt + 1));
      const writeFlag = rest.some((v) => /^(--add|--unset(-all)?|--replace-all|--rename-section|--remove-section|-e|--edit)$/.test(v));
      const reads =
        rest[0] === "get" ||
        rest[0] === "list" ||
        rest.some((v) => /^(--get(-all|-regexp|-urlmatch)?|-l|--list)$/.test(v)) ||
        (!writeFlag && positional.length === 1 && !["set", "unset", "edit", "rename-section", "remove-section"].includes(positional[0]));
      if (!reads && rest.some((v) => /^--(global|system)$/.test(v))) return BLOCK.gitFiles;
      const key = argv.slice(i + 1).find((t, k) => !t.v.startsWith("-") && !(fileOpt >= 0 && k === fileOpt + 1) && !["set", "unset", "edit", "rename-section", "remove-section"].includes(t.v));
      if (!reads && key?.dyn && dynamicKey(key.v)) return BLOCK.gitConfigKey;
      const cfgFile = fileOpt >= 0 ? rest[fileOpt + 1] : rest.find((v) => v.startsWith("--file="))?.slice("--file=".length);
      if (!reads && cfgFile) {
        const w = writeTarget({ v: cfgFile, dyn: false }, true, dir);
        if (!w) return BLOCK.gitFiles;
        const own = protectedTarget(w, true);
        if (own) return own;
      }
      if (!reads && rest.some((v) => /^(alias\..|include\.path$|includeif\.|filter\..|core\.(attributesfile|fsmonitor|sshcommand)$|diff\.external$)/i.test(v))) return BLOCK.noVerify;
      if (!reads && rest.some((v) => /^(remote\..+\..|url\..+\..|push\..)/i.test(v))) return BLOCK.remote;
      // A config file keeps the program for every later git command, of every worktree: no value passes.
      if (!reads && rest.some((v) => gitConfigRuns(v, undefined))) return BLOCK.gitProgram;
    }
    for (const c of gitOptionCommands(sub, argv.slice(i + 1))) {
      const r = c.argv ? checkCommand(c.argv, { ...state, dir: here }, depth + 1) : checkText(c.text, here, state, depth + 1);
      if (r) return r;
    }
    if (sub === "remote" && ["add", "set-url", "set-branches", "set-head", "rename", "remove", "rm", "prune", "update"].includes(rest[0])) return BLOCK.remote;
    const flags = rest.filter((v, k) => v.startsWith("-") && !skip.has(i + 1 + k)).map(longName);
    if (flags.includes("--ignore-other-worktrees")) return BLOCK.worktrees;
    if (sub === "worktree" && rest[0] === "add" && flags.some((f) => f === "--force" || /^-[a-zA-Z]*f[a-zA-Z]*$/.test(f))) return BLOCK.worktrees;
    if (sub === "fetch" && flags.some((f) => f === "--update-head-ok" || /^-[a-zA-Z]*u[a-zA-Z]*$/.test(f))) return BLOCK.refs;
    // A PR's code: its refs (`pull/<n>/head`, `refs/pull/*`, with or without `+`), or a patch applied here.
    if ((sub === "fetch" || sub === "pull") && rest.some((v) => !v.startsWith("-") && /(^|[+:])(refs\/)?pull\//.test(v))) return BLOCK.prCode;
    if (sub === "am") return BLOCK.prCode;
    // Only origin's branches and tags come in: not another remote or a URL, not a raw SHA (a PR's
    // head is reachable by it), not a ref glob outside refs/heads and refs/tags, never a clone.
    if (sub === "clone") return BLOCK.foreignCode;
    if (sub === "fetch" || sub === "pull") {
      const pos = [];
      for (let k = 0; k < rest.length; k++) {
        if (FETCH_VALUE_OPTS.has(rest[k])) k++;
        else if (!rest[k].startsWith("-")) pos.push(rest[k]);
      }
      if (pos.length && pos[0] !== "origin") return BLOCK.foreignCode;
      for (const spec of pos.slice(1)) {
        const src = spec.replace(/^\+/, "").split(":")[0];
        if (/^[0-9a-f]{7,40}$/i.test(src) || (src.includes("*") && !/^refs\/(heads|tags)\//.test(src))) return BLOCK.foreignCode;
      }
    }
    if (sub === "apply" && !(rest.some((v) => /^--(check|stat|numstat|summary)$/.test(v)) && !rest.some((v) => /^--(apply|index|cached|3way)$|^-3$/.test(v)))) return BLOCK.prCode;
    if (["replace", "update-index", "checkout-index", "read-tree"].includes(sub)) return BLOCK.index;
    if (sub === "stash") {
      // a subcommand the shell or a wrapper builds may be pop or clear
      if (argv[i + 1]?.dyn) return BLOCK.stash;
      const op = rest[0] === undefined || rest[0].startsWith("-") ? "push" : rest[0];
      if (rest[0] === undefined || op === "pop" || op === "clear") return BLOCK.stash;
      if (op === "drop" && rest.length < 2) return BLOCK.stash;
      if (op === "push" && !rest.includes("-m") && !rest.includes("--message")) return BLOCK.stash;
    }
    if ((sub === "commit" || sub === "push") && flags.some((f) => f === "--no-verify" || (sub === "commit" && /^-[a-zA-Z]*n[a-zA-Z]*$/.test(f)))) return BLOCK.noVerify;
    if (sub === "push") {
      if (flags.some((f) => f === "--force" || /^-[a-zA-Z]*f[a-zA-Z]*$/.test(f)) || rest.some((v) => v.startsWith("+"))) return BLOCK.force;
      if (flags.some((f) => f === "--delete" || f === "-d") || rest.some((v) => v.startsWith(":"))) return BLOCK.refs;
      if (flags.some((f) => f === "--all" || f === "--mirror" || f === "--branches")) return BLOCK.pushBase(gs.rules.base);
      // Destination of each refspec: after the last `:`, else the refspec itself; the first word is the remote.
      const pos = [];
      for (let k = 0; k < rest.length; k++) {
        if (/^(-o|--push-option|--receive-pack|--exec|--repo)$/.test(rest[k])) k++;
        else if (!rest[k].startsWith("-")) pos.push(rest[k]);
      }
      const bases = new Set(["main", "master", gs.rules.base].filter(Boolean));
      // as git resolves a destination: `main`, `heads/main`, `refs/heads/main`
      const dest = (spec) => spec.slice(spec.lastIndexOf(":") + 1).replace(/^refs\/heads\//, "").replace(/^heads\//, "");
      if (pos.slice(1).some((spec) => bases.has(dest(spec)))) return BLOCK.pushBase(gs.rules.base);
    }
    if (sub === "worktree" && ["remove", "prune", "move"].includes(rest[0])) return BLOCK.refs;
    if (sub === "branch" && flags.some((f) => ["-D", "-d", "-f", "-M", "--delete", "--force"].includes(f))) return BLOCK.refs;
    if (sub === "update-ref" || sub === "symbolic-ref") return BLOCK.refs;
    // A plugin folder, or a checkout holding one (a marketplace clone, a local marketplace), is the
    // plugin's: no git command changes its files, as no write does.
    if (MUTATING_GIT.has(sub) && dir !== UNKNOWN) {
      const top = gitRoot(dir) ?? dir;
      if ([top, realPathOf(top)].some((p) => isPluginFile(p, true))) return BLOCK.pluginFiles;
    }
    if ((gs.main || state.main) && MUTATING_GIT.has(sub)) {
      if (dir === UNKNOWN) return `\`git ${sub}\` in a directory that cannot be told (a path held in a shell variable, or after a cd inside a pipeline): write the literal path of your own worktree, with git -C or a plain cd.`;
      const m = [gs.main, main, state.main].find((x) => x && realpathOrSelf(dir) === realpathOrSelf(x));
      if (m) return `\`git ${sub}\` in the main checkout (${m}). Other sessions share it: work only in your own worktree.`;
    }
    return null;
  }

  if (prog === "gh") {
    const { w, i1, i2, ix } = ghWords(a);
    let [g1, g2] = [i1 < 0 ? undefined : w[i1], i2 < 0 ? undefined : w[i2]];
    if (g1 === "co") [g1, g2] = ["pr", "checkout"];
    if (g1 !== undefined && !g1.startsWith("-") && !GH_COMMANDS.has(g1)) return BLOCK.ghUnknown;
    // A subcommand the shell builds (`gh label $S …`, `gh pr $(…) 1`) is judged as each one a rule names.
    if (g1 !== "api" && i2 >= 0 && argv[ix[i2]].dyn) {
      for (const sub of GH_RULED_SUBCOMMANDS) {
        const r = checkCommand([...t.slice(0, at + ix[i2]), { v: sub, dyn: false }, ...t.slice(at + ix[i2] + 1)], state, depth + 1);
        if (r) return r;
      }
    }
    if (g1 === "pr" && g2 === "merge") return BLOCK.merge;
    if (g1 === "auth" && ghTokenShown(g2, i2 < 0 ? [] : ix.slice(i2 + 1).map((k) => argv[k]))) return BLOCK.ghToken;
    if (g1 === "config" && g2 === "get" && ghConfigToken(ix.slice(i2 + 1).map((k) => argv[k]))) return BLOCK.ghToken;
    if (g1 === "issue" && g2 === "create" && rules.worker !== false) return BLOCK.issue;
    if (g1 === "alias" && (g2 === "set" || g2 === "import")) return BLOCK.ghAlias;
    if (g1 === "pr" && g2 === "checkout") return BLOCK.prCode;
    if ((g1 === "repo" && g2 === "clone") || (g1 === "extension" && (g2 === "install" || g2 === "upgrade")) || (g1 === "release" && g2 === "download")) return BLOCK.foreignCode;
    // The owner labels (acceptance, needs-owner), in every spelling gh offers.
    const L = rules.ownerLabels;
    const tailT = i2 < 0 ? [] : ix.slice(i2 + 1).map((k) => argv[k]);
    // A label or reason the shell builds cannot be read: refused like the owner's own.
    if ((g1 === "issue" || g1 === "pr") && g2 === "edit") {
      // An option name the shell or xargs builds (`$O sapu:accepted`, `xargs -I Z … Z <label>`) beside
      // a literal owner label could be --add-label or --remove-label.
      if (tailT.some((x) => x.dyn) && tailT.some((x) => !x.dyn && namesLabel(x.v, L))) return BLOCK.acceptLabel;
      for (let j = 0; j < tailT.length; j++) {
        const m = /^--(add|remove)-label(?:=([\s\S]*))?$/.exec(tailT[j].v);
        const val = m && optionValue(tailT, j, m[2] === undefined ? null : `=${m[2]}`);
        if (val && (val.dyn || namesLabel(val.v, L))) return BLOCK.acceptLabel;
      }
    }
    // A new issue may carry the agent-filed and needs-owner labels, never the acceptance label; with
    // agentFiledNeedsAcceptance it must carry the agent-filed label, written literally.
    if (g1 === "issue" && g2 === "create") {
      const labels = [];
      for (let j = 0; j < tailT.length; j++) {
        const m = /^(?:--label(?:=([\s\S]*))?|-l([\s\S]*))$/.exec(tailT[j].v);
        const val = m && optionValue(tailT, j, m[1] !== undefined ? `=${m[1]}` : m[2] || null);
        if (val) labels.push(val);
      }
      if (labels.some((x) => namesLabel(x.v, rules.accepted))) return BLOCK.acceptLabel;
      if (rules.agentFiledGate && !labels.some((x) => !x.dyn && namesLabel(x.v, rules.agentFiled.toLowerCase()))) return BLOCK.agentFiled(rules.agentFiled);
      // a label the shell builds may be the acceptance label
      if (labels.some((x) => x.dyn)) return BLOCK.acceptLabel;
    }
    // Closing as not planned is the owner's ruling (argus records it as intended).
    if (g1 === "issue" && g2 === "close") {
      for (let j = 0; j < tailT.length; j++) {
        const m = /^(?:--reason(?:=([\s\S]*))?|-r([\s\S]*))$/.exec(tailT[j].v);
        const val = m && optionValue(tailT, j, m[1] !== undefined ? `=${m[1]}` : m[2] || null);
        if (val && (val.dyn || notPlanned(val.v))) return BLOCK.ownerRuling;
      }
    }
    // A label word the shell builds (`gh label edit $(…) --name x`, `--name "$N"`) may be an owner label.
    if (g1 === "label" && (g2 === "clone" || (["create", "edit", "delete"].includes(g2) && tailT.some((x) => x.dyn || namesLabel(x.v, L))))) return BLOCK.acceptLabel;
    if (g1 === "api") {
      if (a.some((v) => /\b(addLabelsToLabelable|removeLabelsFromLabelable|clearLabelsFromLabelable|createLabel|updateLabel|deleteLabel)\b/.test(v))) return BLOCK.acceptLabel;
      // labelIds on an update replaces the whole label set: the owner labels go without being named.
      if (a.some((v) => /\b(updateIssue|updatePullRequest)\b/.test(v)) && a.some((v) => /\blabelIds\b/.test(v))) return BLOCK.acceptLabel;
      // A GraphQL new issue names its labels by node id, which the guard cannot read.
      if (a.some((v) => /\bcreateIssue\b/.test(v))) {
        if (rules.worker !== false) return BLOCK.issue;
        if (rules.agentFiledGate) return BLOCK.agentFiled(rules.agentFiled);
      }
      // closeIssue: NOT_PLANNED inline, a variable exactly NOT_PLANNED, or any field the guard cannot read
      if (a.some((v) => /\bcloseIssue\b/.test(v)) && (a.some((v) => GQL_NOT_PLANNED.test(v)) || ghFields(argv).some((f) => f.dyn || f.file || f.v.slice(f.v.indexOf("=") + 1) === "NOT_PLANNED"))) return BLOCK.ownerRuling;
      if (a.some((v) => { let s = v; try { s = decodeURIComponent(v); } catch { /* raw */ } return /(?:[?&]ref=|\/(?:tarball|zipball)\/)(?:refs\/)?pull\//.test(s); })) return BLOCK.prCode;
      if (a.some((v) => /mergePullRequest|enablePullRequestAutoMerge/.test(v))) return BLOCK.merge;
      if (a.includes("graphql")) {
        // The query must be a literal the guard can read: not --input, not -F query=@file, not built by the shell.
        for (let k = 1; k < argv.length; k++) {
          if (/^--input(=|$)/.test(a[k])) return BLOCK.graphqlFile;
          let val = null;
          let fromFile = false;
          if (/^(-f|-F|--field|--raw-field)$/.test(a[k])) {
            val = argv[k + 1];
            fromFile = /^(-F|--field)$/.test(a[k]);
          } else {
            const m = /^(?:(-f|-F)=?|(--field=|--raw-field=))(query=[\s\S]*)$/.exec(a[k]);
            if (m) {
              val = { v: m[3], dyn: argv[k].dyn };
              fromFile = m[1] === "-F" || m[2] === "--field=";
            }
          }
          // an empty `query=` was cut by an unquoted $( ) or backtick
          if (val && /^query=/.test(val.v) && (val.dyn || val.v === "query=" || (fromFile && /^query=@/.test(val.v)))) return BLOCK.graphqlFile;
        }
      }
      if (a.some((v) => /\b(createCommitOnBranch|createRef|updateRefs?|deleteRef|mergeBranch)\b/.test(v))) return BLOCK.apiWrite;
      // Every method given (a shell-built or cut-off one is any method), else POST with a body, else
      // GET; a route the shell builds (`repos/$R/issues`, `issues/$(…)/labels`) may be any route, so
      // a write through it is refused whole, and each method is judged by the strictest rule it meets.
      const dynRoute = ghApiRoutes(argv, ix[i1]).some((x) => x.dyn);
      for (const M of ghApiMethods(argv)) {
        if (M === "GET") continue;
        if (dynRoute) return BLOCK.apiDynamic;
        const r = ghApiWrite(M, argv, rules);
        if (r) return r;
      }
    }
    return null;
  }

  if (PKG_MANAGERS.has(prog)) {
    // Options can carry values (`-w web`, `--prefix x`), so the verb is found among the
    // words, not assumed to be the first one.
    const w = a.slice(1).filter((v) => !v.startsWith("-"));
    const run = w.findIndex((x) => (RUN_ALIASES[x] ?? x) === "run");
    const head = run < 0 ? w : w.slice(0, run);
    const installs = prog === "yarn" && w.length === 0 ? true : head.some((x) => INSTALL_VERBS.has(x));
    if (installs) {
      if (here === UNKNOWN) return "package install from a directory held in a shell variable: cd to the literal worktree path first.";
      const links = symlinkedNodeModules(gitRoot(here) ?? here);
      if (links.length) {
        return `${prog} install through symlinked node_modules (${links.join(", ")}) empties the TARGET, i.e. <MAIN>'s node_modules. Use the repo's clean-install setup (.claude/sapu/worker.md), which deletes the links first.`;
      }
    }
  }

  const pi = a.findIndex((v) => bare(v) === "prisma");
  if (pi >= 0) {
    const [p1, p2] = [a[pi + 1], a[pi + 2]];
    if ((p1 === "migrate" && p2 === "reset") || (p1 === "db" && p2 === "push") || (p1 === "migrate" && p2 === "dev" && !a.includes("--create-only"))) return BLOCK.prisma;
  }
  if (prog === "ln" && a.some((v, i) => i > 0 && /^-[a-zA-Z]*s/.test(v))) {
    const last = a[a.length - 1];
    if (/^(\.\/)?node_modules\/?$/.test(last)) return BLOCK.nodeModules;
  }
  return null;
}

// patch's options (GNU and BSD/macOS patch, busybox's subset), read as getopt reads them: a short
// option taking a value takes the rest of its word or the next word (`-z --dry-run` is a suffix),
// short options bundle (`-sNp1`), a long one takes `=value` or the next word, `--` ends them.
const PATCH_SHORT_VALUE = "BDdFgioprVxYz";
const PATCH_SHORT_FLAG = "bCcEeflNnRstTuvZ";
const PATCH_LONG_VALUE = new Set(["prefix", "ifdef", "directory", "fuzz", "get", "input", "output", "strip", "reject-file", "version-control", "debug", "basename-prefix", "suffix", "quoting-style", "reject-format", "read-only"]);
const PATCH_LONG_FLAG = new Set(["backup", "check", "dry-run", "context", "remove-empty-files", "ed", "force", "ignore-whitespace", "forward", "normal", "reverse", "quiet", "silent", "batch", "unified", "version", "posix", "binary", "set-utc", "set-time", "verbose", "help", "backup-if-mismatch", "no-backup-if-mismatch", "follow-symlinks", "merge"]);

/**
 * Is patch with these arguments only a dry run? Yes when --dry-run, --check or -C stands as an
 * option of its own; never when that word is another option's value or follows `--`, and never
 * with an option the guard does not know (it may take the next word as its value).
 */
function patchDryRun(args, posix = false) {
  let dry = false;
  for (let i = 0; i < args.length; i++) {
    const v = args[i];
    if (v === "--" || (posix && !(v.startsWith("-") && v.length > 1))) break;
    if (v.startsWith("--")) {
      const eq = v.indexOf("=");
      const name = v.slice(2, eq < 0 ? undefined : eq);
      if (PATCH_LONG_VALUE.has(name)) {
        if (eq < 0) i++;
      } else if (PATCH_LONG_FLAG.has(name) && (eq < 0 || name === "merge")) {
        if (name === "dry-run" || name === "check") dry = true;
      } else return false;
    } else if (v.startsWith("-") && v.length > 1) {
      for (let k = 1; k < v.length; k++) {
        const ch = v[k];
        if (PATCH_SHORT_VALUE.includes(ch)) {
          if (k === v.length - 1) i++;
          break;
        }
        if (!PATCH_SHORT_FLAG.includes(ch)) return false;
        if (ch === "C") dry = true;
      }
    }
  }
  return dry;
}

/** Does this command print a PR's diff or patch (`gh pr diff`, `gh api …/pulls/…`, curl/wget of a PR URL)? */
/**
 * gh's argument words with its repo/host flags removed. gh accepts -R/--repo/--hostname anywhere
 * before the subcommand (`gh pr -R o/r view 1`), so they are dropped wherever they stand, value
 * included, and the first two words that are not flags are the command: no flag may shift a
 * command out of the rules' sight. `a` is the argv with `gh` at index 0.
 */
function ghWords(a) {
  const w = [];
  const ix = []; // each word's index in `a`
  for (let j = 1; j < a.length; j++) {
    if (a[j] === "-R" || a[j] === "--repo" || a[j] === "--hostname") j++;
    else if (!/^(?:--repo|--hostname)=|^-R./.test(a[j])) {
      w.push(a[j]);
      ix.push(j);
    }
  }
  const i1 = w.findIndex((v) => !v.startsWith("-"));
  const i2 = i1 < 0 ? -1 : w.findIndex((v, j) => j > i1 && !v.startsWith("-"));
  return { w, i1, i2, ix };
}

// The gh subcommands a rule names: a shell-built one is judged as each of them.
const GH_RULED_SUBCOMMANDS = ["merge", "checkout", "create", "edit", "close", "clone", "delete", "set", "import", "install", "upgrade", "download", "token", "status", "git-credential", "get"];

/**
 * Does `gh config get <tail…>` print a token? Its key `oauth_token` (or `token`) does, read from the
 * keyring too; a key the shell builds may be it. -h/--host take a value.
 */
function ghConfigToken(tail) {
  for (let j = 0; j < tail.length; j++) {
    if (/^(-h|--host)$/.test(tail[j].v)) j++;
    else if (tail[j].dyn) return true;
    else if (!tail[j].v.startsWith("-")) return /^(oauth_)?token$/i.test(tail[j].v);
  }
  return false;
}

/**
 * Does `gh auth <sub> <tail…>` print gh's token? `token` and `git-credential` do; `status` with
 * -t/--show-token (any value, short options bundled: `-at`) or a word the shell builds, which may be it.
 */
function ghTokenShown(sub, tail) {
  if (sub === "token" || sub === "git-credential") return true;
  if (sub !== "status") return false;
  for (let j = 0; j < tail.length; j++) {
    const v = tail[j].v;
    if (tail[j].dyn || /^--show-token(=|$)/.test(v)) return true;
    if (/^--(hostname|jq|template)$/.test(v)) j++;
    else if (/^-[^-]/.test(v)) {
      for (let k = 1; k < v.length; k++) {
        if (v[k] === "t") return true;
        // -h, -q and -T take the rest of the word, or the next word
        if ("hqT".includes(v[k])) {
          if (k === v.length - 1) j++;
          break;
        }
      }
    }
  }
  return false;
}
// gh api's options that take a value (the next word, unless glued).
const GH_API_VALUE_OPTS = /^(-X|--method|-f|-F|--field|--raw-field|-H|--header|--input|-q|--jq|-t|--template|-p|--preview|--cache|--hostname|-R|--repo)$/;

/** gh api's route words ({v, dyn}): its operands after `api` at index `from`, option values skipped. */
function ghApiRoutes(argv, from) {
  const out = [];
  for (let k = from + 1; k < argv.length; k++) {
    if (argv[k].v === "--") return [...out, ...argv.slice(k + 1)];
    if (GH_API_VALUE_OPTS.test(argv[k].v)) k++;
    else if (!argv[k].v.startsWith("-")) out.push(argv[k]);
  }
  return out;
}

/**
 * The methods a `gh api` call may use, upper case: each -X/--method given (one the shell builds, or
 * one an unquoted $( ) cut off, may be any write), else POST when a field or --input gives a body, else GET.
 */
function ghApiMethods(argv) {
  const given = [];
  for (let k = 1; k < argv.length; k++) {
    let tok = null;
    if (argv[k].v === "-X" || argv[k].v === "--method") tok = argv[++k] ?? { v: "", dyn: true };
    else {
      // pflag reads a short option's glued value after one `=` (`-X=POST`), a long one's after `=`
      const m = /^(?:-X=?|--method=)([\s\S]*)$/.exec(argv[k].v);
      if (m) tok = { v: m[1], dyn: argv[k].dyn };
    }
    if (tok) given.push(tok.dyn || !tok.v ? null : tok.v.toUpperCase());
  }
  if (given.includes(null)) return ["POST", "PUT", "PATCH", "DELETE"];
  if (given.length) return given;
  return ghFields(argv).length || argv.some((x) => /^--input(=|$)/.test(x.v)) ? ["POST"] : ["GET"];
}

/** The reason a literal-route `gh api` write with method `M` is refused, or null. Routes match in any case. */
function ghApiWrite(M, argv, rules) {
  const a = argv.map((x) => x.v);
  const L = rules.ownerLabels;
  const route = (v) => v.replace(/[?#][\s\S]*$/, "").toLowerCase();
  if (a.some((v) => /\/pulls\/\d+\/merge\b|\/merges\b/.test(route(v)))) return BLOCK.merge;
  if (a.some((v) => /\/(contents|git|branches)\//.test(route(v)))) return BLOCK.apiWrite;
  // REST state_reason not_planned, built by the shell, or read from a file.
  if (argv.some((t) => { const r = /state_reason=([\s\S]*)$/i.exec(t.v); return r && (t.dyn || notPlanned(r[1]) || r[1].startsWith("@")); })) return BLOCK.ownerRuling;
  const fields = ghFields(argv);
  // `labels=`, `labels[]=`, and an import's `issue[labels][]=`
  const labelField = (f) => /^(?:labels|[^=[]*\[labels\])(\[\])?=/i.test(f.v);
  // a field whose name the shell builds (`-f "$K=x"`) may be labels or state_reason
  const dynKey = (f) => f.dyn && (!f.v.includes("=") || /[$`]/.test(f.v.slice(0, f.v.indexOf("="))));
  // Replacing (PUT) or clearing (DELETE) an issue's labels, or an issue update with a labels list,
  // drops the owner labels without naming them.
  if ((M === "PUT" || M === "DELETE") && a.some((v) => /\/issues\/\d+\/labels\/?$/.test(route(v)))) return BLOCK.acceptLabel;
  if ((M === "POST" || M === "PATCH") && a.some((v) => /\/issues\/\d+\/?$/.test(route(v))) && fields.some((f) => labelField(f) || dynKey(f))) return BLOCK.acceptLabel;
  // A new issue (POST …/issues, …/import/issues): never a worker's; it may carry the agent-filed and
  // needs-owner labels, never the acceptance label (nor one the shell builds); with
  // agentFiledNeedsAcceptance it must carry the first, written literally.
  const creates = M === "POST" && a.some((v) => /(^|\/)repos\/[^/]+\/[^/]+\/(import\/)?issues\/?$/.test(route(v)));
  if (creates) {
    if (rules.worker !== false) return BLOCK.issue;
    if (rules.agentFiledGate && !fields.some((f) => labelField(f) && !f.dyn && !f.file && namesLabel(f.v.slice(f.v.indexOf("=") + 1), rules.agentFiled.toLowerCase()))) return BLOCK.agentFiled(rules.agentFiled);
    if (fields.some((f) => (labelField(f) && f.dyn) || dynKey(f))) return BLOCK.acceptLabel;
  }
  // A write naming the label, or a label/issue write whose body the guard cannot read (a label
  // write's field the shell builds may name an owner label).
  if (a.some((v) => namesLabel(v, creates ? rules.accepted : L))) return BLOCK.acceptLabel;
  const unread = a.some((v) => /^--input(=|$)/.test(v)) || fields.some((f) => f.file);
  if ((unread || fields.some((f) => f.dyn)) && a.some((v) => /\/labels\b/.test(route(v)))) return BLOCK.acceptLabel;
  if (unread && a.some((v) => /\/issues\/\d+\/?$/.test(route(v)))) return BLOCK.issueBody;
  return null;
}

/**
 * The value of an option at `tail[j]` ({v, dyn}): glued (`--x=v`, `-xv`) or the next word. A value
 * the shell builds is dyn; one an unquoted $( ) or backtick cut off is missing, read as dyn too.
 */
function optionValue(tail, j, glued) {
  if (glued) return { v: glued.replace(/^=/, ""), dyn: tail[j].dyn };
  return tail[j + 1] ?? { v: "", dyn: true };
}

/** gh api's field values ({v: "key=value", dyn, file}), separate or glued; `file`: -F/--field reading `@path`. */
function ghFields(argv) {
  const out = [];
  for (let k = 1; k < argv.length; k++) {
    const x = argv[k].v;
    let f = null;
    let typed = false;
    if (/^(-f|-F|--field|--raw-field)$/.test(x)) {
      f = argv[k + 1] ?? { v: "", dyn: true };
      typed = /^(-F|--field)$/.test(x);
      k++;
    } else {
      // glued: `-fk=v`, pflag's `-f=k=v`, `--field=k=v`
      const m = /^(?:(-f|-F)=?|(--field=|--raw-field=))([\s\S]+)$/.exec(x);
      if (m) {
        f = { v: m[3], dyn: argv[k].dyn };
        typed = m[1] === "-F" || m[2] === "--field=";
      }
    }
    if (f) out.push({ v: f.v, dyn: f.dyn, file: typed && /^[^=]*=@/.test(f.v) });
  }
  return out;
}

const NET_FETCHERS = new Set(["curl", "wget"]);
const UNPACKERS = new Set(["tar", "gtar", "bsdtar", "unzip", "funzip", "cpio", "7z", "7za", "7zz"]);

function prSource(toks) {
  const a = toks.slice(programIndex(toks)).map((x) => x.v);
  const prog = a.length ? bare(a[0]) : "";
  if (prog === "gh") {
    const { w, i1, i2 } = ghWords(a);
    const [g1, g2] = [w[i1], w[i2]];
    return (g1 === "pr" && g2 === "diff") || (g1 === "api" && a.some((v) => /\/pulls\/\d+/.test(v)));
  }
  return (prog === "curl" || prog === "wget") && a.some((v) => /\/pull\/\d+|\/pulls\/\d+|\.(diff|patch)(\?|$)/.test(v));
}

/** `base` = the caller's scope: {main, rules, resolve}; each command of `text` re-resolves its own place. */
// NO POLLING (sapu SKILL.md §No polling), for ladder workers. Measured in worker transcripts:
// `until [ -f x ]; do sleep …; done` held a worker 10-16 minutes. A loop that sleeps POLL_LOOP_SLEEP
// seconds or more per round, or one sleep of POLL_SLEEP or more, is refused; a short readiness loop
// (`until pg_isready; do sleep 1; done`) passes. Each command text is judged where checkText reads it,
// so the shells and wrappers it already unwraps (bash -c, sh -c, a runner) are covered too.
export const POLL_LOOP_SLEEP = 5;
export const POLL_SLEEP = 30;
const LOOP_OPEN = new Set(["while", "until", "for", "select"]);
const LOOP_LEAD = new Set(["do", "then", "else", "elif", "!", "{"]);
const SLEEP_UNIT = { "": 1, s: 1, m: 60, h: 3600, d: 86400 };

/** The seconds a `sleep` command waits (its arguments summed), or null when this is no sleep or a word is built at run time. */
function sleepSeconds(toks) {
  const a = toks.slice(programIndex(toks));
  if (!a.length || bare(a[0].v) !== "sleep") return null;
  let s = 0;
  for (const x of a.slice(1)) {
    if (x.dyn) return null;
    if (/^inf(inity)?$/i.test(x.v)) return Infinity;
    const m = /^(\d+(?:\.\d*)?|\.\d+)([smhd]?)$/.exec(x.v);
    if (m) s += Number(m[1]) * SLEEP_UNIT[m[2]];
  }
  return s;
}

function checkText(text, dir, base, depth) {
  if (depth > MAX_DEPTH) return BLOCK.deep;
  // A command text starts with OLDPWD = its cwd: Claude Code's Bash sets it so (measured), and a
  // fresh shell's `cd -` stays where it is (bash ignores an inherited OLDPWD, zsh starts it at $PWD).
  // POSIXLY_CORRECT anywhere in the text (an env prefix, an export) or inherited from the guard's own environment
  const posix = !!base.posix || "POSIXLY_CORRECT" in process.env || /\bPOSIXLY_CORRECT\b/.test(text);
  const state = { dir, prev: dir, main: base.main, rules: base.rules, resolve: base.resolve, posix, explorer: !!base.explorer, namesCalibration: !!base.namesCalibration };
  const saved = [];
  const codes = []; // heredoc bodies fed to an interpreter (`python3 - <<EOF`)
  const { cmds, nested } = tokenize(stripHeredocs(text, codes));
  for (const { lang, code } of codes) {
    for (const cmd of codeCommands(code, lang)) {
      const reason = checkText(cmd, dir, { ...base, posix }, depth + 1);
      if (reason) return reason;
    }
  }
  let fromPr = false; // the previous command pipes a PR's diff into this one
  let fromNet = false; // the previous command pipes a download into this one
  let printed = null; // what the previous command, a literal echo or printf, pipes into this one
  const noPoll = base.rules && base.rules.worker !== false && !base.explorer;
  let loops = 0; // while/until/for/select loops open at this command
  for (const c of cmds) {
    if (noPoll) {
      const lead = c.toks.find((x) => !LOOP_LEAD.has(x.v));
      if (lead && LOOP_OPEN.has(lead.v)) loops++;
      const s = sleepSeconds(c.toks);
      if (s !== null && s >= (loops ? POLL_LOOP_SLEEP : POLL_SLEEP)) return BLOCK.poll;
      if (loops && c.toks[0] && c.toks[0].v === "done") loops--;
    }
    if (c.pre === "(") saved.push(state.dir);
    const before = state.dir;
    // Code a shell or an interpreter reads on stdin, written as a literal in this command line: a
    // herestring (`python3 <<< "…"`, `bash <<< '…'`) or what echo/printf pipe in (`echo '…' | bash`).
    const hs = c.toks.findIndex((x) => /^\d*<<<$/.test(x.v));
    const fed = [...(hs >= 0 && c.toks[hs + 1] && !c.toks[hs + 1].dyn ? [c.toks[hs + 1].v] : []), ...(c.pre === "|" && printed ? printed : [])];
    const lang = fed.length ? stdinLang(c.toks) : null;
    for (const text of lang ? fed : []) {
      for (const cmd of lang === "shell" ? [text] : codeCommands(text, lang)) {
        const reason = checkText(cmd, state.dir, { ...base, posix }, depth + 1);
        if (reason) return reason;
      }
    }
    printed = c.post === "|" ? echoed(c.toks) : null;
    if (fromPr && c.pre === "|") {
      // patch itself, through busybox/toybox, or inside a shell's -c text
      const a = c.toks.slice(programIndex(c.toks)).map((x) => x.v);
      const p = a.length ? bare(a[0]) : "";
      if (p === "patch" || ((p === "busybox" || p === "toybox") && bare(a[1] ?? "") === "patch")) return BLOCK.prCode;
      const ci = SHELLS.has(p) ? a.findIndex((v, i) => i > 0 && /^-[a-z]*c[a-z]*$/.test(v)) : -1;
      if (ci > 0 && /(^|[\s;&|(])(\S*\/)?(patch|busybox\s+patch|git\s+(apply|am))\b/.test(a[ci + 1] ?? "")) return BLOCK.prCode;
    }
    fromPr = c.post === "|" && (prSource(c.toks) || (fromPr && c.pre === "|"));
    if (fromNet && c.pre === "|") {
      // a download unpacked straight into the worktree (`curl … | tar x`), also through a decompressor
      const a = c.toks.slice(programIndex(c.toks)).map((x) => x.v);
      const p = a.length ? bare(a[0]) : "";
      if (UNPACKERS.has(p) || ((p === "busybox" || p === "toybox") && UNPACKERS.has(bare(a[1] ?? "")))) return BLOCK.foreignCode;
    }
    fromNet = c.post === "|" && (NET_FETCHERS.has(bare(c.toks.slice(programIndex(c.toks))[0]?.v ?? "")) || (fromNet && c.pre === "|"));
    const reason = checkCommand(c.toks, state, depth);
    if (reason) return reason;
    // A command an unquoted $( ) or backtick cuts (`gh issue edit 1 $(…) <label>`) goes on after the
    // substitution: it is judged once more whole, each substitution a word the shell builds, and one
    // glued to the words around it (`--x=$(…)`, `a/$(…)/b`) one word with them.
    if (c.post === "(") {
      const built = { v: "", dyn: true };
      const whole = c.gluedOpen ? [...c.toks] : [...c.toks, built];
      for (let k = cmds.indexOf(c) + 1; k < cmds.length && (cmds[k].pre === "(" || cmds[k].pre === ")"); k++) {
        if (cmds[k].pre !== ")") continue;
        let rest = cmds[k].toks;
        if (cmds[k].gluedFirst && whole.length) {
          whole.push({ v: whole.pop().v + rest[0].v, dyn: true });
          rest = rest.slice(1);
        }
        whole.push(...rest);
        if (cmds[k].post === "(" && !cmds[k].gluedOpen) whole.push(built);
      }
      const r = checkCommand(whole, { ...state }, depth);
      if (r) return r;
    }
    // A cd in a background job runs in a subshell: the parent does not move. In a pipeline it
    // depends on the shell (bash: every element is a subshell; zsh: the last runs in this shell),
    // so a cd there leaves the directory unknowable: what follows is judged fail-closed.
    if (c.pre === "|" || c.post === "|") state.dir = state.dir === before ? before : UNKNOWN;
    else if (c.post === "&") state.dir = before;
    if (c.post === ")" && saved.length) state.dir = saved.pop();
  }
  for (const n of nested) {
    const reason = checkText(n, dir, { ...base, posix }, depth + 1);
    if (reason) return reason;
  }
  return null;
}

/**
 * @param {{command: string, cwd: string, main?: string|null, rules?: ReturnType<typeof compileRules>, worker?: boolean, resolve?: Function, explorer?: boolean}} input
 * `resolve` (scopeResolver) makes each command judged by the repo it touches; without it, `main`/`rules` judge all.
 * `explorer`: the journey explorer, whose `pw` through the lane's script passes (checkExplorerBash judged its form).
 * @returns {string|null} the reason to block, or null to allow
 */
export function check({ command, cwd, main = null, rules = ENGINE_ONLY, worker = true, resolve = null, explorer = false }) {
  if (typeof command !== "string" || !command.trim()) return null;
  const namesCalibration = CALIBRATE_TEXT.test(command.replace(/['"\\]/g, ""));
  return checkText(command, cwd, { main, rules: worker ? rules : { ...rules, worker: false }, resolve, explorer, namesCalibration }, 0);
}

const FILE_TOOLS = new Set(["Read", "Write", "Edit", "MultiEdit", "NotebookEdit"]);
const WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);

/**
 * A file-tool call: no env file is read or written (by name, and by the real name behind a
 * symlink), and nothing is written into <MAIN> outside `<MAIN>/.claude/worktrees/` — judged on
 * the real path, so a worktree's symlink into <MAIN> (a linked node_modules) is <MAIN>.
 * @returns {string|null} the reason to block, or null to allow
 */
export function checkFile({ tool, filePath, cwd, main = null, rules = ENGINE_ONLY, worker = true, resolve = null }) {
  if (!FILE_TOOLS.has(tool) || typeof filePath !== "string" || !filePath) return null;
  const abs = path.resolve(cwd || process.cwd(), filePath.replace(/^~(?=\/|$)/, process.env.HOME || "~"));
  const real = realPathOf(abs);
  // The file's own repo and contract decide (TOUCHED REPO in decide()); `main` stays closed whatever it resolves to.
  const s = (resolve && resolve(real)) || { main, rules };
  if (s.error) return BLOCK.brokenContract(s.main, s.error);
  if ([abs, real].some((p) => s.rules.envFiles.has(path.basename(p).toLowerCase()))) return BLOCK.env;
  if (isTokenFile(abs) || isTokenFile(real)) return BLOCK.ghToken;
  if (WRITE_TOOLS.has(tool) && (isGitFile(abs) || isGitFile(real))) return BLOCK.gitFiles;
  if (WRITE_TOOLS.has(tool) && (isMachineConfigFile(abs) || isMachineConfigFile(real))) return BLOCK.machineConfig;
  if (WRITE_TOOLS.has(tool) && (isPluginFile(abs) || isPluginFile(real))) return BLOCK.pluginFiles;
  const into = WRITE_TOOLS.has(tool) && mainWrittenOf(real, [s.main, main], worker);
  return into ? BLOCK.mainWrite(into) : null;
}

const SEARCH_TOOLS = new Set(["Grep", "Glob"]);

/**
 * A Grep/Glob call: its `path` may not name an env file, and its path glob (Grep `glob`, Glob
 * `pattern`) may not be able to match one. Grep's glob is ripgrep's `-g`, which has no dotfile
 * rule and overrides ignore files, so a leading `*` counts as matching `.env`; Glob only lists
 * names and keeps the shell's rule. Grep's `pattern` is a content regex, not a path.
 * @returns {string|null} the reason to block, or null to allow
 */
export function checkSearch({ tool, input = {}, cwd, rules: given = ENGINE_ONLY, resolve = null }) {
  if (!SEARCH_TOOLS.has(tool)) return null;
  const p = input.path;
  const abs = typeof p === "string" && p ? path.resolve(cwd || process.cwd(), p.replace(/^~(?=\/|$)/, process.env.HOME || "~")) : null;
  // The searched place's repo decides: the path's, else the cwd's.
  const s = (resolve && resolve(abs ? realPathOf(abs) : cwd || process.cwd())) || { rules: given };
  if (s.error) return BLOCK.brokenContract(s.main, s.error);
  const rules = s.rules;
  if (abs && [abs, realPathOf(abs)].some((x) => isEnvFile(x, rules))) return BLOCK.env;
  // Grep reads what it searches; Glob only lists names, so listing gh's config dir passes.
  if (tool === "Grep" && abs && (isTokenFile(abs) || isTokenFile(realPathOf(abs)))) return BLOCK.ghToken;
  const g = tool === "Grep" ? input.glob : input.pattern;
  if (typeof g === "string" && g && isEnvFile(g, rules, { dotfiles: tool === "Grep", escapes: true })) return BLOCK.env;
  return null;
}

// The step budget of subagent-brief.md point 11, enforced here because prose was not obeyed: every
// step re-sends a worker's whole, growing context, so one 225-step agent costs far more than two
// fresh ones. At STEP_SOFT tool calls ONE call is refused as a reminder to hand off, again every
// STEP_EVERY calls, and every STEP_EVERY_LATE past STEP_HARD. Re-issuing the refused call passes, and
// no call is ever refused for good: a worker a few steps from done finishes, and its teardown, WIP
// commit and PR steps always run (a hard stop would leak test resources or lose unpushed work).
// A handoff command is never the call a reminder refuses. Counted per agent id in
// <MAIN>/.git/sapu-steps/ (one byte appended per call, so the file size is the count; parallel calls
// may shift a reminder by one, which is harmless); ladder workers only, and only calls the guard's
// own rules let through. ponytail: hooked tools only (Bash, Monitor, PowerShell, file, search and MCP tools), not WebFetch or
// Agent calls; an unwritable counter switches the budget off rather than block work.
// The defaults; a contract's `tuning.stepBudget` overrides each (resolveTuning, through compileRules).
export const STEP_SOFT = DEFAULT_TUNING.stepBudget.soft;
export const STEP_EVERY = DEFAULT_TUNING.stepBudget.every;
export const STEP_HARD = DEFAULT_TUNING.stepBudget.hard;
export const STEP_EVERY_LATE = DEFAULT_TUNING.stepBudget.everyLate;
const STEP_PRUNE_MS = 3 * 24 * 3600 * 1000;
// A handoff command (isHandoffCommand, in sapu-contract.mjs so /sapu:init's profile check reads the same test).
const isHandoff = isHandoffCommand;

/**
 * The step budget's verdict for one call of a ladder worker: the reminder to block it with, or null.
 * @param {{ main: string|null, agentId?: string, tool: string, command?: string }} i
 */
/** The counters' directory: sapu-steps/ in the repository's git directory (gitCommonDir), or null when there is none. */
const stepsDir = (main) => {
  const gd = gitCommonDir(main);
  return gd ? path.join(gd, "sapu-steps") : null;
};

/** Count one call of `agentId` in <MAIN>/.git/sapu-steps/ and return the count so far; throws when the counter cannot be written. */
function countStep(main, agentId) {
  const dir = stepsDir(main);
  if (!dir) throw Object.assign(new Error("no git directory"), { code: "ENOGITDIR" });
  const file = path.join(dir, agentId.replace(/[^\w.-]/g, "_"));
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(file, ".");
  const n = fs.statSync(file).size;
  if (n === 1) for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f);
    if (Date.now() - fs.statSync(p).mtimeMs > STEP_PRUNE_MS) fs.rmSync(p, { force: true });
  }
  return n;
}

/**
 * Whether the step budget counts this worker, as the worker canary reports it: "counting" (the canary
 * call is counted), or "off: <why>". The budget switches itself off silently (no agent_id in the hook
 * input, an unwritable counter), so the canary is what proves it on first use in a host.
 * @param {{ main: string|null, agentId?: string }} i
 */
export function stepProbe({ main, agentId }) {
  if (!main) return "off: no main checkout (this call is outside a repo), so there is nowhere to count";
  if (typeof agentId !== "string" || !agentId) return "off: this hook input carries no agent_id, so no call of this worker is counted";
  try {
    countStep(main, agentId);
    return "counting";
  } catch (e) {
    return `off: ${stepsDir(main) ?? `the git directory of ${main} (none found)`} cannot be written (${e && e.code ? e.code : "error"})`;
  }
}

export const CONTEXT_EVERY_CALLS = 5;

/**
 * A worker's own transcript: `agent_transcript_path` when the host gives it, else
 * <session>/subagents/agent-<agent_id>.jsonl beside the session's `transcript_path` (a subagent's hook
 * gets the main session's transcript there), or <session>/subagents/workflows/<run>/agent-<agent_id>.jsonl
 * for a Workflow's agents (sapu-wave's workers); both layouts were read on disk, not documented. Never
 * the main session's transcript itself: the orchestrator's context is not the worker's.
 */
export function workerTranscript(input) {
  if (typeof input.agent_transcript_path === "string" && input.agent_transcript_path) return input.agent_transcript_path;
  const t = input.transcript_path;
  const id = input.agent_id;
  if (typeof t !== "string" || !t || typeof id !== "string" || !id) return null;
  const name = `agent-${id}.jsonl`;
  if (path.basename(t) === name) return t;
  const sub = path.join(t.replace(/\.jsonl$/, ""), "subagents");
  const direct = path.join(sub, name);
  if (fs.existsSync(direct)) return direct;
  try {
    const wf = path.join(sub, "workflows");
    for (const run of fs.readdirSync(wf)) {
      const p = path.join(wf, run, name);
      if (fs.existsSync(p)) return p;
    }
  } catch { /* no Workflow runs in this session */ }
  return direct;
}


/**
 * ONE gate.fast PER LANE, ENFORCED. The brief said "once per agent" in prose and nothing held it: a lane runs a builder,
 * its slices and a fixer per review round, each running the repo's fast gate again (measured: 3-6 runs per PR, minutes each).
 * The first run in a worktree is let through and recorded in <MAIN>/.git/sapu-steps/; any later run of the same command in
 * that worktree, by any agent, is refused (the merge gate runs the repo's whole gate once, and a red there is fixed from its
 * own log). Only a command that IS the fast gate counts (redirections and `| tail` allowed): `npm test -- file` is a diff test.
 * Never throws: a failed check lets the call through.
 */
export function fastGateOnce({ main, cwd, command, fast }) {
  try {
    if (!main || typeof command !== "string" || typeof fast !== "string" || !fast.trim()) return null;
    const norm = (x) => x.trim().replace(/\s+/g, " ");
    const want = norm(fast);
    const tail = /^(?:\s*(?:2>&1|\|\s*tail(?:\s+-n?\s*\d+|\s+-\d+)?|>\s*\S+|&>\s*\S+))*\s*$/;
    const hit = command.split(/&&|;|\n/).some((seg) => { const c = norm(seg); return c.startsWith(want) && tail.test(c.slice(want.length)); });
    if (!hit) return null;
    const dir = stepsDir(main);
    if (!dir) return null;
    const top = execFileSync("git", ["-C", cwd || process.cwd(), "rev-parse", "--show-toplevel"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    const key = "fast-" + createHash("sha1").update(fs.realpathSync(top)).digest("hex").slice(0, 16);
    fs.mkdirSync(dir, { recursive: true });
    try {
      fs.writeFileSync(path.join(dir, key), new Date().toISOString(), { flag: "wx" });
      return null;
    } catch (e) {
      if (e.code !== "EEXIST") return null;
    }
    return `\`${fast}\` already ran in this lane's worktree: the fast gate runs once per lane, whoever runs it. Run only the tests that touch your diff, and, for a red step, only that step's own command. The repo's whole gate runs once, through sapu-merge.sh.`;
  } catch {
    return null;
  }
}

export function stepBudget({ main, agentId, tool, command, steps = DEFAULT_TUNING.stepBudget, context = DEFAULT_TUNING.contextBudget, transcript = null }) {
  if (!main || typeof agentId !== "string" || !agentId) return null;
  let n;
  try {
    n = countStep(main, agentId);
  } catch {
    return null;
  }
  const file = path.join(stepsDir(main), agentId.replace(/[^\w.-]/g, "_"));
  const num = (f) => {
    try {
      return fs.readFileSync(f, "utf8").split(" ").map((x) => Number(x) || 0);
    } catch {
      return [0, 0];
    }
  };
  // Reminders due so far; one that fell on a handoff command is postponed to the next other call,
  // never skipped. The last one given is kept in `<id>.r` (steps) and `<id>.cr` (context).
  const { soft: SOFT, every: EVERY, hard: HARD, everyLate: LATE } = steps;
  const soft = Math.floor((Math.min(n, HARD) - SOFT) / EVERY) + 1;
  const dueSlots = n < SOFT ? 0 : soft + (n > HARD ? Math.floor((n - HARD) / LATE) : 0);
  // The context budget, on the same path: the worker's context is measured on every
  // CONTEXT_EVERY_CALLS-th call; from the call that first sees `context.soft` tokens, a reminder every
  // `context.every` calls. `<id>.c` keeps that call's number and the last measure.
  let [from, tokens] = num(`${file}.c`);
  if (transcript && n % CONTEXT_EVERY_CALLS === 0) {
    const t = contextTokens(transcript);
    if (t !== null) {
      tokens = t;
      if (!from && t >= context.soft) from = n;
      try {
        fs.writeFileSync(`${file}.c`, `${from} ${tokens}`);
      } catch {}
    }
  }
  const ctxSlots = from ? Math.floor((n - from) / context.every) + 1 : 0;
  const stepDue = dueSlots > num(`${file}.r`)[0];
  const ctxDue = ctxSlots > num(`${file}.cr`)[0];
  if (!(stepDue || ctxDue) || ((tool === "Bash" || tool === "Monitor" || tool === "PowerShell") && isHandoff(command))) return null;
  try {
    // Both recorded: a step and a context reminder due on the same call refuse one call, not two.
    fs.writeFileSync(`${file}.r`, String(dueSlots));
    fs.writeFileSync(`${file}.cr`, String(ctxSlots));
  } catch {
    return null; // a reminder that cannot be recorded would repeat on every call: let it through
  }
  const handOff = `Unless your PR is a few steps from opened (fixer: pushed), hand off now (brief point 11): WIP commit from your worktree (git add -A && git commit -m 'wip: handoff', unpushed), teardown, return status "handoff" with branch, head_sha, a handoff_note and learned (the files you read and did not change, one \"path:lines — what matters\" each). A fresh worker of your tier continues on a clean context. A few steps from done? Re-issue this call; it passes.`;
  return stepDue
    ? `STEP BUDGET: ${n} tool calls. ${handOff} Reminders come every ${EVERY} calls, every ${LATE} past ${HARD}.`
    : `CONTEXT BUDGET (${Math.round(tokens / 1000)}k tokens): every turn re-sends your context. ${handOff} Reminders come every ${context.every} calls.`;
}

// ORCHESTRATOR CONTEXT, ENFORCED (F7). `tuning.contextLimits.session` was only ever compared by SKILL text
// against sapu-metrics; nothing measured the orchestrator. The main session's own tool calls are counted
// (one byte per call in <tmp>/sapu-session-<uid>/<session_id>: no git spawn on the 9 calls in 10 that only count),
// and on every SESSION_EVERY-th call the guard reads the main transcript's last-turn context the way the
// worker context budget does (contextTokens). At or above the contract's limit that one call is refused as a
// reminder to end the wave and hand over to a successor session; re-issuing it passes (the next call is never a multiple),
// and it repeats every SESSION_EVERY calls. Nothing is refused for good. Off without a session id, a
// transcript path, a readable contract or a readable transcript.
// Per user: the shared temp dir may hold another user's directory of that name (not writable, or prunable by us).
export const SESSION_DIR = path.join(os.tmpdir(), `sapu-session-${process.getuid?.() ?? "u"}`);
export const SESSION_EVERY = 10;

/**
 * The reminder to refuse one orchestrator call with, or null. Never throws: a failed check lets the call through.
 * @param {{ session_id?: string, transcript_path?: string, cwd?: string, agent_id?: string }} input
 */
/** Whether `transcript` is the session holding checkout `main`'s sweep marker (its run marker appears in it). */
function holdsSweep(main, transcript) {
  const s = sweepStatus(main);
  return !!(s.held && s.owner && fs.readFileSync(transcript, "utf8").includes(s.owner));
}

export function sessionContext(input, dir = SESSION_DIR) {
  try {
    const id = input.session_id;
    const transcript = input.transcript_path;
    if (typeof id !== "string" || !id || typeof transcript !== "string" || !transcript) return null;
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, id.replace(/[^\w.-]/g, "_"));
    fs.appendFileSync(file, ".");
    const n = fs.statSync(file).size;
    if (n === 1) for (const f of fs.readdirSync(dir)) {
      const p = path.join(dir, f);
      if (Date.now() - fs.statSync(p).mtimeMs > STEP_PRUNE_MS) fs.rmSync(p, { force: true });
    }
    if (n % SESSION_EVERY) return null;
    const main = findMain(input.cwd || process.cwd());
    const { contract, missing, error } = loadContract(main);
    if (!contract || missing || error) return null;
    const limit = resolveTuning(contract).contextLimits.session;
    const tokens = contextTokens(transcript);
    if (tokens === null || tokens < limit) return null;
    // tuning.contextCap is a sweep's cost lever: a session that does not hold this repo's sweep marker keeps the window's own limit.
    const uncapped = resolveTuning({ ...contract, tuning: { ...(contract.tuning || {}), contextCap: null } }).contextLimits.session;
    if (tokens < uncapped && !holdsSweep(main, transcript)) return null;
    return `orchestrator context ${Math.round(tokens / 1000)}k ≥ contextLimits.session ${Math.round(limit / 1000)}k: in a sapu sweep finish the current wave, check sapu-contract.mjs session-status, rewrite sapu-sweep-state, sweep release and start the successor /sapu:sapu session yourself; otherwise start a fresh session (SKILL §Sessions and waves)`;
  } catch {
    return null;
  }
}

// EXPLORATION, ENFORCED. Measured on ladder-worker transcripts: the brief's "explore in one call, run
// §Code search first" was ignored (about 190 one-per-turn grep/sed/cat calls, two code-search calls),
// and whole-file Reads of large files (a 42 KB source, a 1 MB PDF) rode along on every later turn.
// So the hook carries the rule: a short note (additionalContext, never a refusal) on single lookups,
// and a refusal for a big whole-file Read (checkBigRead, in decide()).

/** The command profile `worker.md` §Code search names (its first code span or fenced line), or null when the section is missing or `none`. */
export function codeSearchCommand(main) {
  const dir = main && contractHome(main).dir;
  if (!dir) return null;
  let text = "";
  try {
    for (const f of fs.readdirSync(dir).sort()) if (f === "worker.md" || (f.startsWith("worker-") && f.endsWith(".md"))) text += fs.readFileSync(path.join(dir, f), "utf8") + "\n";
  } catch {
    return null;
  }
  const m = /^## Code search[ \t]*$([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(text);
  if (!m || /^\s*none\b/i.test(m[1])) return null;
  // The command: a fenced block's first line, else a list item's leading code span, else the first code
  // span with arguments, else any code span. Prose before the list may name other things in backticks.
  const s = m[1];
  const spans = [...s.matchAll(/`([^`\n]+)`/g)].map((x) => x[1]);
  const c = /^```[^\n]*\n[ \t]*([^\n]+)/m.exec(s)?.[1] || /^[ \t]*[-*+][ \t]+`([^`\n]+)`/m.exec(s)?.[1] || spans.find((x) => /\s/.test(x.trim())) || spans[0];
  const cmd = c && c.trim();
  return cmd ? cmd.slice(0, 200) : null;
}

/** The literal head of a code-search command (its words before the first placeholder), which marks a call as that command. */
const searchHead = (cmd) => {
  const w = [];
  for (const x of cmd.split(/\s+/)) {
    if (/[<{$"'[]/.test(x)) break;
    w.push(x);
  }
  return w.join(" ") || cmd.split(/\s+/)[0];
};

const SEARCHERS = new Set(["grep", "egrep", "fgrep", "rg", "ag", "ack"]);
const LOOKERS = new Set([...SEARCHERS, "sed", "cat", "head", "tail", "ls", "find"]);

/**
 * What one call is to the nudges: "search" (one grep-like lookup), "look" (one other lookup: sed,
 * cat, head, tail, ls, find, Glob), "self" (the repo's code search, by its literal head `head`), or
 * null (anything else, a batched call included). A leading `cd X &&` and a pipe after it are fine.
 */
export function lookupKind(tool, ti = {}, head = null) {
  if (tool === "Grep") return "search";
  if (tool === "Glob") return "look";
  if (tool !== "Bash" || typeof ti.command !== "string") return null;
  if (head && ti.command.includes(head)) return "self";
  const segs = ti.command.replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, "''").split(/&&|\|\||;|\n/).map((s) => s.trim()).filter(Boolean);
  while (segs.length > 1 && /^cd\s+\S+$/.test(segs[0])) segs.shift();
  if (segs.length !== 1) return null;
  const words = segs[0].split("|")[0].trim().split(/\s+/).filter((w) => !/^[A-Za-z_]\w*=/.test(w));
  const prog = path.basename(words[0] || "");
  if (SEARCHERS.has(prog)) return "search";
  if (prog === "sed" && words.some((w) => /^-[a-zA-Z]*i|^--in-place/.test(w))) return null;
  return LOOKERS.has(prog) ? "look" : null;
}

// ponytail: one small JSON per worker (session_id + agent_id) in the OS temp dir, holding the run count
// and the §Code search command parsed once; read on every worker call, written only when it changes.
export const NUDGE_DIR = path.join(os.tmpdir(), "sapu-nudge");
export const NUDGE_FIRST = 3; // single lookups in a row before the batching note (no §Code search)
export const NUDGE_EVERY = 5; // single lookups between two notes

/**
 * The note for one call of a ladder worker (its hook's additionalContext), or null. With §Code search:
 * on the first single search, then on a search once 5 single lookups have passed since the last note.
 * Without: after 3 single lookups in a row, then every 5 more; a batched call or other work ends the run.
 * Read is neither a lookup nor a break. Never on the code-search call itself.
 */
export function nudge(input, dir = NUDGE_DIR) {
  if (!input || !SAPU_AGENT.test(input.agent_type || "") || typeof input.session_id !== "string" || !input.session_id) return null;
  const tool = input.tool_name;
  if (tool === "Read") return null;
  const file = path.join(dir, `${input.session_id}-${input.agent_id || ""}`.replace(/[^\w.-]/g, "_") + ".json");
  let s = null;
  try {
    s = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {}
  const fresh = !s || typeof s.n !== "number";
  if (fresh) s = { search: codeSearchCommand(findMain(input.cwd || process.cwd())), n: 0, fired: false };
  const before = JSON.stringify(s);
  const kind = lookupKind(tool, input.tool_input || {}, s.search && searchHead(s.search));
  let say = null;
  if (kind === "search" || kind === "look") {
    s.n++;
    if (s.search) {
      if (kind === "search" && (!s.fired || s.n >= NUDGE_EVERY)) {
        say = `This repo's code search: \`${s.search}\`. It answers where/who-calls in one call. Batch what's left into one call, or send independent Reads/Edits/searches as parallel calls in one message.`;
        s.fired = true;
        s.n = 0;
      }
    } else if (s.n >= NUDGE_FIRST && (s.n - NUDGE_FIRST) % NUDGE_EVERY === 0) {
      say = `${s.n} single lookups in a row: batch the remaining lookups into one ctx_batch_execute or one Bash, or send independent Reads/Edits/searches as parallel calls in one message.`;
    }
  } else if (!s.search && kind !== "self") s.n = 0;
  if (fresh || JSON.stringify(s) !== before) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      if (fresh) for (const f of fs.readdirSync(dir)) {
        const p = path.join(dir, f);
        if (Date.now() - fs.statSync(p).mtimeMs > STEP_PRUNE_MS) fs.rmSync(p, { force: true });
      }
      fs.writeFileSync(file, JSON.stringify(s));
    } catch {
      return null; // a note that cannot be counted would repeat on every call
    }
  }
  return say;
}

// CODE SEARCH FIRST, enforced (opt-in: tuning.codeSearchFirst.refusals). Measured over a long sweep: the profile and
// the brief both said "run the repo's code search first" and 11 of 4,183 worker calls did; a reminder changed nothing
// (17 of 18 ignored). So the hook refuses: a worker's first search, until it has run the command `worker.md`
// §Code search names; afterwards a search that sweeps a whole tree (grep -r, rg, find, Glob). A single-file grep stays.
// Generic: it applies only where the profile names a command and that command's program is on PATH.
const GATE_SEARCHERS = new Set([...SEARCHERS, "find"]);

const onPath = (prog) =>
  (process.env.PATH || "").split(path.delimiter).some((d) => {
    try {
      fs.accessSync(path.join(d, prog), fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });

/** What a shell command's searches are: `search` (any grep-like or find at the head of a segment) and `wide` (one that sweeps a tree). */
export function searchShape(command) {
  let search = false;
  let wide = false;
  const segs = String(command).replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, "''").split(/&&|\|\||;|\n/).map((s) => s.trim()).filter(Boolean);
  for (const seg of segs) {
    const words = seg.split("|")[0].trim().split(/\s+/).filter((w) => !/^[A-Za-z_]\w*=/.test(w));
    const prog = path.basename(words[0] || "");
    if (!GATE_SEARCHERS.has(prog)) continue;
    search = true;
    const args = words.slice(1);
    const operands = args.filter((a) => !/^-/.test(a) && a !== "''");
    if (prog === "find") wide = true;
    else if (prog === "rg" || prog === "ag" || prog === "ack") wide ||= !operands.some((a) => /\.[A-Za-z0-9]+$/.test(a));
    else wide ||= args.some((a) => /^-[A-Za-z]*[rR]|^--recursive$/.test(a));
  }
  return { search, wide };
}

export const GATE_DEFAULT_REFUSALS = 3;

/**
 * Why a ladder worker's search is refused until it has used the repo's code search, or null. `refusals` is the
 * cap per worker (0 = off): past it the call goes through, so the rule can never lock a worker out.
 */
export function checkCodeSearchFirst({ input, ti = {}, ctx = null, main, refusals, dir = NUDGE_DIR }) {
  const tool = input.tool_name;
  if (!refusals || !main || typeof input.session_id !== "string" || !input.session_id) return null;
  const cmd = codeSearchCommand(main);
  if (!cmd) return null;
  const head = searchHead(cmd);
  if (!onPath(head.split(/\s+/)[0])) return null;
  const commands = ctx ? ctx.map((c) => c.command).filter((c) => typeof c === "string") : tool === "Bash" && typeof ti.command === "string" ? [ti.command] : [];
  let search = false;
  let wide = false;
  if (tool === "Grep") {
    search = true;
    wide = !(typeof ti.path === "string" && /\.[A-Za-z0-9]+$/.test(ti.path));
  } else if (tool === "Glob") search = wide = true;
  else for (const c of commands) {
    const sh = searchShape(c);
    search ||= sh.search;
    wide ||= sh.wide;
  }
  const file = path.join(dir, "gate-" + `${input.session_id}-${input.agent_id || ""}`.replace(/[^\w.-]/g, "_") + ".json");
  let s = { used: false, refused: 0 };
  try {
    s = { ...s, ...JSON.parse(fs.readFileSync(file, "utf8")) };
  } catch {}
  const save = () => {
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, JSON.stringify(s));
    } catch {}
  };
  if (commands.some((c) => c.includes(head))) {
    if (!s.used) {
      s.used = true;
      save();
    }
    return null;
  }
  if (!(s.used ? wide : search) || s.refused >= refusals) return null;
  // After the code search ran, a whole-tree search sent again unchanged is the worker's word that the code search
  // missed it (a literal it does not index): it goes through. Measured: a counter alone taught a scout to resend the
  // same command until the cap, two wasted steps on an 80k context.
  const sig = commands.join("\n") || `${tool} ${JSON.stringify(ti)}`;
  if (s.used && s.last === sig) return null;
  s.refused++;
  s.last = s.used ? sig : undefined; // only a refusal after the code search ran may be insisted on
  save();
  const left = `(${s.refused} of ${refusals})`;
  return s.used
    ? `a search over a whole tree is what the repo's code search does in one call: \`${cmd}\`. Grep a file it names instead; if the code search already missed what you need, send this same call again unchanged and it runs. ${left}`
    : `before searching, run the repo's code search once: \`${cmd}\`. It answers where/who-calls in one call; then grep or read the files it names. ${left}`;
}

// ponytail: 24 KB is about 6k tokens, which every later turn re-sends; past it a ranged read is the
// cheaper call. Images (an issue's screenshots, read whole by design) are exempt, so are the plugin's
// own files and the repo's sapu contract and profiles, which a worker reads whole on purpose.
export const BIG_READ_BYTES = 24 * 1024;
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|ico|tiff?|heic|avif)$/i;

/** Why a ladder worker's Read of a whole file over BIG_READ_BYTES is refused, or null (a range given, an image, an exempt or small file). */
export function checkBigRead({ ti = {}, cwd, main = null }) {
  const p = ti.file_path;
  if (typeof p !== "string" || !p || ti.limit != null || ti.pages != null || IMAGE_EXT.test(p)) return null;
  const abs = path.resolve(cwd || process.cwd(), p);
  let st;
  try {
    st = fs.statSync(abs);
  } catch {
    return null;
  }
  if (!st.isFile() || st.size <= BIG_READ_BYTES) return null;
  // The scout's plan (sapu-wave.js PLAN_CAP, 48 KB) is written for the builder to read whole, once: the
  // cap, not this limit, bounds it. Without this the builder's first Read of its own plan was refused.
  if (/^sapu-plan-[A-Za-z0-9_-]+\.md$/.test(path.basename(abs)) && st.size <= 64 * 1024) return null;
  const home = main ? contractHome(main).dir : null;
  const exempt = [OWN_PLUGIN_ROOT, process.env.CLAUDE_PLUGIN_ROOT, home, main && path.join(main, ".claude", "sapu.json")].filter(Boolean).map(realLoose);
  const r = realLoose(abs);
  if (exempt.some((d) => under(r, d))) return null;
  const search = main ? codeSearchCommand(main) : null;
  const how = /\.pdf$/i.test(p) ? "with pages (a PDF: a few at a time)" : "with offset/limit around the lines you need (find them first with grep -n)";
  return `this Read takes all of ${path.basename(p)} (${Math.round(st.size / 1024)} KB) into your context, and every later turn re-sends it. Read only the part you need, ${how}${search ? `, or get its outline from this repo's code search: \`${search}\`` : ""}.`;
}

// context-mode's MCP tools run shell commands and read files like Bash and Read do, and its own hook
// tells subagents to prefer them, so an honest worker would bypass every rule above. Each call is
// checked as the Bash/Read calls it amounts to: batch commands (in every shape context-mode coerces),
// shell code, paths, and in other languages the command a spawn call runs (codeCommands, also what an
// interpreter's inline code runs: `python -c`, `node -e`, `perl -e`, …). They are judged where they run
// (see decide()). ponytail: an interpreter's own code beyond that (built strings, other process APIs)
// is the LIMITS case above.
const CTX_TOOL = /__ctx_(execute|execute_file|batch_execute|index)$/;
const LIT = String.raw`[fr]?(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\`(?:\\.|[^\`\\])*\`)`;
// Unambiguous process APIs anywhere; generic names (exec, run, call, system, popen) on a process module
// or `require("child_process")`, or bare when the code imports child_process/subprocess/os or the
// language has them as builtins (perl, ruby, php) — so `db.exec("… > 2")`, a regex `.exec`,
// `suite.run(` or python's builtin `exec("…")` are not commands.
const SPAWN_ANY = String.raw`\b(?:execSync|execFileSync|execFile|spawnSync|spawn|check_output|check_call|Popen|shell_exec|passthru|proc_open|capture2e?|capture3|popen[23]e?)`;
const SPAWN_GENERIC = String.raw`(?:exec|run|call|system|popen)`;
const SPAWN_MODULE = String.raw`(?:\b(?:subprocess|os|child_process|childProcess|child_proc|cp|sp|IO|Kernel|Open3)\s*\.\s*|require\(\s*["'\`](?:node:)?child_process["'\`]\s*\)\s*\.\s*|\b__import__\(\s*["'](?:os|subprocess)["']\s*\)\s*\.\s*)`;
const IMPORTS_PROCESS = /child_process|\bsubprocess\b|\bimport\s+os\b|\bfrom\s+os\s+import\b/;
/**
 * A process call's arguments: a list, or literals and lists after one another (`system("git", "push")`), the
 * first maybe a keyword argument (`run(args="…")`); perl and ruby also without parentheses. `aliases`: python's
 * names for a process module (`import subprocess as s`) or one of its calls (`from os import system as sh`).
 */
const spawnCall = (bare, noParen, { modules = [], calls = [] } = {}) =>
  new RegExp(
    String.raw`(?:${SPAWN_ANY}|${SPAWN_MODULE}${SPAWN_GENERIC}${modules.length ? String.raw`|(?<![\w.$])(?:${modules.join("|")})\s*\.\s*${SPAWN_GENERIC}` : ""}${bare ? String.raw`|(?<![\w.$])${SPAWN_GENERIC}` : ""}${calls.length ? String.raw`|(?<![\w.$])(?:${calls.join("|")})` : ""})${noParen ? String.raw`(?:\s*\(\s*|\s+)` : String.raw`\s*\(\s*`}(?:(?:args|cmd|command)\s*=\s*)?(\[[^\]]*\]|${LIT}(?:\s*,\s*(?:\[[^\]]*\]|${LIT}))*)`,
    "g",
  );
/** Python's aliases of a process module or call: `import subprocess as s`, `from os import system as sh`. */
function processAliases(code) {
  const modules = [...code.matchAll(/\bimport\s+(?:os|subprocess)\s+as\s+([A-Za-z_]\w*)/g)].map((m) => m[1]);
  const calls = [...code.matchAll(/\bfrom\s+(?:os|subprocess)\s+import\s+[\w\s,()]*?\b\w+\s+as\s+([A-Za-z_]\w*)/g)].map((m) => m[1]);
  return { modules, calls };
}
/** The pairs perl's quote-like operators may use as delimiters, besides one character repeated. */
const PERL_PAIRS = [["{", "}"], ["(", ")"], ["[", "]"], ["<", ">"]];
const reEsc = (c) => c.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&");
/** One delimited part of a perl quote-like (`{…}`, `(…)`, `/…/`, `#…#`): a source for each delimiter form, capturing the text. */
const perlPart = (open, close) => String.raw`${reEsc(open)}((?:\\.|[^\\${reEsc(close)}])*)${reEsc(close)}`;
const PERL_FORMS = [...PERL_PAIRS, ...["/", "|", "!", "#", ",", "~", "%", ":", "@", "'", '"']].map((p) => (Array.isArray(p) ? p : [p, p]));
/**
 * Perl code made plain for the process-call scan: `q(…)`, `qq{…}` as string literals and `qw(…)` as a list of
 * them; regexes (`s///`, `tr///`, `y///`, `m//`, `qr//`, a `/…/` match after `=~`, `if`, `(` and the like)
 * blanked, since a backtick inside one is a character, not a command — but `s///e` keeps its replacement,
 * which is code.
 */
function perlPlain(code) {
  let c = code;
  const lead = String.raw`(?<![\w$@%&>-])`;
  for (const [o, e] of PERL_FORMS) {
    const one = perlPart(o, e);
    const two = o === e ? String.raw`${reEsc(o)}((?:\\.|[^\\${reEsc(e)}])*)${reEsc(e)}((?:\\.|[^\\${reEsc(e)}])*)${reEsc(e)}` : String.raw`${one}\s*(?:${PERL_PAIRS.map(([a, b]) => perlPart(a, b)).join("|")}|${reEsc(o)}((?:\\.|[^\\${reEsc(e)}])*)${reEsc(e)})`;
    c = c.replace(new RegExp(String.raw`${lead}(s|tr|y)\s*${two}([a-zA-Z]*)`, "g"), (...m) => {
      const flags = m[m.length - 3];
      const repl = m.slice(3, m.length - 3).find((x) => x !== undefined) ?? "";
      return m[1] === "s" && flags.includes("e") ? ` ${repl} ` : " ";
    });
    c = c.replace(new RegExp(String.raw`${lead}(?:m|qr)\s*${one}[a-zA-Z]*`, "g"), " ");
    c = c.replace(new RegExp(String.raw`${lead}qw\s*${one}`, "g"), (_, w) => `[${w.trim().split(/\s+/).filter(Boolean).map((x) => JSON.stringify(x)).join(", ")}]`);
    c = c.replace(new RegExp(String.raw`${lead}qq?\s*${one}`, "g"), (_, w) => JSON.stringify(w));
  }
  return c.replace(/(^|=~|!~|[(,;!{]|\b(?:if|unless|and|or|not|split|grep|return|when))(\s*)\/(?:\\.|[^/\\\n])*\/[a-zA-Z]*/g, "$1$2 ");
}
const unquote = (l) => l.replace(/^[fr]?(["'`])([\s\S]*)\1$/, "$2");
const literals = (t) => (t.match(new RegExp(LIT, "g")) || []).map(unquote);
const shellQuote = (s) => `'${s.replace(/'/g, "'\\''")}'`;
/** Languages whose process calls are builtins (`system`, `exec`), and whose backticks and `qx`/`%x` run a shell command. */
const PROCESS_BUILTINS = /^(perl|ruby|php)$/i;

/**
 * The shell commands code in another language runs through its process calls: a call's string (shell
 * text), and a list of literals also as the argv it is (`["sh", "-c", "…"]`); literals joined by `+`
 * (perl and php: `.`) first folded into one. In perl, ruby and php also backticks, `qx(…)` and `%x(…)`.
 */
function codeCommands(code, lang = "") {
  const proc = PROCESS_BUILTINS.test(lang);
  const concat = new RegExp(String.raw`(${LIT})\s*${proc ? "[+.]" : "\\+"}\s*(${LIT})`); // "git push " + 'origin main'
  let c = /^perl$/i.test(lang) ? perlPlain(code) : code;
  for (let i = 0; i < 50 && concat.test(c); i++) c = c.replace(concat, (_, a, b) => JSON.stringify(unquote(a) + unquote(b)));
  const out = [];
  for (const s of c.matchAll(spawnCall(proc || IMPORTS_PROCESS.test(c), proc, processAliases(c)))) {
    const lits = literals(s[1]);
    out.push(lits.join(" "));
    if (lits.length > 1 || s[1].startsWith("[")) out.push(lits.map(shellQuote).join(" "));
  }
  if (proc) {
    for (const m of c.matchAll(/`((?:\\.|[^`\\])*)`/g)) out.push(m[1]);
    for (const m of c.matchAll(/(?:\bqx|%x)\s*(?:\(([^)]*)\)|\{([^}]*)\}|\[([^\]]*)\]|<([^>]*)>|([^\w\s])([\s\S]*?)\5)/g)) out.push(m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[6]);
  }
  return out.filter((x) => x.trim());
}

/** The language of an interpreter that takes inline code, or null. */
function codeLang(prog) {
  if (/^(python|pypy)(\d+(\.\d+)*)?$/.test(prog)) return "python";
  if (prog === "perl" || prog === "ruby" || prog === "php") return prog;
  return ["node", "bun", "tsx", "ts-node", "deno"].includes(prog) ? "javascript" : null;
}
/** Per language: the short options whose value is inline code, and those whose value is anything else (they end a bundle like `-Ic`). */
const CODE_OPTS = { python: ["c", "WXm"], perl: ["eE", "IMmxdDCVi"], ruby: ["e", "ICEFKTWrx0"], php: ["r", "cdzDf"] };

/**
 * The inline code an interpreter runs (`python -c`, `-Ic<code>`; `perl -e|-E`, `-le`; `ruby -e`; `php -r`;
 * node, bun, tsx and ts-node `-e|-p|-pe|--eval|--print`; `deno eval`) with its language, or null. Every
 * word is read so: a word after the script read as an option only adds a check.
 */
function inlineCode(a, prog) {
  const lang = codeLang(prog);
  if (!lang) return null;
  const codes = [];
  if (prog === "deno") {
    const k = a[1] === "eval" ? a.findIndex((v, i) => i > 1 && !v.startsWith("-")) : -1;
    return { lang, codes: k > 0 ? [a[k]] : [] };
  }
  for (let i = 1; i < a.length; i++) {
    const v = a[i];
    if (lang === "javascript") {
      const long = /^--(eval|print)(?:=([\s\S]*))?$/.exec(v);
      const c = long ? (long[2] ?? a[i + 1]) : /^-(e|p|pe|ep)$/.test(v) ? a[i + 1] : undefined;
      if (c !== undefined) codes.push(c);
      continue;
    }
    if (!/^-[A-Za-z]/.test(v)) continue;
    const [code, valued] = CODE_OPTS[lang];
    for (let k = 1; k < v.length; k++) {
      if (code.includes(v[k])) {
        const c = k + 1 < v.length ? v.slice(k + 1) : a[i + 1];
        if (c !== undefined) codes.push(c);
        break;
      }
      if (valued.includes(v[k])) break;
    }
  }
  return { lang, codes };
}

/**
 * What a shell or an interpreter makes of its stdin, by its words (redirections dropped): "shell" for a shell
 * with no `-c` text and no script operand (or with `-s`), a code language for an interpreter with no inline
 * code, no module (`python -m`) and no script operand but `-`; else null: stdin is a script's data.
 */
function stdinLang(t) {
  const argv = withoutRedirects(t.slice(programIndex(t)));
  const a = argv.map((x) => x.v);
  if (!a.length) return null;
  const prog = wrapperName(bare(a[0]));
  if (SHELLS.has(prog)) {
    if (a.some((v, i) => i > 0 && /^-[a-z]*c[a-z]*$/.test(v))) return null;
    if (a.some((v, i) => i > 0 && /^-[a-z]*s[a-z]*$/.test(v))) return "shell";
    return a.some((v, i) => i > 0 && !v.startsWith("-") && !/^[-+]o$/.test(a[i - 1])) ? null : "shell";
  }
  const lang = codeLang(prog);
  if (!lang || inlineCode(a, prog).codes.length || (lang === "python" && a.some((v) => /^-[A-Za-z]*m/.test(v)))) return null;
  const { op } = interpArgv(argv, prog);
  return op < 0 || a[op] === "-" ? lang : null;
}

/** The text a literal `echo` or `printf` writes (its candidates: printf's format and its arguments), or null. */
function echoed(t) {
  const argv = withoutRedirects(t.slice(programIndex(t)));
  if (!argv.length || argv.some((x) => x.dyn)) return null;
  const prog = bare(argv[0].v);
  let w = argv.slice(1).map((x) => x.v);
  if (prog === "echo") {
    while (w.length && /^-[neE]+$/.test(w[0])) w = w.slice(1);
    return [w.join(" ")];
  }
  if (prog !== "printf") return null;
  if (w[0] === "--") w = w.slice(1);
  if (!w.length) return null;
  const nl = (x) => x.replace(/\\n/g, "\n");
  return [nl(w[0]), w.slice(1).join(" "), w.slice(1).join("")].filter((x) => x.trim());
}

/** context-mode's `commands`, as its coerceCommandsArray reads them: a JSON string, a bare string, strings or {command}. */
function ctxCommands(v) {
  if (typeof v === "string") {
    try {
      const j = JSON.parse(v);
      v = Array.isArray(j) ? j : [v];
    } catch {
      v = [v];
    }
  }
  return Array.isArray(v) ? v.map((c) => (typeof c === "string" ? c : c && c.command)) : [];
}

/** The Bash/Read calls a context-mode MCP call amounts to, or null for any other tool. */
export function ctxCalls(tool, ti) {
  const m = CTX_TOOL.exec(tool || "");
  if (!m) return null;
  const out = [];
  if (m[1] === "batch_execute") for (const c of ctxCommands(ti.commands)) out.push({ command: c });
  if (typeof ti.path === "string" && ti.path) out.push({ filePath: ti.path });
  if (typeof ti.code === "string") {
    if (/^(shell|bash|sh|zsh)$/i.test(ti.language || "")) out.push({ command: ti.code });
    else for (const command of codeCommands(ti.code, ti.language || "")) out.push({ command });
  }
  return out;
}

// Every other MCP server (terminal, filesystem, git, GitHub, …) and the Monitor/PowerShell tools can
// do what Bash and the file tools do, and agents without a `tools:` allowlist (general-purpose, a
// repo's specialists, agents a worker spawns) inherit them all. They are judged generically, by the
// tool's verbs (the words of its name after the server) and its fields: a merge verb, a write naming
// the base branch or the acceptance label, a command field (as Bash, where the server runs it: a
// cwd-like field, else the session's root = the main checkout) and local paths (absolute, or relative
// for a filesystem/shell-like server) as reads or writes. ponytail: field names are heuristics; an
// effect hidden in a server's own config (its DB connection, a browser click) is a LIMIT.
const READ_VERB = /^(get|list|search|read|view|fetch|find|query|describe|show|status|check|checks|diff|log|count|stat|head|info|inspect)$/;
const WRITE_VERB = /^(write|edit|create|update|put|push|commit|move|rename|delete|remove|rm|mkdir|patch|save|copy|append|set|add|apply|replace|upload|insert|close|reopen|label|labels|enable|run|exec|execute|checkout|reset|stash|rebase|send|interact|type)$/;
const CMD_FIELD = /^(command|cmd|script|shell|shell_command|args|argv)$/i;
// typed into a terminal or process (desktop-commander input, tmux keys, iTerm text): only on a shell-like server
const TYPED_FIELD = /^(input|keys|text|chars)$/i;
const CWD_FIELD = /^(cwd|workdir|working_?dir(ectory)?|dir|directory|repo_?path)$/i;
const PATH_FIELD = /^(path|paths|file_?path|filename|file|source|destination|dest|from|to|target|old_?path|new_?path|relative_?path|path_?in_?project)$/i;
const BRANCH_FIELD = /^(branch|base|target_?branch|branch_?name)$/i; // not `ref`/`head`: often the source
const REMOTE_FIELD = /^(owner|repo|repository|url|uri|bucket|page_?id|database_?id|project_?id)$/i;
const LOCAL_SERVER = /filesystem|\bfs\b|shell|terminal|desktop|commander|local|files|tmux|iterm|serena|jetbrains/i;
const GIT_SERVER = /(^|[^a-z])git([^a-z]|$)/i; // a local git server (mcp-server-git), not github/gitlab
const GQL_MERGE = /\b(mergePullRequest|enablePullRequestAutoMerge)\b/;
const GQL_LABEL = /\b(addLabelsToLabelable|removeLabelsFromLabelable|clearLabelsFromLabelable|createLabel|updateLabel|deleteLabel)\b/;

/** The string fields of a tool input, deep: [key, value]; a command field given as a list is one command. */
function fieldsOf(v, key = "", out = []) {
  if (typeof v === "string") out.push([key, v]);
  else if (Array.isArray(v)) {
    if (CMD_FIELD.test(key) && v.every((x) => typeof x === "string")) out.push([key, v.join(" ")]);
    else for (const x of v) fieldsOf(x, key, out);
  } else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) fieldsOf(x, k, out);
  return out;
}

/** The reason to refuse an MCP (non-context-mode), Monitor or PowerShell call, or null. */
export function checkOther({ tool, ti, here, main, rules = ENGINE_ONLY, worker = true, resolve = null }) {
  if (tool === "Monitor" || tool === "PowerShell") return typeof ti.command === "string" && ti.command.trim() ? check({ command: ti.command, cwd: here, main, rules, worker, resolve }) : null;
  const server = tool.slice(5, Math.max(5, tool.lastIndexOf("__")));
  const words = tool.slice(tool.lastIndexOf("__") + 2).replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().split(/[_\-.]+/).filter(Boolean);
  const writes = words.some((w) => WRITE_VERB.test(w)); // a write verb wins over a read verb (get_or_create, search_and_replace)
  const f = fieldsOf(ti);
  // merges: merge_pull_request, accept_merge_request, set_auto_merge; not update/approve/list_merge_request(s)
  if ((words[0] === "merge" || (words.includes("merge") && words.some((w) => /^(accept|auto)$/.test(w))) || words.includes("automerge")) && !words.some((w) => /^(get|list|status|check)$/.test(w))) return BLOCK.merge;
  // GraphQL mutations only in a graphql tool's query, or in a field holding a mutation document:
  // a search or a file's prose may name them
  const gqlTool = words.some((w) => /^(graphql|gql)$/.test(w));
  const q = f.filter(([k, x]) => (gqlTool && /^(query|mutation|body|document)$/i.test(k)) || /^\s*mutation\b/.test(x)).map(([, x]) => x);
  if (q.some((x) => GQL_MERGE.test(x))) return BLOCK.merge;
  if (q.some((x) => GQL_LABEL.test(x))) return BLOCK.acceptLabel;
  // any field naming closeIssue makes every field GraphQL: NOT_PLANNED inline, or a value exactly NOT_PLANNED
  if (f.some(([, x]) => /\bcloseIssue\b/.test(x)) && f.some(([, x]) => GQL_NOT_PLANNED.test(x) || x.trim() === "NOT_PLANNED")) return BLOCK.ownerRuling;
  // a reason field, at any depth and whatever the verb, unless the tool only reads (a list filter)
  const reads = !writes && (words.some((w) => /^(get|list|search|read|find|fetch|view|show)$/.test(w)) || f.some(([k, x]) => /^method$/i.test(k) && /^get$/i.test(x.trim())));
  if (!reads && f.some(([k, x]) => /reason/i.test(k) && notPlanned(x))) return BLOCK.ownerRuling;
  if (writes) {
    const bases = new Set([rules.base, "main", "master"].filter(Boolean));
    // a pull/merge request names the base it targets without moving it
    const targetsBase = words.some((w) => /^(pull|pr|request)$/.test(w));
    if (!targetsBase && f.some(([k, x]) => BRANCH_FIELD.test(k) && bases.has(x.replace(/^refs\/heads\//, "").trim()))) return BLOCK.pushBase(rules.base);
    // An issue tool (not its comments or sub-issues): a create is a new issue, an update with a labels
    // list replaces the label set (an empty one clears it), dropping the owner labels unnamed.
    const method = typeof ti.method === "string" ? ti.method.toLowerCase() : "";
    const issueTool = words.some((w) => /^issues?$/.test(w)) && !words.some((w) => /^(comments?|sub)$/.test(w));
    const creates = issueTool && (words.includes("create") || method === "create");
    const labelKey = Object.keys(ti).some((k) => /^labels?$/i.test(k));
    if (!creates && labelKey && (issueTool || words.some((w) => /^(pull|pr)$/.test(w))) && (words.some((w) => /^(update|edit)$/.test(w)) || /^(update|edit)$/.test(method))) return BLOCK.acceptLabel;
    if (creates) {
      if (worker && rules.worker !== false) return BLOCK.issue;
      const filed = rules.agentFiled.toLowerCase();
      if (rules.agentFiledGate && !f.some(([k, x]) => /^labels?$/i.test(k) && namesLabel(x, filed))) return BLOCK.agentFiled(rules.agentFiled);
    }
    // only a label field, or any field of a label tool: a file's content may contain the word; a new
    // issue may carry the agent-filed and needs-owner labels, never the acceptance label
    const labelTool = words.some((w) => /^labels?$/.test(w));
    if (f.some(([k, x]) => (labelTool || /label/i.test(k)) && namesLabel(x, creates ? rules.accepted : rules.ownerLabels))) return BLOCK.acceptLabel;
  }
  const cwdF = f.find(([k]) => CWD_FIELD.test(k));
  const cwd = cwdF ? path.resolve(here, cwdF[1]) : main || here;
  // a local git server's tool is the git command it names (git_commit {repo_path} = `git commit` there)
  const gitVerb = GIT_SERVER.test(server) && words.find((w) => /^(commit|add|checkout|reset|stash|push|merge|rebase|pull|fetch|clean)$/.test(w));
  if (gitVerb) {
    const branch = f.find(([k]) => /^(branch|branch_?name|target)$/i.test(k));
    const on = (v) => v === true || v === "true";
    const flags = Object.entries(ti).flatMap(([k, v]) => (/^force_?with_?lease$/i.test(k) && on(v) ? ["--force-with-lease"] : /^force$/i.test(k) && on(v) ? ["--force"] : /^(options|flags|extra_?args)$/i.test(k) && Array.isArray(v) ? v.filter((x) => typeof x === "string") : []));
    const force = flags.length ? ` ${flags.join(" ")}` : "";
    const reason = check({ command: `git ${gitVerb}${force}${gitVerb === "push" || gitVerb === "checkout" ? ` ${gitVerb === "push" ? "origin " : ""}${branch ? branch[1] : ""}` : ""}`, cwd, main, rules, worker, resolve });
    if (reason) return reason;
  }
  // typed text is a command only on a shell-like server's terminal/process tool (not a chat message or a browser field)
  const typed = LOCAL_SERVER.test(server) && words.some((w) => /^(terminal|process|keys|interact|send|write|input|run|exec|execute)$/.test(w));
  for (const [k, x] of f) {
    if (!(CMD_FIELD.test(k) || (typed && TYPED_FIELD.test(k))) || !x.trim()) continue;
    const reason = check({ command: x, cwd, main, rules, worker, resolve });
    if (reason) return reason;
  }
  if (f.some(([k]) => REMOTE_FIELD.test(k))) return null; // paths of a remote (a repo, a bucket, a page), not of this disk
  for (const [k, x] of f) {
    if (!PATH_FIELD.test(k) || !x) continue;
    const home = x === "~" || x.startsWith("~/");
    if (!home && !path.isAbsolute(x) && !cwdF && !LOCAL_SERVER.test(server)) continue;
    const filePath = home ? path.join(process.env.HOME || "/", x.slice(1)) : path.resolve(cwd, x);
    const reason = checkFile({ tool: writes ? "Write" : "Read", filePath, cwd, main, rules, worker, resolve });
    if (reason) return reason;
  }
  return null;
}

// TOUCHED REPO. The rules come from the repo a call touches, not from the session's folder: each
// command is judged by the repo of the directory it runs in (after cd, pushd, env -C), a git
// command by the repository it acts on (-C, --git-dir, --work-tree, GIT_DIR), a write by its
// target's repo, a file or search tool by its path's — that repo's main checkout (<MAIN>) and its
// COMMITTED contract. A repo with no contract gets the engine floor; one whose contract is broken
// refuses every call that touches it. The session's own <MAIN> stays closed to writes whatever a
// path resolves to. A place outside every repo, or one that cannot be told (a variable), keeps the
// session's own contract (the floor when the session has none): a protected database or a denied
// gate of the session's repo is not reached by first leaving the repo.
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };

/**
 * The scope a place belongs to, per TOUCHED REPO: `resolve(p)` → {main, rules, error} for the repo
 * holding `p` (its nearest existing directory), or null for a place that cannot be told (UNKNOWN).
 * `main`/`rules` are the session's own (the repo of `cwd`). Cached per directory and per repo.
 */
export function scopeResolver({ cwd = null, main = null, rules = ENGINE_ONLY, worker = true }) {
  const tier = (r) => (worker ? r : { ...r, worker: false });
  const own = { main, rules: tier(rules), error: null };
  const outsideAny = { main: null, rules: own.rules, error: null };
  const ownKey = main ? realpathOrSelf(main) : null;
  const mains = new Map(cwd ? [[path.resolve(cwd), main]] : []);
  const scopes = new Map();
  return (p) => {
    if (typeof p !== "string" || !p) return null;
    let d = path.resolve(p);
    while (!mains.has(d) && !isDir(d) && path.dirname(d) !== d) d = path.dirname(d);
    if (!mains.has(d)) mains.set(d, findMain(d));
    const m = mains.get(d);
    if (!m) return outsideAny;
    const key = realpathOrSelf(m);
    if (key === ownKey) return own;
    if (!scopes.has(key)) {
      const c = loadContract(m);
      scopes.set(key, { main: m, rules: tier(c.contract ? compileRules(c.contract) : ENGINE_ONLY), error: c.error && !c.missing ? c.error : null });
    }
    return scopes.get(key);
  };
}

/**
 * The hook's decision for one PreToolUse input: the reason to block, or null. The orchestrator
 * (no agent_id) is policed only where it dispatches agents from; every subagent is.
 */
const DISPATCH_TOOLS = new Set(["Agent", "Task", "Workflow"]);

// HOME CHECKOUT. An agent starts in the main session's cwd AT THE MOMENT IT IS SPAWNED (a
// Workflow's agents too, long after the Workflow call), and its project memory
// (.claude/agent-memory) and project settings come from that checkout. A main-session `cd` that
// stays inside the project directory carries over to later commands. Measured in a sweep: after an
// orchestrator Bash call `cd <MAIN>/.claude/worktrees/<x> && …` left the cwd in a PR worktree, the
// reviewers spawned next started with none of the repo's reviewer memory and wrote their notes into
// that worktree, to be lost with it. So, in a repo with a sapu contract and a main session whose
// project directory is <MAIN>: (1) the main session never moves its cwd into a linked worktree
// inside <MAIN> — unless CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR resets it after every command,
// which closes this at the source (/sapu:init writes it into .claude/settings.local.json); (2) it
// never dispatches from one; (3) no subagent but a sapu worker (which may not write into <MAIN>)
// writes agent memory into one (init also links .claude/agent-memory into new worktrees through
// worktree.symlinkDirectories, when that directory is untracked, and excludes the link in
// .git/info/exclude). A session
// whose project directory is a worktree (a desktop worktree session) is left alone. Subagents never
// carry a cd over, and dispatch only from their own place, so (1) and (2) are the main session's alone.
// From the hooks, tools and worktrees references, not probed live: agent_id marks a subagent (or an
// in-process teammate) and agent_type alone a `--agent` main session; a main-session cd carries over
// inside the project directory, a subagent's never; after EnterWorktree CLAUDE_PROJECT_DIR stays at
// the directory the session started in while the transcript moves under the worktree's slug, so
// homeIsMain reads that session as a worktree session and leaves it to the memory link and rule (3).
// Still to probe live, each answer covered: CLAUDE_PROJECT_DIR in a `claude --worktree` session (the
// worktree: not <MAIN>; <MAIN>: its transcript is filed under the worktree's slug, read first);
// whether a run_in_background command's cd carries over (rule (1) skips those; the cwd reset init
// writes covers them either way); whether a Workflow's `agent({isolation: 'worktree'})` worktree
// honours worktree.symlinkDirectories (rule (3) keeps memory writes in <MAIN> either way).

/** The project slug Claude Code files a session under: every non-alphanumeric char → "-". */
const slug = (p) => p.replace(/[^A-Za-z0-9]/g, "-");
const realOr = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };

/** The session's project directory is <MAIN> or inside it: the checkout of CLAUDE_PROJECT_DIR (hooks get it), else the transcript's project slug. */
function homeIsMain(input, main) {
  const all = [...(typeof input.transcript_path === "string" ? input.transcript_path : "").matchAll(/[\\/]projects[\\/]([^\\/]+)[\\/]/g)];
  const filed = all.length ? all[all.length - 1][1] : null;
  // A session filed under one of <MAIN>'s worktrees started there, whatever else says so.
  if (filed && [main, realLoose(main)].some((m) => filed.startsWith(slug(path.join(m, ".claude", "worktrees")) + "-"))) return false;
  const dir = process.env.CLAUDE_PROJECT_DIR;
  if (dir) {
    const d = realLoose(dir), m = realLoose(main);
    if (under(d, m) && !under(d, path.join(m, ".claude", "worktrees"))) return true; // no git needed
    const top = checkoutRoot(dir);
    return Boolean(top) && realLoose(top) === realLoose(main);
  }
  return Boolean(filed) && (filed === slug(main) || filed === slug(realLoose(main)));
}

/** The real path of `p` (case canonicalised), or of its nearest existing ancestor plus the rest (a planned path). */
const realLoose = (p) => realPathOf(path.resolve(p));

const under = (r, dir) => r === dir || r.startsWith(dir + path.sep);

/** The linked worktree holding `p` (an existing or a planned path, symlinks resolved), or null: any path under <MAIN>/.claude/worktrees/, or a non-main entry of `git worktree list`. */
function linkedWorktreeOf(p, main) {
  const r = realLoose(p);
  const conventional = path.join(realLoose(main), ".claude", "worktrees");
  if (under(r, conventional) && r !== conventional) return path.join(conventional, path.relative(conventional, r).split(path.sep)[0]);
  let list = "";
  try { list = execFileSync("git", ["-C", main, "worktree", "list", "--porcelain"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); } catch { return null; }
  const roots = list.split("\n").filter((l) => l.startsWith("worktree ")).map((l) => realLoose(l.slice(9))).slice(1);
  return roots.find((w) => under(r, w)) || null;
}

const COMPOUND_OPEN = new Set(["if", "while", "until", "for", "case", "select"]);
const COMPOUND_CLOSE = new Set(["fi", "done", "esac"]);
const PREFIX_WORDS = new Set(["{", "builtin", "command", "if", "then", "else", "elif", "do", "while", "until", "!"]);

/** `command` without any heredoc body: even one fed to a shell runs in a child, which never moves this shell. */
function dropHeredocBodies(command) {
  const out = [];
  let end = null;
  for (const line of command.split("\n")) {
    if (end !== null) {
      if (line.trim() === end) end = null;
      continue;
    }
    out.push(line);
    const m = line.match(/<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/);
    if (m) end = m[2];
  }
  return out.join("\n");
}

/**
 * The directories the shell's cwd is moved to at top level by `command` run from `dir` (cd, pushd,
 * popd, `cd -` outside subshells, pipelines and background jobs), in order, each with whether it
 * runs unconditionally (after `;` or a newline, not `&&`/`||`); UNKNOWN for one that cannot be told.
 */
export function topLevelStops(command, dir) {
  let cur = dir;
  let prev = dir; // OLDPWD = the cwd when a command starts (checkText)
  const saved = [];
  const stack = [];
  const stops = [];
  let compound = 0; // inside if/while/until/for/case/select: nothing there runs for sure
  for (const c of tokenize(dropHeredocBodies(command)).cmds) {
    if (c.pre === "(") saved.push(cur);
    const before = cur;
    const at = programIndex(c.toks);
    for (const t of c.toks.slice(0, at)) if (COMPOUND_OPEN.has(t.v) && !t.dyn) compound++; // `then if …` skipped as keywords
    let a = c.toks.slice(at);
    const closes = a.length > 0 && COMPOUND_CLOSE.has(a[0].v);
    while (a.length && PREFIX_WORDS.has(a[0].v)) {
      if (COMPOUND_OPEN.has(a[0].v)) compound++;
      a = a.slice(1);
    }
    if (a.length && COMPOUND_OPEN.has(a[0].v)) compound++; // for/case/select
    const prog = a.length ? bare(a[0].v) : "";
    const moves = prog === "cd" || prog === "pushd" || prog === "popd";
    if (prog === "cd" || prog === "pushd") {
      let k = 1;
      while (k < a.length && /^-[LPeq@]+$/.test(a[k].v)) k++;
      if (a[k] && a[k].v === "--") k++;
      const target = a[k];
      let next;
      if (!target) next = prog === "cd" && c.post !== "(" ? process.env.HOME || cur : UNKNOWN; // `cd $(…)`: the target is the substitution
      else if (target.v === "-") next = prev ?? UNKNOWN;
      else if (cur === UNKNOWN || expandHome(target, cur, prev ?? UNKNOWN) === null || /^[+-]\d+$/.test(target.v)) next = UNKNOWN;
      else next = path.resolve(cur, expandHome(target, cur, prev ?? UNKNOWN));
      if (prog === "pushd") stack.push(cur);
      prev = cur;
      cur = next;
    } else if (prog === "popd") {
      prev = cur;
      cur = stack.length ? stack.pop() : UNKNOWN;
    }
    const transient = c.pre === "|" || c.post === "|" || c.post === "&";
    if (moves && !transient && !saved.length) stops.push({ dir: cur, always: c.pre === ";" && !c.cond && !compound });
    // zsh runs a pipeline's last element in this shell: a cd there may stay.
    if (moves && c.pre === "|" && c.post !== "|" && !saved.length) stops.push({ dir: cur, always: false });
    if (closes) compound = Math.max(0, compound - 1);
    if (transient) cur = moves && c.pre === "|" && c.post !== "|" ? UNKNOWN : before;
    if (c.post === ")" && saved.length) cur = saved.pop();
  }
  return stops;
}

/** PowerShell: every top-level Set-Location/Push-Location (or alias) target, resolved; UNKNOWN for a variable. */
function topLevelStopsPowerShell(command, dir) {
  const re = /(?:^|[;\n{]|&&|\|\|)\s*(?:Set-Location|Push-Location|sl|cd|chdir|pushd)\s+(?:-(?:Path|LiteralPath)(?::|\s+))?(?:'([^']*)'|"([^"]*)"|([^\s;|&}]+))/gi;
  return [...command.matchAll(re)].map((m) => m[1] ?? m[2] ?? m[3]).map((t) => ({ dir: /^\$|\$\(/.test(t) ? UNKNOWN : path.resolve(dir, t.replace(/^~(?=[\\/]|$)/, process.env.HOME || "~")), always: false }));
}

const resetsCwd = () => /^(1|true|yes|on)$/i.test(process.env.CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR || "");

/** Rules (1) and (2) for the main session, (3) for a subagent's file write; null when none applies. */
function checkHome(input, main) {
  if (!main || !homeIsMain(input, main) || loadContract(main).missing) return null;
  const here = input.cwd || process.cwd();
  const tool = input.tool_name;
  const ti = input.tool_input || {};
  const sub = Boolean(input.agent_id);
  if (!sub && DISPATCH_TOOLS.has(tool)) {
    const wt = linkedWorktreeOf(here, main);
    return wt ? `${/^[AEIOU]/.test(tool) ? "an" : "a"} ${tool} call starts its agents in your cwd, here the linked worktree ${wt}: their project memory and settings would come from it and be lost with it. cd "${main}" first — or ExitWorktree, if you entered it with EnterWorktree — (keep worktree work in git -C or a ( cd … ) subshell), then dispatch again.` : null;
  }
  if (!sub && (tool === "Bash" || tool === "PowerShell") && typeof ti.command === "string" && !ti.run_in_background && !resetsCwd()) {
    const stops = tool === "Bash" ? topLevelStops(ti.command, here) : topLevelStopsPowerShell(ti.command, here);
    const inMainTree = (d) => d !== UNKNOWN && under(realLoose(d), realLoose(main));
    // A worktree stop counts unless a later cd that always runs (after `;` or a newline) leaves for
    // a known place outside every worktree: `cd <wt> && npm test && cd <MAIN>` stays when the test fails.
    let wt = null;
    for (const st of stops) {
      const inWt = inMainTree(st.dir) && linkedWorktreeOf(st.dir, main);
      if (inWt) wt = inWt;
      else if (st.always && st.dir !== UNKNOWN && fs.existsSync(st.dir)) wt = null; // a cd back that cannot fail
    }
    if (!wt) return null;
    const already = linkedWorktreeOf(here, main);
    return `${already ? `the session's cwd is already the linked worktree ${already} — start with cd "${main}" && … — and this command` : "this command"} moves the session's cwd into the linked worktree ${wt}; every agent spawned while it stays there (a running Workflow's too) takes its project memory and settings from it. Run worktree work as git -C "${wt}" … or inside a ( cd "${wt}" && … ) subshell (or a cd back that always runs). The user can also set CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR=1 (/sapu:init writes it into .claude/settings.local.json), which resets the cwd after every command; never change settings yourself to get past this.`;
  }
  if (sub && !SAPU_AGENT.test(input.agent_type || "") && WRITE_TOOLS.has(tool)) {
    const f = ti.file_path ?? ti.notebook_path;
    if (typeof f !== "string") return null;
    const abs = realLoose(path.resolve(here, f));
    const wt = linkedWorktreeOf(abs, main);
    const rel = wt && path.relative(wt, abs);
    if (rel && /^\.claude[\\/]agent-memory(-local)?[\\/]/.test(rel)) return `agent memory written inside the linked worktree ${wt} is lost with it. Write this note to ${path.join(main, rel)} instead (the repo's memory, read by the next agent).`;
  }
  return null;
}

/** Cheap pre-filter, so ordinary calls never pay for `git worktree list`. */
function mayLeaveHome(input) {
  const ti = input.tool_input || {};
  const sub = Boolean(input.agent_id);
  if (DISPATCH_TOOLS.has(input.tool_name)) return !sub;
  if (!sub && (input.tool_name === "Bash" || input.tool_name === "PowerShell")) return typeof ti.command === "string" && /\b(cd|pushd|chdir|sl|Set-Location|Push-Location)\b/i.test(ti.command);
  return sub && WRITE_TOOLS.has(input.tool_name) && /agent-memory/.test(String(ti.file_path ?? ti.notebook_path ?? ""));
}

/** The home rules place memory; they never block a call because they failed to evaluate it. */
function checkHomeSafe(input) {
  try {
    return checkHome(input, findMain(input.cwd || process.cwd()));
  } catch {
    return null;
  }
}

/** A GitHub token written out: classic (`ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_`) or fine-grained (`github_pat_`). */
const GH_TOKEN_LITERAL = /(?<![A-Za-z0-9_])(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})/;

/** The command lines a call runs (Bash, PowerShell, Monitor, context-mode's shell calls), and a context-mode call's code in any language. */
function commandLines(tool, ti) {
  if (tool === "Bash" || tool === "PowerShell" || tool === "Monitor") return typeof ti.command === "string" ? [ti.command] : [];
  const lines = (ctxCalls(tool, ti) || []).map((c) => c.command).filter((c) => typeof c === "string");
  if (CTX_TOOL.test(tool || "") && typeof ti.code === "string") lines.push(ti.code);
  return lines;
}

export function decide(input) {
  if (!input) return null;
  const tool = input.tool_name;
  const ti = input.tool_input || {};
  // Every session, the main one too: a token in a command line leaks whoever runs it.
  if (commandLines(tool, ti).some((c) => GH_TOKEN_LITERAL.test(c))) return BLOCK.literalToken;
  // The explorer first: it dispatches nothing, so Agent/Task/Workflow are refused here too.
  if (EXPLORER_AGENT.test(input.agent_type || "")) {
    if (tool === "StructuredOutput") return null;
    const m = tool === "Read" ? findMain(input.cwd || process.cwd()) : null;
    const why =
      tool === "Bash"
        ? checkExplorerBash(ti.command)
        : tool === "Read"
          ? checkExplorerRead({ input: ti, worktree: m ? liveWorktree(m) : null, cwd: input.cwd || process.cwd() })
          : BLOCK.explorerTool;
    if (why) return why;
  }
  // The Curator: Read inside its run's taste/ and its StructuredOutput; no Bash, search, write or dispatch.
  if (CURATOR_AGENT.test(input.agent_type || "")) {
    if (tool === "StructuredOutput") return null;
    if (tool !== "Read") return BLOCK.curatorTool;
    const m = findMain(input.cwd || process.cwd());
    const why = checkCuratorRead({ input: ti, taste: m ? curatorTaste(m) : null, cwd: input.cwd || process.cwd() });
    if (why) return why;
  }
  const home = mayLeaveHome(input) ? checkHomeSafe(input) : null;
  if (home) return home;
  // The orchestrator itself (F7): its context is measured every SESSION_EVERY calls, reminder only.
  // Not a subagent: agent_id marks one, and a worker, the explorer or the curator keeps that by agent_type alone
  // (a host that dropped agent_id would otherwise count them as the orchestrator).
  const subagent = input.agent_id || [SAPU_AGENT, EXPLORER_AGENT, CURATOR_AGENT].some((re) => re.test(input.agent_type || ""));
  const session = subagent ? null : sessionContext(input);
  if (session) return session;
  if (DISPATCH_TOOLS.has(tool)) return null;
  // A subagent's hook input carries agent_id ("present only when the hook fires inside a subagent
  // call", hooks reference); a main session started with --agent carries agent_type alone and is the
  // orchestrator. A ladder worker or the explorer is never a main session: their type alone keeps the
  // floor, so a host that dropped agent_id would not unguard them (and the worker canary still fires).
  if (!subagent) return null;
  const ctx = ctxCalls(tool, ti);
  const other = !ctx && (tool === "Monitor" || tool === "PowerShell" || /^mcp__/.test(tool || ""));
  if (tool !== "Bash" && !FILE_TOOLS.has(tool) && !SEARCH_TOOLS.has(tool) && !ctx && !other) return null;
  const here = input.cwd || process.cwd();
  // The agent's own location decides the checkout and its rules; a ctx call's own cwd only moves where it is judged.
  const main = findMain(here);
  // Measured (context-mode 1.0.169): its hook gives shell ctx_execute and ctx_batch_execute the agent's
  // cwd; another language's ctx_execute and ctx_execute_file run in the project root, the main checkout.
  const ctxHere = /__ctx_batch_execute$/.test(tool) || (/__ctx_execute$/.test(tool) && /^(shell|bash|sh|zsh)$/i.test(ti.language || ""));
  const cwd = !ctx ? here : typeof ti.cwd === "string" && ti.cwd && /execute$/.test(tool) ? path.resolve(here, ti.cwd) : ctxHere ? here : main || here;
  const { contract, error, missing } = loadContract(main);
  const rules = contract ? compileRules(contract) : ENGINE_ONLY;
  // Two tiers: a sapu worker keeps the whole floor; any other subagent (reviewers, specialists,
  // argus/momus/nemesis) may also file issues and write its state into <MAIN>.
  const worker = SAPU_AGENT.test(input.agent_type || "");
  const resolve = scopeResolver({ cwd: here, main, rules, worker });
  if (ctx) {
    for (const c of ctx) {
      const reason = c.filePath ? checkFile({ tool: "Read", filePath: c.filePath, cwd, main, rules, worker, resolve }) : typeof c.command === "string" && c.command.trim() ? check({ command: c.command, cwd, main, rules, worker, resolve }) : null;
      if (reason) return `${reason} (inside ${tool.replace(/^.*__/, "")}, checked like Bash/Read)`;
    }
  } else if (other) {
    const reason = checkOther({ tool, ti, here, main, rules, worker, resolve });
    if (reason) return `${reason} (${tool}, judged by its name and fields like Bash/Read/Write)`;
  } else if (tool === "Bash") {
    const reason = check({ command: ti.command, cwd, main, rules, worker, resolve, explorer: EXPLORER_AGENT.test(input.agent_type || "") });
    // A ladder worker's canary also proves the step budget counts it (agent_id present, counter writable).
    if (reason === BLOCK.canary && worker) return `${reason} Step budget: report step_budget: "${stepProbe({ main, agentId: input.agent_id })}".`;
    if (reason || typeof ti.command !== "string" || !ti.command.trim()) return reason;
  } else {
    const reason = SEARCH_TOOLS.has(tool) ? checkSearch({ tool, input: ti, cwd, rules, resolve }) : checkFile({ tool, filePath: ti.file_path ?? ti.notebook_path, cwd, main, rules, worker, resolve });
    if (reason) return reason;
    const big = worker && tool === "Read" ? checkBigRead({ ti, cwd, main }) : null;
    if (big) return big;
  }
  // A contract that exists but is broken stops every subagent. No contract at all stops a sapu
  // worker (it never works without one); other subagents keep the engine floor until /sapu:init lands.
  if (error && (!missing || SAPU_AGENT.test(input.agent_type || ""))) return `the repo's sapu contract is unreadable, so nothing is allowed: ${error}`;
  const first = worker ? checkCodeSearchFirst({ input, ti, ctx, main, refusals: resolveTuning(contract).codeSearchFirst.refusals }) : null;
  if (first) return first;
  const once = worker && tool === "Bash" && contract ? fastGateOnce({ main, cwd, command: ti.command, fast: contract.gate.fast }) : null;
  if (once) return once;
  return worker ? stepBudget({ main, agentId: input.agent_id, tool, command: ti.command, steps: rules.steps, context: rules.context, transcript: workerTranscript(input) }) : null;
}

/** True when this file is the process's entry point, however it was reached (symlink, relative path). */
function isEntryPoint() {
  try {
    return Boolean(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  let raw = "";
  process.stdin.on("data", (c) => (raw += c));
  process.stdin.on("end", () => {
    let input;
    try {
      input = JSON.parse(raw);
    } catch {
      process.exit(0);
    }
    let reason;
    try {
      reason = decide(input);
    } catch (e) {
      // An input the checks cannot handle is refused, never waved through.
      reason = `the guard failed while checking this call (${e && e.message}), so it is refused. Simplify the command, and report it if it looks legitimate.`;
    }
    if (reason) {
      process.stderr.write(`sapu-guard: BLOCKED — ${reason}\n`);
      process.exit(2);
    }
    // A note is never a refusal: no permissionDecision, so the call goes on as it would have.
    let note = null;
    try {
      note = nudge(input);
    } catch {}
    // writeSync: a pipe's stdout is asynchronous on macOS, and exit() would cut an async write short.
    if (note) fs.writeSync(1, JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: note } }));
    process.exit(0);
  });
}
