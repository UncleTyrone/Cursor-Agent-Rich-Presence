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

export function sidecarToLive(sidecar: AgentSidecar): CursorAgentLiveState {
  return {
    conversationId: sidecar.conversationId,
    startedAt: sidecar.startedAt,
    model: sidecar.model,
    source: "hooks",
    operations: sidecar.operations,
    updatedAt: sidecar.updatedAt,
  };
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
