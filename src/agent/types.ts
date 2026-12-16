/**
 * Shared shapes for Cursor Agent (and parallel-op) presence. vscode-free so
 * bridges, providers, and the CLI scenario runner share one contract.
 */

export type AgentOpKind = "main" | "subagent";
export type AgentPhase = "running" | "thinking" | "failed";

export interface AgentOperation {
  readonly id: string;
  readonly parentId: string | null;
  readonly kind: AgentOpKind;
  readonly tool: string | null;
  readonly verb: string;
  readonly target: string | null;
  readonly phase: AgentPhase;
  readonly since: number;
  readonly model: string | null;
  /** Tool category for granular show toggles. */
  readonly category: ActivityCategory;
}

export type ActivityCategory =
  | "shell"
  | "read"
  | "write"
  | "search"
  | "mcp"
  | "task"
  | "tab"
  | "thinking"
  | "other";

export interface CursorAgentLiveState {
  readonly conversationId: string;
  readonly startedAt: number;
  readonly model: string | null;
  /** hooks = authoritative instrumentation; heuristic = edit-shape fallback. */
  readonly source: "hooks" | "heuristic";
  readonly operations: readonly AgentOperation[];
  readonly updatedAt: number;
  /**
   * Co-spawned agent sidecars still in the party (running or mid-turn thinking).
   * Prefer this over `operations.length` for Discord "N agents" — thinking peers
   * are dropped from ops for focus but must still count.
   */
  readonly partyCount: number;
}

/** Map a tool / event name to a toggle category. */
export function categoryForTool(tool: string | null | undefined, event?: string): ActivityCategory {
  if (event === "afterAgentThought" || event === "stop" || (!tool && event === "Stop")) {
    return "thinking";
  }
  if (event === "beforeMCPExecution" || event === "afterMCPExecution") return "mcp";
  if (!tool) return "other";
  const t = tool.toLowerCase();
  // Prefix only — matches bridge.mjs categoryFor (not includes("mcp")).
  if (t.startsWith("mcp")) return "mcp";
  if (t === "shell" || t === "bash") return "shell";
  // Match bridge.mjs: TabRead/TabWrite answer to activity.tab, not read/write.
  if (t.includes("tab")) return "tab";
  if (t === "read") return "read";
  if (t === "write" || t === "edit" || t === "strreplace" || t === "notebookedit") {
    return "write";
  }
  if (t === "grep" || t === "glob" || t === "websearch" || t === "webfetch") return "search";
  if (t === "task") return "task";
  return "other";
}

/** Task / subagentStart spawn rows — not real tool work worth headlining. */
export function isTaskPlaceholder(op: {
  readonly tool?: string | null;
  readonly category?: string;
}): boolean {
  return op.tool === "Task" || op.category === "task";
}

export function verbForTool(tool: string | null): string {
  if (!tool) return "thinking";
  const map: Record<string, string> = {
    Edit: "editing",
    Write: "writing",
    StrReplace: "editing",
    NotebookEdit: "editing",
    Read: "reading",
    Shell: "running a command",
    Bash: "running a command",
    Task: "delegating",
    WebFetch: "reading the web",
    WebSearch: "searching the web",
    Grep: "searching",
    Glob: "looking for files",
    TodoWrite: "updating the plan",
    TabRead: "reading",
    TabWrite: "editing",
  };
  if (map[tool]) return map[tool]!;
  if (tool.startsWith("MCP:") || tool.startsWith("mcp:")) return "using MCP";
  return "working";
}
