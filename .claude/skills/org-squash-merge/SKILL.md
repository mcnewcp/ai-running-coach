---
name: org-squash-merge
description: Squash merge a PR with a Conventional Commits message written for future agents.
argument-hint: "PR number"
disable-model-invocation: true
---

The squash commit is the only trace of this PR left on its base branch. Future agents read it through `git log` and `git blame` to learn why the code is the way it is, so write it as **lasting context**: dense, no padding.

1. Gather the sources: `gh pr view <n> --json title,body,comments,commits,baseRefName,headRefOid,isDraft,mergeable,statusCheckRollup`, and the issue or spec the PR closes (via `docs/agents/issue-tracker.md`). If the PR is a draft, has conflicts, or has failing or pending checks, tell the user before going on. Find its Risk Tier in the merge gate's summary, as `docs/agents/merging.md` says. The completion criterion is that you can say in one sentence what changed for the system as a whole, and why.
2. Write the subject: `type(scope): summary (#<n>)` in the imperative, at most 72 characters before the PR number. The scope is optional. Choose the type that fits the PR's net effect, not its last commit, and add `!` for a breaking change.
3. Write the body as a few short lines, wrapped at 72 characters:
   - **Why**: the problem or goal, in `GLOSSARY.md` terms.
   - **What**: the behaviour change, at the level of a module or interface.
   - **Decisions**: any non-obvious choice or rejected alternative that a future agent would otherwise re-litigate. Include this only when one exists, and point to its ADR if it has one.
   - `Closes #<issue>` for each issue it resolves, a `BREAKING CHANGE:` footer when one applies, and the `Co-Authored-By` trailers from the branch's commits, without duplicates.

   The diff and the PR keep the detail, so the body names only what they can't show at a glance.
4. Show the user the base branch, subject and body, and wait for approval.
5. On a low tier, merge the commit you reviewed. On a high one, don't: give the user this command, filled in, to run themselves, and say if the PR still needs their label `owner-approved`. It has the body in a quoted heredoc so the shell leaves its backticks alone:

   ```bash
   gh pr merge <n> --squash --match-head-commit <headRefOid> --subject '<subject>' --body-file - <<'EOF'
   <body>
   EOF
   ```

   Then confirm with `git fetch` and `git log origin/<base> -1`.
