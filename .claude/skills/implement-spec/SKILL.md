---
name: implement-spec
description: "Implement the result of /to-spec and /to-tickets in code."
disable-model-invocation: true
---

You have been provided a spec. This spec should have tickets associated with it, describing how to implement the spec.

The issue tracker is described in `docs/agents/issue-tracker.md`.

The goal is the entire spec implemented on a single **integration branch**, with every ticket resolved the way the issue tracker closes work.

The tickets are not a list of steps. They are a **task graph** with blocking relationships between them. This means there is always a **frontier** of tickets which are ready to be grabbed.

Delegate all hands-on work, including debugging, to subagents, each started with a fresh context window.

Start every subagent with `model: "opus"`, whatever model you are running on, including the ones the reviews in steps 7 and 9 launch. Never use a fork (`subagent_type: "fork"`), because forks always run on your own model.

Communication to and from subagents should be sparse. Communicate primarily through **context pointers**: to the spec, tickets, research notes, and previous commits. Don't duplicate information already available via pointers.

**Implementer subagents** should be run in the background where possible for maximum concurrency.

## Steps

1. Read the spec and tickets to understand the task graph.

2. (optional) Use an **exploration subagent** to conduct any exploration required by the tickets - relevant codebase files or external documentation. Ensure the exploration subagent can save files - it should save its markdown notes in a directory outside the repo, accessible by all future subagents. This lets **implementer subagents** focus on implementation rather than exploration.

3. Create the integration branch. Don't open a PR yet: the branch goes through the reviews first, and the PR is made in step 11.

4. Use a fresh **implementer subagent** for each ticket, each in its own worktree on its own branch. Each implementer subagent:
   - confirms its worktree is based on the integration branch before starting, and resets onto it if not;
   - calls the Skill tool with `tdd` to build the ticket;
   - merges the integration branch tip into its own branch before reporting done

5. Once an **implementer subagent** completes, merge its work to the integration branch with a **merger subagent**.

6. If this changes the **frontier** of available tickets, kick off more **implementer subagents** to work on the new tickets. This allows for maximum concurrency.

7. Once all tickets are complete, review the integration branch against the commit it started from. Use one **reviewer subagent** per review, in parallel: one calls the Skill tool with `spec-review`, the other with `code-review`. They report to you and post nothing.

8. Decide which findings to fix. Weigh each against the spec and the code, and for any you leave, have a reason you would put in the PR. Hand everything you're fixing to a single fresh **implementer subagent**, and merge its work as in step 5. If the fixes were more than small, review them again the same way. Carry on until you would merge the branch yourself.

9. Then have a **reviewer subagent** call the Skill tool with `security-review` on the integration branch, and deal with its findings as in step 8.

10. If a ticket leaves steps that only the human can perform (privileged commands, logins, checks on their own devices), have a subagent call the Skill tool with `wizard` and turn them into a script the human runs. Don't hand over a list of steps to follow. Keep the script, and anything else that describes the human's machine, out of the repo.

11. Only now open the PR. A subagent calls the Skill tool with `pr` to write its body, which says in a few lines which reviews ran, what was fixed, and what was left and why. Don't post the reviews' reports on the PR or the tickets: they were for you, and the human shouldn't have to read them. Watch the PR's checks, and have a subagent fix any that fail.

12. Resolve each ticket the way the issue tracker closes work. A ticket that still needs the human stays open, with a short checklist of what is left for them.

13. Clean up all subagent worktrees.
