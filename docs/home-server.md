# The server on the home server

The MCP server runs permanently on the runner's always-on machine ([ADR 0005](adr/0005-athlete-record-on-the-runners-home-server.md)), as a systemd system service. It runs a **deployed copy**, never a development checkout, behind a **fence**: of everything in the home directory, it sees only its database's folder, its configuration and the coach's vault folder.

`coach`, the command in [`service/`](../service/), does the work. It never changes anything as root by itself. Where root is needed it prints the command for you to run, or runs `sudo`, which asks you.

You need Linux with systemd 254 or later, git, and Node.js 24.15 or later with its npm. The home directory must be under `/home`: that's what the fence hides.

| | |
| --- | --- |
| `coach deploy <ref>` | Deploys a copy of the server at a branch, tag or commit. |
| `coach rollback` | Goes back to the previous copy. Again, and it goes forward. |
| `coach unit` | Renders the service's unit from the configuration, and says how to install it. |
| `coach status` | Says whether the service is running and starts at boot, which ref is deployed, whether the stores answer, whether the vault's sync service is active, and how old the last good backup is. Exits 1 if anything is wrong. |
| `coach tools` | Connects as an MCP client and lists the tools. |
| `coach fence` | Proves on this machine that the fence holds, and the backup's too if there is one. |
| `coach backup` | Backs up the database and the documents once. The nightly timer runs it. |
| `coach restore <folder>` | Restores a backup into a new folder, and compares its counts with the running service's. |
| `coach run -- <script>` | Runs a script of the deployed copy under the same fence. |
| `coach vm …` | Makes and looks after [the coach's VM](#the-coachs-vm). |

In a checkout, `coach` is `node service/cli.ts`, which needs nothing installed. Once a copy is deployed, it's `coach` in the folder it was deployed to, e.g. `/opt/ai-running-coach/coach`, and no checkout is needed any more.

## The configuration

Everything about your machine is in one file outside the repo, `~/.config/ai-running-coach/coach.conf`. `--config <file>` names another. [`service/coach.conf.example`](../service/coach.conf.example) explains each setting. The server reads its own settings from the same file.

`coach` refuses a configuration that would widen the fence: places that contain each other or the home directory, wherever symlinks on the way lead, a vault folder that is itself a symlink, listening on every address, or listening beyond this machine without saying for whom.

## Installing

1. **Create the coach's folder in the vault** on one of your devices, and wait until it has synced to the home server. The service can't start without it.
2. **Write the configuration.** From a checkout of this repo:

   ```sh
   install -d -m 0700 ~/.config/ai-running-coach
   install -m 0600 service/coach.conf.example ~/.config/ai-running-coach/coach.conf
   "${EDITOR:-nano}" ~/.config/ai-running-coach/coach.conf
   ```

3. **Create the database's folder**, private to you, and the folder to deploy to, which you own. Use the paths you configured:

   ```sh
   install -d -m 0700 ~/.local/share/ai-running-coach
   sudo install -d -o "$USER" -m 0755 /opt/ai-running-coach
   ```

4. **Deploy**, then run the commands it prints:

   ```sh
   node service/cli.ts deploy main
   ```

   ```sh
   sudo install -m 0644 '/opt/ai-running-coach/ai-running-coach.service' /etc/systemd/system/ai-running-coach.service
   sudo systemctl daemon-reload
   sudo systemctl enable --now ai-running-coach.service
   ```

5. **Check it:**

   ```sh
   /opt/ai-running-coach/coach status
   /opt/ai-running-coach/coach tools
   /opt/ai-running-coach/coach fence
   ```

The server creates the database at its first start and applies the migrations at every start.

## Updating

```sh
/opt/ai-running-coach/coach deploy main
```

This fetches the ref from `COACH_REPOSITORY`, makes a complete copy beside the running one, with its dependencies and its own Node.js, and only then makes it the current one. If anything fails, what's deployed stays as it was. Then it prints what puts the copy into effect: usually only `sudo systemctl restart ai-running-coach.service`, and the unit's installation too if the unit changed. If the coach has a VM, [bring that up to date](#updating-it) afterwards. Until then the old version keeps running, and `coach status` says so.

The copy the service was running is kept as the previous one, even if you deploy more than once before restarting it, and the others are removed. No package's install script runs, since that would be outside the fence.

After **changing the configuration**, run `coach unit` and the commands it prints. After **updating Node.js**, set `COACH_NODE` and deploy again.

## Rolling back

```sh
/opt/ai-running-coach/coach rollback
```

Then run what it prints. Only the code goes back. The database keeps any migration the newer version applied, and the older version runs on it as it is. If that doesn't work for a particular migration, restore the database [from a backup](#restoring-for-real).

## Uninstalling

If the coach has a VM, [remove that](#removing-it) first, with its network and firewall.

```sh
sudo systemctl disable --now ai-running-coach-backup.timer    # if you installed the backup
sudo rm /etc/systemd/system/ai-running-coach-backup.{service,timer}
sudo rm -r /var/lib/ai-running-coach-backup
sudo systemctl disable --now ai-running-coach.service
sudo rm /etc/systemd/system/ai-running-coach.service
sudo systemctl daemon-reload
sudo rm -r /opt/ai-running-coach
rm -r ~/.config/ai-running-coach    # the backup's password too, if it's there: is it in your password manager?
```

That leaves the backups on the drive, and the Athlete Record: the database's folder (`~/.local/share/ai-running-coach`) and the coach's vault folder. Deleting the vault folder deletes it on every device, so do that from one of them, if at all.

## The fence

The unit is rendered from [`service/ai-running-coach.service`](../service/ai-running-coach.service):

- **Files:** home directories, `/mnt`, `/media` and `/srv` are replaced by empty read-only ones. Put back are the deployed copy and the configuration, read-only, and the database's folder and the coach's vault folder. The rest of the system is read-only, and `/tmp` is the service's own. systemd follows a symlink when it puts a folder back, and the server can't tell from the inside, so the unit checks from the outside, before every start, that the vault folder isn't one.
- **Network:** the kernel drops every packet to or from anything but this machine, and `COACH_CLIENTS` if set, whatever address the server listens on. Unix sockets are refused too, because your user may be in a group (Docker's, Incus's) whose socket is as good as root.
- **The rest:** no privileges, no way to gain any, a filtered set of system calls and a memory limit.

`coach fence` proves the file part and the Unix sockets, with a one-off unit that has the installed unit's fence. A write in the vault folder and one in the database's folder have to work. A write beside the vault folder, elsewhere in the home directory, in the deployed copy or to the configuration has to be refused, and nothing else may be visible beside the vault folder or in the home directory. It writes only empty hidden files and removes them at once. It doesn't try the network: for that, check from another machine that nothing answers on the port.

systemd can skip a part of a fence it can't set up, e.g. in a container, with only a line in the journal. So run `coach fence` after installing and after changing the unit, rather than trusting the unit's text.

**If the vault folder is deleted and made again, or renamed, restart the service.** It's given the folder when it starts, so it still has the old one. The tools then fail saying the folder was deleted, or, if it was renamed, keep using it under its new name. `coach status` notices both.

## Running a one-off command under the fence

Only something inside the fence may touch the real stores, and only one process at a time. So stop the service, run the command, and start the service again:

```sh
sudo systemctl stop ai-running-coach.service
/opt/ai-running-coach/coach run --read <folder> -- <script> <arguments>
sudo systemctl start ai-running-coach.service
```

- `<script>` is a path in the deployed copy, like `scripts/import.ts`. It runs as the server does: the same user, fence, Node.js, working folder and environment, with the configuration's settings in it.
- `--read <path>` shows it something else, read-only, such as a checkout of the archive in your home directory. Give full paths, there and in the arguments.
- It refuses while the service is running or about to restart. If the service is started meanwhile, it fails to start for as long as an import runs, because the import has the stores locked, and keeps trying. Its output comes to your terminal and its exit code is passed on.
- `--print` prints the command instead, to read before running it.

## The backup

Every night, `ai-running-coach-backup.timer` starts `coach backup`, which stores the database and the whole vault folder of the coach in a [restic](https://restic.net) repository on an external drive. The drive sits beside the machine: this protects against a broken disk, a bad import or a deleted folder, and not against theft or fire.

Each run:

1. checks that **the drive is mounted**. The repository has to be on a file system mounted at `COACH_BACKUP_DRIVE` that isn't the one with the system, the database or the documents. Otherwise it writes nothing;
2. copies the database with SQLite's online backup, never by copying the live file, and runs SQLite's integrity check on the copy. The service keeps running meanwhile. The documents are copied beside it;
3. stores the copies as one snapshot, encrypted, and removes them;
4. removes old snapshots, keeping the last one of each of the 14 most recent days that have one. So a machine that's off for a month still has 14;
5. reads the whole repository back and checks it, so that a drive going bad shows before you need it.

A snapshot holds `record.sqlite` and `documents/`, and none of the machine's paths. The backup only ever prunes and restores snapshots with its own tag, `ai-running-coach`, and refuses to restore another one that you name, but still: **give it a repository of its own, with its own password**, never another project's.

It runs at `COACH_BACKUP_AT`, 05:00 unless you set it. Choose a time clear of other nightly jobs on the machine. After a night the machine was off, it runs once at the next boot, whatever the time.

Its unit has the service's fence with less in it: the database's folder and the vault folder are there only to read, of the drive only this project's repository is visible, and there's no network. Like the service's, it checks from the outside that the vault folder isn't a symlink. It writes that repository and `/var/lib/ai-running-coach-backup`, where it reports how each run went and keeps the copies while it runs.

### When a backup fails

**The coach tells you.** `get_coaching_context`, which starts every coaching session, has a `backupWarning` when the last backup failed, or when there has been no good one for 36 hours, and the coach passes it on before anything else. If the coaching context can't be built, e.g. because there's no Runner Profile yet, the error carries the same warning. Either way, `coach status` says why the backup failed, and `journalctl -u ai-running-coach-backup.service` has what restic said.

We chose this over a note in the vault or a notification because:

- the age of the last good backup is judged when you talk to the coach, so it also covers a backup that never started: a timer that's off, a unit that can't start, a machine that was down. A note written by a failing job can't;
- the Athlete Record changes mostly through the coach, so a session you'd hear it in comes before there's much new to lose;
- it needs no account, no public service and no second writer in the vault folder. The backup only reads there.

The warning names nothing on the machine. If you don't talk to the coach for a while, only `coach status` tells you.

### Setting it up

The drive has to be mounted at the same place at every boot, by its file system's UUID, and you need restic 0.17 or later.

1. **Make the password**, and save it in your password manager at once. Without it no backup can be restored, and this file goes with the machine:

   ```sh
   (umask 077; set -o noclobber; openssl rand -base64 32 > ~/.config/ai-running-coach/restic.password)
   cat ~/.config/ai-running-coach/restic.password
   ```

2. **Create the repository** on the drive, at the path you'll configure. The folder has to be yours:

   ```sh
   mountpoint /mnt/backup && restic init --repo /mnt/backup/ai-running-coach \
     --password-file ~/.config/ai-running-coach/restic.password
   ```

3. **Add the backup's settings** to `coach.conf` ([`service/coach.conf.example`](../service/coach.conf.example)), then run `coach unit` and the commands it prints. They restart the service too, which reads the same file.
4. **Make the first backup**, and check it:

   ```sh
   sudo systemctl start ai-running-coach-backup.service    # returns when it's done, and fails if it does
   /opt/ai-running-coach/coach status
   /opt/ai-running-coach/coach fence
   ```

5. **See it refuse without the drive.** You don't have to unmount anything: this runs it with a folder that isn't a mounted drive.

   ```sh
   mkdir -p ~/not-a-drive/{coach,state}
   sed -e "s#^COACH_BACKUP_DRIVE=.*#COACH_BACKUP_DRIVE=$HOME/not-a-drive#" \
       -e "s#^COACH_BACKUP_REPOSITORY=.*#COACH_BACKUP_REPOSITORY=$HOME/not-a-drive/coach#" \
       ~/.config/ai-running-coach/coach.conf > ~/not-a-drive/coach.conf
   echo "COACH_BACKUP_STATE=$HOME/not-a-drive/state" >> ~/not-a-drive/coach.conf
   /opt/ai-running-coach/coach backup --config ~/not-a-drive/coach.conf    # "The backup drive isn't mounted at …"
   ls -A ~/not-a-drive/coach                                               # nothing
   rm -r ~/not-a-drive
   ```

   **Never try the backup with another configuration without `COACH_BACKUP_STATE`.** The run would write how it went over the real backup's report, and you'd be told of a failure that wasn't one, or not told of one that was.
6. **Do a restore drill.**

To turn the backup off, take its settings out of `coach.conf`, then run `coach unit` and the commands it prints, which remove its units. Until you do, the job fails every night, and `coach status` says so. The coach doesn't: it only warns about a backup that's configured.

### The restore drill

Make a new backup first, so that nothing has changed since:

```sh
sudo systemctl start ai-running-coach-backup.service
/opt/ai-running-coach/coach restore ~/restore-drill
rm -r ~/restore-drill
```

`coach restore` puts `record.sqlite` and `documents/` in the new folder, never over the real ones, and starts a server of its own on them. Then it asks that server and the running service the same questions, through `query` (the rows in each table) and `list_documents`, and prints the counts side by side. It exits 0 only if they all match. `--snapshot <id>` takes another snapshot than the latest. To list them:

```sh
restic snapshots --repo /mnt/backup/ai-running-coach --password-file ~/.config/ai-running-coach/restic.password
```

The restored folder is the Athlete Record itself, so remove it when you're done, and keep it out of the vault and any repo.

### Restoring for real

1. Restore into a new folder as above and look at the result. If the service is down, there's nothing to compare the counts with: it says so and exits 1, but the folder is there.
2. Stop the service, and put the database in place. Keep the old one until you're sure:

   ```sh
   sudo systemctl stop ai-running-coach.service
   mv <COACH_DATABASE> <COACH_DATABASE>.old
   rm -f <COACH_DATABASE>-journal
   install -m 0600 ~/restore/record.sqlite <COACH_DATABASE>
   ```

3. If documents were lost, copy back the ones you need, or all of them. This replaces pages with the same name and leaves others alone, and the vault's sync sends the result to your devices:

   ```sh
   cp -r ~/restore/documents/. <COACH_DOCUMENTS>/
   ```

4. Start the service and run `coach status`.

On a new machine, install the server first ([Installing](#installing)), write the password from your password manager to its file, mount the drive, and add the backup's settings. Without `coach`, `restic restore latest --target <folder>` gives the same two things.

## Importing the archive

**This is done.** The final import ran on 2026-12-26 (#16), and the private archive is frozen: its repo is read-only and has nothing recorded since. This section stays as the record of how it was done, and for a fresh install whose stores are empty.

**Never run it against the record in use.** It makes the database and the coach's vault folder hold what the archive does ([README](../README.md#importing-the-archive)), so it replaces everything recorded since, the runner's own edits included. If the record is lost or damaged, [restore it from the backup](#restoring-for-real), on a new machine too. The import can't bring back anything newer than the archive.

It runs under the fence, while the service is stopped, so nothing else on this machine writes to the stores. The import also locks them, so the service can't start in the middle of it.

1. **Get ready.** Deploy a version that has the import, and check that `coach status` finds nothing wrong. Have the archive's checkout, with its reviewed extraction folder, on this machine. Wait until the vault has finished syncing, and don't edit the coach's folder on any device until step 5 is done.
2. **Stop the service**, and leave it stopped until step 5:

   ```sh
   sudo systemctl stop ai-running-coach.service
   ```

3. **Do a dry run.** Use the paths in your configuration, in full:

   ```sh
   /opt/ai-running-coach/coach run --read <archive> -- \
     scripts/import.ts <archive> --database <COACH_DATABASE> --documents <COACH_DOCUMENTS> --dry-run
   echo $?
   ```

   It has to print 0. Every line of the verification must say `ok`, and there must be no unresolved records, nothing missing and no links that couldn't be rewritten. Read the warnings, and the documents it would replace and remove. If something is wrong, fix it in the checkout and do the dry run again. If it says a store isn't there yet, check the path you gave.
4. **Run it for real**: the same command without `--dry-run`. It lists the changes again and asks `Go ahead? [y/N]`. If it can't take your answer it changes nothing: once you've read the dry run, use `--yes`. It has to exit 0 too.
5. **Run it once more.** It has to say `Nothing to change.` Then start the service, and check it:

   ```sh
   sudo systemctl start ai-running-coach.service
   /opt/ai-running-coach/coach status
   ```

   Then check that the documents appear on your devices.

If the extraction folder isn't in the archive, add `--read <extraction>` before the `--`, and `--extraction <extraction>` after the script.

If the import says a document changed while it was running, an edit arrived by sync. Wait for the sync to finish and run it again. The same goes for an import that was cut off.

**The reports hold Athlete Record data.** The import only prints them. If you save one to a file, keep it on this machine and out of any repo.

## The coach's VM

The coach is Claude Code in a virtual machine of its own, `running-coach`, on the same machine. The runner opens it from the web or their phone through [Remote Control](https://code.claude.com/docs/en/remote-control): the VM only dials out, and nothing is published. All it has of this project is the Coaching Framework and the MCP server's address. It never sees the vault or the database.

| | |
| --- | --- |
| `coach vm create` | Makes the VM and its firewall rules, and says how to start them. |
| `coach vm update` | Puts what's deployed in the VM, after a snapshot. |
| `coach vm login` | Logs the coach in, and the first time turns Remote Control on. |
| `coach vm status` | Says whether the VM is up behind its firewall and shares nothing, whether the coach in it has what's deployed and reaches the server, and when its login ends. Exits 1 if anything is wrong. |
| `coach vm fence` | Proves, from inside the VM, what it can and can't reach and change. |
| `coach vm rollback` | Puts the VM back as it was before the last update. |

Run these as `coach` in the folder it was deployed to. Besides what the server needs, you need [Incus](https://linuxcontainers.org/incus/) with your user in its `incus-admin` group, nftables, and Claude Code installed by its own installer.

### Creating it

1. **Choose the VM's network**, a private range that neither this machine nor your home or private network uses, and set it in the configuration, with the Claude Code to put in the VM:

   ```sh
   COACH_HOST=10.11.12.1
   COACH_CLIENTS=10.11.12.2
   COACH_CLAUDE=/home/runner/.local/bin/claude
   ```

   `COACH_HOST` becomes this machine's address on that network, where the server listens, and `COACH_CLIENTS` the VM's. Don't restart the server yet: the address isn't there until the next step.
2. **Make the VM.** This creates its storage, network, profile and disk, and leaves it stopped:

   ```sh
   /opt/ai-running-coach/coach vm create
   ```

   Run what it prints. That installs the firewall rules and `ai-running-coach-vm.service`, which loads them and then starts the VM. If you don't use ufw, leave out its lines.
3. **Move the server there:** `coach unit`, then what it prints, then `coach status`.
4. **Fill the VM**, and check it:

   ```sh
   /opt/ai-running-coach/coach vm update
   /opt/ai-running-coach/coach vm fence
   ```

5. **Log the coach in:** `coach vm login`. It opens the login, then starts Remote Control once so that you can answer its questions. Press Ctrl+C when it says it's connected, and it starts the service.
6. **Check it:** `coach vm status`. Then open Claude on your phone or at claude.ai/code, start a session on `running-coach` and say hello. The coach should start from `get_coaching_context` without asking for permission.

### Updating it

After every `coach deploy` or `coach rollback`, once the service is restarted:

```sh
/opt/ai-running-coach/coach vm update
```

There's no ref to give: the VM gets the Coaching Framework of the deployed copy, because the framework names that server's tools. It also gets the version of Claude Code that `COACH_CLAUDE` is now. It cuts off open chats.

It takes a snapshot first and keeps the last three. If an update fails, put right what it says and update again. That one takes no snapshot, since the VM may be half updated, so the last snapshot is always of a VM whose updates had all worked. If the deployed copy changed the firewall or the VM's service, `coach vm status` says so, and `coach vm create` brings them up to date. So does changing `COACH_HOST`, `COACH_PORT` or `COACH_CLIENTS`.

Ubuntu's security updates install by themselves. A new kernel needs `sudo systemctl restart ai-running-coach-vm.service`.

### Rolling it back

```sh
/opt/ai-running-coach/coach vm rollback
```

The whole VM goes back to how it was before the last update, and before any that failed since, or to the snapshot you name (`incus snapshot list running-coach`). The Athlete Record isn't in it, so nothing recorded is lost. The login goes back too: if the coach doesn't answer afterwards, run `coach vm login`. To go back to an older Coaching Framework with the server it belongs to, use `coach rollback` and then `coach vm update` instead.

### Renewing the login

The coach's Claude login ends about a month after you log in, however much it's used. From 7 days before, the coach tells you in every chat, and `coach vm status` fails. To renew it, at any time:

```sh
/opt/ai-running-coach/coach vm login
```

A hook in the VM ([`service/vm/login-expiry`](../service/vm/login-expiry)) reads the date from Claude Code's own login file at each message. If a new version of Claude Code stops saying, the coach tells you that instead.

### Removing it

```sh
sudo systemctl disable --now ai-running-coach-vm.service
incus delete running-coach
incus profile delete running-coach
incus network delete coachbr0
incus storage delete running-coach
sudo rm /etc/systemd/system/ai-running-coach-vm.service /etc/ai-running-coach/vm.nft
sudo systemctl daemon-reload
sudo nft delete table inet running_coach
```

Then take out the other firewalls' rules: `sudo ufw status numbered` and `sudo ufw delete <number>` for each line with `coachbr0`, and with Docker, `sudo iptables -S DOCKER-USER` shows two such lines, which go at the next boot. Log the coach out at claude.ai too, under Settings. Last, set `COACH_HOST` back to `127.0.0.1`, take out `COACH_CLIENTS` and `COACH_CLAUDE`, and run `coach unit` and what it prints: the server can't start on an address that's gone.

### The VM's fence

- **Nothing shared:** the VM has a disk and a network of its own, and no folder of this machine's. `coach vm status` checks that.
- **Network:** a firewall table of this project's own ([`service/vm/firewall.nft`](../service/vm/firewall.nft)) lets the VM reach the internet and the server's port, and drops the rest: this machine's other ports and addresses, the home network, the private network, other VMs, and all of IPv6. It also drops anything for the server's address that comes from elsewhere than the VM or this machine. DHCP is the one other thing the VM gets from this machine. For names it asks public resolvers, since this machine's would also answer for private ones.
- **It fails closed:** Incus doesn't start the VM. Only `ai-running-coach-vm.service` does, after loading the firewall, so without a firewall there's no VM. Nothing else depends on that service, so a mistake in it doesn't stop Incus or another VM.
- **What the coach can change:** nothing in the VM that matters. Its project (`/srv/coach`), Claude Code and its managed settings belong to root, and the coach's user can't become root. The settings ([`service/vm/managed-settings.json`](../service/vm/managed-settings.json)) allow the coach's MCP tools without prompting and refuse the shell and every tool that edits files. They don't turn off Claude Code's telemetry, because that also turns off the feature flags Remote Control goes by. They admit no other MCP server, claude.ai connector, or skill or plugin from your account, and turn off Claude's own memory: what the coach knows belongs in the Athlete Record. Searching and reading the web asks you first.

`coach vm fence` proves the network and file parts from inside the VM. The firewall drops packets without a word, so even "connection refused" counts as a hole. It tries this machine's addresses and your router. Name any others that must be out of reach, each with a port that's open on it: a device on your private network, and another VM on this machine if there is one:

```sh
/opt/ai-running-coach/coach vm fence 10.20.30.40:22 10.50.60.70:22
```

It can't show who reaches the server. For that, try from another machine on your private network, which must get no answer: `curl -m 5 http://<COACH_HOST>:<COACH_PORT>/mcp`, and the same with this machine's own address there.

`coach vm status` only says that the firewall was loaded when the VM's service started. If something may have changed this machine's firewall since, run `coach vm fence`.

### When the coach doesn't answer

Start with `coach vm status`, then `incus exec running-coach -- journalctl -u coach-remote-control.service`.

- **`Remote` is `activating`:** it doesn't stay up. Either the VM has no internet, or the login has ended (see `Login`). It keeps trying, up to 5 minutes apart, so once the internet is back the coach comes back by itself. After a login that ended, run `coach vm login`, which also starts it at once.
- **The VM has no internet, or `vm update` waits and gives up:** another firewall drops its traffic. Check the ufw lines `coach vm create` prints. If they were added after the VM started: `sudo systemctl restart ai-running-coach-vm.service`.
- **The server doesn't start, with `EADDRNOTAVAIL`:** the VM's network isn't up. The server keeps trying. See `incus network list`.

## When something is wrong

Start with `coach status`, then `journalctl -u ai-running-coach.service`.

- **`status=226/NAMESPACE`:** a path in the configuration isn't there, most often the vault folder. The service keeps trying, up to 5 minutes apart. To try at once, restart it.
- **`ExecStartPre` failed with `status=1/FAILURE`**, for the service or the backup: the vault folder is a symlink. It has to be the folder itself: put a real folder there, or change `COACH_DOCUMENTS`.
- **"in use by another process":** a one-off command like the import has the stores. The service starts once that's done, or restart it then. The lock is on `<COACH_DATABASE>.lock` and goes when the process does, so there's nothing to delete.
- **The server hangs:** an endless `query` freezes it. Restart it.

- **The backup fails:** `coach status` gives the reason. If the drive isn't mounted, mount it. If the reason is a repository locked by another restic, one is running, or was cut off less than half an hour ago. Then `sudo systemctl start ai-running-coach-backup.service`.

## Living with the vault's sync

The service doesn't sync anything. Whatever syncs the vault picks up the coach's pages and brings in your edits. If it stops, pages stay on the machine without an error, which is why `coach status` checks it. **Stop the coach's service before you change how the vault syncs**, or make a fresh copy of the vault, and start it again once the coach's folder is back.

[The vault trials](vault-trials.md) record how the sync behaved on the runner's phone and desktop.
