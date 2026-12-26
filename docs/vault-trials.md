# The vault trials

On 2026-12-25 we tried out, on the runner's own iPhone and desktop, whether documents travel both ways between the coach and Obsidian, and whether the version check protects the runner's edits (#31). Both held in every trial. This page records what was tried and what came back, mostly for whoever designs the Workout Page (#17).

The setup was the real one ([ADR 0005](adr/0005-athlete-record-on-the-runners-home-server.md)): the installed server, writing to the coach's folder in the runner's vault, which Obsidian Sync keeps in sync with both devices. All pages were made up, and are gone again.

A script led the runner through the trials. Except where it says that the coach wrote a page, the script did, with the same `write_document` the coach uses. It checked what had arrived with `read_document`.

**The times are rough.** The script asked the server about every 2 seconds, and "within 3 s" is the shortest time it reports. It counted from when the runner pressed Enter on the computer, just after doing something on a device. So the times leave out the moment before that, and some include finding a page or typing.

## A page from the server appears on both devices

A new page with a four-digit code in it appeared on the phone and on the desktop. The runner typed the code from the phone 19 s after the page was written, and from the desktop 43 s after. That includes finding the page and typing, and the desktop came second, so the sync itself was faster.

Then the runner asked the coach, in a chat, to write a page with one given line. It reached the server word for word, and appeared on both devices. This wasn't timed. (A first try ended without a page only because the message hadn't been sent to the coach.)

## An edit in Obsidian reaches the coach

The runner typed a word into a page on the phone, and then another on the desktop. Each was in `read_document` within 3 s. The rest of the page was unchanged.

## A write based on an old version is refused

The script then wrote to the same page with the version from before those two edits, and a text that would have replaced them. The server answered `conflict` and wrote nothing. The page's version stayed the same, and both edits were still there on both devices.

## Both sides change a page while the phone is offline

The version check can't help here: the server doesn't know about an edit the phone hasn't synced yet. So this trial shows what Obsidian Sync does with the two.

With the phone in airplane mode, the runner added `mango` to two pages. The server didn't have those edits, and the script added `walnut` to both pages. Once `walnut` was on the desktop, the phone went back online.

**Both edits were kept, once each, on both pages.** The untouched lines stayed as they were, the sync made no conflict copy, and the phone showed the same text as the server.

| | Before | The phone's edit | The server's edit | After the sync |
| --- | --- | --- | --- | --- |
| Far apart | `First line:` | `First line: mango` | | `First line: mango` |
| | `Last line:` | | `Last line: walnut` | `Last line: walnut` |
| Same line | `Shared line: apples` | `Shared line: apples mango` | `Shared line: apples walnut` | `Shared line: apples mango walnut` |

The first page changed on the server about 47 s after the phone was back online, which includes going back to Obsidian. The second had changed by then too.

## A table and a list, filled in on the phone

The runner filled in the same made-up Strength Session twice on the phone, once in a table and once in a list. Three exercises got a value and the fourth was left blank on purpose. **All three values came back exactly, from both, and the blank stayed blank.**

The table, as written:

```markdown
| Exercise | Target | Achieved |
| --- | --- | --- |
| Goblet squat | 3x10 at 40 | |
| Romanian deadlift | 3x8 at 90 | |
| Calf raise | 3x12 | |
| Side plank | 3x30 s | |
```

As it came back. Obsidian padded every column to an even width, so **every line of the table changed**, including the header and the row left blank:

```markdown
| Exercise          | Target     | Achieved   |
| ----------------- | ---------- | ---------- |
| Goblet squat      | 3x10 at 40 | 3x10 at 45 |
| Romanian deadlift | 3x8 at 90  | 3x8 at 95  |
| Calf raise        | 3x12       | 3x12, sore |
| Side plank        | 3x30 s     |            |
```

The list, as written:

```markdown
- Goblet squat (3x10 at 40):
- Romanian deadlift (3x8 at 90):
- Calf raise (3x12):
- Side plank (3x30 s):
```

As it came back. Only the values were added, and a space after the colon on the line left blank:

```markdown
- Goblet squat (3x10 at 40): 3x10 at 45
- Romanian deadlift (3x8 at 90): 3x8 at 95
- Calf raise (3x12): 3x12, sore
- Side plank (3x30 s): 
```

**The runner found the table easier**: "easier to read, parse, see".

The table took 7 s to fill in and the list 15 s. Don't read much into that. The runner started and stopped the clock by hand on the computer, each was filled in once, the table came first, and the list came nearly three hours later. The preference is the better evidence.

## An edit just before leaving Obsidian

The runner typed a word on the phone and left Obsidian at once, in two ways:

- **Obsidian swiped away**, so that it was closed: the edit was on the server within 3 s.
- **The phone locked**, with Obsidian still open: also within 3 s.

Neither needed Obsidian to be opened again.

## How far back to look

We asked the runner two questions for the Workout Page:

- **At the latest, when would you fill in or correct a page?** "3". The question gave "up to 3 days later" as an example, so we take that as about 3 days.
- **Where, and when, would you mostly do it?** On the phone, right after training.

That is what the runner expects to do, not something measured. An edit made while the phone is offline arrives only once it's back online, so it can come later than it was made.

## Removing the pages

The runner deleted the trial folder in Obsidian on the desktop. The pages were gone from the server within 3 s, and then from both devices. A last check found none on the server.

## What the trials don't show

- **Other conditions.** This was one iPhone, one desktop and one evening, and nearly every trial was done once. The network wasn't varied, and neither it nor Obsidian's version was noted. A slow connection, or another phone, may behave differently.
- **That the sync never drops text.** It kept both edits in two small cases, each with one word added on either side. Longer edits, changed or deleted text, and a table changed on both sides at once weren't tried. So ADR 0005's rule stands: a page the runner fills in is created once and not rewritten.
- **A long time offline.** The phone was offline for a few minutes at most.
- **Leaving Obsidian without a connection.** The phone was online in both of those trials.
