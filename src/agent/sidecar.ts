/**
 * Pure Cursor Agent sidecar read/merge helpers. The hook bridge writes these;
 * the extension provider and CLI harness read them.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { AgentOperation, CursorAgentLiveState } from "./types.js";

export const AGENT_SIDECAR_VERSION = 1;

export interface AgentSidecar {
  readonly version: number;
  readonly conversationId: string;
  /** Set when this conversation is a worker under another Agent chat. */
  readonly parentConversationId: string | null;
  readonly pid: number | null;
  readonly cwd: string | null;
  readonly model: string | null;
  readonly startedAt: number;
  readonly updatedAt: number;
  readonly operations: readonly AgentOperation[];
}

export function agentSessionsDir(override?: string): string {
  if (override) return override;
  if (process.env.CURSOR2DISCORD_STATE_DIR) {
    return path.join(process.env.CURSOR2DISCORD_STATE_DIR, "agent-sessions");
  }
  return path.join(os.homedir(), ".cursor", "cursor2discord", "agent-sessions");
}

export function parseAgentSidecar(raw: unknown): AgentSidecar | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (o.version !== AGENT_SIDECAR_VERSION) return null;
  if (typeof o.conversationId !== "string" || !o.conversationId) return null;
  if (typeof o.startedAt !== "number" || typeof o.updatedAt !== "number") return null;
  const operations = Array.isArray(o.operations) ? (o.operations as AgentOperation[]) : [];
  return {
    version: AGENT_SIDECAR_VERSION,
    conversationId: o.conversationId,
    parentConversationId:
      typeof o.parentConversationId === "string" && o.parentConversationId
        ? o.parentConversationId
        : null,
    pid: typeof o.pid === "number" ? o.pid : null,
    cwd: typeof o.cwd === "string" ? o.cwd : null,
    model: typeof o.model === "string" ? o.model : null,
    startedAt: o.startedAt,
    updatedAt: o.updatedAt,
    operations,
  };
}

export function readAgentSidecars(dir: string): AgentSidecar[] {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const out: AgentSidecar[] = [];
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    try {
      const parsed = parseAgentSidecar(JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")));
      if (parsed) out.push(parsed);
    } catch {
      // half-written
    }
  }
  return out;
}

export function sidecarToLive(sidecar: AgentSidecar, now: number = Date.now()): CursorAgentLiveState {
  return {
    conversationId: sidecar.conversationId,
    startedAt: sidecar.startedAt,
    model: sidecar.model,
    source: "hooks",
    operations: reapStaleSubagents(sidecar.operations, now),
    updatedAt: sidecar.updatedAt,
  };
}

/** Unlinked workers usually appear within this window of a Task/subagent spawn. */
export const ORPHAN_ADOPT_MS = 2 * 60 * 1000;

/**
 * Worker tool hooks use a new conversation_id while subagentStart/Stop keep the
 * parent id. Merge the most recently active parent family:
 * - explicit children via parentConversationId (ignoring Cursor's self-ref)
 * - same-cwd orphan roots started near a Task/subagent spawn (workers often
 *   omit any parent link on preToolUse) — never absorb a peer Agent chat
 * Drop parent `kind:"subagent"` rows when real child sidecars exist.
 */
export function mergeLiveSidecars(sidecars: readonly AgentSidecar[], now: number = Date.now()): AgentSidecar | null {
  if (sidecars.length === 0) return null;
  const byId = new Map(sidecars.map((s) => [s.conversationId, s]));

  const isRoot = (s: AgentSidecar): boolean => {
    const p = s.parentConversationId;
    // Cursor sets parent_conversation_id === conversation_id on the parent.
    return !p || p === s.conversationId || !byId.has(p);
  };

  const linkedChildOf = (rootId: string, s: AgentSidecar): boolean =>
    !!s.parentConversationId &&
    s.parentConversationId === rootId &&
    s.conversationId !== rootId;

  const spawning = (s: AgentSidecar): boolean =>
    s.operations.some((o) => o.kind === "subagent" || o.tool === "Task");

  const spawnTimes = (root: AgentSidecar): number[] =>
    root.operations
      .filter((o) => o.kind === "subagent" || o.tool === "Task")
      .map((o) => o.since);

  const roots = sidecars.filter(isRoot);
  if (roots.length === 0) return null;

  let best: AgentSidecar[] = [];
  let bestScore = -1;
  for (const root of roots) {
    const linked = sidecars.filter((s) => linkedChildOf(root.conversationId, s));
    const spawns = spawnTimes(root);
    const expectsWorkers = linked.length > 0 || spawns.length > 0;
    const orphans = expectsWorkers
      ? roots.filter((s) => {
          if (s.conversationId === root.conversationId) return false;
          if (!sameCwd(s.cwd, root.cwd)) return false;
          if (s.startedAt <= root.startedAt) return false;
          // A peer chat that itself delegates is never a worker orphan.
          if (spawning(s)) return false;
          // Unlinked workers appear near a Task/subagent spawn on the parent.
          // Without a spawn timestamp (linked-only parent), do not guess.
          return spawns.some(
            (t) => s.startedAt >= t - 1000 && s.startedAt <= t + ORPHAN_ADOPT_MS,
          );
        })
      : [];
    const family = [root, ...linked, ...orphans];
    const score = Math.max(...family.map((s) => s.updatedAt));
    // Prefer fresher activity; on a tie keep the larger family (parent+workers
    // beats a lone worker root that shares the same updatedAt).
    if (score > bestScore || (score === bestScore && family.length > best.length)) {
      bestScore = score;
      best = family;
    }
  }

  const sorted = [...best].sort((a, b) => a.startedAt - b.startedAt);
  const primary = sorted[0];
  if (!primary) return null;
  const childIds = new Set(
    best.filter((s) => s.conversationId !== primary.conversationId).map((s) => s.conversationId),
  );
  const ops = new Map<string, AgentOperation>();
  let updatedAt = primary.updatedAt;
  let model = primary.model;
  for (const s of sorted) {
    updatedAt = Math.max(updatedAt, s.updatedAt);
    if (s.model) model = s.model;
    for (const op of s.operations) {
      if (s.conversationId === primary.conversationId && childIds.size > 0 && op.kind === "subagent") {
        continue;
      }
      ops.set(op.id, op);
    }
  }
  return {
    version: AGENT_SIDECAR_VERSION,
    conversationId: primary.conversationId,
    parentConversationId:
      primary.parentConversationId === primary.conversationId
        ? null
        : primary.parentConversationId,
    pid: primary.pid,
    cwd: primary.cwd,
    model,
    startedAt: primary.startedAt,
    updatedAt,
    operations: reapStaleSubagents([...ops.values()], now),
  };
}

function sameCwd(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  return norm(a) === norm(b);
}

/** Background Tasks often never emit subagentStop — drop aged worker rows. */
export const SUBAGENT_STALE_MS = 5 * 60 * 1000;

export function reapStaleSubagents(
  operations: readonly AgentOperation[],
  now: number,
  ttlMs: number = SUBAGENT_STALE_MS,
): AgentOperation[] {
  return operations.filter((op) => {
    if (op.kind !== "subagent") return true;
    return now - op.since <= ttlMs;
  });
}

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Cursor hook parents are not a stable session process, so sidecars usually
 * carry `pid: null` and liveness is `updatedAt`-based. If a pid is present
 * (tests / future writers), require it to be alive *and* not stale — a live
 * IDE pid must not keep a finished conversation visible forever.
 */
const STALE_MS = 30 * 60 * 1000;

export function isAgentSidecarLive(sidecar: AgentSidecar, now: number): boolean {
  if (now - sidecar.updatedAt > STALE_MS) return false;
  if (typeof sidecar.pid === "number") return isProcessAlive(sidecar.pid);
  return true;
}
