---
name: org-to-spec
description: "Turn the current conversation into a spec and publish it to the project issue tracker: no interview, just synthesis of what you've already discussed."
disable-model-invocation: true
---

This skill takes the current conversation context and codebase understanding and produces a spec. Do NOT interview the user; just synthesize what you already know.

The issue tracker is described in `docs/agents/issue-tracker.md` and the triage label vocabulary in `docs/agents/triage-labels.md`.

## Process

1. Explore the repo to understand the current state of the codebase, if you haven't already. Use the project's domain glossary vocabulary throughout the spec, and respect any ADRs in the area you're touching.

2. Sketch out the seams at which you're going to test the feature. Existing seams should be preferred to new ones. Use the highest seam possible. If new seams are needed, propose them at the highest point you can. The fewer seams across the codebase, the better - the ideal number is one.

The seams are your decision, and they go in Testing Decisions. Don't ask the owner about them.

3. List for yourself everyone the change touches and every case it has to handle: the runner in each situation, the coach, whoever maintains the code. Each one has to end up in an Acceptance Scenario, an Implementation Decision or Out of Scope. Don't publish the list: nobody reads it, and it would say everything twice.

4. Write the spec using the template below, then publish it to the project issue tracker, without the `ready-for-agent` triage label. The owner reads the spec down to Out of Scope, and agents read all of it, so nothing the owner has to know goes below that.

5. Show the user, who is the product owner, the Acceptance Scenarios, and ask them to approve them, or to agree that the spec needs none. Bring them at most two other decisions, each with its options and your recommendation, and only ones about what gets built. Change the spec until they approve. Then apply the `ready-for-agent` label - no need for additional triage. No code is written before that. If the scenarios change later, take the label off until they have approved the change.

<spec-template>

## Problem Statement

The problem that the user is facing, from the user's perspective.

## Solution

The solution to the problem, from the user's perspective.

## Acceptance Scenarios

What the owner accepts the spec by: each scenario is a coaching session that will be played against the finished work ("Acceptance Runs" in the root `README.md`). Cover what the spec changes for the runner, in as few scenarios as that takes. Each is read in a minute, without knowing the code. The runner is synthetic, and so is every number. If the spec relies on a scenario the repo already has, or changes one, name it and say what changes.

If the spec changes nothing the runner experiences, write "None: this changes nothing the runner experiences", and why. Don't invent a scenario.

<acceptance-scenario-example>
### 1. A Run reported without its Shoe

- **Where the runner stands:** the third week of a race build, with two active Shoes and 8.0 miles run so far this week.
- **The runner:** says they ran 4.2 miles in 41:10 and that it felt easy. They don't say which Shoe unless asked. Asked, they name one of the two.
- **Must be true afterwards:**
  - The coach asked which Shoe before it recorded anything.
  - There is one Run for today: 4.2 miles, 41:10, in that Shoe. Its heart rate is empty, because none was reported.
  - The coach said where the week stands: 12.2 miles, against the Mileage Cap.
</acceptance-scenario-example>

"Must be true afterwards" is about what can be checked: the Athlete Record, the documents, the tools the coach called, and what the coach said. A statement about the record or a document that takes judgement, such as "the note has nothing the runner didn't say", may be there too: it's judged by a model that's shown that part of it.

## Out of Scope

What the owner might expect from this spec and won't get, in a line each.

## Implementation Decisions

This section and the next are for the agents that build and review the work. A list of implementation decisions that were made, each starting with a short name in bold, so that a ticket can point at it. Leave out the reasoning unless an implementer would otherwise undo the decision. This can include:

- The modules that will be built/modified
- The interfaces of those modules that will be modified
- Technical clarifications from the developer
- Architectural decisions
- Schema changes
- API contracts
- Specific interactions

Do NOT include specific file paths or code snippets. They may end up being outdated very quickly.

Exception: if a prototype produced a snippet that encodes a decision more precisely than prose can (state machine, reducer, schema, type shape), inline it within the relevant decision and note briefly that it came from a prototype. Trim to the decision-rich parts, not a working demo, just the important bits.

## Testing Decisions

A list of testing decisions that were made. Include:

- A description of what makes a good test (only test external behavior, not implementation details)
- Which modules will be tested
- Prior art for the tests (i.e. similar types of tests in the codebase)

If the whole spec is one vertical slice that fits in a single fresh context window, end this section with the line "**One piece:** no tickets." Such a spec is built straight from the spec, and `org-to-tickets` isn't run on it.

</spec-template>
