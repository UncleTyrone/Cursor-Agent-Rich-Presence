/** Re-export for the hook bridge without pulling Node fs. */
export type { AgentOperation, ActivityCategory } from "./types.js";
export { categoryForTool, verbForTool } from "./types.js";

export interface AgentSidecarLike {
  readonly version: number;
  readonly conversationId: string;
  readonly parentConversationId: string | null;
  readonly pid: number | null;
  readonly cwd: string | null;
  readonly model: string | null;
  readonly startedAt: number;
  readonly updatedAt: number;
  readonly operations: readonly import("./types.js").AgentOperation[];
}
