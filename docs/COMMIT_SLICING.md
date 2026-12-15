# Commit slicing (upstream-mergeable)

Feature work should land in commits that can cherry-pick into `emd5953/cursor2discord`
without dragging branding. Preferred order:

1. Pure presence / snapshot / tests (no publisher rename)
2. Cursor Agent hooks bridge + provider
3. Parallel rotation / presentation
4. Heuristic fallback tightening
5. Claude Code bridge parity
6. Granular activity toggles
7. **Separate** branding commit: `displayName`, `publisher`, Discord app id, README fork notes

Do not mix Open VSX publisher changes into feature commits.
