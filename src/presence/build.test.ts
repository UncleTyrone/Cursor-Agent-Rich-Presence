import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { assetForLanguage } from "./assets.js";
import { build } from "./build.js";
import {
  agentLive,
  agentOp,
  config,
  editor,
  live,
  now,
  snapshot,
} from "../testing/fixtures.js";

/**
 * Golden payloads. `format` proves the strings; this proves the whole object
 * Discord actually receives — which field each string lands in, which fields are
 * omitted rather than sent empty, and which timestamp the timer counts from.
 *
 * Assertions are on the full object, not a field at a time: a payload that
 * gained a field nobody meant to send should fail here.
 */

// Derived, not spelled out: the pinned ref moves every release, and a golden
// test that hardcodes it fails on the version bump rather than on a real change.
// What matters here is which key each payload carries, not the CDN path.
const ICON = assetForLanguage("plaintext").key.replace(/\/file\.png$/, "");

describe("claude code payload", () => {
  const base = snapshot({
    editor: editor(),
    claudeLive: live(),
    sessionStartedAt: now - 3 * 3_600_000 - 12 * 60_000,
  });

  it("is the full card: activity, title, tokens, workspace, session timer", () => {
    assert.deepEqual(build(base, config), {
      type: 0,
      details: "Claude Code — editing client.ts",
      state: "1 agent — add rate limiting — 15.5K in / 1.2K out — 8% ctx — my-project — main",
      startTimestamp: base.sessionStartedAt,
      largeImageKey: `${ICON}/typescript.png`,
      largeImageText: "Opus — 15.5K in / 1.2K out — 8% ctx",
      smallImageKey: `${ICON}/cursor.png`,
      smallImageText: "Cursor",
    });
  });

  it("THE BUG: Claude and Cursor Agent share Cursor boot clock (not sidecar)", () => {
    const boot = now - 2 * 60_000;
    const claude = snapshot({
      sessionStartedAt: boot,
      claudeLive: live({ startedAt: now - 90 * 60_000 }),
    });
    const agents = snapshot({
      sessionStartedAt: boot,
      cursorHooksInstalled: true,
      // Task workers stamp startedAt ≈ now — must NOT reset Discord elapsed.
      cursorAgentLive: agentLive({ startedAt: now }),
    });
    assert.equal(build(claude, config)!.startTimestamp, boot);
    assert.equal(build(agents, config)!.startTimestamp, boot);
    assert.equal(
      build(claude, config)!.startTimestamp,
      build(agents, config)!.startTimestamp,
    );
  });

  it("THE BUG: default off — editing keeps Cursor boot clock when files open", () => {
    const boot = now - 10 * 60_000;
    const s = snapshot({
      editor: editor(),
      sessionStartedAt: boot,
      // Agent/Bugbot opened a file → editor stamped fileOpenedAt = now.
      fileOpenedAt: now,
    });
    assert.equal(config.elapsedTimeResetsOnFileChange, false);
    assert.equal(build(s, config)!.startTimestamp, boot);
  });

  it("elapsedTimeResetsOnFileChange still resets editing when explicitly enabled", () => {
    const boot = now - 10 * 60_000;
    const s = snapshot({
      editor: editor(),
      sessionStartedAt: boot,
      fileOpenedAt: now,
    });
    const on = { ...config, elapsedTimeResetsOnFileChange: true };
    assert.equal(build(s, on)!.startTimestamp, now);
  });

  it("shows Claude thinking mid-turn when activity is thinking", () => {
    const s = snapshot({
      editor: editor(),
      lastInputAt: now,
      claudeLive: live({ activity: { tool: null, verb: "thinking", target: null } }),
    });
    assert.equal(build(s, config)!.details, "Claude Code — thinking");
  });

  it("returns to editing when Claude Stop cleared activity", () => {
    const s = snapshot({
      editor: editor(),
      lastInputAt: now,
      claudeLive: live({ activity: null }),
    });
    assert.equal(build(s, config)!.details, "Editing build.ts");
  });

  it("keeps Claude on the card while a real tool is held", () => {
    const s = snapshot({
      claudeLive: live({ activity: { tool: "Write", verb: "writing", target: "x.ts" } }),
    });
    assert.equal(build(s, config)!.details, "Claude Code — writing x.ts");
  });

  it("keeps agent count on line 2 when a busy session has no title and no tokens", () => {
    // Screenshots: details rotated Claude tools but state was "Cursor2Discord — main"
    // because hasClaudeDetail ignored {claudeOpsSummary} and borrowed editing.
    const s = snapshot({
      editor: editor(),
      claudeLive: live({ sessionTitle: null, tokens: null }),
    });
    assert.equal(build(s, config)!.state, "1 agent — my-project — main");
  });

  it("borrows the editing line when an idle Claude session has no title and no tokens", () => {
    const s = snapshot({
      editor: editor(),
      claudeLive: live({
        sessionTitle: null,
        tokens: null,
        activity: null,
        concurrent: [],
      }),
    });
    assert.equal(build(s, config)!.state, "my-project — main");
  });

  it("omits the timer entirely when elapsed time is off", () => {
    const off = { ...config, showElapsedTime: false };
    assert.equal("startTimestamp" in build(base, off)!, false);
  });

  it("falls back to the language mark when Claude has a file target but no editor", () => {
    const s = snapshot({ editor: null, claudeLive: live() });
    const activity = build(s, config)!;
    assert.equal(activity.largeImageKey, `${ICON}/typescript.png`);
    assert.equal(activity.smallImageKey, `${ICON}/cursor.png`);
    assert.equal(activity.smallImageText, "Cursor");
  });
});

describe("payload under privacy modes", () => {
  const s = snapshot({ editor: editor(), claudeLive: live() });

  it("hideFileNames keeps the verb but names no file anywhere", () => {
    const activity = build(s, {
      ...config,
      privacy: { ...config.privacy, mode: "hideFileNames" },
    })!;
    assert.equal(activity.details, "Claude Code — editing");
    // Language mark on large; Cursor cube on small — no path leak.
    assert.equal(activity.largeImageKey, `${ICON}/typescript.png`);
    assert.equal(activity.smallImageText, "Cursor");
    for (const field of [
      activity.details,
      activity.state,
      activity.largeImageText,
      activity.smallImageText,
    ]) {
      assert.ok(!(field ?? "").includes("client.ts"));
      assert.ok(!(field ?? "").includes("build.ts"));
    }
  });

  it("minimal drops the title, leaving tokens — which name nothing", () => {
    const activity = build(s, { ...config, privacy: { ...config.privacy, mode: "minimal" } })!;
    assert.equal(activity.state, "1 agent — 15.5K in / 1.2K out — 8% ctx");
    // No language under minimal → Claude AI mark on large, Cursor on small.
    assert.equal(activity.largeImageKey, `${ICON}/claude.png`);
    assert.equal(activity.smallImageKey, `${ICON}/cursor.png`);
  });

  it("THE BUG: parallel Claude agents encode party size and ops", () => {
    const s = snapshot({
      editor: editor(),
      claudeLive: live({
        concurrent: [
          {
            sessionId: "writer",
            tool: "Write",
            verb: "writing",
            target: "a.ts",
            since: now - 2_000,
          },
          {
            sessionId: "searcher",
            tool: "Grep",
            verb: "searching",
            target: null,
            since: now - 500,
          },
          {
            sessionId: "shell",
            tool: "Bash",
            verb: "running a command",
            target: "sleep",
            since: now,
          },
        ],
      }),
    });
    const activity = build(s, config)!;
    assert.deepEqual(activity.party?.size, [3, 3]);
    assert.ok(activity.state?.includes("3 agents"));
    // Focus prefers write/shell over search — not stuck on a single stale verb.
    assert.ok(
      activity.details === "Claude Code — writing a.ts" ||
        activity.details === "Claude Code — running a command sleep",
      activity.details,
    );
  });

  it("THE BUG: parallel Claude without title/tokens still shows N agents (not workspace)", () => {
    // Live Claude Task agents often omit sessionTitle + tokens. hasClaudeDetail
    // used to treat that as empty and replace state with editing's
    // "{workspace} — {branch}", so Discord rotated Claude targets but never
    // said "3 agents".
    const s = snapshot({
      editor: editor(),
      claudeLive: live({
        sessionTitle: null,
        tokens: null,
        activity: {
          tool: "Edit",
          verb: "editing",
          target: "agent1-b.ts",
          since: now - 1_000,
        },
        concurrent: [
          {
            sessionId: "writer",
            tool: "Edit",
            verb: "editing",
            target: "agent1-b.ts",
            since: now - 1_000,
          },
          {
            sessionId: "searcher",
            tool: "Grep",
            verb: "searching",
            target: null,
            since: now - 500,
          },
          {
            sessionId: "shell",
            tool: "Write",
            verb: "writing",
            target: "agent3.ts",
            since: now,
          },
        ],
      }),
    });
    const activity = build(s, config)!;
    assert.ok(activity.state?.includes("3 agents"), activity.state);
    assert.ok(!activity.state?.startsWith("my-project"), activity.state);
    assert.deepEqual(activity.party?.size, [3, 3]);
  });

  it("drops a Claude target matching ignoredFiles", () => {
    // The user's own open file is redacted upstream by editor.ts, which
    // substitutes "a file" before the name ever reaches a snapshot. Claude's
    // target arrives from the plugin unfiltered, so it is filtered here.
    const secret = snapshot({
      editor: editor({ fileName: "a file", relPath: "a file" }),
      claudeLive: live({ activity: { tool: "Read", verb: "reading", target: ".env" } }),
    });
    const activity = build(secret, config)!;
    assert.equal(activity.details, "Claude Code — reading");
    // Mark is on large (external URLs paint there); Cursor cube on small.
    assert.equal(activity.smallImageText, "Cursor");
    assert.equal(activity.smallImageKey, `${ICON}/cursor.png`);
  });
});

describe("other states", () => {
  it("editing renders file and workspace", () => {
    const s = snapshot({ editor: editor() });
    assert.deepEqual(build(s, config), {
      type: 0,
      details: "Editing build.ts",
      state: "my-project — main",
      startTimestamp: now,
      largeImageKey: `${ICON}/typescript.png`,
      largeImageText: "TypeScript",
      smallImageKey: `${ICON}/cursor.png`,
      smallImageText: "Cursor",
    });
  });

  it("uses agent hover text for heuristic Cursor AI, not Claude hover", () => {
    const s = snapshot({ editor: editor(), cursorAi: { active: true, since: now, confidence: 1 } });
    const activity = build(s, config)!;
    assert.equal(activity.details, "Cursor Agent — working");
    assert.equal(activity.largeImageText, "Model: Default");
    // Open editor language is the large mark; Cursor cube is the small badge.
    assert.equal(activity.largeImageKey, `${ICON}/typescript.png`);
    assert.equal(activity.smallImageKey, `${ICON}/cursor.png`);
  });

  it("THE BUG: Agent Read/Write of .ts shows TypeScript mark, not cursor-ai", () => {
    const s = snapshot({
      editor: editor({ languageId: "markdown", fileName: "README.md" }),
      cursorHooksInstalled: true,
      cursorAgentLive: agentLive({
        operations: [
          agentOp({
            id: "a:1",
            tool: "Write",
            verb: "writing",
            category: "write",
            target: "tmp-presence-live/a-write.ts",
          }),
        ],
      }),
    });
    assert.equal(build(s, config)!.largeImageKey, `${ICON}/typescript.png`);
    assert.equal(build(s, config)!.smallImageKey, `${ICON}/cursor.png`);
  });

  it("THE BUG: Agent Start-Sleep shows cursor-ai mark, not editor TypeScript", () => {
    const s = snapshot({
      // Open .ts must not leak onto a Shell/sleep mark.
      editor: editor({ languageId: "typescript", fileName: "sample.ts" }),
      cursorHooksInstalled: true,
      cursorAgentLive: agentLive({
        operations: [
          agentOp({
            id: "a:1",
            tool: "Shell",
            verb: "running a command",
            category: "shell",
            target: "Start-Sleep -Seconds 5",
          }),
        ],
      }),
    });
    assert.equal(build(s, config)!.largeImageKey, `${ICON}/cursor-ai.png`);
    assert.equal(build(s, config)!.smallImageKey, `${ICON}/cursor.png`);
  });

  it("Python / Rust / CSS agent targets pick the matching language mark", () => {
    for (const [target, icon] of [
      ["app.py", "python"],
      ["main.rs", "rust"],
      ["styles.css", "css"],
    ] as const) {
      const s = snapshot({
        editor: editor({ languageId: "plaintext", fileName: "notes" }),
        cursorHooksInstalled: true,
        cursorAgentLive: agentLive({
          operations: [
            agentOp({
              id: `a:${icon}`,
              tool: "Read",
              verb: "reading",
              category: "read",
              target,
            }),
          ],
        }),
      });
      assert.equal(build(s, config)!.largeImageKey, `${ICON}/${icon}.png`, target);
      assert.equal(build(s, config)!.smallImageKey, `${ICON}/cursor.png`, target);
    }
  });

  it("THE BUG: sample.c / sample.kt keep Discord-legal image text (≥2 chars)", () => {
    for (const [target, icon, label] of [
      ["sample.c", "c", "C lang"],
      ["sample.cpp", "cpp", "Cpp"],
      ["sample.kt", "kotlin", "Kotlin"],
    ] as const) {
      const s = snapshot({
        editor: null,
        cursorHooksInstalled: true,
        cursorAgentLive: agentLive({
          operations: [
            agentOp({
              id: `a:${icon}`,
              tool: "Write",
              verb: "writing",
              category: "write",
              target,
            }),
          ],
        }),
      });
      const activity = build(s, config)!;
      assert.equal(activity.largeImageKey, `${ICON}/${icon}.png`, target);
      // Hover (Model: …) wins on large_text; language name stays Discord-legal via key.
      assert.ok(
        (activity.largeImageText?.length ?? 0) >= 2,
        `${target} large_text (${activity.largeImageText}) must be ≥2 chars for Discord`,
      );
      assert.ok(label.length >= 2, `${target} language label "${label}" must stay ≥2 chars`);
      assert.equal(activity.smallImageKey, `${ICON}/cursor.png`, target);
    }
  });

  it("THE BUG: Agent large-image hover is Model: … only (no hooks / agents)", () => {
    const s = snapshot({
      editor: editor(),
      cursorHooksInstalled: true,
      cursorAgentLive: agentLive({
        model: "default",
        partyCount: 3,
        operations: [
          agentOp({ id: "a:1", tool: "Write", category: "write" }),
          agentOp({ id: "a:2", tool: "Shell", category: "shell" }),
          agentOp({ id: "a:3", tool: "Read", category: "read" }),
        ],
      }),
    });
    const activity = build(s, config)!;
    assert.equal(activity.largeImageText, "Model: Default");
    assert.ok(!activity.largeImageText?.includes("hooks"));
    assert.ok(!activity.largeImageText?.toLowerCase().includes("agent"));
  });

  it("formats Agent model hover like Model: Grok 4.7 High", () => {
    const s = snapshot({
      editor: editor(),
      cursorHooksInstalled: true,
      cursorAgentLive: agentLive({ model: "grok-4.7-high" }),
    });
    assert.equal(build(s, config)!.largeImageText, "Model: Grok 4.7 High");
  });

  it("keeps Cursor Agent elapsed timer on Cursor boot under parallel rotation", () => {
    const boot = now - 180_000;
    const s = snapshot({
      editor: editor(),
      sessionStartedAt: boot,
      cursorHooksInstalled: true,
      cursorAgentLive: agentLive({
        startedAt: now - 120_000,
        operations: [
          agentOp({
            id: "c1:a",
            tool: "Write",
            verb: "writing",
            category: "write",
            since: now - 2_000,
          }),
          agentOp({
            id: "c1:b",
            tool: "Shell",
            verb: "running a command",
            category: "shell",
            since: now,
          }),
        ],
      }),
    });
    const at0 = build(s, config, now)!;
    const at5s = build(s, config, now + 5_000)!;
    assert.equal(at0.startTimestamp, boot);
    assert.equal(at5s.startTimestamp, boot);
  });

  it("drops the badge when there is no AI and no language to put in it", () => {
    // `minimal` withholds the language, and the large image is already Cursor —
    // a second Cursor mark in the badge would say nothing.
    const s = snapshot({ editor: editor() });
    const activity = build(s, { ...config, privacy: { ...config.privacy, mode: "minimal" } })!;
    assert.equal("smallImageKey" in activity, false);
  });

  it("clears the presence when disabled", () => {
    assert.equal(build(snapshot({ editor: editor() }), { ...config, enabled: false }), null);
  });

  it("clears the presence when idle and configured to", () => {
    const idle = snapshot({ editor: editor(), lastInputAt: now - 3_600_000 });
    assert.equal(build(idle, { ...config, idleBehavior: "clearPresence" }), null);
  });
});

describe("buttons", () => {
  it("drops a {repoUrl} button when the workspace has no remote", () => {
    const buttons = [{ label: "Repo", url: "{repoUrl}" }];
    assert.equal("buttons" in build(snapshot({ editor: editor() }), { ...config, buttons })!, false);
  });

  it("renders it when a remote exists", () => {
    const s = snapshot({
      editor: editor(),
      git: { branch: "main", repoName: "my-project", remoteUrl: "https://github.com/a/b" },
    });
    const buttons = [{ label: "Repo", url: "{repoUrl}" }];
    assert.deepEqual(build(s, { ...config, buttons })!.buttons, [
      { label: "Repo", url: "https://github.com/a/b" },
    ]);
  });
});
