---
name: org-implement-spec
description: "Implement the result of /org-to-spec and /org-to-tickets in code."
disable-model-invocation: true
---

You have been provided a spec. It has tickets associated with it, which divide the spec into slices, unless its Testing Decisions end with "One piece: no tickets".

The issue tracker is described in `docs/agents/issue-tracker.md`.

The goal is the entire spec implemented on a single **integration branch**, with every ticket resolved the way the issue tracker closes work.

The PR and its comments are where the agents work, and the owner doesn't read them. The owner reads the Walkthrough on the spec's issue, and your report at the end. Don't address the owner on the PR.

Everything to build is in the spec: its Implementation Decisions and Testing Decisions are the requirements. A ticket only says which slice of them it is, so every implementer reads both.

The tickets are not a list of steps. They are a **task graph** with blocking relationships between them. This means there is always a **frontier** of tickets which are ready to be grabbed.

Delegate all hands-on work, including debugging, to subagents, each started with a fresh context window.

Start every subagent with `model: "opus"`, whatever model you are running on, including the ones the reviews in steps 7 and 9 launch. Never use a fork (`subagent_type: "fork"`), because forks always run on your own model.

Communication to and from subagents should be sparse. Communicate primarily through **context pointers**: to the spec, tickets, research notes, and previous commits. Don't duplicate information already available via pointers.

**Implementer subagents** should be run in the background where possible for maximum concurrency.

## Steps

1. Read the spec and tickets to understand the task graph. A spec that says it is one piece is a graph of one: treat the spec as its only ticket in the steps below, with all its scenarios. If a spec has no tickets and doesn't say that, stop and ask for `org-to-tickets` to be run. If the spec has no Acceptance Scenarios and doesn't say that it needs none, or the owner hasn't approved them (it isn't labelled `ready-for-agent`), ask the owner before any code is written.

2. (optional) Use an **exploration subagent** to conduct any exploration required by the tickets - relevant codebase files or external documentation. Ensure the exploration subagent can save files - it should save its markdown notes in a directory outside the repo, accessible by all future subagents. This lets **implementer subagents** focus on implementation rather than exploration.

3. Create the integration branch. Don't open a PR yet: the branch goes through the reviews first, and the PR is made in step 11, as a draft.

4. Use a fresh **implementer subagent** for each ticket, each in its own worktree on its own branch. Each implementer subagent:
   - confirms its worktree is based on the integration branch before starting, and resets onto it if not;
   - calls the Skill tool with `org-tdd` to build the ticket;
   - writes the file of each Acceptance Scenario the ticket names, expecting all that the spec says and no less. If the code can't meet a scenario, it reports that and leaves the scenario as it is;
   - merges the integration branch tip into its own branch before reporting done

5. Once an **implementer subagent** completes, merge its work to the integration branch with a **merger subagent**.

6. If this changes the **frontier** of available tickets, kick off more **implementer subagents** to work on the new tickets. This allows for maximum concurrency.

7. Once all tickets are complete, find the integration branch's Risk Tier: on that branch, `git fetch origin main && npm run risk-tier`. A spec with Acceptance Scenarios is high whatever that says. Then review the branch against the commit it started from, with one **reviewer subagent** per review. They report to you and post nothing.
   - **Low**: one calls the Skill tool with `code-review`. That's the only review: skip step 9.
   - **High**: in parallel, one calls it with `org-spec-review` and the other with `code-review`.

8. Decide which findings to fix. Weigh each against the spec and the code, and for any you leave, have a reason you would put in the PR. Hand everything you're fixing to a single fresh **implementer subagent**, and merge its work as in step 5. If the fixes were more than small, review them again the same way. Carry on until you would merge the branch yourself. If a low tier has become high, it gets the reviews of a high one.

9. For a high tier, then have a **reviewer subagent** call the Skill tool with `security-review` on the integration branch, and deal with its findings as in step 8.

10. If a ticket leaves steps that only the human can perform (privileged commands, logins, checks on their own devices), have a subagent call the Skill tool with `org-wizard` and turn them into a script the human runs. Don't hand over a list of steps to follow. Keep the script, and anything else that describes the human's machine, out of the repo.

11. Only now open the PR, as a draft (`gh pr create --draft`). It stays one until step 12 says otherwise. A subagent calls the Skill tool with `org-pr` to write its body, which says in a few lines which reviews ran, what was fixed, and what was left and why. Don't post the reviews' reports on the PR or the tickets: they were for you, and the human shouldn't have to read them. Watch the PR's checks, and have a subagent fix any that fail. The merge gate is the exception: on a high tier it fails until the owner releases the PR, so leave it, and don't wait for it below. If it says high and you reviewed the branch as low, run the reviews that are missing.

12. Once the checks are green, verify the PR's head commit. If the spec says that it needs no scenarios, skip this, mark the PR ready (`gh pr ready`), and turn on auto-merge if the merge gate says low, as `docs/agents/merging.md` says. Otherwise auto-merge stays off, and:
   - Make a clean worktree at that commit, and start a fresh **verifier subagent** there that calls the Skill tool with `org-verify`. Give it the worktree, the commit and the spec's issue number for its scenarios, and **nothing about how the work was done**.
   - Have another subagent post the Acceptance Report on the PR, passed or not, as the `org-verify` skill says.
   - **Every scenario passed**: have a fresh subagent post the Walkthrough on the spec's issue, as the `org-verify` skill says, and mark the PR ready.
   - **A scenario failed, is unclear, has no file, or its file expects less than the spec**: the PR stays a draft. Hand the Acceptance Report to a fresh **implementer subagent**, which fixes the work and never loosens a scenario. Merge and review its work as in steps 5 and 8, push, wait for the checks, and verify the new head with a new verifier. It plays all the spec's scenarios again, because the earlier Acceptance Runs only speak for the earlier commit.
   - **The same scenario didn't pass a second time**: stop, even if the reason is another one. Leave the PR a draft, have the Walkthrough posted on the spec's issue, and report the failure itself to the owner: the scenario, what was expected and what was found both times, and a link to the Walkthrough. Don't try a third time unless they ask for it.
   - **A scenario couldn't be played** for a reason outside the work, such as no login: that isn't an attempt. The PR stays a draft until the reason is gone, with the owner's help if it takes that, and the commit is verified again.

   A commit pushed after this hasn't been verified: put the PR back to draft (`gh pr ready --undo`) and verify it.

13. Resolve each ticket the way the issue tracker closes work. A spec built as one piece has none, and the spec's issue is left for the owner. A ticket that still needs the human stays open, with a short checklist of what is left for them. So does one that names a scenario that didn't pass.

14. Clean up all subagent worktrees, the verifiers' too.

15. Report to the owner in a few lines: what's ready, a link to the Walkthrough, a link to the PR, and whether it merged by itself or waits for them. If it waits, say what made it high, and that they add the label `owner-approved` and merge it. You do neither. Bring them at most two decisions, each with its options and your recommendation, and only ones about what gets built. Choices about how it's built are yours: they go in the PR's body, not to the owner.
