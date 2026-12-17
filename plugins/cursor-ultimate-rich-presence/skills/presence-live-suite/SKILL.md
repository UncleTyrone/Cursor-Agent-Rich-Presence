---
description: >-
  Run the Discord Ultimate Rich Presence live test suite for Claude Code
  (every language, Phase A then B then parallel Phase C at the end). Use when
  the user says run the test suite, run the suite, live suite, presence suite,
  language suite, or asks to verify Claude Discord rich presence.
---

# Discord presence live suite (Claude Code)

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
6. **Every time the user reports a new issue: STOP the suite immediately.**

## Hard rules

- Discord desktop must be open; user watches the card.
- Work ONLY under `tmp-claude-presence-live/` (create it if needed). Language
  walk files go in `tmp-claude-presence-live/langs/`.
- Do **not** commit or push.
- Do **not** narrate at length — just act.
- Use real **Write / Edit / Read / Grep / Glob / Bash** tools so the Claude
  plugin hooks fire.
  - NEVER write files via Bash (`echo … >`, `cat <<EOF`, `tee`, etc.).
  - The **only** Bash commands allowed for pacing are `sleep N` (and the
    explicit `echo` / `ls` steps listed in Phase A/B/C below).
- Phase order is strict: **A → B → C**. No early parallel.
- On any new issue from the user: stop all Task agents immediately; do not
  start Phase C.

## What Discord should show

- **Large image:** Cursor (`cursor`).
- **Small image:** language badge for file Write/Read targets; Claude badge
  for Bash sleep / no file language — never leak an open-editor language onto
  `sleep`.
- Phase A/B: writing → reading → searching → running a command with matching
  language marks when a file is touched.
- Phase C: stable **3 agents** / party; rotate write / search / shell; sleep
  never headlines over real work.
- After C ends: back to editing/idle within ~2s — no stuck leftover tool.

## Default: language walk (fast) then tool flow then parallel

### Phase A+B — every language (fast gaps)

Work under `tmp-claude-presence-live/langs/`. Finish **all** of A, then **all**
of B. No parallel.

**Files in this exact order:**
`sample.ts`, `sample.js`, `sample.py`, `sample.rs`, `sample.go`, `Sample.java`,
`sample.kt`, `sample.swift`, `sample.c`, `sample.cpp`, `sample.cs`, `sample.rb`,
`sample.php`, `sample.html`, `sample.css`, `sample.json`, `sample.yaml`,
`sample.toml`, `sample.md`, `sample.sh`, `sample.sql`, `Dockerfile`,
`sample.lua`, `sample.dart`, `sample.ex`, `sample.hs`, `sample.scala`,
`sample.vue`, `sample.svelte`

**Phase A** — for EACH file:
1. Write one-line content naming the language
2. Bash `sleep 3`

**Phase B** — for EACH file:
1. Edit/StrReplace append ` //B` or `#B` or `/*B*/`
2. Bash `sleep 1`

When both done, continue to the tool-flow phases below (still no Phase C yet).

### Slow mode (original gaps)

If the user asks for the original timing (“5s per each, then 2.5s”), use
`sleep 5` in A and `sleep 2.5` in B instead of 3 / 1.

### Tool-flow Phase A (~5s gaps)

After EACH step: Bash `sleep 5`

1. Write `tmp-claude-presence-live/a-write.ts` with `// presence live A — write`
2. Read that file
3. Grep the folder for `presence live` ← must NOT stay stuck on writing
4. Glob `tmp-claude-presence-live/**`
5. Bash `echo claude-presence-shell-a && ls tmp-claude-presence-live`
6. Edit/StrReplace `a-write.ts` to `// presence live A — edited`
7. Bash `sleep 5` with no other tools (thinking / idle should show)
8. Write `tmp-claude-presence-live/a-write-2.ts` with `// presence live A — second`

### Tool-flow Phase B (~2.5s gaps)

After EACH step: Bash `sleep 2.5`

1. Write `tmp-claude-presence-live/b-write.ts` with `// presence live B — write`
2. Read that file
3. Grep the folder for `presence live B` ← critical: must flip off writing
4. Bash `echo claude-presence-shell-b`
5. Write `tmp-claude-presence-live/b-write-2.ts` with `// presence live B — second`

## Phase C — PARALLEL (at the end only)

Spawn **3 Task / sub-agents in ONE turn** so they overlap. All work under
`tmp-claude-presence-live/`. Do not explain — just spawn and wait for all three.

### Agent 1 (writer)

1. Write `agent1-a.ts` with `// agent1 write`
2. Bash `sleep 4`
3. Edit it to `// agent1 write edited`
4. Bash `sleep 6`
5. Write `agent1-b.ts` with `// agent1 second`
6. Bash `sleep 3`
7. Read `agent1-a.ts`
8. Bash `sleep 5`
9. Edit `agent1-b.ts` again

Reply: `WRITER DONE`

### Agent 2 (searcher) — start later than writer

1. Bash `sleep 2`
2. Grep folder for `presence`
3. Bash `sleep 5`
4. Glob `tmp-claude-presence-live/**`
5. Bash `sleep 3`
6. Grep again for `agent1`
7. Bash `sleep 7`
8. Grep for `agent3` (may miss — fine)
9. Bash `sleep 4`
10. Read any matching file if present

Reply: `SEARCHER DONE`

### Agent 3 (shell) — long sleeps so Discord can latch

1. Bash `sleep 1; echo agent3 start`
2. Bash `sleep 8; echo agent3 long sleep 8`
3. Write `agent3.ts` with `// agent3 after shell`
4. Bash `sleep 2.5`
5. Bash `ls tmp-claude-presence-live`
6. Bash `sleep 6; echo agent3 mid`
7. Edit `agent3.ts` to `// agent3 edited`
8. Bash `sleep 4; echo agent3-done`

Reply: `SHELL DONE`

After all three finish: do nothing for ~5s, then report what Discord showed.

## Expect / report

Expect on Discord:

- Phase A: writing → reading → searching → running a command → thinking → writing
  (clean latch)
- Phase B: same verbs under stress; Grep must NOT stick on writing
- Language walk: each Write shows the matching language small badge
- Phase C: stable **3 agents** / party with rotating write / search / shell —
  no single-agent flap
- After Phase C ends: back to editing / idle within ~2s — NOT leftover
  reading/writing stuck for several seconds

Report: what Discord showed vs expected for A, B, and C (including
clear-after-done).

## Stop procedure

When the user says stop / reports a new issue:

1. Stop every running Task agent immediately. Do no more file or shell work.
2. Do not start Phase C.
3. Wait for fix instructions before relaunching.
