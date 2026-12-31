// The server as `npm start` runs it: a process of its own, configured by its
// environment.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { callTool, callToolExpectingError, connect, url } from "./mcp";
import { temporaryFolder } from "./temporary-folder";

/** Runs a command in a mount namespace, where a folder can be bound as systemd binds it. CI hasn't got it. */
const BWRAP = ["bwrap", "--dev-bind", "/", "/", "--die-with-parent"];
const hasBwrap = spawnSync(BWRAP[0]!, [...BWRAP.slice(1), "true"]).status === 0;

/** Starts the server's process with only `settings` configured, run by the command `within` if given. */
function start(settings: Record<string, string>, within: string[] = []): ChildProcess {
  const [command, ...args] = [...within, process.execPath, "--import", "tsx", "src/main.ts"];
  const server = spawn(command!, args, {
    cwd: join(import.meta.dirname, ".."),
    env: { PATH: process.env.PATH, ...settings },
    stdio: ["ignore", "pipe", "pipe"],
    // A process group of its own, because killing bwrap alone leaves the server in it running.
    detached: true,
  });
  onTestFinished(() => {
    try {
      process.kill(-server.pid!, "SIGKILL");
    } catch {
      // It has stopped already.
    }
  });
  return server;
}

/** The endpoint a started server says it's listening on. */
async function endpoint(server: ChildProcess): Promise<URL> {
  let output = "";
  for await (const chunk of server.stdout!) {
    output += String(chunk);
    const listening = /http:\/\/\S+/.exec(output);
    if (listening) return new URL(listening[0]);
  }
  throw new Error(`The server stopped without listening: ${output}`);
}

/** Runs a server that shouldn't start, and returns its exit code and what it said. */
async function failure(settings: Record<string, string>, within: string[] = []): Promise<{ code: number; message: string }> {
  const server = start(settings, within);
  let message = "";
  server.stderr!.on("data", (chunk) => (message += String(chunk)));
  const [code] = (await once(server, "close")) as [number];
  return { code, message };
}

describe("the server", () => {
  it("serves the configured database and documents folder at the configured address, and keeps them when restarted", async () => {
    const folder = temporaryFolder("server");
    mkdirSync(join(folder, "vault"));
    const settings = {
      COACH_DATABASE: join(folder, "record.sqlite"),
      COACH_DOCUMENTS: join(folder, "vault"),
      COACH_HOST: "127.0.0.1",
      COACH_PORT: "0",
    };

    const first = start(settings);
    const client = await connect(await endpoint(first));
    await callTool(client, "add_shoe", { id: "trainer-blue" });
    await callTool(client, "write_document", { path: "Races/synthetic.md", content: "# Synthetic\n", create_only: true });
    expect(readFileSync(join(folder, "vault/Races/synthetic.md"), "utf8")).toBe("# Synthetic\n");
    first.kill("SIGTERM");
    expect(await once(first, "exit")).toEqual([0, null]);

    const again = await connect(await endpoint(start(settings)));
    expect(await callTool(again, "list_shoes")).toMatchObject({ shoes: [{ id: "trainer-blue" }] });
    expect(await callTool(again, "read_document", { path: "Races/synthetic.md" })).toMatchObject({ content: "# Synthetic\n" });
  });

  it("goes by the machine's own clock", async () => {
    const folder = temporaryFolder("server");
    const settings = { COACH_DATABASE: join(folder, "record.sqlite"), COACH_DOCUMENTS: folder, COACH_PORT: "0" };
    const client = await connect(await endpoint(start(settings)));
    const utcDate = () => new Date().toISOString().slice(0, 10);
    // Both sides of the call, in case it's midnight.
    const before = utcDate();
    const { date } = await callTool(client, "today", { timezone: "UTC" });
    expect([before, utcDate()]).toContain(date);
  });

  it("refuses to start without its settings, naming the ones to set", async () => {
    const { code, message } = await failure({});
    expect(code).not.toBe(0);
    expect(message).toMatch(/COACH_DATABASE.*COACH_DOCUMENTS/s);
  });

  it("refuses to start on a port that isn't one", async () => {
    const folder = temporaryFolder("server");
    const { code, message } = await failure({
      COACH_DATABASE: join(folder, "record.sqlite"),
      COACH_DOCUMENTS: folder,
      COACH_PORT: "eighty",
    });
    expect(code).not.toBe(0);
    expect(message).toMatch(/COACH_PORT.*eighty/);
  });

  it("refuses to start when the documents folder is missing, rather than starting an empty vault", async () => {
    const folder = temporaryFolder("server");
    const { code, message } = await failure({
      COACH_DATABASE: join(folder, "record.sqlite"),
      COACH_DOCUMENTS: join(folder, "vault"),
    });
    expect(code).not.toBe(0);
    expect(message).toMatch(/documents folder/);
  });

  it("refuses to start when the documents folder is a symlink, however it's written", async () => {
    const folder = temporaryFolder("server");
    mkdirSync(join(folder, "elsewhere"));
    symlinkSync(join(folder, "elsewhere"), join(folder, "vault"));
    for (const documents of [join(folder, "vault"), `${join(folder, "vault")}/`]) {
      const { code, message } = await failure({ COACH_DATABASE: join(folder, "record.sqlite"), COACH_DOCUMENTS: documents });
      expect(code).not.toBe(0);
      expect(message).toMatch(/documents folder.*symlink/);
    }
    // No database, and nothing in the folder it leads to.
    expect(readdirSync(folder).sort()).toEqual(["elsewhere", "record.sqlite.lock", "vault"]);
    expect(readdirSync(join(folder, "elsewhere"))).toEqual([]);
  });

  it.skipIf(!hasBwrap)("fails rather than showing an empty vault when its bound documents folder was deleted and made again", async () => {
    const folder = temporaryFolder("server");
    const [vault, bound] = [join(folder, "vault"), join(folder, "bound")];
    mkdirSync(vault);
    mkdirSync(bound);
    const settings = { COACH_DATABASE: join(folder, "record.sqlite"), COACH_DOCUMENTS: bound, COACH_PORT: "0" };
    const client = await connect(await endpoint(start(settings, [...BWRAP, "--bind", vault, bound])));
    await callTool(client, "write_document", { path: "synthetic.md", content: "# Synthetic\n", create_only: true });

    rmSync(vault, { recursive: true });
    mkdirSync(vault);
    for (const [tool, args] of [["list_documents", {}], ["read_document", { path: "synthetic.md" }]] as const) {
      expect(await callToolExpectingError(client, tool, args)).toMatch(/documents folder was deleted.*[Rr]estart the server/);
    }
  });

  describe("has its stores to itself", () => {
    /** Settings for stores of the test's own, which a write to the documents would show were opened. */
    function scratch() {
      const folder = temporaryFolder("server");
      mkdirSync(join(folder, "vault/.coach-staging"), { recursive: true });
      const staged = join(folder, "vault/.coach-staging/00000000-0000-4000-8000-000000000000.staged");
      writeFileSync(staged, "synthetic");
      const settings = { COACH_DATABASE: join(folder, "record.sqlite"), COACH_DOCUMENTS: join(folder, "vault"), COACH_PORT: "0" };
      return { folder, staged, settings };
    }

    it("refuses to start while another server uses them, before it clears what that one has staged", async () => {
      const { staged, settings } = scratch();
      await endpoint(start(settings));
      writeFileSync(staged, "synthetic");
      const { code, message } = await failure(settings);
      expect(message).toMatch(/in use/);
      expect(code).not.toBe(0);
      expect(existsSync(staged)).toBe(true);
    });

    it.skipIf(!hasBwrap)("refuses to when the other one is in a fence of its own, too", async () => {
      const { folder, settings } = scratch();
      const fence = [...BWRAP, "--bind", folder, folder];
      await endpoint(start(settings, fence));
      expect((await failure(settings, fence)).message).toMatch(/in use/);
    });

    it("starts after one that was killed, with nothing to put right first", async () => {
      const { settings } = scratch();
      const first = start(settings);
      await endpoint(first);
      first.kill("SIGKILL");
      await once(first, "exit");
      await endpoint(start(settings));
    });

    it("leaves nothing about it in the vault", async () => {
      const { folder, settings } = scratch();
      await endpoint(start(settings));
      expect(readdirSync(join(folder, "vault"), { recursive: true })).toEqual([".coach-staging"]);
    });
  });

  it("creates its database and documents private to the user it runs as", async () => {
    const folder = temporaryFolder("server");
    mkdirSync(join(folder, "vault"));
    const server = start({
      COACH_DATABASE: join(folder, "record.sqlite"),
      COACH_DOCUMENTS: join(folder, "vault"),
      COACH_PORT: "0",
    });
    const client = await connect(await endpoint(server));
    await callTool(client, "add_shoe", { id: "trainer-blue" });
    await callTool(client, "write_document", { path: "Races/synthetic.md", content: "# Synthetic\n", create_only: true });
    const created = readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((name) => name !== "vault");
    expect(created).toEqual(expect.arrayContaining(["record.sqlite", "vault/Races", "vault/Races/synthetic.md"]));
    for (const name of created) expect([name, statSync(join(folder, name)).mode & 0o077]).toEqual([name, 0]);
  });

  describe("answers only its own clients", () => {
    /** The status of a request to `path` with `headers`, which fetch wouldn't let a test choose. */
    const status = (headers: Record<string, string>, path = url.pathname) =>
      new Promise<number>((resolve, reject) => {
        request(new URL(path, url), { method: "POST", headers }, (response) => {
          response.resume();
          resolve(response.statusCode!);
        })
          .on("error", reject)
          .end();
      });

    it("refuses a request a web page made, or that reached it through a name that isn't its own", async () => {
      expect(await status({ Origin: "https://example.com" })).toBe(403);
      expect(await status({ Host: "example.com" })).toBe(403);
    });

    it("accepts one that reached it by any IP address or as localhost", async () => {
      for (const Host of ["127.0.0.1:8787", "192.0.2.10:8787", "[2001:db8::10]:8787", "localhost"]) {
        // Not an MCP message, but past the check.
        expect(await status({ Host })).not.toBe(403);
      }
    });

    it("has nothing anywhere but its MCP endpoint", async () => {
      expect(await status({}, "/")).toBe(404);
    });
  });
});
