# Triage Labels

The skills speak in terms of five canonical triage roles. This file maps those roles to the actual label strings used in this repo's issue tracker.

| Label in mattpocock/skills | Label in our tracker | Meaning                                  |
| -------------------------- | -------------------- | ---------------------------------------- |
| `needs-triage`             | `needs-triage`       | Maintainer needs to evaluate this issue  |
| `needs-info`               | `needs-info`         | Waiting on reporter for more information |
| `ready-for-agent`          | `ready-for-agent`    | Fully specified, ready for an AFK agent  |
| `ready-for-human`          | `ready-for-human`    | Requires human implementation            |
| `wontfix`                  | `wontfix`            | Will not be actioned                     |

When a skill mentions a role (e.g. "apply the AFK-ready triage label"), use the corresponding label string from this table.

A spec is `ready-for-agent` once the owner has approved its Acceptance Scenarios, or agreed that it needs none because it changes nothing the runner experiences. Until then neither the spec nor its tickets have the label, and no code is written for it.

`owner-approved` isn't a triage role. It releases a held pull request, and only the owner adds it: see `merging.md`.

Edit the "Label in our tracker" column to match whatever vocabulary you actually use.
