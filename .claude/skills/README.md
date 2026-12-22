# Skills

Copied from [mattpocock/skills](https://github.com/mattpocock/skills) at commit `6634aff3416b6cd9cc6ac825ab68349096ff35eb` (2026-12-19) and frozen here until we choose to update. MIT licensed: see [LICENSE-mattpocock-skills](LICENSE-mattpocock-skills). `squash-merge` is our own.

## Local changes

- `code-review` is named `spec-review`, because Claude Code has a built-in `code-review`. `implement`, `implement-spec` and `tdd` refer to it by the new name.
- `to-spec`, `to-tickets`, `implement-spec` and `spec-review` point at `docs/agents/` instead of `/setup-matt-pocock-skills`, which isn't copied.
- The `agents/openai.yaml` files (Codex only) are left out.
- Every skill that launches subagents (`implement-spec`, `spec-review`, `improve-codebase-architecture`, `grilling`, and `codebase-design` in `DESIGN-IT-TWICE.md`) starts them with `model: "opus"`, so they don't inherit the driving session's model.

## Updating

Diff upstream between the commit above and the new one, apply what's wanted to these files, keep the local changes, and update the commit above. `docs/agents/*.md` are unedited copies of the templates in upstream's `setup-matt-pocock-skills`, from the same commit.
