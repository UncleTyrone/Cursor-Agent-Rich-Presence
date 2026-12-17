---
name: presence-live-suite
description: >-
  Run the Discord Ultimate Rich Presence live test suite (every language,
  Phase A then B then parallel Phase C at the end; point Claude at its
  presence-live-suite skill). Use when the user says run the test suite, run
  the suite, live suite, presence suite, language suite, or asks for the
  Claude Code equivalent.
---

# Discord presence live suite

## How the user described it

Use this structure — do not invent a different one:

1. **Full test:** 5s per each, then 2.5s per each, then varying parallel agents.
2. **Parallel at the very end only** — batches where parallel is last. Do not
   start Phase C while A or B is still running.
3. **Parallel agents** do the full test for each of them at different times for
   each different action (writer / searcher / shell, staggered).
4. **Touch every language** so badges can be verified end-to-end.
5. **Make it faster** when asked — language walk uses **3s (A) / 1s (B)** gaps
   instead of 5s / 2.5s (Discord coalesce floor still holds).
6. After Cursor starts (or finishes), tell the user to run the **Claude**
   equivalent skill — do not paste a long hand-rolled prompt.
7. **Every time the user reports a new issue: STOP the suite immediately.**

## Hard rules

- Discord desktop must be open; user watches the card.
- Work under `tmp-presence-live/langs/` (Cursor) or `tmp-claude-presence-live/`
  (Claude). Create folders if needed.
- Do **not** commit or push.
- Do **not** narrate at length — just act.
- **Write / StrReplace tools ONLY** for file creates and edits so hooks fire.
  - NEVER Shell `Set-Content` / `Out-File` / redirects (`>`, `>>`) / `echo` into files.
  - The **only** allowed Shell commands are pace sleeps: `Start-Sleep -Seconds N`
    (Cursor) or Bash `sleep N` (Claude).
  - If Set-Content appears on the Discord card, the suite has failed — stop and
    relaunch Write-only.
- Phase order is strict: **A → B → C**. No early parallel.
- On any new issue from the user: interrupt/stop all suite agents immediately.

## What Discord should show

- **Large image:** Cursor (`cursor`).
- **Small image:** language badge for file Write/Read targets; `cursor-ai` (or
  Claude) for Shell/sleep / no file language — never leak open-editor `.ts` onto
  Start-Sleep.
- Phase A/B: writing / reading / searching / running a command with the matching
  language mark when a file is touched.
- Phase C: stable **3 agents** / party; rotate write / search / shell; sleep
  never headlines over real work.
- After C ends: back to editing/idle quickly — no stuck leftover tool.

## Cursor Agent — Phase A then B (every language, fast)

Launch **one** background `generalPurpose` agent. Prompt:

```
Discord rich-presence FAST LANGUAGE SUITE — Phase A then B ONLY.
Workspace: D:\Projects\Cursor2Discord
Work ONLY under tmp-presence-live/langs/.
Do NOT explain. Do NOT commit/push. Do NOT spawn other agents.

CRITICAL — TOOL RULES (hooks must fire):
- Phase A file creates: use the Write tool ONLY. NEVER Shell. NEVER Set-Content. NEVER Out-File. NEVER redirect (>, >>). NEVER echo into a file.
- Phase B edits: use the StrReplace tool ONLY. NEVER Shell for edits.
- The ONLY allowed Shell commands are pace sleeps: Start-Sleep -Seconds N
- If you use Set-Content / Out-File / echo redirection, you FAILED the test.

STRICT: finish ALL of Phase A, then ALL of Phase B. No parallel.

SPEED RULES:
- Phase A gap: Shell Start-Sleep -Seconds 3 after each Write
- Phase B gap: Shell Start-Sleep -Seconds 1 after each StrReplace
- Do NOT sleep 5s or 2.5s. Do NOT double-sleep in Phase B.

FILES (tmp-presence-live/langs/) in this exact order:
sample.ts, sample.js, sample.py, sample.rs, sample.go, Sample.java, sample.kt, sample.swift, sample.c, sample.cpp, sample.cs, sample.rb, sample.php, sample.html, sample.css, sample.json, sample.yaml, sample.toml, sample.md, sample.sh, sample.sql, Dockerfile, sample.lua, sample.dart, sample.ex, sample.hs, sample.scala, sample.vue, sample.svelte

Phase A — for EACH file in order:
1) Write tool: one-line content naming the language
2) Shell ONLY: Start-Sleep -Seconds 3

Phase B — for EACH file in order:
1) StrReplace tool: append ` //B` or `#B` or `/*B*/`
2) Shell ONLY: Start-Sleep -Seconds 1

When BOTH done, reply exactly: LANG A+B DONE
```

Tell the user the walker is running and to watch Discord. **Do not start Phase C
until that agent replies `LANG A+B DONE`.**

### Slow mode (original gaps)

If the user asks for the original timing (“5s per each, then 2.5s”), use
`Start-Sleep -Seconds 5` in A and `Start-Sleep -Seconds 2.5` in B instead of 3/1.

## Cursor Agent — Phase C (parallel at the end only)

After `LANG A+B DONE`, launch **three** background agents in **one** turn:

### Writer

```
Discord rich-presence LIVE TEST — Writer agent only.
Workspace: D:\Projects\Cursor2Discord
Work ONLY under tmp-presence-live/ (create if needed).
Do NOT explain. Do NOT commit/push. Just act.

Sequence (use real Write/StrReplace/Read tools so Cursor hooks fire):
1) Write tmp-presence-live/agent1-a.ts with comment `// agent1 write`
2) Shell: Start-Sleep -Seconds 4
3) StrReplace that file to `// agent1 write edited`
4) Shell: Start-Sleep -Seconds 6
5) Write tmp-presence-live/agent1-b.ts with `// agent1 second`
6) Shell: Start-Sleep -Seconds 3
7) Read agent1-a.ts
8) Shell: Start-Sleep -Seconds 5
9) StrReplace agent1-b.ts again

When done reply with one line: WRITER DONE
```

### Searcher

```
Discord rich-presence LIVE TEST — Searcher agent only.
Workspace: D:\Projects\Cursor2Discord
Work ONLY under tmp-presence-live/.
Do NOT explain. Do NOT commit/push.

1) Shell: Start-Sleep -Seconds 2
2) Grep tmp-presence-live for `presence` or `agent1`
3) Shell: Start-Sleep -Seconds 5
4) Glob tmp-presence-live/**
5) Shell: Start-Sleep -Seconds 3
6) Grep again for `agent1`
7) Shell: Start-Sleep -Seconds 7
8) Grep for `agent3` (may miss — fine)
9) Shell: Start-Sleep -Seconds 4
10) Read any matching file if present

Reply: SEARCHER DONE
```

### Shell

```
Discord rich-presence LIVE TEST — Shell agent only.
Workspace: D:\Projects\Cursor2Discord
Work ONLY under tmp-presence-live/.
Do NOT explain. Do NOT commit/push.

1) Shell: Start-Sleep -Seconds 1; echo agent3 start
2) Shell: Start-Sleep -Seconds 8; echo agent3 long sleep 8
3) Write tmp-presence-live/agent3.ts with `// agent3 after shell`
4) Shell: Start-Sleep -Seconds 2
5) Shell: Get-ChildItem tmp-presence-live
6) Shell: Start-Sleep -Seconds 6; echo agent3 mid
7) StrReplace agent3.ts to `// agent3 edited`
8) Shell: Start-Sleep -Seconds 4; echo agent3-done

Reply: SHELL DONE
```

Link the three agents for the user. Expect stable **3 agents** / party.

## Claude Code — run the equivalent skill

Do **not** paste a long hand-rolled suite prompt into Claude.

After starting (or finishing) the Cursor run, tell the user to run the Claude
plugin skill instead. Point them at:

`plugins/cursor-ultimate-rich-presence/skills/presence-live-suite/SKILL.md`

Suggested one-liner for Claude Code (after the plugin skill is installed /
available):

```
Run the presence-live-suite skill
```

Or, if they need an explicit path:

```
Read and follow plugins/cursor-ultimate-rich-presence/skills/presence-live-suite/SKILL.md — run that Discord presence live suite now.
```

That skill is the Claude equivalent of this one (same A → B → parallel C rules,
`tmp-claude-presence-live/`, Bash `sleep`, Write/Edit only).

## Stop procedure

When the user says stop / reports a new issue:

1. Interrupt every running suite agent (`STOP immediately. Do no more file or shell work. Reply with exactly: STOPPED`).
2. Do not start Phase C.
3. Fix the issue (or wait for instructions) before relaunching.
