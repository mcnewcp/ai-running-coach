# Skills

Copied from [mattpocock/skills](https://github.com/mattpocock/skills) at commit `6634aff3416b6cd9cc6ac825ab68349096ff35eb` (2026-12-19) and frozen here until we choose to update. MIT licensed: see [LICENSE-mattpocock-skills](LICENSE-mattpocock-skills). `org-squash-merge` and `org-verify` are our own.

## Local changes

- Every skill's folder and `name` start with `org-`, and the skills refer to each other that way, so they never share a name with a coding tool's own skills. Upstream's names don't have the prefix: `org-tdd` is upstream's `tdd`.
- Upstream's `code-review` is `org-spec-review`, not `org-code-review`. `org-implement-spec` also calls Claude Code's own `code-review` and `security-review`, which have no prefix.
- `org-to-spec`, `org-to-tickets`, `org-implement-spec` and `org-spec-review` point at `docs/agents/` instead of `/setup-matt-pocock-skills`, which isn't copied.
- The `agents/openai.yaml` files (Codex only) are left out.
- Every skill that launches subagents (`org-implement-spec`, `org-spec-review`, `org-improve-codebase-architecture`, `org-grilling`, and `org-codebase-design` in `DESIGN-IT-TWICE.md`) starts them with `model: "opus"`, so they don't inherit the driving session's model.
- `org-verify` plays a spec's Acceptance Scenarios and reports the verdicts, the Acceptance Report and the Walkthrough. Claude Code's own `verify` is a different skill and doesn't play them. Three skills work with it:
  - `org-to-spec` has an Acceptance Scenarios section in its template, and applies `ready-for-agent` only once the owner has approved the scenarios.
  - `org-to-tickets` has each ticket name the scenarios it makes pass, and holds back `ready-for-agent` from the tickets while the spec doesn't have it.
  - `org-implement-spec` asks the owner before any code is written if the spec's scenarios are missing or not approved. Implementers write the files of the scenarios their ticket names, expecting no less than the spec, and never loosen one. It opens the pull request as a draft, runs `org-verify` after the reviews, posts the Acceptance Report on the pull request, and marks the pull request ready only if every scenario passed, with the Walkthrough posted on the spec's issue for the owner. After two failed attempts at the same scenario it stops and reports to the owner. A ticket stays open if a scenario it names didn't pass.
- Specs and tickets are cut down to what their readers use. The owner reads a spec down to Out of Scope and never a ticket.
  - `org-to-spec` has no User Stories or Further Notes, puts Out of Scope above the two sections for agents, and decides the test seams without asking the owner. The planner still lists who and what the change touches, without publishing the list.
  - `org-to-tickets` writes tickets that point at the spec's decisions and don't restate them, doesn't quiz the owner on the breakdown, and publishes no tickets for a spec that is one slice. `org-implement-spec` builds such a spec as one piece.
- Pull requests follow their Risk Tier, by the rules in `docs/agents/merging.md`. `org-pr` and `org-implement-spec` turn on auto-merge for a low tier only, `org-implement-spec` runs one review for a low tier and three for a high one, and `org-squash-merge` leaves a high tier's merge to the owner.

## Updating

Diff upstream between the commit above and the new one, apply what's wanted to these files, keep the local changes, and update the commit above. `docs/agents/merging.md` is our own. The other `docs/agents/*.md` are copies of the templates in upstream's `setup-matt-pocock-skills`, from the same commit, unedited but for what `ready-for-agent` means for a spec and who adds `owner-approved`, in `triage-labels.md`, and the skills' names in `domain.md`.
