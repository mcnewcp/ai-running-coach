# The Athlete Record lives on the runner's home server, with its documents in their Obsidian vault

The domain interface is an MCP server running as a confined service on the runner's always-on home machine. The structured Athlete Record is a SQLite file beside it, and the documents are markdown in one folder of the runner's existing Obsidian vault, which that machine already keeps in sync with their devices through Obsidian Sync. The coach is a Claude Code agent in its own VM on the same machine. The runner reaches it from the web and phone through Remote Control, and a nightly run of the same agent reads the pages the runner filled in and prepares the next day's. Nothing is published to the internet.

We chose this before any real data had moved to the first design (below). The runner already runs another agent on this machine in the same way, and it removes the public endpoint, the sign-in, the cloud stores and a second sync engine.

This replaces ADR 0002, which was deleted with the Worker code.

## Considered Options

- **Cloudflare Worker, D1 and R2, with Obsidian syncing to R2 through Remotely Save** (ADR 0002, built first): dropped. It needed a public endpoint with its own OAuth, and a plugin that resolves conflicts by keeping the newer file. Remotely Save would also have been a second sync engine over a vault that Obsidian Sync already syncs. Its advantages were real: it worked while the home machine was down, and anyone could deploy a copy on a free tier.
- **Keeping the claude.ai connector by tunnelling to the home machine**: rejected because it keeps the public endpoint and the sign-in, now on a machine we operate.
- **Postgres**: rejected. There is one runner, the schema and queries were already written for SQLite, and memory is the scarce resource on the machine.
- **The server and database inside the agent's VM, with the vault folder shared into it**: rejected. The agent could then write the vault unchecked, including a symlink that the sync client would follow out of the vault and upload. It would also end the guarantee the vault's other writer relies on, that no VM sees the vault.
- **The server inside the agent's VM, with a host job copying pages between an exchange folder and the vault**: rejected. Every document would have two copies and a hand-built sync between them, and a chat would see the runner's edits only after the next copy. With the server on the host, the tools' own rules (paths, plain markdown files, the version check) are the check on what reaches the vault.

## Consequences

- The coach is unavailable when the machine, its power or its internet is down. The runner accepts this.
- Only an agent on that machine reaches the Athlete Record. claude.ai connectors and cloud sessions can't. A later web app is served on the runner's private network, not the internet.
- The vault is shared ground. The server writes only inside its one folder, another project writes another, and neither reads the other's. Syncing to the runner's devices depends on that other project's setup: if it is turned off, pages stay on the machine with no error.
- The runner's edits arrive by sync at any time, so the version check on document writes stays: a write based on an old version is refused. Obsidian Sync merges changes made on two sides at once and can drop text, so a page the runner fills in is created once and not rewritten. ([The vault trials](../vault-trials.md) saw it keep both sides, but only in two small cases.)
- Nothing else backs up the vault folder or the database, so this project backs up both, to an external drive beside the machine. The record and its backup sit in one room, which the runner accepts.
- The agent's login in the VM has to be renewed about once a month.
- ADR 0001 still holds: the Athlete Record stays out of the repo. But copying this project now takes an always-on machine, not a free cloud account.
