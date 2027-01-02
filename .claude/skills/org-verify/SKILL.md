---
name: org-verify
description: "Verify a commit by playing its Acceptance Scenarios with the real coach, and report the verdicts, the Acceptance Report and the Walkthrough. It costs money. Use when org-implement-spec calls for it, or when the user asks to verify a branch or play Acceptance Scenarios."
argument-hint: "commit, and the scenarios or the spec that names them"
---

An **Acceptance Run** is one **Acceptance Scenario** played once, with the real coach and a simulated runner. The command plays the scenarios it's given and writes two documents. The **Acceptance Report** has everything that happened, with the evidence, and is for the agents. The **Walkthrough** is the short account that the owner reads in place of holding the sessions. "Acceptance Runs" in the root `README.md` describes the command. It uses the machine's Claude login and costs money, so CI never does this.

## Who runs it

A fresh subagent, the **verifier**, so that nobody's account of the work steers the verdict. If you know how the work was done, don't verify it yourself: start one with `model: "opus"`, never a fork, and give it only:

- the path of a clean checkout of the commit, and the commit. Make that worktree yourself: one that's made for the subagent can be removed with the Acceptance Report in it.
- the scenarios: the spec's issue number, names of scenario files, or "all".
- the instruction to call the Skill tool with `org-verify`.

The rest of this section and the next are for the verifier. You go by the scenarios and by what the command writes, and by nothing else:

- Don't read the tickets, the pull request, commit messages, reviews or anybody's report on the work. Of a spec's issue, read only the body's Acceptance Scenarios (`gh issue view <n> --json body`), not the comments.
- Don't edit anything: no scenario, product code or Coaching Framework, however small the fix. Don't commit or post either.

## Process

1. **Check the checkout.** `git rev-parse HEAD` is the commit you were given and `git status --porcelain` prints nothing: an Acceptance Run on changed files doesn't speak for the commit. If either is wrong, stop and report it. Run `npm ci` if there's no `node_modules`, and `git fetch origin main`, which the Acceptance Report compares the scenarios with.

2. **Find the scenarios.** They're the files in `acceptance/scenarios/`, named without `.yaml`. For a spec, match each of its scenarios to a file by what it says. One without a file is **not verified**. If a file expects less than the spec does, play it, and report what's missing.

3. **Play them once**, from the root of the checkout. A scenario can take 15 minutes, so run this in the background and wait for it to end. With no scenario named, it plays them all.

   ```sh
   TMPDIR=/tmp npm run acceptance -- <scenario> <scenario> --coach acceptance/claude/coach --runner acceptance/claude/runner --judge acceptance/claude/judge
   ```

   Leave `TMPDIR` at `/tmp` itself. The coach won't start in Claude Code's own temporary folder, where it would be without the Coaching Framework, or below a folder with somebody else's instructions, such as the repo or the home directory.

   Don't play a scenario again because it failed, and don't change the limits or the models. Playing it again is the caller's decision, and it hides nothing: it's a new Acceptance Run beside the earlier one.

   Stop it only for a reason that has nothing to do with how the session is going, such as the wrong commit or your caller telling you to. Signal its whole process group, as in `kill -TERM -- -<group>` with the group from `ps -o pgid= -p <pid>`. A signal sent to `npm` alone doesn't reach it: the scenario goes on playing, and spending. The scenario that was being played is kept, marked "cut off", with the session as far as it got. It isn't a verdict, so the scenario is **not verified** until it's played to its end.

4. **Read the verdicts in the Acceptance Report**, `.scratch/acceptance/report.md` in the checkout, and not from the exit code, which only covers the scenarios just played. Check that it names your commit: if the command refused to run, there's none, or an older one. Its table has every Acceptance Run made on the commit, whoever made it, and they all count:

   - **Passed**: every Acceptance Run of the scenario passed.
   - **Failed**: one failed, even if another passed. Say how many did, as in "passed 1 of 2". Reaching a limit is a failure.
   - **Unclear**: none failed, and one is unclear. It's never a pass, however you would have judged it.
   - **Not verified**: it wasn't played, or it broke off for a reason outside the checkout, such as no login, no network or a usage limit. Give the message. Claude Code's own is on the terminal and not in the Acceptance Report, because it can name the login or the machine: say what it comes to, without those.

   Two kinds don't count towards a verdict, but report them: one that's marked with ⚠️ in the table, and one that broke off for such an outside reason. The marks are for changes that aren't in the commit ("not on the commit alone"), a stand-in for one of the three programs, a named model, other limits, one that was stopped ("cut off", or "killed or still going"), one that an error of the command's own ended ("the command failed", with the message in its section) and one from before the marks were kept ("no word on how it was played").

   There's one exception, so that nobody can stop a scenario to save it from failing: one marked "cut off", "killed or still going" or "the command failed" counts as **failed** if that happened because of what the coach did, or if nobody can say why it happened. So does one that had failed before that: its section says that it had reached a limit, or has an expectation that failed. Say of every such one why it was broken off, and quote what the coach had done wrong by then, if anything.

5. **Report** to your caller:

   - the commit, and the absolute path of the folder where the command kept the Acceptance Report and the Walkthrough, which it prints when it ends;
   - a line per scenario with its verdict;
   - for each that didn't pass, the expectation with what was expected and found, quoted from the Acceptance Report, or the message it broke off with. Don't suggest a cause or a fix;
   - what was spent: the cost and duration of the Acceptance Runs you made, from the table, with its "at least" where it has one.

## Posting them

This is for the caller, or a subagent of the caller's. The verifier doesn't post.

The pull request is where the agents work, and the owner doesn't read it. The owner reads the spec's issue, where they approved the scenarios. So the verdicts go on the pull request and the Walkthrough on the spec's issue, and neither goes in the other's place.

**The Acceptance Report is posted nowhere.** It's long, and every agent that reads a pull request's comments would pay for it. It stays on the machine that played it, and whoever needs it is handed its path. The command keeps a copy of both documents with the Acceptance Runs, in `acceptance-runs/<commit>/` of the repo's git folder, which is still there when the verifier's worktree is removed.

The repo is public. Everything in the Walkthrough should be synthetic, and the command has taken out email addresses, paths outside the repo, ids, the username and the machine's name. **Read all of what you post first.** If there's still anything about a real person or the machine, don't post it: tell the owner.

### The verdicts, on the pull request

Post one comment after every verification, passed or not: `gh pr comment <n> --body-file <file>`. It starts with the line "Verified `<commit>`. The Acceptance Report is on the machine that played it, in `acceptance-runs/<commit>/report.md` of the repo's git folder." Under that is the Walkthrough as the command wrote it, with nothing added: each scenario's verdict, and what was expected and found where one didn't pass.

### The Walkthrough, on the spec's issue

Post it when the owner is to read it: once every scenario passed, or when a failure is brought to them. While a failure is still being fixed, nothing goes on the spec's issue.

A fresh subagent writes it, so that nobody's account of the work is in it. Give it the spec's issue number, the pull request's number, the paths of the two files, the verifier's verdict on each scenario with the reason for any that isn't passed, and this section, and nothing about how the work was done. It reads the spec's body, not its comments, and the Acceptance Report.

1. **Start from the Walkthrough as the command wrote it**, in a copy outside the tracked files: the command writes the file anew each time it plays. Change nothing in it. Its verdicts are the command's.
2. **If the verifier's verdict on a scenario isn't the Walkthrough's**, say so in a line under the first one. That's a scenario of the spec that has no file, a file that expects less than the spec, or an Acceptance Run that was broken off and counts as failed.
3. **Add "## What changes for the runner"**, before the line with the cost. It has one to three examples of what a runner will notice is different, and each is two lines:
   - **Before:** how it was, in a sentence, from the spec's Problem Statement.
   - **After:** what happens now, in the runner's and the coach's own words from a conversation in the Acceptance Report. Quote them exactly. Cut a long line with "…", and don't reword it.

   If the work changes nothing for the runner, say that in one line, and give the examples for whoever does notice a change, such as the owner.
4. **Add "## Worth a look" after it, only if there's something**: up to three things the coach did in the conversations that no expectation covers and that the owner might want otherwise, a line each. Don't suggest a cause or a fix.
5. **Keep what you add under 250 words**, with no diffs, tool calls, JSON or code. The owner wants the result, and the Acceptance Report has the rest.
6. **End with a link to the pull request.**
7. **Post it**: `gh issue comment <spec> --body-file <file>`. If the issue has a Walkthrough of an earlier commit, replace that one and don't add another (`gh api -X PATCH repos/{owner}/{repo}/issues/comments/<id> -F body=@<file>`), so that there's only ever one to read.

With no spec's issue, as when the user asked for a branch to be verified, post nothing: give the user the Walkthrough in your reply, and the path of the Acceptance Report.
