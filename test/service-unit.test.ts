// The system service's unit, rendered from a configuration file.
import { spawnSync } from "node:child_process";
import { copyFileSync, readFileSync, renameSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { homeServer, type HomeServer } from "./home-server";
import { values } from "./unit-file";

const rendered = (server: HomeServer) => readFileSync(join(server.app, "ai-running-coach.service"), "utf8");

describe("coach unit", () => {
  it("fills the unit in from the configuration, with nothing left to fill in", async () => {
    const server = homeServer({ COACH_USER: "robin" });
    const { code, output } = await server.coach(["unit"]);
    expect(output).toContain("sudo install");
    expect(code).toBe(0);

    const unit = rendered(server);
    expect(unit).not.toMatch(/@[A-Z]+@/);
    expect(values(unit, "User")).toEqual(["robin"]);
    expect(values(unit, "ExecStart")).toEqual([
      `"${server.app}/current/node" "--env-file=${server.configFile}" --import tsx src/main.ts`,
    ]);
  });

  it("hides the home directory but for the database's folder and the documents folder, and the configuration to read", async () => {
    const server = homeServer();
    await server.coach(["unit"]);
    const unit = rendered(server);
    expect(values(unit, "ProtectHome")).toEqual(["tmpfs"]);
    expect(values(unit, "ProtectSystem")).toEqual(["strict"]);
    expect(values(unit, "BindPaths")).toEqual([`"${server.databaseFolder}" "${server.documents}"`]);
    expect(values(unit, "BindReadOnlyPaths")).toEqual([`"${server.app}" "${server.configFile}"`]);
  });

  it("lets only this machine in, unless the configuration names who else", async () => {
    const server = homeServer();
    await server.coach(["unit"]);
    expect(values(rendered(server), "IPAddressDeny")).toEqual(["any"]);
    expect(values(rendered(server), "IPAddressAllow")).toEqual(["localhost"]);

    server.configure({ COACH_HOST: "192.0.2.1", COACH_CLIENTS: "192.0.2.10 192.0.2.16/28" });
    await server.coach(["unit"]);
    expect(values(rendered(server), "IPAddressAllow")).toEqual(["localhost 192.0.2.1 192.0.2.10 192.0.2.16/28"]);
  });

  it("lets this machine in at the address the server listens on, which isn't loopback", async () => {
    const server = homeServer({ COACH_HOST: "2001:db8::1", COACH_CLIENTS: "2001:db8::10" });
    await server.coach(["unit"]);
    expect(values(rendered(server), "IPAddressAllow")).toEqual(["localhost 2001:db8::1 2001:db8::10"]);

    for (const COACH_HOST of ["127.0.0.2", "::1", "localhost"]) {
      server.configure({ COACH_HOST });
      await server.coach(["unit"]);
      expect(values(rendered(server), "IPAddressAllow")).toEqual(["localhost"]);
    }
  });

  it("starts after Incus, whose network for the coach's VM has the address the server listens on", async () => {
    const server = homeServer();
    await server.coach(["unit"]);
    expect(values(rendered(server), "After").join(" ").split(" ")).toEqual(expect.arrayContaining(["incus.service", "incus-startup.service"]));
    // Only the order: without Incus, or when it fails, the server starts all the same.
    expect(rendered(server)).not.toMatch(/^(Requires|Wants|BindsTo)=.*incus/m);
  });

  it("says how to install it, until the installed one is the same", async () => {
    const server = homeServer();
    expect((await server.coach(["unit"])).output).toContain("sudo systemctl enable --now ai-running-coach.service");

    copyFileSync(join(server.app, "ai-running-coach.service"), server.installedUnit);
    server.systemd("ai-running-coach.service", { LoadState: "loaded", FragmentPath: server.installedUnit });
    const { output } = await server.coach(["unit"]);
    expect(output).toContain("sudo systemctl restart ai-running-coach.service");
    expect(output).not.toContain("sudo install");

    server.configure({ COACH_USER: "robin" });
    const changed = (await server.coach(["unit"])).output;
    expect(changed).toContain("sudo install");
    expect(changed).toContain("sudo systemctl daemon-reload");
  });

  const refused: [string, (server: HomeServer) => Record<string, string | undefined>, RegExp][] = [
    ["a setting that's missing", () => ({ COACH_DOCUMENTS: undefined }), /COACH_DOCUMENTS/],
    ["a path that isn't absolute", () => ({ COACH_APP: "~/coach" }), /COACH_APP.*full path/],
    ["a path systemd would read as something else", ({ home }) => ({ COACH_DOCUMENTS: `${home}/50% done` }), /COACH_DOCUMENTS.*%/],
    ["a port that isn't one", () => ({ COACH_PORT: "http" }), /COACH_PORT/],
    ["a port the system would pick", () => ({ COACH_PORT: "0" }), /COACH_PORT/],
    ["listening on every address", () => ({ COACH_HOST: "0.0.0.0", COACH_CLIENTS: "192.0.2.10" }), /COACH_HOST.*every/],
    ["listening on every IPv6 address", () => ({ COACH_HOST: "0:0::0", COACH_CLIENTS: "192.0.2.10" }), /COACH_HOST.*every/],
    ["listening beyond this machine for nobody in particular", () => ({ COACH_HOST: "192.0.2.1" }), /COACH_CLIENTS/],
    ["letting everyone in", () => ({ COACH_HOST: "192.0.2.1", COACH_CLIENTS: "0.0.0.0/0" }), /COACH_CLIENTS/],
    ["an address with a zone, which systemd would read as something else", () => ({ COACH_HOST: "fe80::1%eth0", COACH_CLIENTS: "192.0.2.10" }), /^COACH_HOST.*%/],
    ["a client's address with a zone", () => ({ COACH_HOST: "192.0.2.1", COACH_CLIENTS: "fe80::1%eth0" }), /^COACH_CLIENTS.*%/],
    ["a database straight in the home directory", ({ home }) => ({ COACH_DATABASE: `${home}/record.sqlite` }), /COACH_DATABASE.*home/],
    ["a database in the documents folder", ({ documents }) => ({ COACH_DATABASE: `${documents}/db/record.sqlite` }), /COACH_DATABASE.*COACH_DOCUMENTS/],
    ["a user that isn't a name", () => ({ COACH_USER: "robin\nExecStartPre=/bin/true" }), /COACH_USER/],
  ];
  it.each(refused)("refuses %s", async (_, settings, message) => {
    const server = homeServer();
    server.configure(settings(server));
    const { code, output } = await server.coach(["unit"]);
    expect(output).toMatch(message);
    expect(code).toBe(1);
  });

  const linked: [string, (server: HomeServer) => void, RegExp][] = [
    [
      "a documents folder that's a symlink, which systemd would follow",
      ({ documents, vault }) => {
        renameSync(documents, join(vault, "Elsewhere"));
        symlinkSync("Elsewhere", documents);
      },
      /COACH_DOCUMENTS.*symlink/,
    ],
    [
      "a documents folder that's a symlink to nothing",
      ({ documents, vault }) => {
        renameSync(documents, join(vault, "Elsewhere"));
        symlinkSync("Nowhere", documents);
      },
      /COACH_DOCUMENTS.*symlink/,
    ],
    [
      "a documents folder that's really the home directory, through a symlink on the way",
      (server) => {
        symlinkSync("..", join(server.home, "up"));
        server.configure({ COACH_DOCUMENTS: join(server.home, "up/home") });
      },
      /COACH_DOCUMENTS.*home directory/,
    ],
    [
      "a database that's really in the documents folder",
      ({ databaseFolder, documents }) => {
        renameSync(databaseFolder, join(documents, "database"));
        symlinkSync(join(documents, "database"), databaseFolder);
      },
      /COACH_DATABASE.*COACH_DOCUMENTS/,
    ],
    [
      "a documents folder that isn't there yet, in what's really the database's folder",
      (server) => {
        symlinkSync(server.databaseFolder, join(server.home, "link"));
        server.configure({ COACH_DOCUMENTS: join(server.home, "link/new/Coach") });
      },
      /COACH_DOCUMENTS.*COACH_DATABASE/,
    ],
  ];
  it.each(linked)("refuses %s", async (_, link, message) => {
    const server = homeServer();
    link(server);
    const { code, output } = await server.coach(["unit"]);
    expect(output).toMatch(message);
    expect(code).toBe(1);
  });

  it("accepts places reached through a symlink, when they're apart", async () => {
    const server = homeServer();
    symlinkSync(server.vault, join(server.home, "link"));
    server.configure({ COACH_DOCUMENTS: join(server.home, "link/Coach Folder") });
    expect((await server.coach(["unit"])).code).toBe(0);
  });

  it("checks outside the fence, before every start, that the documents folder isn't a symlink", async () => {
    const server = homeServer();
    await server.coach(["unit"]);
    // The + is what puts it outside the fence, where systemd hasn't followed the symlink yet.
    const [check, ...others] = values(rendered(server), "ExecStartPre");
    expect(others).toEqual([]);
    expect(check).toMatch(/^\+\//);
    // What it runs, with systemd's quoting, which a shell reads the same way here.
    const passes = () => spawnSync("sh", ["-c", check!.slice(1)]).status === 0;
    expect(passes()).toBe(true);
    renameSync(server.documents, join(server.vault, "Elsewhere"));
    symlinkSync("Elsewhere", server.documents);
    expect(passes()).toBe(false);
  });

  it("refuses to run without a configuration file, saying where it should be", async () => {
    const server = homeServer();
    const { code, output } = await server.coach(["unit", "--config", join(server.home, "nowhere.conf")]);
    expect(output).toContain(join(server.home, "nowhere.conf"));
    expect(code).toBe(1);
  });
});
