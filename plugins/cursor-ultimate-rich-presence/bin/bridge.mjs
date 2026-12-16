#!/usr/bin/env node
/**
 * Cursor Ultimate Rich Presence — Claude Code bridge.
 *
 * Claude Code splits the data we need across two channels that never meet:
 * hooks know which tool is running but carry no token or cost data, and the
 * statusLine command carries tokens but knows nothing about the current tool.
 * This script is registered as both, and merges whatever it is handed into one
 * sidecar file per session. The Cursor extension watches the directory.
 *
 *   node bridge.mjs hook        # stdin: hook payload    → merge, print nothing
 *   node bridge.mjs statusline  # stdin: statusLine JSON → merge, print a status line
 *
 * Hard rule: this runs inside somebody's agent loop, and PreToolUse blocks the
 * tool call until it returns. It must never throw, never hang, and never exit
 * non-zero. A Discord status bar is not worth breaking a session over.
 */

import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import { argv } from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

const SIDECAR_VERSION = 1;
const SECRETISH =
  /(api[_-]?key|token|secret|password|passwd|authorization|bearer|sk-[a-z0-9]|AKIA[0-9A-Z])/i;
const HOME_DIR = join(homedir(), ".claude", "cursor-ultimate-rich-presence");
const SESSIONS_DIR = join(HOME_DIR, "sessions");
const IDE_DIR = join(homedir(), ".claude", "ide");
/**
 * Where `/cursor-ultimate-rich-presence:enable-tokens` puts its copy of this file. The status
 * line needs a stable path — `${CLAUDE_PLUGIN_ROOT}` is undefined in that
 * context, and the plugin's own cache directory is versioned — so the copy has
 * to exist. `refreshTokenTierCopy` is what keeps it from becoming a fork.
 */
const TOKEN_TIER_COPY = join(HOME_DIR, "bridge.mjs");
/** Anthropic's VS Code / Cursor panel sets this; CLI uses `cli` (or leaves it unset). */
const IDE_ENTRYPOINT = "claude-vscode";

/** Tool name → present-tense verb shown on the Discord card. */
const VERBS = {
  Edit: "editing",
  Write: "writing",
  StrReplace: "editing",
  NotebookEdit: "editing",
  Read: "reading",
  Bash: "running a command",
  Shell: "running a command",
  Task: "delegating to a subagent",
  Agent: "delegating to a subagent",
  WebFetch: "reading the web",
  WebSearch: "searching the web",
  Grep: "searching",
  Glob: "looking for files",
  TodoWrite: "updating the plan",
  AskUserQuestion: "asking a question",
  Skill: "using a skill",
};

// Only when run as the hook itself. Importing it — which the tests do — must
// not read stdin or exit the process.
if (argv[1] && import.meta.url === pathToFileURL(argv[1]).href) main();

export {
  fromHook,
  fromStatusLine,
  targetOf,
  statusLineText,
  shouldRefreshCopy,
  isIdeEntrypoint,
  resolveHookIdentity,
  matchIdeLock,
  pathBelongsTo,
  applyOperationPatch,
  operationId,
  partyOperations,
  merge,
  pathFor,
};

function main() {
  try {
    const mode = process.argv[2];
    const payload = readStdin();
    if (!payload) return finish(mode, null);

    const sessionId = payload.session_id;
    if (typeof sessionId !== "string" || sessionId.length === 0) return finish(mode, null);

    // A new session is the one moment we know we are running from the plugin
    // and nothing is waiting on us.
    if (payload.hook_event_name === "SessionStart") refreshTokenTierCopy();

    if (payload.hook_event_name === "SessionEnd") {
      remove(sessionId);
      return finish(mode, null);
    }

    const merged = merge(sessionId, mode === "statusline" ? fromStatusLine(payload) : fromHook(payload));
    finish(mode, merged);
  } catch {
    // Deliberately silent. See the header.
    finish(process.argv[2], null);
  }
}

/** statusline mode owes Claude Code a status line; hook mode owes it nothing. */
function finish(mode, sidecar) {
  if (mode === "statusline") process.stdout.write(statusLineText(sidecar) + "\n");
  process.exit(0);
}

function readStdin() {
  try {
    // fd 0 is a pipe here; readFileSync drains it without an async round trip.
    const raw = readFileSync(0, "utf8");
    return raw.trim() ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

// --- payload → sidecar fragment -------------------------------------------

/**
 * Parallel Claude Task agents share the parent `session_id` and used to
 * overwrite a single `activity` field — Discord always saw "1 agent". Track
 * one row per `agent_id` (subagent) or `tool_use_id` (in-flight parent tool,
 * including each Task) in `operations`.
 */
function operationId(payload) {
  return str(payload.agent_id) ?? str(payload.tool_use_id) ?? "main";
}

function operationKind(payload) {
  return str(payload.agent_id) ? "agent" : "tool";
}

/** Prefer real subagent rows; otherwise count in-flight parent tool_use_ids. */
function partyOperations(operations) {
  if (!operations || typeof operations !== "object") return [];
  const list = Object.values(operations);
  const agents = list.filter((o) => o && o.kind === "agent");
  return agents.length > 0 ? agents : list.filter(Boolean);
}

function isTaskDelegatingOp(op) {
  return (
    op &&
    (op.tool === "Task" ||
      op.tool === "Agent" ||
      op.verb === "delegating to a subagent")
  );
}

function applyOperationPatch(operations, patch) {
  if (!patch) return operations && typeof operations === "object" ? { ...operations } : {};
  if (patch.clear) return {};
  let next = operations && typeof operations === "object" ? { ...operations } : {};
  // Drop Task placeholders only — keep live agent_id rows (parallel workers).
  if (patch.clearTasks) {
    const kept = {};
    for (const [id, op] of Object.entries(next)) {
      if (op && op.kind === "agent") kept[id] = op;
    }
    next = kept;
  }
  // Cursor parity: a new parent tool replaces prior short-tool rows so Write→Grep
  // does not stack into a false "N agents" party. Keep Task placeholders + agents.
  if (patch.clearToolOps) {
    for (const [id, op] of Object.entries(next)) {
      if (!op || op.kind === "agent" || isTaskDelegatingOp(op)) continue;
      delete next[id];
    }
  }
  if (patch.remove) delete next[patch.remove];
  if (patch.upsert && patch.upsert.id) {
    next[patch.upsert.id] = {
      id: patch.upsert.id,
      kind: patch.upsert.kind ?? "tool",
      tool: patch.upsert.tool ?? null,
      verb: patch.upsert.verb ?? "working",
      target: patch.upsert.target ?? null,
      since: patch.upsert.since ?? Date.now(),
    };
  }
  return next;
}

function fromHook(payload) {
  const event = payload.hook_event_name;
  const identity = resolveHookIdentity({
    cwd: str(payload.cwd),
    entrypoint: process.env.CLAUDE_CODE_ENTRYPOINT,
    ppid: typeof process.ppid === "number" ? process.ppid : null,
    locks: readIdeLocks(),
  });

  const base = {
    cwd: identity.cwd,
    updatedAt: Date.now(),
    // CLI: parent is the long-lived `claude` process. IDE panel: pid is always
    // null and runtime is "ide" — the editor outlives the chat, so freshness
    // (updatedAt) reaps the session instead.
    pid: identity.pid,
    runtime: identity.runtime,
  };

  if (event === "SessionStart") {
    return {
      ...base,
      startedAt: Date.now(),
      model: str(payload.model),
      activity: null,
      operationPatch: { clear: true },
    };
  }

  if (event === "SubagentStart") {
    const id = str(payload.agent_id);
    if (!id) return base;
    const since = Date.now();
    return {
      ...base,
      activity: {
        tool: null,
        verb: "thinking",
        target: redactIfSecret(str(payload.agent_type)),
        since,
      },
      operationPatch: {
        upsert: {
          id,
          kind: "agent",
          tool: null,
          verb: "thinking",
          target: redactIfSecret(str(payload.agent_type)),
          since,
        },
      },
    };
  }

  if (event === "SubagentStop") {
    const id = str(payload.agent_id);
    return {
      ...base,
      operationPatch: id ? { remove: id } : undefined,
    };
  }

  // Tool finished. THE BUG: wiping every tool to thinking here meant Write/Grep/
  // Read lived only for the PreToolUse instant — Discord coalesce (~3s) never
  // saw them, while long Bash/Shell ran for seconds and owned the card.
  // Match Cursor: keep short tools for coalesce; only end Bash/Shell to thinking.
  if (event === "PostToolUse" || event === "PostToolUseFailure") {
    const tool = str(payload.tool_name);
    const id = operationId(payload);
    const agent = operationKind(payload) === "agent";
    if (tool === "Bash" || tool === "Shell") {
      const since = Date.now();
      return {
        ...base,
        activity: { tool: null, verb: "thinking", target: null, since },
        operationPatch: agent
          ? {
              upsert: {
                id,
                kind: "agent",
                tool: null,
                verb: "thinking",
                target: null,
                since,
              },
            }
          : { remove: id },
      };
    }
    // Keep Task/Agent placeholders for the whole parallel run. Removing them on
    // PostToolUse before every subagent hooked made Discord flap 3→2→1 (slots
    // disappeared while Claude UI still showed 3 agents). Stop/Interrupt clears.
    if (tool === "Task" || tool === "Agent") return base;
    // Subagent short tools: end to thinking like Bash/Shell agents — leaving the
    // running Write/Read op stuck Discord on "writing X" until the next tool.
    if (agent) {
      const since = Date.now();
      return {
        ...base,
        activity: { tool: null, verb: "thinking", target: null, since },
        operationPatch: {
          upsert: {
            id,
            kind: "agent",
            tool: null,
            verb: "thinking",
            target: null,
            since,
          },
        },
      };
    }
    // Short parent tools: omit activity so merge keeps PreToolUse for Discord
    // coalesce, but remove the op so Write→Grep does not stack into "N agents".
    return { ...base, operationPatch: id ? { remove: id } : undefined };
  }

  // Turn ended. THE BUG: Stop used to `clear: true` all operations — when the
  // parent (or one shared-session worker) Stop'd while siblings still ran,
  // Discord dropped 3→0 and recounted 1→2→3 as hooks refilled.
  if (event === "Interrupt") {
    // User cancelled (Esc) — wipe everything; the run is dead.
    return { ...base, activity: null, operationPatch: { clear: true } };
  }
  if (event === "Stop") {
    const id = str(payload.agent_id);
    if (id) {
      // One subagent finished — remove only that row; keep sibling agents.
      return { ...base, operationPatch: { remove: id } };
    }
    // Parent turn ended — clear headline + Task "delegating…" placeholders so
    // Discord can return to editing once workers SubagentStop. Keep agent rows
    // still in flight (do NOT clear:true — that forced 1→2→3 recounts).
    return { ...base, activity: null, operationPatch: { clearTasks: true } };
  }

  if (event === "PreToolUse") {
    const tool = str(payload.tool_name);
    if (!tool) return base;
    const since = Date.now();
    const activity = {
      tool,
      verb: VERBS[tool] ?? "working",
      target: targetOf(payload.tool_input, tool),
      since,
    };
    const kind = operationKind(payload);
    return {
      ...base,
      activity,
      operationPatch: {
        // Parent tools replace prior short-tool rows (Cursor main-op filter).
        // Agents/Tasks must not wipe sibling workers or spawn placeholders.
        ...(kind === "tool" && tool !== "Task" && tool !== "Agent"
          ? { clearToolOps: true }
          : {}),
        upsert: {
          id: operationId(payload),
          kind,
          tool: activity.tool,
          verb: activity.verb,
          target: activity.target,
          since,
        },
      },
    };
  }

  return base;
}

function fromStatusLine(payload) {
  const context = payload.context_window ?? {};
  const cost = payload.cost ?? {};

  const input = num(context.total_input_tokens);
  const output = num(context.total_output_tokens);

  // No `pid` here, deliberately. The status line runs from a wrapper shell that
  // exits the moment it has printed, so `process.ppid` is that shell — dead
  // seconds later. Writing it would stamp the sidecar with a corpse on every
  // render, and the extension reaps sessions whose pid is gone: the card would
  // hold while a tool ran (hooks stamp the real pid) and drop to Idle the
  // moment the turn ended. `merge` leaves the field alone when it is absent.
  //
  // Do stamp `runtime` so an upgraded extension can tell CLI from IDE even
  // when only the status line has fired since the plugin update.
  return {
    cwd: str(payload.workspace?.current_dir) ?? str(payload.cwd),
    updatedAt: Date.now(),
    runtime: isIdeEntrypoint() ? "ide" : "cli",
    sessionTitle: redactIfSecret(str(payload.session_name)),
    model: str(payload.model?.display_name),
    durationMs: num(cost.total_duration_ms),
    tokens:
      input === null && output === null
        ? null
        : {
            input: input ?? 0,
            output: output ?? 0,
            usedPercentage: num(context.used_percentage) ?? 0,
          },
  };
}

/**
 * The one field worth showing from tool_input. Never the whole object — that
 * contains prompts, command lines and file contents, none of which belong
 * anywhere near a chat server.
 */
function displayFileTarget(value) {
  if (!value) return null;
  if (SECRETISH.test(value)) return null;
  const name = basename(value);
  if (!name) return null;
  if (/^image-[0-9a-f]{8}-[0-9a-f-]+\.(png|jpe?g|gif|webp)$/i.test(name)) return "an image";
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(name)) {
    return "a file";
  }
  if (/\.tmp$/i.test(name) || name.endsWith(".json.lock")) return null;
  return name;
}

function targetOf(toolInput, tool) {
  if (!toolInput || typeof toolInput !== "object") return null;

  const path = str(toolInput.file_path) ?? str(toolInput.notebook_path);
  if (path) return displayFileTarget(path);

  if (tool === "Bash" || tool === "Shell") return bashTarget(str(toolInput.command));

  // Grep and Glob: where it looked, never what it looked for. A search pattern
  // is the user's own text and can trivially contain a secret being hunted.
  if (tool === "Grep" || tool === "Glob") {
    const scope = str(toolInput.path);
    return scope ? displayFileTarget(scope) : null;
  }

  // The subagent's type is one of a fixed set of names; its prompt is not.
  if (tool === "Task") return redactIfSecret(str(toolInput.subagent_type));

  // Host only — a URL path or query string carries tokens often enough.
  if (tool === "WebFetch") {
    const url = str(toolInput.url);
    if (!url) return null;
    try {
      return new URL(url).hostname.replace(/^www\./, "");
    } catch {
      return null;
    }
  }

  // WebSearch queries and TodoWrite items are user content; the verb says
  // enough on its own.
  return null;
}

function basename(value) {
  return value.split(/[\\/]/).pop() || null;
}

function redactIfSecret(value) {
  if (!value) return null;
  return SECRETISH.test(value) ? null : value;
}

/**
 * `npm run`, `git commit` — the binary plus a subcommand, and only when that
 * second token is a bare word. Anything carrying a flag, a path, an assignment
 * or a quote is dropped, because that is where secrets live in a command line.
 */
function bashTarget(command) {
  if (!command) return null;

  const tokens = command.trim().split(/\s+/);
  // `FOO=bar cmd` — the assignment is not the binary, and its value is very
  // often the secret. Drop leading assignments the way util/cmdline.ts does.
  while (tokens.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0])) tokens.shift();
  const cleaned = tokens.join(" ");
  if (!cleaned) return null;

  const binary = tokens[0] ? basename(tokens[0]) : null;
  // A binary name is a bare word. Anything else is a shape we don't understand,
  // and printing what we don't understand is how content escapes.
  if (!binary || !/^[a-z0-9._-]+$/i.test(binary)) return null;
  // Sole secret-shaped token must not become the presence target (Cursor parity).
  if (SECRETISH.test(binary)) return null;

  // Credential-shaped lines (`npm token`, `gh secret`) collapse to the binary.
  if (SECRETISH.test(cleaned)) return binary;

  const second = tokens[1];
  if (second && /^[a-z][a-z0-9-]*$/i.test(second) && !SECRETISH.test(second)) {
    return `${binary} ${second}`;
  }
  return binary;
}

// --- token tier copy -------------------------------------------------------

/**
 * Keep the status line's copy of this file in step with the plugin.
 *
 * The copy is a snapshot taken at `/cursor-ultimate-rich-presence:enable-tokens` time, and
 * before this it was never refreshed — a plugin update moved the hooks forward
 * and left the token tier running whatever shipped the day the user enabled it.
 * That divergence is silent by construction: the copy still exits 0 and still
 * prints a status line, so nothing looks broken until the sidecar schema moves
 * and the extension quietly stops seeing tokens.
 *
 * Only ever *refreshes* — if the copy is absent the user has not enabled the
 * token tier, and installing a file they did not ask for is not this hook's
 * business.
 */
function refreshTokenTierCopy() {
  try {
    const self = fileURLToPath(import.meta.url);
    const current = readFileSync(TOKEN_TIER_COPY, "utf8");
    const latest = readFileSync(self, "utf8");
    if (!shouldRefreshCopy(self, TOKEN_TIER_COPY, current, latest)) return;

    // Temp + rename: the status line may fire from this exact path mid-write.
    const temp = `${TOKEN_TIER_COPY}.${process.pid}.tmp`;
    writeFileSync(temp, latest, "utf8");
    renameSync(temp, TOKEN_TIER_COPY);
  } catch {
    // The copy does not exist, or is not ours to write. Silent by design.
  }
}

/** Pure half, so the "don't copy a file onto itself" case is testable. */
function shouldRefreshCopy(selfPath, copyPath, currentText, latestText) {
  if (selfPath === copyPath) return false;
  return currentText !== latestText;
}

// --- sidecar io ------------------------------------------------------------

function pathFor(sessionId) {
  // Session ids come from Claude Code, but this builds a filesystem path, so
  // anything that could escape the directory is not worth trusting.
  const safe = sessionId.replace(/[^A-Za-z0-9_-]/g, "");
  return safe ? join(SESSIONS_DIR, `${safe}.json`) : null;
}

function read(sessionId) {
  try {
    const file = pathFor(sessionId);
    if (!file) return null;
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return parsed?.version === SIDECAR_VERSION ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Merge rather than replace: the two channels populate disjoint fields at
 * different times, and a statusLine write must not erase the current tool.
 * `undefined` means "this channel has nothing to say"; `null` is a real value.
 *
 * Locked: parallel SubagentStart / tool hooks share one session_id and used to
 * read-modify-write without exclusion — last writer dropped the other's ops.
 */
function merge(sessionId, fragment) {
  return withSidecarLock(sessionId, () => mergeLocked(sessionId, fragment));
}

function mergeLocked(sessionId, fragment) {
  const file = pathFor(sessionId);
  if (!file) return null;

  const previous = read(sessionId) ?? {
    version: SIDECAR_VERSION,
    sessionId,
    pid: null,
    cwd: null,
    sessionTitle: null,
    model: null,
    startedAt: Date.now(),
    updatedAt: Date.now(),
    activity: null,
    tokens: null,
    durationMs: null,
    operations: {},
  };

  const { operationPatch, ...fields } = fragment;
  const next = { ...previous };
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) next[key] = value;
  }
  if (operationPatch !== undefined) {
    next.operations = applyOperationPatch(previous.operations, operationPatch);
  } else if (!next.operations || typeof next.operations !== "object") {
    next.operations = {};
  }
  next.version = SIDECAR_VERSION;
  next.sessionId = sessionId;

  write(file, next);
  return next;
}

/** Exclusive lock so parallel hook/statusline processes do not lose merges. */
function withSidecarLock(sessionId, fn) {
  const file = pathFor(sessionId);
  if (!file) return fn();
  try {
    mkdirSync(SESSIONS_DIR, { recursive: true });
  } catch {
    // best-effort
  }
  const lockPath = `${file}.lock`;
  const deadline = Date.now() + 400;
  while (Date.now() < deadline) {
    try {
      writeFileSync(lockPath, String(process.pid), { flag: "wx" });
      try {
        return fn();
      } finally {
        try {
          rmSync(lockPath);
        } catch {
          // ignore
        }
      }
    } catch {
      // Reclaim locks left by a crashed hook process.
      try {
        if (Date.now() - statSync(lockPath).mtimeMs > 2000) {
          rmSync(lockPath);
          continue;
        }
      } catch {
        // lock gone or unreadable
      }
      const spinUntil = Date.now() + 5;
      while (Date.now() < spinUntil) {
        /* brief wait for the other writer */
      }
    }
  }
  // Fail open — presence must not block the agent.
  return fn();
}

function write(file, sidecar) {
  try {
    mkdirSync(SESSIONS_DIR, { recursive: true });
    // Temp + rename, so the extension never reads a half-written file.
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify(sidecar), "utf8");
    renameSync(temp, file);
  } catch {
    // Silent by design.
  }
}

function remove(sessionId) {
  withSidecarLock(sessionId, () => {
    try {
      const file = pathFor(sessionId);
      if (file) rmSync(file, { force: true });
    } catch {
      // Silent by design.
    }
  });
}

// --- status line -----------------------------------------------------------

/**
 * Users who enable the token tier give up their status line to this script, so
 * it has to hand back something worth having.
 */
function statusLineText(sidecar) {
  if (!sidecar) return "";

  const parts = [];
  if (sidecar.model) parts.push(sidecar.model);
  if (sidecar.activity) {
    parts.push(`${sidecar.activity.verb}${sidecar.activity.target ? ` ${sidecar.activity.target}` : ""}`);
  }
  if (sidecar.tokens) {
    parts.push(`${compact(sidecar.tokens.input + sidecar.tokens.output)} tok — ${sidecar.tokens.usedPercentage}% ctx`);
  }
  return parts.join(" — ");
}

function compact(value) {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
  return String(value);
}

// --- IDE vs CLI identity ---------------------------------------------------

/** True when the hook is running inside Anthropic's VS Code / Cursor panel. */
function isIdeEntrypoint(entrypoint = process.env.CLAUDE_CODE_ENTRYPOINT) {
  return entrypoint === IDE_ENTRYPOINT;
}

/**
 * Pick pid + cwd for a hook write.
 *
 * Pure so tests can inject locks without touching `~/.claude/ide`.
 *
 * @param {{ cwd: string | null, entrypoint: string | undefined, ppid: number | null, locks: readonly IdeLock[] }} args
 */
function resolveHookIdentity({ cwd, entrypoint, ppid, locks }) {
  if (!isIdeEntrypoint(entrypoint)) {
    return {
      pid: typeof ppid === "number" ? ppid : null,
      cwd: cwd ?? null,
      runtime: "cli",
    };
  }

  // Never stamp the IDE lock pid: Cursor/VS Code outlives the chat, and a
  // missed SessionEnd would pin Discord on Claude until the editor quits.
  // Null pid + runtime:"ide" → the extension reaps by updatedAt freshness.
  const lock = matchIdeLock(locks, cwd);
  return {
    pid: null,
    cwd: cwd ?? lock?.workspaceFolders?.[0] ?? null,
    runtime: "ide",
  };
}

/**
 * Prefer a lock whose workspaceFolders contain `cwd`.
 * With no cwd, accept only when exactly one alive lock exists — never guess
 * across multiple IDE windows.
 *
 * @param {readonly IdeLock[]} locks
 * @param {string | null | undefined} cwd
 * @returns {IdeLock | null}
 */
function matchIdeLock(locks, cwd) {
  const alive = locks.filter((lock) => typeof lock.pid === "number" && isProcessAlive(lock.pid));
  if (alive.length === 0) return null;

  if (cwd) {
    return (
      alive.find((lock) => lock.workspaceFolders.some((folder) => pathBelongsTo(cwd, folder))) ??
      null
    );
  }

  return alive.length === 1 ? alive[0] : null;
}

/**
 * @typedef {{ pid: number, workspaceFolders: string[] }} IdeLock
 */

/** Read `~/.claude/ide/*.lock` files written by the Claude Code IDE extension. */
function readIdeLocks(ideDir = IDE_DIR) {
  let names;
  try {
    names = readdirSync(ideDir);
  } catch {
    return [];
  }

  /** @type {IdeLock[]} */
  const out = [];
  for (const name of names) {
    if (!name.endsWith(".lock")) continue;
    try {
      const parsed = JSON.parse(readFileSync(join(ideDir, name), "utf8"));
      if (typeof parsed?.pid !== "number") continue;
      const folders = Array.isArray(parsed.workspaceFolders)
        ? parsed.workspaceFolders.filter((f) => typeof f === "string" && f.length > 0)
        : [];
      out.push({ pid: parsed.pid, workspaceFolders: folders });
    } catch {
      // Corrupt or half-written; skip.
    }
  }
  return out;
}

/** Same segment-boundary rule as the extension's `belongsTo`. */
function pathBelongsTo(cwd, folder) {
  if (!cwd || !folder) return false;
  let a = normalizeFsPath(cwd);
  let b = normalizeFsPath(folder);
  if (a === b) return true;
  const prefix = b.endsWith(sep) ? b : b + sep;
  return a.startsWith(prefix);
}

/** Strip Cursor's `/D:/...` Windows cwd shape before resolve. */
function normalizeFsPath(value) {
  let p = value;
  if (process.platform === "win32") {
    p = p.replace(/^[/\\]([A-Za-z]:)/, "$1");
  }
  let out = resolve(p);
  if (process.platform === "win32") out = out.toLowerCase();
  return out;
}

/** `kill(pid, 0)` throws ESRCH for a dead process without signalling it. */
function isProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return /** @type {NodeJS.ErrnoException} */ (error).code === "EPERM";
  }
}

// --- coercion --------------------------------------------------------------

function str(value) {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function num(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
