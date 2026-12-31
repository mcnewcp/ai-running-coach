# Skills

Copied from [mattpocock/skills](https://github.com/mattpocock/skills) at commit `6634aff3416b6cd9cc6ac825ab68349096ff35eb` (2026-12-19) and frozen here until we choose to update. MIT licensed: see [LICENSE-mattpocock-skills](LICENSE-mattpocock-skills). `squash-merge` and `verify` are our own.

## Local changes

- `code-review` is named `spec-review`, because Claude Code has a built-in `code-review`. `implement`, `implement-spec` and `tdd` refer to it by the new name.
- `to-spec`, `to-tickets`, `implement-spec` and `spec-review` point at `docs/agents/` instead of `/setup-matt-pocock-skills`, which isn't copied.
- The `agents/openai.yaml` files (Codex only) are left out.
- Every skill that launches subagents (`implement-spec`, `spec-review`, `improve-codebase-architecture`, `grilling`, and `codebase-design` in `DESIGN-IT-TWICE.md`) starts them with `model: "opus"`, so they don't inherit the driving session's model.
- `verify` plays a spec's Acceptance Scenarios and reports the verdicts and the Walkthrough. It takes the place of Claude Code's built-in `verify` in this repo. Three skills work with it:
  - `to-spec` has an Acceptance Scenarios section in its template, and applies `ready-for-agent` only once the owner has approved the scenarios.
  - `to-tickets` has each ticket name the scenarios it makes pass, and holds back `ready-for-agent` from the tickets while the spec doesn't have it.
  - `implement-spec` asks the owner before any code is written if the spec's scenarios are missing or not approved. Implementers write the files of the scenarios their ticket names, expecting no less than the spec, and never loosen one. It opens the pull request as a draft, runs `verify` after the reviews, posts the Walkthrough, and marks the pull request ready only if every scenario passed. After two failed attempts at the same scenario it stops and reports to the owner. A ticket stays open if a scenario it names didn't pass.

## Updating

Diff upstream between the commit above and the new one, apply what's wanted to these files, keep the local changes, and update the commit above. `docs/agents/*.md` are copies of the templates in upstream's `setup-matt-pocock-skills`, from the same commit, unedited but for what `ready-for-agent` means for a spec, in `triage-labels.md`.
