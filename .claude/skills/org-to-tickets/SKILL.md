---
name: org-to-tickets
description: Break a plan, spec, or the current conversation into a set of tracer-bullet tickets, each declaring its blocking edges, published to the configured tracker (edges as text in one file per ticket locally, or native blocking links on a real tracker).
disable-model-invocation: true
---

# To Tickets

Break a plan, spec, or conversation into a set of **tickets**: tracer-bullet vertical slices, each declaring the tickets that **block** it.

Only agents read tickets. The owner reads the spec and never a ticket, so a ticket holds what its implementer needs and the spec doesn't already say: which slice it is, what gates it, and which scenarios it makes pass. The implementer reads the spec too, so a ticket points at the spec and doesn't repeat it.

The issue tracker is described in `docs/agents/issue-tracker.md` and the triage label vocabulary in `docs/agents/triage-labels.md`.

## Process

### 1. Gather context

Work from whatever is already in the conversation context. If the user passes a reference (a spec path, an issue number or URL) as an argument, fetch it and read its full body and comments.

### 2. Explore the codebase (optional)

If you have not already explored the codebase, do so to understand the current state of the code. Ticket titles and descriptions should use the project's domain glossary vocabulary, and respect ADRs in the area you're touching.

Look for opportunities to prefactor the code to make the implementation easier. "Make the change easy, then make the easy change."

### 3. Draft vertical slices

Break the work into **tracer bullet** tickets.

<vertical-slice-rules>

- Each slice cuts a narrow but COMPLETE path through every layer (schema, API, UI, tests): vertical, NOT a horizontal slice of one layer
- A completed slice is demoable or verifiable on its own
- Each slice is sized to fit in a single fresh context window
- Any prefactoring should be done first

</vertical-slice-rules>

Give each ticket its **blocking edges**: the other tickets that must complete before it can start. A ticket with no blockers can start immediately.

Give each ticket the spec's **Acceptance Scenarios** it makes pass, by name, or "None". A scenario belongs to the ticket after which it can pass, so it may need the tickets before it too. Every scenario in the spec belongs to a ticket. If one doesn't fit any, the breakdown is missing something. Don't add scenarios or change them: the owner approved those in the spec.

**Wide refactors are the exception to vertical slicing.** A **wide refactor** is one mechanical change (rename a column, retype a shared symbol) whose **blast radius** fans across the whole codebase, so a single edit breaks thousands of call sites at once and no vertical slice can land green. Don't force it into a tracer bullet; sequence it as **expand–contract**. First expand: add the new form beside the old so nothing breaks. Then migrate the call sites over in batches sized by blast radius (per package, per directory), each batch its own ticket blocked by the expand, keeping CI green batch to batch because the old form still exists. Finally contract: delete the old form once no caller remains, in a ticket blocked by every migrate batch. When even the batches can't stay green alone, keep the sequence but let them share an integration branch that all block a final integrate-and-verify ticket; green is promised only there.

### 4. Check the breakdown yourself

The breakdown is your decision. Don't ask the owner about granularity or blocking edges. Before publishing, check that:

- each ticket fits in a single fresh context window, and none is so small that it only makes sense with its neighbour;
- each blocking edge is one that genuinely gates the ticket, so that as many tickets as possible can start at once;
- every Implementation Decision and every Acceptance Scenario of the spec belongs to a ticket.

**If that leaves one ticket, publish none.** Add the line "**One piece:** no tickets." to the end of the spec's Testing Decisions, which is the one change this skill makes to a spec, and stop. The spec is then built straight from the spec.

### 5. Publish the tickets to the configured tracker

Publish the tickets. **How** depends on the tracker in `docs/agents/issue-tracker.md`; the tickets are the same either way, only the shape of the blocking edges changes:

- **Local files** → write one file per ticket under `.scratch/<feature-slug>/issues/<NN>-<slug>.md`, numbered from `01` in dependency order (blockers first). Each file's "Blocked by" lists the numbers/titles it depends on. Use the per-ticket file template below: one ticket per file, never a single combined file.
- **A real issue tracker (GitHub, Linear, …)** → publish one issue per ticket in dependency order (blockers first) so each ticket's blocking edges can reference real identifiers. Use the platform's native blocking relationship where it has one; otherwise set each ticket's "Blocked by" to the blocking issues. If the source was an existing issue, make each ticket its sub-issue (tracker doc's operation). Apply the `ready-for-agent` triage label unless instructed otherwise; the tickets are agent-grabbable by construction. If the spec doesn't have the label yet, because the owner hasn't approved its scenarios, neither do its tickets.

Work the **frontier**: any ticket whose blockers are all done. For a purely linear chain that means top to bottom.

Do NOT close or modify any parent issue, but for the line in step 4.

<local-ticket-template>

# <NN>: <Ticket title>

**What to build:** as in the issue template below.

**Blocked by:** the numbers/titles of the tickets that gate this one, or "None (can start immediately)".

**Status:** ready-for-agent

**Acceptance Scenarios:** the names of the spec's scenarios this ticket makes pass, or "None".

**Done when:** as in the issue template below. Leave it out if there is nothing to add.

**Needs the human:** as in the issue template below. Leave it out if there is nothing.

</local-ticket-template>

<issue-template>

## Parent

The spec's reference on the tracker.

## What to build

The slice, in a sentence or two: the end-to-end behaviour this ticket makes work. Then the names of the spec's Implementation Decisions it carries out. Don't restate them.

## Done when

Only what the spec doesn't say: a check that belongs to this slice alone, or where the slice ends when a decision is split between tickets. Don't copy the spec's Testing Decisions here. Leave the section out if there is nothing to add.

## Acceptance Scenarios

- The name of each of the spec's scenarios this ticket makes pass, or "None".

## Needs the human

What only the human can do for this ticket, such as a login on their machine. Leave the section out if there is nothing.

## Blocked by

- A reference to each blocking ticket, or "None (can start immediately)". Omit this section when blockers were set as native edges.

</issue-template>

In either form, avoid specific file paths or code snippets: they go stale fast. Exception: if a prototype produced a snippet that encodes a decision more precisely than prose can (state machine, reducer, schema, type shape), inline it and note briefly that it came from a prototype. Trim to the decision-rich parts, not a working demo, just the important bits.
