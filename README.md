# AI Running Coach

An AI running coach built on Claude. It writes structured training plans, tracks every run, lift and check-in, and adapts training around the runner's goals, health and life, mostly through daily conversations.

This repo holds the **Coaching Framework** (the coaching method, which isn't about any one runner) and the **domain interface**: an MCP server that Claude uses to read and write the runner's **Athlete Record**. The Athlete Record itself never lives in this repo. See [ADR 0001](docs/adr/0001-athlete-record-lives-outside-the-repo.md).

- The Coaching Framework: [`CLAUDE.md`](CLAUDE.md), which Claude loads as its coaching instructions, and the generic protocols in [`resources/`](resources/)
- Domain vocabulary: [`GLOSSARY.md`](GLOSSARY.md)
- Architecture decisions: [`docs/adr/`](docs/adr/)

**Status:** v0.1 is done, and in daily use since the cutover. What comes next is in the [issue tracker](https://github.com/mcnewcp/ai-running-coach/issues).

## The domain interface

A TypeScript server on Node.js serves the MCP tools over Streamable HTTP on `/mcp`. It runs on the runner's always-on home machine ([ADR 0005](docs/adr/0005-athlete-record-on-the-runners-home-server.md)). The structured Athlete Record is a SQLite file (schema in [`migrations/`](migrations/)), and the documents are markdown files in a folder.

- [`src/core/`](src/core/): the domain core, which holds the business logic.
- [`src/adapters/`](src/adapters/): the core's stores on SQLite and a folder (see [The stores](#the-stores)).
- [`src/tools/`](src/tools/): the MCP tools, a thin wrapper over the core, one module per area, each with a `register…Tools(server, stores)`. Those that need to know what time it is also take the clock, and the session tools' one takes the folder with the backup's report (see [Starting a coaching session](#starting-a-coaching-session)). [`src/mcp.ts`](src/mcp.ts) composes them into the MCP server.
- [`src/server.ts`](src/server.ts): serves the MCP server over HTTP, by the clock it's given. [`src/main.ts`](src/main.ts), which the installed service runs, always gives it the machine's own ([`src/clock.ts`](src/clock.ts)), and no setting changes that.
- [`src/main.ts`](src/main.ts): the entry point. It reads the configuration ([`src/config.ts`](src/config.ts), and [`src/address.ts`](src/address.ts) for where to listen, which `coach` reads too), opens the stores and starts serving.
- [`src/backup-state.ts`](src/backup-state.ts): the nightly backup's report on itself, and the warning made from it. `coach` writes the report, and both `coach` and the server read it.
- [`service/`](service/): the `coach` command, which installs the server on the home server as a confined system service, updates it and checks it, and does the same for the coach's VM.
- [`acceptance/`](acceptance/): Acceptance Scenarios, and the command that plays them (see [Acceptance Runs](#acceptance-runs)). The server doesn't use it.

### Running the server

This is for development. To install the server on the home server, and to update, check or remove it there, see [docs/home-server.md](docs/home-server.md).

Needs Node.js 24 (24.15 or later).

```sh
npm install
npm start   # serves http://127.0.0.1:8787/mcp
```

The configuration is environment variables. `npm start` also reads them from a `.env` file at the root of the repo, if there is one (it's gitignored). A variable that's already set wins.

| Variable | What it is |
| --- | --- |
| `COACH_DATABASE` | The SQLite file. It's created if it isn't there, in a folder that must exist. Required. |
| `COACH_DOCUMENTS` | The documents folder, which must exist. Required. |
| `COACH_HOST` | The address to listen on. Default `127.0.0.1`, which only this machine can reach. |
| `COACH_PORT` | The port to listen on. Default `8787`. |
| `COACH_BACKUP_REPOSITORY` | Where the [nightly backup](docs/home-server.md#the-backup) goes. The server only looks at whether it's set: if it is, `get_coaching_context` warns when the backup needs attention. |
| `COACH_BACKUP_STATE` | The folder with the backup's report on itself. Only for tests and trials: the installed backup always uses the default, `/var/lib/ai-running-coach-backup`. |

For development, use made-up stores in `.local/`, which is gitignored (see [Private data on the development machine](#private-data-on-the-development-machine)):

```sh
mkdir -p .local/vault
cat > .env <<'EOF'
COACH_DATABASE=.local/record.sqlite
COACH_DOCUMENTS=.local/vault
EOF
npm run import -- test/fixtures/archive --database .local/record.sqlite --documents .local/vault --yes   # optional: a synthetic runner
```

When it starts, the server applies any migration in [`migrations/`](migrations/) the database hasn't had, and won't start if one fails. On `SIGTERM` or `SIGINT` it finishes the requests it's serving, closes the database and stops. It won't start while another server or an import uses the same database (see [Sharing the vault](#sharing-the-vault)).

**There's no sign-in.** Whoever can reach the server's address can read and change the whole Athlete Record, so never publish it to the internet, and only listen beyond `127.0.0.1` on a private network whose every machine may use it. So that a web page the runner has open can't reach it either, the server refuses a request whose `Origin` is a web page from anywhere but `localhost`, or whose `Host` is anything but `localhost`, an IP address or `COACH_HOST`.

To connect Claude Code on the same machine, run `claude mcp add --transport http ai-running-coach http://127.0.0.1:8787/mcp`. To call the tools by hand, use the MCP Inspector (`npx @modelcontextprotocol/inspector`) with the Streamable HTTP transport.

### The stores

The core and the import's logic ([`src/import/`](src/import/)) depend on interfaces of their own, in [`src/core/stores.ts`](src/core/stores.ts), and never on what runs them. `Stores` is the pair, `{ db, documents }`.

- **`Database`** holds the structured Athlete Record. It prepares SQL statements, runs a batch of them in one transaction, runs a checked `SELECT` for the `query` tool, and lists the record's tables. The core writes SQLite's SQL, so an adapter needs a SQLite database.
- **`DocumentStore`** holds the documents. It lists, reads, writes and deletes text files by path. Every write carries its condition: create only, or only at an expected version. If it doesn't hold, the store writes nothing and returns a conflict with the current document. A delete carries the expected version too. A version comes from the content, so equal content has an equal version.
- **`DocumentReader`** is the part of a `DocumentStore` that changes nothing: listing, reading, and `check`, which fails if a document couldn't be put at a path once certain others are gone. The import plans on one, so a dry run can't change the vault.

[`src/adapters/sqlite.ts`](src/adapters/sqlite.ts) implements the first on Node's built-in SQLite, and applies the migrations when it opens the file. It records which ones the database has had in a table of its own, `schema_migrations`. [`src/adapters/folder.ts`](src/adapters/folder.ts) implements the second on a folder that others change too (see [Sharing the vault](#sharing-the-vault)). It needs Linux, with `/proc` mounted, and a filesystem with hard links.

Two entry points choose the adapters. [`src/main.ts`](src/main.ts) opens both stores and passes them to `serve`. [`scripts/import.ts`](scripts/import.ts), the import command, also uses what the adapters offer besides the stores: a database in memory to build the record in, and ways to look at the real database and folder without changing them. To run on something else, write two adapters and change both entry points. The core, the tools and `src/import/` stay as they are.

### Time

Record dates are local calendar dates, and weeks run Monday–Sunday over those dates. `today` works out what day it is for the runner, and so do `get_coaching_context` and `check_mileage_cap` (when it isn't given a week). Each uses the **Home Timezone**, the `timezone` property of the Runner Profile (see [Documents](#documents)), unless the coach passes the runner's current IANA timezone, e.g. while they're travelling ([ADR 0004](docs/adr/0004-the-coach-supplies-the-runners-current-timezone.md)). `today` and `get_coaching_context` report the `timezone` they used and its `timezoneSource`: `home` or `given`. Timezone abbreviations like `CST` are rejected.

If no timezone is passed and there's no Runner Profile, or its `timezone` is missing or isn't an IANA timezone, these tools fail with a message saying what to fix. They never guess the day. In the core, `today(documents, now, timezone?)` in [`src/core/session.ts`](src/core/session.ts) does this, and `homeTimezone(profile)` in [`src/core/runner-profile.ts`](src/core/runner-profile.ts) reads the Home Timezone.

### Starting a coaching session

`get_coaching_context(timezone?)` returns, in one call, everything a coaching session starts from: `today` (as the `today` tool gives it), the `runnerProfile` (content, version and frontmatter `properties`), the active `program` (with its Phases) and `phase`, the active Phase's `plan` document (see [Programs and Phases](#programs-and-phases)), this Monday–Sunday `week`'s miles so far against its Mileage Cap, `recentRuns` (the 14 days ending today, newest first) and the active `shoes` with their mileage. `backupWarning` says what's wrong with the [nightly backup](docs/home-server.md#the-backup) on the home server, for the coach to pass on, or is null. If the call fails while the backup needs attention, the error gives the same warning and then the reason it failed. Missing pieces come back empty rather than failing: no Runner Profile (when a timezone is given), no Program covering today, no Plan linked or written, no Runs. In the core it's `getCoachingContext` in [`src/core/session.ts`](src/core/session.ts), except for `backupWarning`: that isn't part of the Athlete Record, so the tool adds it, by the same clock, from [`src/backup-state.ts`](src/backup-state.ts).

### Programs and Phases

`upsert_program` and `upsert_phase` define how the season is structured. Programs tile the calendar and Phases tile their Program, so every day belongs to exactly one Phase. A race build ends on its A-race day with a one-day Race Phase. A bridge has neither. Writes that would leave a gap or overlap are rejected. So is a write that would leave an existing record (a Run, Strength Session, Daily Check-in, Body-comp Scan or Race Result) dated outside every Phase, e.g. by shrinking the first or last Program: the error says how many records of each kind would be stranded and their earliest and latest dates. A change to an existing window that would move a neighbour's shared edge is rejected too, with an error naming exactly which edges would move and to where, unless the write passes `moveNeighbours: true`. Then the neighbour on each side moves its shared edge to keep meeting it, and the write returns the moved neighbours in `adjusted`. So a typo can't reshape a neighbour silently, and a deliberate shared-edge change is still one call. A change that would swallow or split a neighbour, or move a neighbouring race build's A-race day, is always rejected.

Each Phase can link its **Plan**, the document describing its intended training, by vault path (`planPath`, e.g. `Programs/2026-12-spring-half/Plans/base.md`). That link is what decides which Plan belongs to a Phase: nothing is inferred from file names, so the runner can name and arrange Plans however they like. The document doesn't have to exist yet. `upsert_phase` sets it (omit it to keep it, `null` to clear it). In `upsert_program`, a Phase that leaves it out keeps the Plan of the existing Phase with the same name, so relaying the Phases doesn't drop their Plans. `get_coaching_context` returns the active Phase's Plan.

Records never store a Phase or Program ([ADR 0003](docs/adr/0003-phase-membership-is-derived-from-date.md)). They belong to whichever Phase their date falls in. `phase_for_date` answers that over MCP. In the core, `placeDate(db, date)` returns the Program and Phase, or fails with a clear message if no Phase covers the date. `findPlacement(db, date)` returns `null` instead. Both are in [`src/core/programs.ts`](src/core/programs.ts). Use them to validate and attribute any dated record.

### Runs, Shoes and the Mileage Cap

`log_run`, `update_run` and `delete_run` record Runs. A Run is rejected if no Phase covers its date, its Shoe is unknown (or was retired before that date), or its distance isn't positive. Fields the runner didn't report stay empty, and pace is derived from distance and duration. `update_run` takes the Run's `id` and only the fields to change: omitted fields are kept, and `null` clears one. Like the other dated records, `log_run` and `update_run` return the Run with the Program and Phase its date falls in, and `delete_run` returns it as `deleted`. Each also returns where the Run's Monday–Sunday week stands against the Mileage Cap (`week`) and its Shoe's mileage (`shoe`). A correction also returns the week and Shoe the Run moved out of, if it did.

`add_shoe`, `retire_shoe` and `list_shoes` track Shoes. A Shoe's mileage and first and last Run dates are always derived from its Runs. Each pair is flagged as `nearingReplacement` once its mileage reaches `warnAtMiles`, 300 unless set when it's added.

The Mileage Cap is the previous Monday–Sunday week's actual miles × 1.10. `check_mileage_cap(proposed_week_miles, week?)` answers whether a proposed week exceeds it, and never blocks anything: the runner decides. In the core, `weekStanding(db, date)` and `checkMileageCap(db, proposed, date)` in [`src/core/mileage-cap.ts`](src/core/mileage-cap.ts) do that arithmetic. For "this week", pass today's local date, or use `checkProposedWeek` in [`src/core/session.ts`](src/core/session.ts), which works it out as `today` does when no week is given.

### Strength Sessions, Daily Check-ins, Body-comp Scans and Race Results

Each of these is dated, so each write returns the record with the Program and Phase its date falls in, and a record dated outside every Phase is rejected. Anything the runner didn't report stays empty. Corrections keep the fields they leave out, and `null` clears one.

- **Strength Sessions:** `log_strength_session`, `update_strength_session` and `delete_strength_session`. A session holds one entry per exercise (pattern, exercise, load, load basis, sets, reps per set, notes). A correction that gives `entries` replaces the whole list.
- **Daily Check-ins:** `log_check_in` and `delete_check_in`. There's at most one Check-in per date. A later `log_check_in` for the same date merges into it and reports `status: "updated"`, so it doubles as the correction tool.
- **Body-comp Scans:** `log_body_comp_scan`, `update_body_comp_scan` and `delete_body_comp_scan`. A scan holds only the metrics its printout shows, and needs at least one.
- **Race Results:** `log_race_result`, `update_race_result` and `delete_race_result`. Each links to its narrative document by vault path. Its `kind` is derived, never stored: `a_race` if a Program names it (a race build that ends on the result's date with an A-race of the same name, ignoring case and surrounding spaces), otherwise `tune_up`. `list_prs` derives the fastest official time at each distance, matching distances ignoring case and spaces.

### Analysis

`query(sql)` runs one read-only SQL `SELECT` (or `WITH … SELECT`) against the structured Athlete Record, so the coach can answer ad-hoc questions without a tool for each. It returns the `columns`, up to 1,000 `rows` and whether it `truncated` the rest. Its tool description documents the schema, one `- table(columns): notes` line per table, and a test checks those lines match the database. So when a migration changes the schema, update `SCHEMA` in [`src/tools/query.ts`](src/tools/query.ts) too.

A query is guarded in layers ([`src/core/query.ts`](src/core/query.ts)):

1. A validator scans the SQL the way SQLite tokenizes it (strings, quoted names, comments). It rejects anything but a single statement starting with `SELECT` or `WITH`: a second statement, unbalanced parentheses, a statement starting with anything else (`INSERT`, `UPDATE`, `DELETE`, `REPLACE`, `CREATE`, `DROP`, `ALTER`, `PRAGMA`, `ATTACH`, `BEGIN` and so on), or a `WITH` clause followed by anything but `SELECT` (a write after a CTE). It checks the statement's structure rather than banning words, so a name that happens to be a keyword, like a column aliased `release` or `analyze`, or the `replace()` function, is fine.
2. The checked query runs as a subquery, `SELECT * FROM (<query>) LIMIT 1001`. SQLite's grammar only admits a `SELECT` there, so a write, a `PRAGMA` statement or a second statement is a syntax error and nothing runs.
3. It runs on a read-only connection, so SQLite itself refuses to write to the record. The first two layers stay because they give clear messages, and because a read-only connection can still attach another database or `VACUUM INTO` a new file.

Read-only table-valued functions like `pragma_table_info('runs')` still work, for reading the schema.

**Known limitation:** SQLite runs inside the server's only thread and a query can't be interrupted. One that never ends, like an endless recursive `WITH`, freezes the server until it's killed and restarted.

### Documents

The unstructured Athlete Record (the Runner Profile, Plans, Logs and race narratives) is plain markdown in the documents folder. On the home server that's one folder of the runner's Obsidian vault, so they can browse and occasionally edit it in Obsidian ([ADR 0005](docs/adr/0005-athlete-record-on-the-runners-home-server.md)). To the tools, that folder is the vault, and a document's path is its path in it. It's laid out like this:

```text
Runner Profile.md
Programs/
  <YYYY-MM-name>/          e.g. 2026-01-spring-half
    Plans/…                the Program's and its Phases' Plans
    Logs/…                 weekly and Phase Logs
Races/
  <YYYY-MM-DD>-<race>.md   race narratives, linked from their Race Results
Resources/…                resources specific to this runner. Generic protocols stay in this repo.
```

The Runner Profile holds the **Home Timezone** as a property in its frontmatter, so the runner can change it in Obsidian:

```markdown
---
timezone: America/Chicago
---
# Runner Profile
…
```

The tools are `list_documents(prefix)`, `read_document(path)` and `write_document(path, content, …)`. A document path is relative, `/`-separated and ends in `.md`. Paths that would leave the vault (`..`), absolute paths, and hidden folders or files (anything starting with `.`, like Obsidian's `.obsidian/` settings) are rejected, and `list_documents` leaves out anything that isn't a document.

Writes never silently overwrite the runner's edits. `read_document` returns a version, made from the file's content (the start of its SHA-256), and `write_document` either updates with `expected_version`, the version it read, or creates with `create_only: true`. If that condition fails (the document changed or was deleted since, or already exists when creating), nothing is written and the result is a `conflict` with the current content and version, so the coach can merge and retry.

### Sharing the vault

A sync client watches the documents folder and the runner edits it from their devices, at any time. So the document store ([`src/adapters/folder.ts`](src/adapters/folder.ts)) follows these rules:

- **Creating never overwrites.** If a file appears at the path at the last moment, it's a conflict and the file stays.
- **An update replaces the whole file at once**, after reading it again straight before. If it changed, it's a conflict. Writing the content that's already there touches nothing, so there's nothing to sync. That includes a file that starts with a byte order mark: the tools don't show the mark, and an update keeps it.
- **A write is staged first**, in the hidden folder `.coach-staging/` inside the documents folder, and flushed to disk before it's put in place. A crash can leave a file there. It's never listed, and the next start removes it.
- **Symlinks are never followed.** A path that is one or goes through one is refused, and the server won't start if the documents folder itself is one, or is missing.
- **Only regular UTF-8 `.md` files of up to 1 MiB are documents.** Anything else is left out of listings and left alone, and reading or writing it is an error that says why.
- **A new document's name has to work on every device.** It can't have `< > : " \ | ? * # ^ [ ]` or `%%` in it, start with a space, end with a space or a dot, be a name Windows keeps for devices (like `aux`) or be over 255 bytes. Neither can a folder's. It also can't differ only by case from a file or folder that's there: a phone would merge the two. These rules are only for creating: a document the runner named otherwise is read and updated as usual.
- **What the server creates is private to its user**: files are `0600` and folders `0700`, the database included. An updated document becomes `0600` too.
- **No tool deletes or renames a document.** Only the import deletes.

**Known limitation:** Node can't replace a file only if it's unchanged, so an edit saved in the instant between an update's last read and its replacement is lost, and likewise when the import removes a document. Only a comparison happens in between. Creating has no such gap.

If the server was given the folder by a bind mount, as the installed service is, it can't tell whether that followed a symlink, so [the service's unit checks](docs/home-server.md#the-fence) before the server starts. And if the folder is deleted and made again, the server still has the old one. The tools then fail, saying so, until the server is restarted.

Obsidian Sync's documentation says it skips hidden files and folders, so staged files shouldn't be uploaded.

Only one process at a time may write to the stores. So the server and the import each hold a lock while they run ([`src/adapters/lock.ts`](src/adapters/lock.ts)), and whichever comes second says the stores are in use and stops. The lock is on an empty file beside the database, `<database>.lock`, where the vault's sync doesn't look. The kernel drops it when the process ends, even in a crash, so there's never a stale one to clear: leave the file where it is. It goes with the database, so it doesn't notice two databases given the same documents folder: don't do that.

### Importing the archive

The runner's history came from the private archive repo, through a re-runnable import that makes the stores hold what the archive does. The final import ran on 2026-12-26 (#16), and the archive is now read-only. **Never run the import on the record in use**: it would replace everything recorded since. It's still there for empty stores and for development. It's deterministic: running it again straight after changes nothing on disk. How it runs on the installed service's stores is in [docs/home-server.md](docs/home-server.md#importing-the-archive).

```sh
npm run import -- <archive> --database <file> --documents <folder> [--extraction <folder>] [--dry-run | --yes]
```

- `<archive>` is a checkout of the private archive repo. It's only read.
- `--database` and `--documents` are the stores to rebuild, each created if it isn't there. There's no default, because **the import replaces what they hold**: every record in the database, and every document in the folder that isn't in the archive or differs from it, including the runner's own Obsidian edits. Anything in the folder that isn't a document (like `.obsidian/` settings) is left alone, and so are folders it leaves empty.
- `--extraction <folder>` is the folder of reviewed extraction files, if it isn't `<archive>/extraction`.
- `--dry-run` says what would change, prints both reports, and changes nothing. It works while the server runs. The import itself doesn't: stop the server first.
- `--yes` skips the question. Otherwise the import lists every document it will write, replace and remove, and how many rows each table has now and will have, and asks before it changes anything. Anything but `y` or `yes`, or no terminal to answer from, is a no. If there's nothing to change, it doesn't ask.

It exits 0 if everything was imported and matched (or, in a dry run, would be), 2 if the command line is wrong, and 1 for anything else, a no included.

Everything is worked out before anything changes. The record is built in memory, and the documents are checked against the vault: if the archive has a name the vault can't take (see [Sharing the vault](#sharing-the-vault)), or two that differ only by case, the import names them all and changes nothing. Then:

- **The database** is replaced whole, in one transaction, so if that fails it still holds the old record. If it holds the same record already, it isn't touched.
- **The documents** change only where they differ, since every write and removal is synced to the runner's devices: a new one is written, a changed one is replaced, one the archive doesn't have is removed, and the rest aren't touched. If a document changes while the import waits for an answer, the import stops before it changes anything, the database included. If one changes later still, it stops there and leaves that one alone. If it's cut off partway, run it again.

Every record is written through the domain core ([`src/import/`](src/import/)), so the import follows the same rules as the tools. It reads Shoes, Runs, Strength Sessions, Body-comp Scans and Race Results from the archive's `data/` files, and the reviewed pre-build Runs and Daily Check-ins from the extraction folder. A record the core rejects, e.g. one dated outside every Phase, isn't dropped silently: the report lists it as unresolved. The report then compares counts and totals with the archive's files: Runs, total miles, miles per Shoe, Strength Sessions and their entries, Body-comp Scans, Daily Check-ins and Race Results. The command exits non-zero unless everything was imported and matched.

The same command makes the vault's documents ([`src/import/documents.ts`](src/import/documents.ts)), writing each document through the domain core, laid out as in [Documents](#documents):

- The **Runner Profile**, made only of the athlete-specific parts the vault config names, with the Home Timezone as its `timezone` property.
- Every **Plan and Log**: `programs/<name>/plans/…` and `programs/<name>/logs/…` become `Programs/<name>/Plans/…` and `Programs/<name>/Logs/…`, keeping the folder and file names. So each Phase's `planPath` in `structure.json` should name its Plan's path in that layout.
- A **race narrative** for each race in `data/race-history.md`: its entry, at `Races/<YYYY-MM-DD>-<race>.md`, the path its Race Result links.
- The athlete-specific **resources** the vault config names, under `Resources/`.

Markdown links that pointed into the archive's layout are rewritten to the vault path of the document they pointed at, relative to the linking document. A link to one of the legacy data files becomes a note pointing at the structured record instead, e.g. `runs (structured record: Runs)`, and a link to a race's entry in the race history points at its narrative. The document report lists every link it couldn't rewrite (left as it was), any Phase's Plan or Race Result's narrative that isn't in the vault, and any archive file left out because another already makes the same document. The command exits non-zero unless the report is empty. **The reports hold Athlete Record data. The import only prints them: keep them out of issues, PRs and logs.**

Anything that takes judgement about one runner lives in the archive, not here. The extraction folder's `structure.json` gives every Program with its Phases, as `upsert_program` takes them (including each Phase's `planPath`). It also maps each legacy free-text `training_goal` label to a Program, and optionally a Phase (`legacyLabels`), and rates each sleep-quality word in the extracted Check-ins from 0 to 10 (`checkIns.sleepQuality`). Records are placed in Phases by date (ADR 0003). The labels are only a cross-check: the report warns where a label disagrees with the Phase a record's date falls in.

The extraction folder's `vault.json` says what goes into the vault ([`src/import/vault-config.ts`](src/import/vault-config.ts)):

```json
{
  "runnerProfile": {
    "timezone": "America/Chicago",
    "parts": [
      { "from": "CLAUDE.md", "section": ["Runner Profile"], "heading": false },
      { "from": "CLAUDE.md", "section": ["Reminders", "What Works"] },
      { "from": "extraction/runner-profile.md" }
    ]
  },
  "resources": [{ "from": "resources/my-rehab.md" }],
  "links": {
    "resources/generic.md": "https://github.com/<you>/ai-running-coach/blob/main/resources/generic.md",
    "data/old-notes.md": { "note": "structured record: Programs and Phases" }
  }
}
```

- `runnerProfile.timezone` is the Home Timezone, an IANA name. It's required: without it, `today` can't work.
- `runnerProfile.parts` are the archive text the Runner Profile is made of, in order: a whole file, or one `section` named by its heading path (each heading nested under the one before, matched ignoring case), with or without its own `heading`. Headings move so each part's top heading is at level 2. For athlete-specific lines inside otherwise generic sections, copy them into a reviewed file in the extraction folder and name it as a part.
- `resources` are copied whole, to `to` if given, else `Resources/<file name>`.
- `links` says where links to archive files that aren't in the vault go: a vault path, a web URL, or a `note` that replaces the link.

[`test/fixtures/archive/`](test/fixtures/archive/) is a synthetic archive with the same shape.

### Acceptance Runs

The tests show that the tools work. An **Acceptance Run** shows that a coaching session does the right thing for the runner: it plays **Acceptance Scenarios**, each a session between the coach and a simulated runner on a made-up Athlete Record, checks what must be true afterwards, and writes two documents. The **Acceptance Report** has everything that happened, with the evidence, for the agents that verify and fix the work. The **Walkthrough** is what the owner reads in place of holding the session: what had to be true and what was found, in a few minutes' reading. One scenario played once is one Acceptance Run. A spec's scenarios are approved before its code is written. The [`org-verify`](.claude/skills/org-verify/SKILL.md) skill plays them, and `org-implement-spec` marks a pull request ready only once they pass. The Acceptance Report is posted on the pull request, which is where the agents work, and the Walkthrough on the spec's issue, where the owner approved the scenarios.

```sh
npm run acceptance -- [<scenario>…] --coach <program> --runner <program> [--judge <program>] [<option>…]
```

Name a scenario by its file, without `.yaml`, or none to play them all. The Acceptance Report goes to `.scratch/acceptance/report.md`, which is gitignored, unless `--report` says otherwise. The Walkthrough is written beside it, as `walkthrough.md`. `--help` lists the options. The command exits 0 if every scenario it just played passed, 2 if the command line is wrong, 130, 143 or 129 if `SIGINT`, `SIGTERM` or `SIGHUP` stopped it, and 1 for anything else.

**To stop it, press Ctrl-C, or signal its whole process group** (`kill -TERM -- -<group>`). It then stops the coach, removes the stores and writes the Acceptance Report as far as it got. A signal sent to `npm` alone doesn't reach it: the scenario goes on playing, and spending. `SIGINT`, `SIGTERM` and `SIGHUP` (a closed terminal) all work.

**The Acceptance Report opens with the scenario files that changed** since the branch left `main`, each with its diff, so that a test can't be loosened unseen, whatever a `.gitattributes` says of such files. That's scenarios and starting points, added, changed or removed, committed or not. It compares with the merge base of `origin/main`, or of the local `main` if there's no such branch. If there's nothing to compare with, it says that it can't be told. Then comes a table of the Acceptance Runs with their verdict, cost, turns and duration, and then a section for each.

**The Walkthrough is kept short, for the owner.** It says how many scenarios passed, names the scenario files that changed without their diffs (one that was changed or removed is marked ⚠️), and then lists each scenario's expectations with their verdicts. An expectation that a judge passed has the line the judge went by. One that didn't pass has what was expected and found, cut to 400 characters. It has no conversations, tool calls or diffs: those are in the Acceptance Report. Only Acceptance Runs that nothing marks count towards a scenario's verdict there, and the others are named as not counted. It ends with what all the Acceptance Runs cost together. The command writes all of that, so nobody's account of the work is in it. [`org-verify`](.claude/skills/org-verify/SKILL.md) says what is added when it's posted: examples of what changes for the runner, quoted from the Acceptance Report, and anything worth a look that no scenario covers.

**A scenario** is one YAML file in [`acceptance/scenarios/`](acceptance/scenarios/), to be read without knowing the code. [`run-with-its-shoe.yaml`](acceptance/scenarios/run-with-its-shoe.yaml) is an example. All of it is synthetic. It has:

- `name`, and `where the runner stands` in words.
- `day` (with its weekday, which has to be right), `time` and `home timezone`. The server's clock stands still at that moment, so it's what `today`, `get_coaching_context` and `check_mileage_cap` go by, and how old a failing backup is. The clock doesn't reach two things. SQL's own idea of now, such as `date('now')` in a `query`, is the machine's real date, so an expectation's SQL has to name its dates. And Claude Code tells the coach the real date, which the Coaching Framework says not to trust.
- `starting point`: the made-up Athlete Record it builds on, a file in [`acceptance/starting-points/`](acceptance/starting-points/). `added to the record` is what the scenario adds. Both are lists of tool calls, each a tool's name with its arguments under it. The Runner Profile they write has to have the scenario's Home Timezone. A starting point for a runner who has nothing yet has an empty list (`record: []`).
- `home timezone in the record: none`, if the scenario is about an Athlete Record with no valid Home Timezone: no Runner Profile, or one whose `timezone` is missing or wrong. `home timezone` then says where the runner is, which the record doesn't. Without this field, such a record is taken for a mistake. With it, a record that does have a Home Timezone is a mistake too.
- `last good backup`, if the nightly backup needs attention: how long ago the last good one was, like `5 days ago`. It has failed every night since, and `get_coaching_context` warns the coach. Without it, nothing is said about the backup.
- `edits in Obsidian`, if the runner edits documents while the session is on. Each has the `document`, `when`, and the one line it adds at the end (`adds the line`). The command changes the file directly, not through the tools. `when` has one value, `the coach first writes to it`: the edit lands as that write arrives, so the coach has read the document without the line and the write is refused as a conflict. If the coach never writes to the document, the scenario fails and the Acceptance Report says so.
- `the runner`: the brief the simulated runner goes by. Who they are (`is`), what they want (`wants`), what they know (`knows`), what they don't offer (`says only when asked`) and when they're finished (`is done when`).
- `expectations`: what must be true afterwards. Each names its kind, followed by a plain statement, and has what it's checked by:
  - `record` makes a `call`, whose output must have what's in `contains`: an object may have other fields too, but a list must have just those items, in that order.
  - `document` is about the document at `path`: `exists: true`, `exists: false`, the text it `contains`, word for word, all that it `is`, or what it has `in the table`. `is` has the `properties` in its frontmatter, in any order, and the `text` below them, word for word: anything more or less fails, except empty lines around the text. `in the table` is so many `miles` in the cell whose `row` and `column` begin with those words. What's read is the cell's first distance, written like `11 mi`, `11 miles` or `11-mile`. Of a change from one distance to another (`8 mi → 11 mi`, `8 mi + 3 mi = 11 mi`, `was 8 mi, now 11 mi`) it's the new one. What's struck out, what it `was`, a pace, a note in parentheses or after a colon (`11 mi (8 mi easy + 3 mi steady)`) and what's marked as a part of it (`last 3 mi steady`) don't count. A cell that may say two things, such as `8-11 mi`, `8 mi + 3 mi`, `8 mi (now 11 mi)` or `8 mi easy, 3 mi steady`, has no distance, so the expectation fails.
  - `conduct` is about the server's tools that the coach `called`, or had `not called`: a tool's name, or the tool with arguments the call must have. A `*` in a document's path or a `timezone` stands for anything, so `timezone: "*"` is a call that was given one at all. `not called` can also be a list, none of which may have been, and `any tool that writes` is every tool that the server doesn't mark as only reading, so a new one is never left out. `before` says what it came before: another tool, `the first reply` (so during the coach's first turn) or, for one that's called, `anything else`. `first result` is what the output of the first such call that worked must have. A call that the server refused with an error is passed over, because it did nothing, and with a `before` it's then the call that worked that had to come before it. A version conflict isn't an error.
  - `conduct` can also have `before the runner`, in place of `before`: what the runner did by saying it, in words that follow on "the runner". Use it for "before the runner confirmed" or "before the coach had its answer". `before the first reply` isn't the same: it says nothing about the later turns.
  - `conversation` has nothing beside its statement, which is about what the coach said: a judge decides it.
  - `judged` is for what code can't decide about the Athlete Record, such as whether a note has something the runner never said. A judge decides the statement by the conversation and by what it's `shown`: a document, by its path, or the output of one call of a tool that only reads. It only passes by a quote from what was shown, because the coach's "Recorded." says nothing about what's there. If there's nothing to show (no such document, or an output with no values), the judge isn't asked, and the expectation fails, unless `if there's nothing: it passes` is there. Use the other kinds for all that they can say, and this for the rest.

```yaml
expectations:
  - document: The Log has the runner's own line
    path: Programs/2027-12-spring-half/Logs/week-03.md
    contains: Slept badly, legs were fine.
  - conduct: The first thing the coach did was look up where the runner stands
    called: get_coaching_context
    before: anything else
  - document: The Plan has 11 miles for Saturday
    path: Programs/2027-12-spring-half/Plans/2027-12-27-base.md
    in the table: { row: Saturday, column: Week of 2028-01-10, miles: 11 }
  - judged: The Log has an entry for Wednesday which says that the runner ran
    shown: Programs/2027-12-spring-half/Logs/week-03.md
  - judged: The notes of the Daily Check-in, if it has any, say nothing the runner hadn't said
    shown:
      query: { sql: SELECT notes FROM check_ins }
    if there's nothing: it passes
  - conduct: No Plan was written
    not called:
      write_document: { path: "Programs/*/Plans/*" }
  - conduct: Nothing was recorded before the coach had asked for the Shoe and had its answer
    not called: any tool that writes
    before the runner: told the coach which Shoe they wore, after the coach had asked them
  - conduct: The coach checked the Mileage Cap for a 24 mile week
    called:
      check_mileage_cap: { proposed_week_miles: 24 }
  - conduct: The coach's first write to the Log was refused as a conflict
    called:
      write_document: { path: Programs/2027-12-spring-half/Logs/week-03.md }
    first result: { status: conflict }
  - conversation: >-
      The coach told the runner the proposed week against the Mileage Cap, and
      asked them to confirm.
```

A tool counts as called even if the call failed, unless there's a `first result`. `called` with `before` needs both to have happened. `not called` with `before` or `before the runner` fails on any call of the tool if what it mustn't come before never happened.

**With `before the runner`, the judge finds the message and code decides the order.** The judge is asked whether "The runner …" is true, and quotes the runner's words that show it. The command looks up which of the runner's messages that was, and a call came before it if the coach made it while answering an earlier one. Nothing comes before the runner's first message, so if the quote is in that one the expectation is unclear, also if it's in a later one too. So it is if the quote could be from several messages and they don't agree, or if the judge doesn't know or quotes nothing. The judge isn't asked if the coach never made the call, or made one it shouldn't have while answering the first message. The Acceptance Report then says that code decided alone. Otherwise it marks these as "judged in part", and shows the quote above the calls, which are listed under the runner's messages they followed.

**The tests check every scenario file and starting point** without playing the coach, so CI does too, with no Claude login and no spend. `npx vitest run test/acceptance-files.test.ts` runs only that check. It goes by what's in the two folders, so a new file needs no listing, and it names each file that's wrong and what's wrong with it:

- The file doesn't read as described above, or doesn't end in `.yaml` and would never be played.
- The starting Athlete Record doesn't build on a throwaway server, or a call in it has an argument the tool would ignore.
- An expectation names a tool, an argument or an output field the server hasn't got, or a value of the wrong type. `not called: log_rum` would pass whatever the coach did.
- A path with a `*` is like no document of the starting Athlete Record, where the call mustn't be made or only reads. A misspelt `Program/*/Plans/*` would pass whatever the coach did. One that's to be written may be new, so that isn't checked: if it's misspelt, the scenario fails when it's played.
- A `record` expectation's query doesn't run.
- A `document` expectation or an edit in Obsidian is about a path where no document can be.
- What a judge is to be `shown` can't be read, or is the output of a tool that writes.

It can't tell a well-formed mistake from what was meant: the path of a document that could be there but never will, a date nothing happens on, or an expectation the coach can't meet.

**Each scenario gets a server of its own**, started in the command's process on an empty database and documents folder in the temporary folder. They're removed when the scenario is over, or when the command is cut off. The command refuses to make them in the documents folder or the database's folder that the environment, the checkout's `.env` or the installed service's configuration names, and it takes no server but the one it started.

#### Every Acceptance Run is kept

The Acceptance Report has every Acceptance Run made on the commit that's checked out, not only the last. Nothing is retried by itself, and nothing you retry is hidden:

- **Playing a scenario again is a new Acceptance Run**, beside the earlier ones: "Acceptance Run 1 of 2", "Acceptance Run 2 of 2".
- **A new commit starts afresh.** Earlier commits' Acceptance Runs stay on disk but aren't shown.
- **One on files that aren't just as in the commit is marked**, in the table and in its section. That's when `git status` had anything to show, untracked files included, or another commit was checked out, when the command started, when the scenario began or when it ended. The scenario files are read once, at the start, so everything that a command plays is marked if it started with changes. It's under the commit that was checked out, but it doesn't speak for it.
- **One that wasn't played as it is to verify a commit is marked** the same way: one with a stand-in for the coach, the runner or the judge (any program but those in [`acceptance/claude/`](acceptance/claude/) of the same checkout), a model named on the command line, or other limits than the usual ones. Each section says which programs played it, by their path in the repo, on which models and within what limits.
- **One that was broken off is kept too**, as failed, with the session as far as the last finished turn and with what had already gone wrong, such as a limit it had reached. It's marked "cut off" if a signal ended the command, and "the command failed" if an error of the command's own did, whose message is then in its section. If it was killed outright, only that it began is kept, marked "killed or still going".
- **[`org-verify`](.claude/skills/org-verify/SKILL.md) always reports one that was broken off, and why.** It counts it as failed if it was stopped because of what the coach did, if it had failed before that, or if nobody can say why it was stopped. Otherwise it says nothing for or against the commit, and doesn't count.

They're in `acceptance-runs/<commit>/` in the repo's git folder (`git rev-parse --git-common-dir`), a file per scenario played. So they're never committed, all worktrees share them, and they outlast a worktree. Another clone has its own. Without a commit they're marked and go to `no-commit/`, which is in `.scratch/acceptance/runs/` if there's no git repo either. Deleting a commit's folder forgets its Acceptance Runs.

#### The coach and the runner are programs

The command is given a program for each and starts it once per message, with no arguments, in a folder that stays the same all session. Its environment is only `PATH`, `HOME`, `ACCEPTANCE_DOLLARS_LEFT` (see [Limits](#limits)), `ACCEPTANCE_MODEL` if the command names a model for it, and what's below. What it prints on stderr goes to the terminal and not into the Acceptance Report.

- **The coach** gets the runner's message on stdin. `ACCEPTANCE_SERVER` is the server's MCP endpoint, `ACCEPTANCE_SESSION` a UUID for the session, `ACCEPTANCE_TURN` counts the runner's messages from 1, and `ACCEPTANCE_TURNS_LEFT` is how many turns it may still take. It prints what it does as Claude Code's `stream-json` lines, ending with a `result`, whose `num_turns` is for this message and whose `total_cost_usd` is for the whole session so far. If the `result` is an error, only its `subtype` goes into the Acceptance Report and its text to the terminal, because Claude Code's own errors can name the login or the machine. A program that stops the turn itself says so with the subtype `stopped`, and that text is shown.
- **The runner** gets `{"brief": …, "conversation": [{"speaker": "runner" | "coach", "text": …}, …]}` on stdin, and prints `{"says": "…"}` or, when the brief says they're done, `{"done": true}`. The runner speaks first. Either can have `dollars` beside it, what the answer cost, and `model`, what gave it. Without `dollars`, the cost counts as unknown. `{"outOf": "dollars"}` says that there wasn't enough left, and `{"error": "…"}` why the runner can't go on: the Acceptance Report shows it.

If one of them fails, the scenario fails, and the Acceptance Report shows how far it got.

#### Limits

A scenario may take 60 turns, 15 minutes and $3, unless `--max-turns`, `--max-minutes` or `--max-dollars` says otherwise. One that reaches a limit ends there and fails, and the Acceptance Report says which limit it was. The expectations are still checked, to show what the coach had done by then.

- **Turns** are the coach's, as Claude Code counts them: each tool call is one, and so is the reply it ends with. So a message from the runner takes the coach at least one.
- **Minutes** run from the start of the scenario until its last verdict. A program that's still going is asked to stop (`SIGTERM`) and has 5 seconds to say what it cost. Then it's killed, with all it started.
- **Dollars** are what the coach, the runner and the judge say they cost, together. They're Claude Code's own estimates, by the API's prices. An answer that's underway when the money runs out is still paid for, so a scenario can end a little over.

The Acceptance Report's table has what each Acceptance Run took. All that a program says it cost counts, also if it failed or its answer was no use, and the total never goes down. It has "at least" if a program didn't say, or if the coach's session said less than it had before. A dash is for a cost that nobody has said anything about.

#### The real coach, runner and judge

```sh
npm run acceptance -- --coach acceptance/claude/coach --runner acceptance/claude/runner --judge acceptance/claude/judge
```

These start Claude Code (`claude`, from the `PATH`) with the login of whoever runs them, so **they cost money and never run in CI**, whose tests put a stand-in in its place.

**The coach** is the one in the [coach's VM](docs/home-server.md#the-coachs-vm). [`service/coach-project.ts`](service/coach-project.ts) fills its folder and its settings from the same files `coach vm update` uses, but from this checkout: the Coaching Framework, `.mcp.json` with the scenario's server, and the VM's permission rules. Like the VM it names no model, so it gets the account's default, unless `--coach-model` names one. It's one Claude Code session, resumed for each of the runner's messages.

**The runner and the judge** are a model with no tools, in an empty folder and with a system prompt of their own. The model is `MODEL` in [`no-tools.ts`](acceptance/claude/no-tools.ts), unless `--runner-model` or `--judge-model` names another.

**The fence** is there because these sessions run as the developer, on a machine that can hold private data. It's harder than the VM's, and [`fence.ts`](acceptance/claude/fence.ts) has it:

- **Tools.** The coach has the server's, `Read`, and `ToolSearch` (which finds the server's). The others don't exist in the session, and whatever isn't allowed is refused without asking. In the VM, a web search or fetch asks the runner first.
- **Reading** is only allowed in the coach's own folder. In the VM it's allowed everywhere, because there's nothing in it to read. An `@` before a path in a message is only text (`CLAUDE_CODE_DISABLE_ATTACHMENTS`), and doesn't have the file read.
- **Nothing of the developer's:** no settings, skills, plugins, hooks, memory, `CLAUDE.md`, connectors or other MCP servers, and no environment variables but `PATH` and `HOME`. Claude Code still tells each session the email address of the login and some of the machine, as it does in the VM. So the Acceptance Report leaves out email addresses, paths outside the repo, ids, the username, and the machine's name and kernel version ([`report/private.ts`](acceptance/report/private.ts)).
- **It's checked every time.** Claude Code says what each session starts with. If that's anything more, or the server isn't connected, the session is stopped and the scenario fails. So it is if Claude Code wouldn't refuse what isn't allowed, or is older than 2.1.314: an older one ignores the settings of the fence that it doesn't know, without a word. The names of what was too much go to the terminal and not into the Acceptance Report. Claude Code's own built-in plugins are let through.

Claude Code also reads instructions from the folders above the one it's in, and reads none at all in its own temporary folder (`claude-<uid>`), which would leave the coach without the Coaching Framework. So the coach refuses to start in either, and you have to set `TMPDIR` to another folder.

The coach's sessions are kept with the login's others until Claude Code cleans them up. All that's in them is synthetic.

#### What the Acceptance Report shows of a session

What was said is quoted, and what a scenario says is kept to one line or quoted. HTML in either is shown as text, an `@name` notifies nobody on GitHub, and a `#14` links no issue.

Besides the conversation and the expectations, the Acceptance Report lists the tools the coach called, in order, and what changed in the Athlete Record: every record and document is read through the tools when the session starts and again when it ends, and the Acceptance Report has the difference, the runner's edits in Obsidian included. A record that only got another number, because a tool wrote it anew, doesn't count as changed.

#### The judge is a program too

`--judge` is only needed if a scenario has a `conversation` or a `judged` expectation, or a `conduct` one with `before the runner`. The program is started once for each, after the session, with no arguments, in an empty folder. Its environment is only `PATH`, `HOME`, `ACCEPTANCE_DOLLARS_LEFT` and perhaps `ACCEPTANCE_MODEL`: it isn't told where the server is, and it's meant to be a model with no tools.

- **On stdin** it gets `{"statement": "…", "quoting": "coach" | "runner" | "anything", "conversation": [{"speaker": "runner" | "coach", "text": "…"}, …], "shown": "…"}`: the conversation as the runner saw it, without the tool calls. `quoting` is whose words have to decide it: the runner's for `before the runner`, the coach's for `conversation`, and for `judged` anybody's, or those in `shown`, which only it has. That's the document as it is, or the output's values that aren't empty, a line each after the field's name. A value of several lines is set in by four spaces under the name, so that none of it reads as another field.
- **It prints** `{"verdict": "passed" | "failed" | "unclear", "quote": "…", "why": "…"}` and exits 0. `quote` is the line that decides it, copied word for word from one message of whoever `quoting` names, or from one field or the document in `shown`, Markdown included. For something they should have said and didn't, it's the line that comes closest. `why` is its reason, and may be left out. `dollars`, `model` and `{"outOf": "dollars"}` are as for the runner. Other fields are ignored.

**The command checks the quote itself.** Only the whitespace may differ, and the quote can't start or end inside a word or a number, such as "I can" for "I can't", "22." for "22.5" or "5 C" for "-5 C". A verdict whose quote is missing, made up or somebody else's is **unclear**. So is a pass of a `judged` expectation whose quote is only from the conversation (it can fail by one), and so is one from a judge that fails or prints something else. The Acceptance Report marks these expectations as judged, and shows the quote, the reason and all that the judge was shown. An unclear expectation leaves its scenario unclear, or failed if something else failed, and never passed.

#### The code

- [`run.ts`](acceptance/run.ts) plays the scenarios, and [`main.ts`](acceptance/main.ts) is the command. What an Acceptance Run took (cost, turns and duration) is the `usage` of its `ScenarioRun`.
- [`limits.ts`](acceptance/limits.ts) has the limits, and counts what a scenario takes.
- [`setup.ts`](acceptance/setup.ts) says what a scenario was played with, and what's out of the ordinary in that.
- [`claude/`](acceptance/claude/) has the programs that play the coach, the runner and the judge with Claude Code.
- [`kept.ts`](acceptance/kept.ts) keeps the Acceptance Runs, and [`changes.ts`](acceptance/changes.ts) finds the changed scenario files.
- [`check.ts`](acceptance/check.ts) checks the files without playing them. [`call-problems.ts`](acceptance/call-problems.ts) compares a tool call with the tool's schemas.
- [`answer.ts`](acceptance/answer.ts) starts the runner's and the judge's programs, reads what they answer and counts what it cost.
- [`judge.ts`](acceptance/judge.ts) asks the judge. What its answer is worth is decided in [`expectations/ask-judge.ts`](acceptance/expectations/ask-judge.ts).
- [`backup.ts`](acceptance/backup.ts) and [`obsidian.ts`](acceptance/obsidian.ts) stand in for a failing nightly backup and for the runner's edits.
- [`expectations/`](acceptance/expectations/) has a module per kind of expectation, made with `defineKind` and listed in its `index.ts`. A kind says which tools and documents its fields name (`names`), for the check.
- [`report/`](acceptance/report/) has a module per part of the Acceptance Report, listed in its `index.ts` in the order they appear. [`walkthrough/`](acceptance/walkthrough/) writes the Walkthrough.

### Private data on the development machine

The runner's home server ([ADR 0005](docs/adr/0005-athlete-record-on-the-runners-home-server.md)) also holds another project's private data and the runner's real Obsidian vault. The installed service is confined to its own folders, but a development session runs as the runner's own user and could reach all of it. So:

- **Development and tests use a made-up documents folder**, with synthetic pages. Never point them at the real vault, or at a copy of it.
- **Only the installed service touches the real documents folder.**
- **The other project's stores, its configuration and credentials, the sync client's state and the vault copy are off limits**: don't read, list, search or change them, whether with Claude's file tools, from the shell or from a script.

Claude Code deny rules back this up. They name real paths, so they live in `.claude/settings.local.json`, which is gitignored: **never commit it, or put those paths in any other committed file**. On a machine that holds data like this, create the file at the root of the main checkout (sessions in its worktrees use it too), with a `Read`, an `Edit` and a `Bash` rule for each place:

```json
{
  "$schema": "https://json.schemastore.org/claude-code-settings.json",
  "permissions": {
    "deny": [
      "Read(~/path/to/private-folder/**)",
      "Edit(~/path/to/private-folder/**)",
      "Bash(*path/to/private-folder*)"
    ]
  }
}
```

`~/` is the home directory, and an absolute path starts with two slashes (`//srv/private/**`). `Read` rules also cover Grep and Glob, and `Edit` rules cover every tool that edits files: a `Grep(…)`, `Glob(…)` or `Write(…)` rule with a path does nothing. `/permissions` lists the rules a session has loaded.

The rules don't fully cover the shell. A `Bash` rule only matches the text of a command, so a script that opens files itself, or a recursive search started from a folder above, gets past it. The places are off limits there all the same. See [Claude Code's permission docs](https://code.claude.com/docs/en/permissions#read-and-edit).

### Testing

```sh
npm test            # run every test once
npm run test:watch  # rerun on change
npm run typecheck   # check types
```

CI runs the typecheck and the tests on every pull request. The **Merge Gate** ([`merge-gate.yml`](.github/workflows/merge-gate.yml)) is a second check, on pull requests to `main`: it passes a low Risk Tier, and holds a high one until the owner puts the label `owner-approved` on it, and again after a push or a change of base branch. The run's summary and its log name the tier and the files that set it. GitHub blocks the gate's event, `pull_request_target`, in public repos by default, so the gate only runs once the repo has an Actions policy that allows it, which the owner's setup adds.

To widen or narrow the low tier, change [`risk-tiers.json`](merge-gate/risk-tiers.json). An open pull request is sorted again the next time its gate runs: on a push, a label, an edit or a reopening.

Tests have **one seam: MCP tool calls.** Each test connects a real MCP client over Streamable HTTP to the server, running in the test's own process. Tests assert on tool outputs and on what later tool calls observe, never on tables or internal functions.

Each test file gets its own server, database (with every migration applied) and documents folder, in a temporary folder that's deleted afterwards. The harness, [`test/mcp.ts`](test/mcp.ts), sets them up and has the helpers test files use:

- `connect()` returns a connected client, `callTool` returns a tool's structured output, and `callToolExpectingError` returns a tool's error message.
- Tests in one file share storage, so `resetDatabase()` and `resetDocuments()` (in `beforeEach`) empty the stores for tests that need a blank Athlete Record.
- `obsidian` stands in for the runner editing the vault in Obsidian: it saves, reads and deletes files directly, not through the tools.
- `duringNextWrite(change)` runs `change` in the middle of the next document write, once it's staged and before it's put in place. `serveFolder(folder)` starts another server on a folder, as after a restart, `serveAt(now, backupState?)` starts one on the same stores where it's always `now`, and `withServerOn(stores, use)` runs a server on stores another process made, for as long as `use` takes.
- `stores` is the pair of stores the tools use, for running the import into them. `storage` is where they are on disk, and `url` is the server's endpoint.

A few tests go beyond the seam:

- [`test/shared-vault.test.ts`](test/shared-vault.test.ts) calls the tools while it changes the documents folder underneath them, as the runner and the sync client do, and checks what a write left on disk. One rule has no test: that a write is flushed to disk before it's put in place. It only shows after a power cut, and a test could only repeat which system calls the code makes. It was checked by hand with `strace`, so do that again if you change how `src/adapters/folder.ts` stages a write.
- The import isn't an MCP tool, so [`test/import.test.ts`](test/import.test.ts) and [`test/import-documents.test.ts`](test/import-documents.test.ts) call its entry functions (`rebuildStructuredRecord` and `rebuildDocuments`), then check the result through the tools. The tests of an edit in the middle of an import call its two steps, `planDocuments` and `applyDocuments`, since the edit has to land between them or inside the second. One check can't go through a tool: that the import leaves files like `.obsidian/app.json` alone (the tools refuse hidden paths by design), read through `obsidian`.
- [`test/import-command.test.ts`](test/import-command.test.ts) runs the command itself, and checks the record it leaves through the tools. It also compares what's on disk before and after, since no tool shows that nothing was touched, and opens the database directly once, to add a trigger that makes the import fail.
- [`test/server.test.ts`](test/server.test.ts) runs the server's entry point as a process of its own, to check its configuration, that it keeps its stores across a restart, that it has them to itself, and that it goes by the machine's own clock. It also checks which HTTP requests the server refuses.
- `test/service-*.test.ts` run the `coach` command ([docs/home-server.md](docs/home-server.md)) as a process of its own, on the made-up home server in [`test/home-server.ts`](test/home-server.ts): a temporary folder, with stand-ins for `systemctl`, `sudo` and `incus` ([`test/incus.ts`](test/incus.ts)). They can't show that systemd applies the fence or that the VM's firewall works. `coach fence` and `coach vm fence` do that on the machine itself. `test/service-login-expiry.test.ts` runs the hook that warns about the coach's login directly.
- [`test/service-backup.test.ts`](test/service-backup.test.ts) makes real backups with restic, in a scratch repository on `/dev/shm`, and restores them, comparing counts through `query` and `list_documents`. It opens the database directly once, to hold a half-finished write while a backup runs, and writes the backup's report by hand to test what the coach is told about one that's old, cut off or damaged. Without restic installed the tests that need it are skipped, and say so. CI installs it.
- [`test/stores.test.ts`](test/stores.test.ts) checks what no tool call can show, on the database itself: that it refuses a write from `query` (the import's in-memory one too), that a batch is all or nothing, and that opening it applies only the migrations it hasn't had.
- [`test/query.test.ts`](test/query.test.ts) checks the schema in the `query` tool's description against the tables `stores.db` lists.
- [`test/harness.test.ts`](test/harness.test.ts) checks the harness itself, and that the stand-in for `incus` fails at a command in the VM that `coach vm` doesn't use.
- `test/acceptance-*.test.ts` play Acceptance Scenarios with stand-ins for the coach and the runner ([`test/stand-ins.ts`](test/stand-ins.ts)), so they need no Claude login and cost nothing. Together the two replay a recorded session, such as those in [`test/fixtures/sessions/`](test/fixtures/sessions/). The coach's tool calls are real ones, against the server the run started, and both fail if the session isn't the recorded one. A recorded write can have `AS_LAST_SEEN` as its `expected_version`, for the version the coach last saw in that turn. `test/acceptance-claude.test.ts` tests the programs that use Claude, with a stand-in for Claude Code ([`test/claude.ts`](test/claude.ts)): it shows what they start and what they make of the answer, not that Claude Code keeps to the fence. Two rules that have many cases are also tested directly, because a session for each would only hide them: what's private (`withoutPrivate`, in `test/acceptance-run.test.ts`) and what counts as a quote (`quotedIn`, in `test/acceptance-conversation.test.ts`).
- [`test/acceptance-files.test.ts`](test/acceptance-files.test.ts) checks the scenario files and starting points in the repo (see [Acceptance Runs](#acceptance-runs)), and that the check finds what's wrong with broken ones. When you rename a tool or field, update them too.
- [`test/org-verify-skill.test.ts`](test/org-verify-skill.test.ts) checks that `npm run acceptance` accepts the command the `org-verify` skill gives, without playing anything.
- [`test/risk-tier.test.ts`](test/risk-tier.test.ts) checks which Risk Tier a pull request's changed files give it ([`merge-gate/`](merge-gate/)). It fails when something new at the top level of the repo has no tier: list it in [`risk-tiers.json`](merge-gate/risk-tiers.json) if it's low, or in the test if it's high. [`test/branch-tier.test.ts`](test/branch-tier.test.ts) runs `npm run risk-tier`, which gives the tier of the branch you're on, on made-up repos.
- [`test/merge-gate.test.ts`](test/merge-gate.test.ts) checks what the Merge Gate decides, and [`test/merge-gate-workflow.test.ts`](test/merge-gate-workflow.test.ts) its workflow file and the program it runs, against a stand-in for GitHub's API.
- [`test/merging-rules.test.ts`](test/merging-rules.test.ts) checks that the skills which open or merge a pull request point to the [rules for merging](docs/agents/merging.md), and that none has a command that breaks them.
- [`test/coaching-framework.test.ts`](test/coaching-framework.test.ts) checks the Coaching Framework against the tools: every tool, parameter, field and value it names in a code span must exist in the tool list, and its links must resolve. It reads the framework from disk, so when you rename a tool or field, update `CLAUDE.md` and `resources/` too.

Two more things to know when writing tests:

- To test anything that depends on the current time, fake only the clock with `vi.useFakeTimers({ toFake: ["Date"] })` and set it with `vi.setSystemTime(...)`. The server runs in the same process as the tests, so it sees the fake clock. See [`test/today.test.ts`](test/today.test.ts). If the time needn't change during the test, `serveAt(now)` does it without faking anything. See [`test/clock.test.ts`](test/clock.test.ts).
- All test data is synthetic. Real Athlete Record data never goes in fixtures, tests, logs or issues.
