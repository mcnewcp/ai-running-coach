# Merging pull requests

A pull request's **Risk Tier** (see `GLOSSARY.md`) says whether it waits for the owner. The **merge gate**, a check on every pull request, works it out from the changed files and `merge-gate/risk-tiers.json`, and its summary names the tier and the files that set it.

- **Low**: it merges without the owner. You turn on auto-merge.
- **High**: it's held until the owner releases it, with the label `owner-approved`. Leave auto-merge off.

A pull request for a spec with Acceptance Scenarios is high whatever the gate says, because it changes what the runner experiences. So is one that the gate hasn't checked.

Before there's a pull request, `git fetch origin main && npm run risk-tier` gives the tier of the branch you're on, from its commits. The gate has the last word.

## Rules

- **Never add the label `owner-approved`.** Only the owner does.
- **Never merge a high-tier pull request**, not even a released one, by any route: `gh pr merge`, the API or a push to `main`. Tell the owner that it's waiting, and which files made it high.
- **The gate failing on a high-tier pull request isn't yours to fix.** It fails until the owner releases it, and again after every push, which takes the label off.

These are rules and not a lock. You work with the owner's own access to GitHub, so GitHub can't tell your label or your merge from theirs, and nothing stops you but this. The label's history on the pull request shows when it was added, so the owner can see one that they didn't add.

## Turning on auto-merge

1. Wait until the pull request is out of draft and its checks are done: `gh pr checks <n> --watch`. Don't do the next steps sooner: where GitHub doesn't require a check, `--auto` merges without waiting for it.
2. Find the tier: `gh pr view <n> --json labels,statusCheckRollup`. It's low if the gate passed and the label `owner-approved` isn't there. With the label, the gate passes on a high tier too, so go by its summary.
3. If it's low and every check passed: `gh pr merge <n> --auto --squash --match-head-commit <the commit that was checked>`. It can merge at once.
4. See what came of it: `gh pr view <n> --json state,autoMergeRequest`. If it hasn't merged and a later push makes it high, turn auto-merge off again (`gh pr merge <n> --disable-auto`).
