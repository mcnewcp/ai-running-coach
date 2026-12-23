# The server on the home server

The MCP server runs permanently on the runner's always-on machine ([ADR 0005](adr/0005-athlete-record-on-the-runners-home-server.md)), as a systemd system service. It runs a **deployed copy**, never a development checkout, behind a **fence**: of everything in the home directory, it sees only its database's folder, its configuration and the coach's vault folder.

`coach`, the command in [`service/`](../service/), does the work. It never changes anything as root by itself. Where root is needed it prints the command for you to run, or runs `sudo`, which asks you.

You need Linux with systemd 254 or later, git, and Node.js 24.15 or later with its npm. The home directory must be under `/home`: that's what the fence hides.

| | |
| --- | --- |
| `coach deploy <ref>` | Deploys a copy of the server at a branch, tag or commit. |
| `coach rollback` | Goes back to the previous copy. Again, and it goes forward. |
| `coach unit` | Renders the service's unit from the configuration, and says how to install it. |
| `coach status` | Says whether the service is running and starts at boot, which ref is deployed, whether the stores answer and whether the vault's sync service is active. Exits 1 if anything is wrong. |
| `coach tools` | Connects as an MCP client and lists the tools. |
| `coach fence` | Proves on this machine that the fence holds. |
| `coach run -- <script>` | Runs a script of the deployed copy under the same fence. |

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

This fetches the ref from `COACH_REPOSITORY`, makes a complete copy beside the running one, with its dependencies and its own Node.js, and only then makes it the current one. If anything fails, what's deployed stays as it was. Then it prints what puts the copy into effect: usually only `sudo systemctl restart ai-running-coach.service`, and the unit's installation too if the unit changed. Until then the old version keeps running, and `coach status` says so.

The copy the service was running is kept as the previous one, even if you deploy more than once before restarting it, and the others are removed. No package's install script runs, since that would be outside the fence.

After **changing the configuration**, run `coach unit` and the commands it prints. After **updating Node.js**, set `COACH_NODE` and deploy again.

## Rolling back

```sh
/opt/ai-running-coach/coach rollback
```

Then run what it prints. Only the code goes back. The database keeps any migration the newer version applied, and the older version runs on it as it is. If that doesn't work for a particular migration, restore the database from a backup.

## Uninstalling

```sh
sudo systemctl disable --now ai-running-coach.service
sudo rm /etc/systemd/system/ai-running-coach.service
sudo systemctl daemon-reload
sudo rm -r /opt/ai-running-coach
rm -r ~/.config/ai-running-coach
```

That leaves the Athlete Record: the database's folder (`~/.local/share/ai-running-coach`) and the coach's vault folder. Deleting the vault folder deletes it on every device, so do that from one of them, if at all.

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

## Importing the archive

The final import (#16) makes the real database and the coach's vault folder hold what the private archive does ([README](../README.md#importing-the-archive)). It runs under the fence, while the service is stopped, so nothing else on this machine writes to them. The import also locks them, so the service can't start in the middle of it.

**It replaces everything recorded since the last import**, so don't run it again once you coach with the new system.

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

   It has to print 0. Every line of the verification must say `ok`, and there must be no unresolved records, nothing missing and no links that couldn't be rewritten. Read the warnings, and the documents it would replace and remove. If something is wrong, fix the archive and do the dry run again. If it says a store isn't there yet, check the path you gave.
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

## When something is wrong

Start with `coach status`, then `journalctl -u ai-running-coach.service`.

- **`status=226/NAMESPACE`:** a path in the configuration isn't there, most often the vault folder. The service keeps trying, up to 5 minutes apart. To try at once, restart it.
- **`ExecStartPre` failed with `status=1/FAILURE`:** the vault folder is a symlink. It has to be the folder itself: put a real folder there, or change `COACH_DOCUMENTS`.
- **"in use by another process":** a one-off command like the import has the stores. The service starts once that's done, or restart it then. The lock is on `<COACH_DATABASE>.lock` and goes when the process does, so there's nothing to delete.
- **The server hangs:** an endless `query` freezes it. Restart it.

## Living with the vault's sync

The service doesn't sync anything. Whatever syncs the vault picks up the coach's pages and brings in your edits. If it stops, pages stay on the machine without an error, which is why `coach status` checks it. **Stop the coach's service before you change how the vault syncs**, or make a fresh copy of the vault, and start it again once the coach's folder is back.
