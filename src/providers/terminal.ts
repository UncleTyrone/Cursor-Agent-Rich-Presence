import * as vscode from "vscode";
import type { Config } from "../config.js";
import type { Store } from "../state.js";
import { matchesCommand, nameMatchesCommand } from "../util/cmdline.js";
import { log } from "../log.js";

/**
 * Claude Code sessions in the integrated terminal.
 *
 * `onDidStartTerminalShellExecution` (stable since VS Code 1.93) reports the
 * command line of every terminal command — real instrumentation, not a
 * heuristic. Cursor's API baseline may predate it, so it is feature-detected
 * with a terminal-name fallback.
 *
 * Panel (VS Code/Cursor extension) sessions are covered by plugin sidecars via
 * `ClaudeSessionProvider` — not by `~/.claude/ide/*.lock`, which lives for the
 * whole IDE lifetime and would falsely pin Discord on Claude Code.
 *
 * Any shell execution (not only `claude`) refreshes `lastInputAt` for the
 * whole run, so a long `npm run typecheck` does not flash Idle mid-command.
 *
 * Privacy: the command line is parsed in memory, never stored, never logged
 * above trace, never sent to Discord. Only a count and a timestamp leave here.
 */

const POLL_MS = 5_000;
/** Keep Idle from winning while a terminal command is still executing. */
const ACTIVITY_SWEEP_MS = 5_000;

interface Session {
  readonly startedAt: number;
}

export class TerminalProvider implements vscode.Disposable {
  private readonly disposables: vscode.Disposable[] = [];
  private readonly sessions = new Map<vscode.Terminal, Session>();
  /** Terminals with an in-flight shell execution (any command). */
  private readonly busy = new Set<vscode.Terminal>();
  private pollTimer: NodeJS.Timeout | undefined;
  private activityTimer: NodeJS.Timeout | undefined;
  private usingFallback = false;

  constructor(
    private readonly store: Store,
    private config: Config,
  ) {
    this.disposables.push(
      vscode.window.onDidCloseTerminal((terminal) => {
        this.busy.delete(terminal);
        if (this.sessions.delete(terminal)) this.commit();
        this.syncPolling();
        this.syncActivitySweep();
      }),
      vscode.window.onDidOpenTerminal(() => this.syncPolling()),
    );

    const start = vscode.window.onDidStartTerminalShellExecution;
    const end = vscode.window.onDidEndTerminalShellExecution;

    if (typeof start === "function" && typeof end === "function") {
      this.disposables.push(
        start((event) => this.onStart(event)),
        end((event) => this.onEnd(event)),
      );
      log.debug("claude code detection: shell integration");
    } else {
      this.usingFallback = true;
      log.debug("claude code detection: terminal-name fallback (no shell integration API)");
    }

    this.syncPolling();
  }

  updateConfig(config: Config): void {
    const wasEnabled = this.config.detectClaudeCode;
    this.config = config;
    if (wasEnabled && !config.detectClaudeCode) {
      this.sessions.clear();
      this.commit();
    }
    this.syncPolling();
  }

  private touchActivity(): void {
    this.store.patch({ lastInputAt: Date.now() });
  }

  private onStart(event: vscode.TerminalShellExecutionStartEvent): void {
    const execution = event.execution as {
      commandLine?: { value?: string; confidence?: number };
    };
    const line = execution.commandLine?.value;

    // Any terminal command is user activity for the whole run — not just start.
    if (line) {
      this.busy.add(event.terminal);
      this.touchActivity();
      this.syncActivitySweep();
    }

    if (!this.config.detectClaudeCode || !line) return;

    // Confidence `Low` (0) means the shell reported a partial line — trusting
    // it produces both misses and false hits, so defer to the name heuristic.
    if (execution.commandLine?.confidence === 0) {
      if (!nameMatchesCommand(event.terminal.name, this.config.claudeCodeCommands)) return;
    } else if (!matchesCommand(line, this.config.claudeCodeCommands)) {
      return;
    }

    log.trace("claude code session started");
    this.sessions.set(event.terminal, { startedAt: Date.now() });
    this.commit();
  }

  private onEnd(event: vscode.TerminalShellExecutionEndEvent): void {
    if (this.busy.delete(event.terminal)) {
      this.touchActivity();
      this.syncActivitySweep();
    }
    if (this.sessions.delete(event.terminal)) {
      log.trace("claude code session ended");
      this.commit();
    }
  }

  /** Heartbeat lastInputAt while any shell command is still running. */
  private syncActivitySweep(): void {
    const wanted = this.busy.size > 0;
    if (wanted && !this.activityTimer) {
      this.activityTimer = setInterval(() => this.touchActivity(), ACTIVITY_SWEEP_MS);
    } else if (!wanted && this.activityTimer) {
      clearInterval(this.activityTimer);
      this.activityTimer = undefined;
    }
  }

  /**
   * Fallback poll: no shell start/end events, so we cannot see `npm` vs `claude`.
   * Keep lastInputAt fresh while any terminal is focused/open, and still detect
   * Claude by terminal name when that setting is on.
   */
  private syncPolling(): void {
    const wanted = this.usingFallback && vscode.window.terminals.length > 0;

    if (wanted && !this.pollTimer) {
      this.pollTimer = setInterval(() => this.poll(), POLL_MS);
      this.poll();
    } else if (!wanted && this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = undefined;
    }
  }

  private poll(): void {
    let changed = false;

    // No shell start/end on this path — do not invent activity from a focused
    // empty prompt (that blocked Idle forever). Sticky editor + shell-
    // integration busy tracking cover the typecheck case on modern hosts.

    if (!this.config.detectClaudeCode) {
      if (this.sessions.size > 0) {
        this.sessions.clear();
        this.commit();
      }
      return;
    }

    for (const terminal of vscode.window.terminals) {
      const matches = nameMatchesCommand(terminal.name, this.config.claudeCodeCommands);
      const known = this.sessions.has(terminal);
      if (matches && !known) {
        this.sessions.set(terminal, { startedAt: Date.now() });
        changed = true;
      } else if (!matches && known) {
        this.sessions.delete(terminal);
        changed = true;
      }
    }

    // Terminals that vanished between polls.
    for (const terminal of this.sessions.keys()) {
      if (!vscode.window.terminals.includes(terminal)) {
        this.sessions.delete(terminal);
        changed = true;
      }
    }

    if (changed) this.commit();
  }

  private commit(): void {
    const starts = [...this.sessions.values()].map((s) => s.startedAt);
    this.store.patch({
      claudeCode: {
        sessions: starts.length,
        // Earliest start, so a second concurrent session doesn't reset the timer.
        since: starts.length > 0 ? Math.min(...starts) : null,
      },
    });
    // A state this significant shouldn't wait out the debounce.
    this.store.flush();
  }

  dispose(): void {
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.activityTimer) clearInterval(this.activityTimer);
    this.sessions.clear();
    this.busy.clear();
    for (const disposable of this.disposables) disposable.dispose();
  }
}
