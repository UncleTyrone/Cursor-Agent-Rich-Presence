# QA checklist

## Required (CLI — no Cursor install)

```bash
npm run test:all
npm run sim -- --scenario cursor-agent-parallel
npm run sim -- --scenario claude-beats-cursor-agent
```

Every row in [COVERAGE.md](COVERAGE.md) with a scenario name must pass via `test:scenarios`.

## Optional smoke (manual)

- [ ] Install VSIX into Cursor; Discord desktop running
- [ ] Editing presence appears
- [ ] Start Cursor Agent; hooks fire; card shows tool/command
- [ ] Spawn parallel subagents; party / agent summary updates within ~5s
- [ ] Start Claude Code in integrated terminal; Claude wins over Cursor Agent
- [ ] Toggle `cursorUltimateRichPresence.activity.shell` off; shell ops disappear
- [ ] Status bar kill switch clears / disables presence
- [ ] `cursorAgentHooks: false` removes only our hooks.json entries
