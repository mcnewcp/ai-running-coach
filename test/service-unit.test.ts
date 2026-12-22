// The system service's unit, rendered from a configuration file.
import { copyFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { homeServer, type HomeServer } from "./home-server";

const rendered = (server: HomeServer) => readFileSync(join(server.app, "ai-running-coach.service"), "utf8");

/** Every value of a directive in a unit, in order. */
const values = (unit: string, name: string) =>
  unit.split("\n").flatMap((line) => (line.startsWith(`${name}=`) ? [line.slice(name.length + 1).trim()] : []));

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
    expect(values(rendered(server), "IPAddressAllow")).toEqual(["localhost 192.0.2.10 192.0.2.16/28"]);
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

  it("refuses to run without a configuration file, saying where it should be", async () => {
    const server = homeServer();
    const { code, output } = await server.coach(["unit", "--config", join(server.home, "nowhere.conf")]);
    expect(output).toContain(join(server.home, "nowhere.conf"));
    expect(code).toBe(1);
  });
});
