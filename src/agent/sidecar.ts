/**
 * Pure Cursor Agent sidecar read/merge helpers. The hook bridge writes these;
 * the extension provider and CLI harness read them.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { belongsTo } from "../util/paths.js";
import { isTaskPlaceholder, type AgentOperation, type CursorAgentLiveState } from "./types.js";

export { isTaskPlaceholder };
export const AGENT_SIDECAR_VERSION = 1;

function isValidOperation(value: unknown): value is AgentOperation {
  if (!value || typeof value !== "object") return false;
  const o = value as Record<string, unknown>;
  return typeof o.id === "string" && typeof o.kind === "string" && typeof o.since === "number";
}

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
  /**
   * Set by mergeLiveSidecars: how many co-spawned agents belong in the party.
   * Disk sidecars omit this; live state uses it for Discord "N agents".
   */
  readonly partyCount?: number;
}

export function agentSessionsDir(override?: string): string {
  if (override) return override;
  if (process.env.CURSOR_AGENT_RP_STATE_DIR) {
    return path.join(process.env.CURSOR_AGENT_RP_STATE_DIR, "agent-sessions");
  }
  // Legacy envs from prior package names.
  if (process.env.CURSOR_DISCORD_RP_STATE_DIR) {
    return path.join(process.env.CURSOR_DISCORD_RP_STATE_DIR, "agent-sessions");
  }
  if (process.env.CURSOR_ULTIMATE_RP_STATE_DIR) {
    return path.join(process.env.CURSOR_ULTIMATE_RP_STATE_DIR, "agent-sessions");
  }
  return path.join(os.homedir(), ".cursor", "cursor-agent-rich-presence", "agent-sessions");
}

export function parseAgentSidecar(raw: unknown): AgentSidecar | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (o.version !== AGENT_SIDECAR_VERSION) return null;
  if (typeof o.conversationId !== "string" || !o.conversationId) return null;
  if (typeof o.startedAt !== "number" || typeof o.updatedAt !== "number") return null;
  const operations = Array.isArray(o.operations)
    ? (o.operations.filter(isValidOperation) as AgentOperation[])
    : [];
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
  const operations = reapStaleSubagents(sidecar.operations, now);
  return {
    conversationId: sidecar.conversationId,
    startedAt: sidecar.startedAt,
    model: sidecar.model,
    source: "hooks",
    operations,
    updatedAt: sidecar.updatedAt,
    partyCount: sidecar.partyCount ?? Math.max(1, operations.length),
  };
}

/**
 * @deprecated Kept for tests — party clustering no longer uses a tight
 * updatedAt window (agents sleep between tools and fell out of the party).
 */
export const PARALLEL_CLUSTER_MS = 3_000;
/**
 * Task/Composer workers from one spawn share a start window. Keep tight so two
 * Agent chats opened a minute apart in the same folder never form a false party.
 * Once co-spawned, stay clustered while each family is still tool-busy — do not
 * require fresh updatedAt (sleeps between Write/Grep dropped the party count).
 */
export const PARALLEL_SPAWN_MS = 15_000;
/**
 * No hook traffic this long ⇒ sidecar not live (except long Shells).
 * Task workers often skip `stop`. Must stay above between-tool sleeps (~8s).
 */
export const AGENT_ABANDONED_RUNNING_MS = 20_000;
/**
 * Whole merged party quiet this long ⇒ strip leftover Write/Read and return
 * null (editing). Live Shells stay (between-tool sleep). Mid-turn thinking with
 * no leftover file tools also stays (solo or parallel) — models think >2s
 * without hooks; a solo-only keep flashed Editing on multi-agent replies.
 */
export const PARTY_QUIET_CLEAR_MS = 2_000;

function pickBestFamily(
  families: readonly (readonly AgentSidecar[])[],
  now: number,
): AgentSidecar[] {
  let best: AgentSidecar[] = [];
  let bestScore = -1;
  let bestPresence = -1;
  for (const family of families) {
    const presence = familyPresence(family, now);
    const score = Math.max(...family.map((s) => s.updatedAt));
    const primaryId = family.map((s) => s.conversationId).sort()[0] ?? "";
    const bestPrimaryId = best.map((s) => s.conversationId).sort()[0] ?? "";
    if (
      presence > bestPresence ||
      (presence === bestPresence && score > bestScore) ||
      (presence === bestPresence && score === bestScore && family.length > best.length) ||
      (presence === bestPresence &&
        score === bestScore &&
        family.length === best.length &&
        primaryId < bestPrimaryId)
    ) {
      bestPresence = presence;
      bestScore = score;
      best = [...family];
    }
  }
  return best;
}

/**
 * Presence rank for family selection: 2 = running/worker tools, 1 = thinking,
 * 0 = empty / Tab / Task placeholders. Thinking must beat a fresher empty or
 * Task-only sessionStart so mid-turn work is not blanked by "delegating…".
 */
function familyPresence(family: readonly AgentSidecar[], now: number): number {
  let rank = 0;
  for (const s of family) {
    for (const o of reapStaleSubagents(s.operations, now)) {
      // Tab / Task placeholders are not Agent work — never displace thinking/tools.
      if (o.category === "tab" || isTaskPlaceholder(o)) continue;
      if (o.phase === "running" || (o.tool != null && o.phase !== "thinking")) {
        rank = Math.max(rank, 2);
      } else if (o.phase === "thinking" || o.category === "thinking") {
        rank = Math.max(rank, 1);
      }
    }
  }
  return rank;
}

/**
 * Walk parentConversationId to a family key. Missing parents (stale/reaped) still
 * group siblings that share the same parent id. Self-refs stop at self.
 */
function familyKey(s: AgentSidecar, byId: Map<string, AgentSidecar>): string {
  const seen = new Set<string>();
  let cur: AgentSidecar = s;
  for (;;) {
    if (seen.has(cur.conversationId)) return cur.conversationId;
    seen.add(cur.conversationId);
    const p = cur.parentConversationId;
    if (!p || p === cur.conversationId) return cur.conversationId;
    const parent = byId.get(p);
    if (!parent) return p;
    cur = parent;
  }
}

/**
 * Worker tool hooks use a new conversation_id while subagentStart/Stop keep the
 * parent id. Merge via explicit parent links (transitive), including siblings
 * whose parent sidecar is gone.
 *
 * Cursor Task / Composer workers often omit parent_conversation_id entirely —
 * each worker is its own family. Picking a single winner made Discord always
 * show "1 agent". When multiple families have real tool work, combine them.
 *
 * Prefer running work, then thinking, over a fresher empty sessionStart.
 * Drop Task placeholders when real child/worker tools exist; keep kind:subagent Shell/Read.
 */
export function mergeLiveSidecars(sidecars: readonly AgentSidecar[], now: number = Date.now()): AgentSidecar | null {
  if (sidecars.length === 0) return null;
  const byId = new Map(sidecars.map((s) => [s.conversationId, s]));

  const groups = new Map<string, AgentSidecar[]>();
  for (const s of sidecars) {
    const key = familyKey(s, byId);
    const list = groups.get(key);
    if (list) list.push(s);
    else groups.set(key, [s]);
  }

  const families = [...groups.values()];
  // Running tools (2) and mid-turn thinking (1). THE BUG: requiring >=2 dropped
  // co-spawned workers that were briefly "thinking" between tools, so Discord
  // flapped 3→1/2 agents and flashed Editing while the next Task was spawning.
  const toolBusy = families.filter((f) => familyPresence(f, now) >= 2);
  const active = families.filter((f) => familyPresence(f, now) >= 1);
  let best: AgentSidecar[] = [];

  const clusterBySpawn = (pool: readonly (readonly AgentSidecar[])[]): AgentSidecar[] => {
    if (pool.length === 0) return [];
    const freshestStart = Math.max(...pool.map((f) => Math.max(...f.map((s) => s.startedAt))));
    const cluster = pool.filter((f) => {
      const maxStarted = Math.max(...f.map((s) => s.startedAt));
      return freshestStart - maxStarted <= PARALLEL_SPAWN_MS;
    });
    return cluster.length > 1 ? cluster.flat() : [];
  };

  // Quiet leftover Write/Read still rank as toolBusy. Prefer chats that started
  // after those leftovers went quiet — including when the newcomer itself is
  // now toolBusy — but only when every legacy peer is quiet. A between-tool
  // sleep on one co-spawned worker must not hand Discord to a newer chat.
  // In-flight Shell/MCP (hooks silent, still phase:running) are not leftovers.
  const familyHasLongRunning = (f: readonly AgentSidecar[]): boolean =>
    f.some((s) => reapStaleSubagents(s.operations, now).some(isLongRunningOp));
  const familyHookQuiet = (f: readonly AgentSidecar[]): boolean =>
    now - Math.max(...f.map((s) => s.updatedAt)) >= PARTY_QUIET_CLEAR_MS;
  const quietToolBusy = toolBusy.filter(
    (f) => familyHookQuiet(f) && !familyHasLongRunning(f),
  );
  const quietLeftoverLastActive =
    quietToolBusy.length > 0
      ? Math.max(...quietToolBusy.flatMap((f) => f.map((s) => s.updatedAt)))
      : 0;
  const postQuietCandidates =
    quietToolBusy.length > 0
      ? active.filter((f) => {
          if (quietToolBusy.includes(f)) return false;
          const maxStarted = Math.max(...f.map((s) => s.startedAt));
          return maxStarted >= quietLeftoverLastActive + PARTY_QUIET_CLEAR_MS;
        })
      : [];
  const legacyActive = active.filter((f) => !postQuietCandidates.includes(f));
  const legacyAllQuiet =
    legacyActive.length > 0 &&
    legacyActive.every((f) => familyHookQuiet(f) && !familyHasLongRunning(f));
  const postQuietActive =
    postQuietCandidates.length > 0 && legacyAllQuiet ? postQuietCandidates : [];

  const pickFromPool = (
    poolTool: readonly (readonly AgentSidecar[])[],
    poolActive: readonly (readonly AgentSidecar[])[],
  ): AgentSidecar[] => {
    if (poolTool.length >= 1 && poolActive.length > 1) {
      const linked = poolActive.filter((f) => f.length > 1);
      const singletons = poolActive.filter((f) => f.length === 1);
      if (linked.length > 0) {
        const linkedTool = linked.filter((f) => familyPresence(f, now) >= 2);
        const linkedBest = pickBestFamily(linkedTool.length > 0 ? linkedTool : linked, now);
        const linkedLatest = Math.max(...linkedBest.map((s) => s.startedAt));
        const linkedLastActive = Math.max(...linkedBest.map((s) => s.updatedAt));
        const linkedQuiet =
          now - linkedLastActive >= PARTY_QUIET_CLEAR_MS &&
          !familyHasLongRunning(linkedBest);
        const extras = singletons.filter((f) => {
          const s = f[0]!;
          if (Math.abs(linkedLatest - s.startedAt) > PARALLEL_SPAWN_MS) return false;
          // Same post-quiet gate for linked leftovers + new empty/thinking chat.
          if (
            linkedQuiet &&
            familyPresence(f, now) < 2 &&
            s.startedAt >= linkedLastActive + PARTY_QUIET_CLEAR_MS
          ) {
            return false;
          }
          return true;
        });
        return extras.length > 0 ? [...linkedBest, ...extras.flat()] : linkedBest;
      }
      const anchor = clusterBySpawn(poolTool);
      const anchorStarts =
        anchor.length > 0
          ? anchor.map((s) => s.startedAt)
          : poolTool.map((f) => Math.max(...f.map((s) => s.startedAt)));
      const freshestToolStart = Math.max(...anchorStarts);
      const clustered = poolActive.filter((f) => {
        const maxStarted = Math.max(...f.map((s) => s.startedAt));
        return Math.abs(freshestToolStart - maxStarted) <= PARALLEL_SPAWN_MS;
      });
      return clustered.length > 1 ? clustered.flat() : pickBestFamily(poolTool, now);
    }
    if (poolTool.length === 1) return [...poolTool[0]!];
    if (poolActive.length > 1) {
      const clustered = clusterBySpawn(poolActive);
      return clustered.length > 0 ? clustered : pickBestFamily(poolActive, now);
    }
    return pickBestFamily(poolActive.length > 0 ? poolActive : families, now);
  };

  if (postQuietActive.length > 0) {
    // Ignore finished leftovers; select among the newer chat(s) only.
    const postTool = postQuietActive.filter((f) => familyPresence(f, now) >= 2);
    best = pickFromPool(postTool, postQuietActive);
  } else {
    best = pickFromPool(toolBusy, active);
  }
  if (best.length === 0) return null;

  // THE BUG: Task workers often sit empty / Task-placeholder until their first
  // tool. They were invisible to `active`, so a quiet first agent cleared to
  // null → Discord flashed Editing instead of "2 agents" while peers spawned.
  {
    const inBest = new Set(best.map((s) => s.conversationId));
    const anchorStart = Math.max(...best.map((s) => s.startedAt));
    const bestLastActive = Math.max(...best.map((s) => s.updatedAt));
    const spawnExtras: AgentSidecar[] = [];
    for (const f of families) {
      if (f.some((s) => inBest.has(s.conversationId))) continue;
      const maxStarted = Math.max(...f.map((s) => s.startedAt));
      if (
        Math.abs(anchorStart - maxStarted) > PARALLEL_SPAWN_MS ||
        now - maxStarted > PARALLEL_SPAWN_MS
      ) {
        continue;
      }
      // Empty / thinking-only newcomers must not join a leftover party that
      // already went quiet — that re-latched stale Write (and mid-turn thinking
      // demotions) for ~15s. Co-spawned peers start while the party is active.
      if (
        familyPresence(f, now) < 2 &&
        maxStarted >= bestLastActive + PARTY_QUIET_CLEAR_MS
      ) {
        continue;
      }
      // Symmetric: quiet leftover tool peers must not latch onto a newer chat
      // that we already preferred over them (post-quiet thinking / tools).
      const fLastActive = Math.max(...f.map((s) => s.updatedAt));
      const bestEarliestStart = Math.min(...best.map((s) => s.startedAt));
      if (
        now - fLastActive >= PARTY_QUIET_CLEAR_MS &&
        maxStarted < bestEarliestStart
      ) {
        continue;
      }
      spawnExtras.push(...f);
    }
    if (spawnExtras.length > 0) best = [...best, ...spawnExtras];
  }

  const sortedRaw = [...best].sort((a, b) => a.startedAt - b.startedAt);
  // Demote quiet leftovers only when a sibling still has live presence (thinking
  // or tools). Whole-party quiet → leave Write/Read for partyQuiet → editing.
  // Solo past spawn grace → demote so CLI mid-reply stays thinking, not Editing.
  // Solo inside spawn grace → keep Write so Task spawn does not flash Editing.
  const hasFreshBusyPeer = sortedRaw.some(
    (s) => now - s.updatedAt <= PARTY_QUIET_CLEAR_MS && familyPresence([s], now) >= 1,
  );
  const aloneInSpawnGrace =
    sortedRaw.length === 1 && now - (sortedRaw[0]?.startedAt ?? 0) <= PARALLEL_SPAWN_MS;
  const sorted = sortedRaw.map((s) => {
    if (aloneInSpawnGrace) return s;
    if (hasFreshBusyPeer || sortedRaw.length === 1) return expireQuietShortTools(s, now);
    return s;
  });
  // Prefer a real root sidecar as primary when the family key is a missing parent.
  const primary =
    sorted.find((s) => {
      const p = s.parentConversationId;
      return !p || p === s.conversationId;
    }) ?? sorted[0];
  if (!primary) return null;
  // Real tool work includes kind:subagent Shell/Read — only Task placeholders are noise.
  const hasRealToolWork = sorted.some((s) =>
    reapStaleSubagents(s.operations, now).some(
      (o) =>
        o.category !== "tab" &&
        !isTaskPlaceholder(o) &&
        (o.phase === "running" || (o.tool != null && o.phase !== "thinking")),
    ),
  );
  const isThinkingOp = (o: AgentOperation): boolean =>
    o.phase === "thinking" || o.category === "thinking";
  const hasThinking = sorted.some((s) =>
    reapStaleSubagents(s.operations, now).some(isThinkingOp),
  );
  // One thinking headline: prefer primary, else the freshest sidecar that still thinks.
  // Do not require primary — Task-only parents with stop'd workers would merge to zero ops.
  let thinkingSourceId: string | null = null;
  if (hasThinking) {
    if (reapStaleSubagents(primary.operations, now).some(isThinkingOp)) {
      thinkingSourceId = primary.conversationId;
    } else {
      let bestAt = -1;
      for (const s of sorted) {
        if (
          reapStaleSubagents(s.operations, now).some(isThinkingOp) &&
          s.updatedAt >= bestAt
        ) {
          bestAt = s.updatedAt;
          thinkingSourceId = s.conversationId;
        }
      }
    }
  }
  const ops = new Map<string, AgentOperation>();
  let updatedAt = primary.updatedAt;
  let model = primary.model;
  for (const s of sorted) {
    updatedAt = Math.max(updatedAt, s.updatedAt);
    if (s.model) model = s.model;
    for (const op of s.operations) {
      if (hasRealToolWork) {
        // Busy: drop Task placeholders and thinking from the focus card; party
        // size uses partyCount (sidecar membership) so mid-turn thinkers still
        // count without polluting rotation.
        if (isTaskPlaceholder(op)) continue;
        if (isThinkingOp(op)) continue;
      } else {
        // Idle: keep Task-only visibility (delegating before workers emit tools).
        // Prefer a thinking headline over leftover "delegating" once stop has fired.
        if (hasThinking && isTaskPlaceholder(op)) continue;
        if (isThinkingOp(op) && s.conversationId !== thinkingSourceId) continue;
      }
      ops.set(op.id, op);
    }
  }

  let operations = reapStaleSubagents([...ops.values()], now);
  // THE AHA (live disk after parallel "DONE"):
  //   writer: phase:running Write, searcher: phase:running Read, shell: thinking
  //   — all hooks quiet. Workers skip stop, short tools keep phase:running.
  // Old quiet-clear stripped Write/Read from the focus card but still counted
  // those peers + kept thinkingAlive → Discord hung on "3 agents" ~5–10s.
  //
  // Fix: when the whole party is quiet, only an in-flight Shell keeps it
  // (between-tool sleep). Leftover Write/Read clear to editing.
  // Exception: mid-turn thinking with no leftover file tools must stay for
  // every agent in the party — LLMs think >2s without hooks; a solo-only gate
  // flashed Editing and dropped "N agents" while parallel agents were still
  // mid-reply. Mid-spawn empty/lone peers still get a brief keep.
  // Only empty peers already in this party (co-spawned). A brand-new Agent
  // sessionStart elsewhere in the workspace must not latch a finished party's
  // leftover Write through the quiet-clear window.
  const pendingEmptyPeer = sorted.some(
    (s) =>
      now - s.startedAt <= PARALLEL_SPAWN_MS && familyPresence([s], now) === 0,
  );
  const aloneInSpawnWindow =
    sorted.length === 1 && now - (sorted[0]?.startedAt ?? 0) <= PARALLEL_SPAWN_MS;
  const partyQuiet = now - updatedAt > PARTY_QUIET_CLEAR_MS;
  let quietMidTurnThinkers = 0;
  if (partyQuiet) {
    operations = operations.filter((o) => isLongRunningOp(o));
    if (operations.length === 0) {
      const thinkingSidecars = !hasRealToolWork
        ? sorted.filter((s) =>
            reapStaleSubagents(s.operations, now).some(isThinkingOp),
          )
        : [];
      if (thinkingSidecars.length > 0) {
        quietMidTurnThinkers = thinkingSidecars.length;
        // One thinking headline (prefer primary / freshest); partyCount keeps N.
        const source =
          thinkingSidecars.find((s) => s.conversationId === thinkingSourceId) ??
          thinkingSidecars[0]!;
        operations = reapStaleSubagents(source.operations, now).filter(isThinkingOp);
      } else if (pendingEmptyPeer || aloneInSpawnWindow) {
        const keep =
          sorted
            .flatMap((s) => reapStaleSubagents(s.operations, now))
            .find(
              (o) =>
                o.category !== "tab" &&
                !isTaskPlaceholder(o) &&
                (o.phase === "running" || o.tool != null),
            ) ?? null;
        if (keep) operations = [keep];
        else return null;
      } else {
        return null;
      }
    }
  }

  // Quiet party size = live Shell/MCP, else mid-turn thinkers, else spawn keep.
  // Never count quiet leftover Write/Read peers — that was the hang.
  const partyCount = partyQuiet
    ? sorted.filter((s) =>
        reapStaleSubagents(s.operations, now).some(isLongRunningOp),
      ).length ||
      quietMidTurnThinkers ||
      (operations.length > 0 ? 1 : 0)
    : sorted.filter(
        (s) =>
          familyPresence([s], now) >= 1 ||
          (now - s.startedAt <= PARALLEL_SPAWN_MS && familyPresence([s], now) === 0),
      ).length;

  return {
    version: AGENT_SIDECAR_VERSION,
    conversationId: primary.conversationId,
    parentConversationId:
      primary.parentConversationId === primary.conversationId
        ? null
        : primary.parentConversationId && !byId.has(primary.parentConversationId)
          ? null
          : primary.parentConversationId,
    pid: primary.pid,
    cwd: primary.cwd,
    model,
    startedAt: primary.startedAt,
    updatedAt,
    operations,
    partyCount: Math.max(1, partyCount),
  };
}

/**
 * Task placeholders often never emit subagentStop. Keep them briefly so a
 * spawn can link to workers, then drop — otherwise Discord parks on
 * "delegating…" for minutes while nothing is happening.
 */
export const SUBAGENT_STALE_MS = 20_000;
/** Tab completions are momentary — do not hold Agent presence for 30m. */
export const TAB_STALE_MS = 15_000;
/**
 * Writes/edits can sit on the card until the next tool. Abandoned Bugbot
 * sessions often skip `stop`/`postToolUse` and leave `phase:"running"` forever.
 */
export const RUNNING_TOOL_STALE_MS = 90_000;
/**
 * Reads/greps finish in seconds. A short TTL stops a stack of finished Reads
 * from rotating through Discord while the agent has moved on to writing.
 */
export const RUNNING_READ_STALE_MS = 25_000;
/** Shell/MCP can legitimately run for a long time without further hooks. */
export const RUNNING_SHELL_STALE_MS = 30 * 60 * 1000;
/**
 * Mid-turn thinking/responding (postToolUse / afterAgent*). `stop` clears
 * between turns, so this only bounds abandoned sidecars — keep it long enough
 * for a long generation (30s was dropping mid-response to editing).
 */
export const THINKING_STALE_MS = 10 * 60 * 1000;

function runningStaleLimitMs(op: AgentOperation): number {
  if (op.category === "shell" || op.tool === "Shell" || op.tool === "Bash") {
    return RUNNING_SHELL_STALE_MS;
  }
  if (op.category === "mcp" || (op.tool != null && /^mcp:/i.test(op.tool))) {
    return RUNNING_SHELL_STALE_MS;
  }
  if (
    op.category === "read" ||
    op.category === "search" ||
    op.tool === "Read" ||
    op.tool === "Grep" ||
    op.tool === "Glob" ||
    op.tool === "WebSearch" ||
    op.tool === "WebFetch"
  ) {
    return RUNNING_READ_STALE_MS;
  }
  return RUNNING_TOOL_STALE_MS;
}

export function reapStaleSubagents(
  operations: readonly AgentOperation[],
  now: number,
  ttlMs: number = SUBAGENT_STALE_MS,
  tabTtlMs: number = TAB_STALE_MS,
): AgentOperation[] {
  return operations.filter((op) => {
    if (op.category === "tab") return now - op.since <= tabTtlMs;
    // Real kind:subagent Shell/Read must not vanish mid-run. All Task placeholders
    // (main or sub) age out — background Tasks often skip stop and would otherwise
    // hold "delegating…" until the 6h sidecar TTL.
    if (isTaskPlaceholder(op)) return now - op.since <= ttlMs;
    if (op.phase === "running" && now - op.since > runningStaleLimitMs(op)) return false;
    // Between-turn "thinking" is not active work — drop quickly if anything
    // still writes it (legacy bridges / older sidecars on disk).
    if (
      (op.phase === "thinking" || op.category === "thinking") &&
      now - op.since > THINKING_STALE_MS
    ) {
      return false;
    }
    return true;
  });
}

/**
 * Keep sidecars in the active workspace folder, plus linked workers whose parent
 * (transitively) belongs — workers often have null/foreign cwd.
 * No folder → nothing (sidecars are global; never adopt every project's Agent).
 */
function workspaceFolders(
  folder: string | readonly string[] | undefined,
): readonly string[] {
  if (!folder) return [];
  return typeof folder === "string" ? [folder] : folder;
}

function cwdInFolders(
  cwd: string | null | undefined,
  folders: readonly string[],
): boolean {
  return folders.some((f) => belongsTo(cwd, f));
}

export function filterAgentSidecarsForWorkspace(
  sidecars: readonly AgentSidecar[],
  folder: string | readonly string[] | undefined,
): AgentSidecar[] {
  const folders = workspaceFolders(folder);
  if (folders.length === 0) return [];
  const byId = new Map(sidecars.map((s) => [s.conversationId, s]));
  // Missing cwd is not "every workspace" (same as Claude). Bridge should set cwd
  // from workspace_roots; null-cwd roots stay invisible rather than leak cross-project.
  // Multi-root: match any workspace folder (active-editor-only dropped other roots).
  const rooted = new Set(
    sidecars.filter((s) => cwdInFolders(s.cwd, folders)).map((s) => s.conversationId),
  );
  return sidecars.filter((s) => {
    if (rooted.has(s.conversationId)) return true;
    let pid = s.parentConversationId;
    const seen = new Set<string>();
    while (pid && !seen.has(pid)) {
      seen.add(pid);
      if (rooted.has(pid)) return true;
      const parent = byId.get(pid);
      if (!parent) {
        // Parent file gone / not live. Keep in-folder cwd. Null-cwd orphans only
        // if a sibling with in-folder cwd shares the same missing parent — never
        // adopt every project's null-cwd workers into this workspace.
        if (cwdInFolders(s.cwd, folders)) return true;
        if (!s.cwd && s.parentConversationId) {
          return sidecars.some(
            (o) =>
              o.conversationId !== s.conversationId &&
              o.parentConversationId === s.parentConversationId &&
              cwdInFolders(o.cwd, folders),
          );
        }
        return false;
      }
      if (cwdInFolders(parent.cwd, folders)) return true;
      pid = parent.parentConversationId;
    }
    return false;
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
 * carry `pid: null` and liveness is `updatedAt`-based.
 *
 * Hard cap stays generous for long shells. Separately, if nothing has hooked
 * recently *and* reap cleared every running op, the sidecar is idle noise —
 * drop it so Discord can fall back to editing instead of a dead "reading …".
 */
const STALE_MS = 6 * 60 * 60 * 1000;
/** No hook traffic for this long + no live running op → not an active Agent. */
export const AGENT_HOOK_IDLE_MS = 3 * 60 * 1000;

/** Shell / Bash / MCP — long-running; keep through quiet gaps like the bridge. */
function isLongRunningOp(op: AgentOperation): boolean {
  if (op.phase !== "running") return false;
  if (op.category === "shell" || op.tool === "Shell" || op.tool === "Bash") return true;
  if (op.category === "mcp" || (op.tool != null && /^mcp:/i.test(op.tool))) return true;
  return false;
}

function isShortRunningTool(op: AgentOperation): boolean {
  if (isTaskPlaceholder(op) || op.category === "tab") return false;
  if (op.phase === "thinking" || op.category === "thinking") return false;
  if (isLongRunningOp(op)) return false;
  return op.phase === "running" || op.tool != null;
}

/**
 * When a sidecar has been quiet past PARTY_QUIET_CLEAR_MS, leftover short tools
 * from postToolUse-keep / skipped stop become thinking — otherwise a sibling
 * with fresh thinking keeps party updatedAt hot and stale Write owns the card.
 * Threshold matches partyQuiet so solo mid-reply becomes thinking (kept) instead
 * of Editing at the same quiet gap.
 */
function expireQuietShortTools(s: AgentSidecar, now: number): AgentSidecar {
  if (now - s.updatedAt <= PARTY_QUIET_CLEAR_MS) return s;
  let changed = false;
  const operations = s.operations.map((o) => {
    if (!isShortRunningTool(o)) return o;
    changed = true;
    return {
      ...o,
      tool: null,
      verb: "thinking",
      target: null,
      phase: "thinking" as const,
      category: "thinking" as const,
      since: Math.max(o.since, s.updatedAt),
    };
  });
  return changed ? { ...s, operations } : s;
}

export function isAgentSidecarLive(sidecar: AgentSidecar, now: number): boolean {
  if (now - sidecar.updatedAt > STALE_MS) return false;
  if (typeof sidecar.pid === "number" && !isProcessAlive(sidecar.pid)) return false;

  const quietFor = now - sidecar.updatedAt;
  const ops = reapStaleSubagents(sidecar.operations, now);

  // Finished Task workers skip `stop` and leave phase:"running" Write/Read.
  // After a quiet gap (longer than between-tool sleeps), drop the sidecar so
  // Discord returns to editing — unless Shell/MCP is still in flight.
  if (quietFor > AGENT_ABANDONED_RUNNING_MS) {
    if (ops.some(isLongRunningOp)) return true;
    return false;
  }

  if (ops.some((o) => o.phase === "running")) return true;
  if (ops.some((o) => o.phase === "thinking" || o.category === "thinking")) return true;
  if (quietFor > AGENT_HOOK_IDLE_MS) return false;
  return true;
}
