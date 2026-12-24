// Deploying the server from a git repository into a scratch folder, and going
// back. The repository is a small one with the real `coach` command in it.
import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { type HomeServer, homeServer } from "./home-server";

const REPO = join(import.meta.dirname, "..");

/** A repository to deploy from, with a first version tagged v1. */
class Repository {
  readonly folder: string;

  constructor(server: HomeServer) {
    this.folder = join(server.folder, "repository");
    mkdirSync(this.folder);
    this.git("init", "--quiet", "--initial-branch=main");
    // The command, and what it shares with the server.
    for (const path of ["service", "src/address.ts", "src/backup-state.ts"]) cpSync(join(REPO, path), join(this.folder, path), { recursive: true });
    this.write("package.json", JSON.stringify({ name: "synthetic", version: "1.0.0", type: "module" }));
    this.write("package-lock.json", JSON.stringify({ name: "synthetic", version: "1.0.0", lockfileVersion: 3, requires: true, packages: { "": { name: "synthetic", version: "1.0.0" } } }));
    this.commit("one");
    this.git("tag", "v1");
  }

  write(path: string, content: string): void {
    writeFileSync(join(this.folder, path), content);
  }

  /** Commits everything, with version.txt saying `version`, and returns the commit. */
  commit(version: string): string {
    this.write("version.txt", version);
    this.git("add", "--all");
    this.git("-c", "user.name=Synthetic", "-c", "user.email=synthetic@example.com", "commit", "--quiet", "--message", version);
    return this.git("rev-parse", "HEAD").trim();
  }

  git(...args: string[]): string {
    return execFileSync("git", ["-C", this.folder, ...args], { encoding: "utf8" });
  }
}

const deployedVersion = (server: HomeServer) => readFileSync(join(server.app, "current/version.txt"), "utf8");
/** Stands in for the service, started on the copy that's current now. */
function startService(server: HomeServer): void {
  const service = spawn("sleep", ["60"], { cwd: join(server.app, "current"), stdio: "ignore" });
  onTestFinished(() => void service.kill());
  server.systemd("ai-running-coach.service", { LoadState: "loaded", ActiveState: "active", MainPID: String(service.pid) });
}

const copies = (server: HomeServer) => readdirSync(join(server.app, "releases"));

describe("coach deploy", () => {
  it("deploys a copy at the ref, with its own Node.js and unit, and says how to put it into effect", async () => {
    const server = homeServer();
    const repository = new Repository(server);
    const { code, output } = await server.coach(["deploy", "v1"]);
    expect(output).toContain("sudo systemctl enable --now ai-running-coach.service");
    expect(code).toBe(0);

    expect(deployedVersion(server)).toBe("one");
    expect(existsSync(join(server.app, "current/node"))).toBe(true);
    expect(readFileSync(join(server.app, "ai-running-coach.service"), "utf8")).toContain(`"${server.app}/current/node"`);

    // Whatever happens in the checkout, the copy stays as it is.
    repository.commit("two");
    repository.git("switch", "--quiet", "--create", "elsewhere");
    expect(deployedVersion(server)).toBe("one");
  });

  it("says to bring the coach's VM up to date too, when there is one", async () => {
    const server = homeServer({ COACH_CLAUDE: undefined });
    new Repository(server);
    expect((await server.coach(["deploy", "v1"])).output).not.toContain("coach vm update");
    server.configure({ COACH_HOST: "10.231.47.1", COACH_CLIENTS: "10.231.47.2" });
    expect((await server.coach(["deploy", "v1"])).output).toContain("coach vm update");
  });

  it("takes a branch, a tag or a commit, as the repository has it now", async () => {
    const server = homeServer();
    const repository = new Repository(server);
    const second = repository.commit("two");
    await server.coach(["deploy", "main"]);
    expect(deployedVersion(server)).toBe("two");
    repository.commit("three");
    await server.coach(["deploy", "main"]);
    expect(deployedVersion(server)).toBe("three");
    await server.coach(["deploy", second.slice(0, 10)]);
    expect(deployedVersion(server)).toBe("two");
  });

  it("keeps the previous copy and no older one", async () => {
    const server = homeServer();
    const repository = new Repository(server);
    await server.coach(["deploy", "v1"]);
    repository.commit("two");
    await server.coach(["deploy", "main"]);
    expect(copies(server)).toHaveLength(2);
    repository.commit("three");
    await server.coach(["deploy", "main"]);
    expect(copies(server)).toHaveLength(2);
    await server.coach(["rollback"]);
    expect(deployedVersion(server)).toBe("two");
  });

  it("keeps the copy the service is still running as the previous one, however many deploys that is ago", async () => {
    const server = homeServer();
    const repository = new Repository(server);
    await server.coach(["deploy", "v1"]);
    startService(server);
    for (const version of ["two", "three", "four"]) {
      repository.commit(version);
      await server.coach(["deploy", "main"]);
      expect(deployedVersion(server)).toBe(version);
      expect(copies(server)).toHaveLength(2);
    }
    await server.coach(["rollback"]);
    expect(deployedVersion(server)).toBe("one");

    // It's the current one again, and still running.
    await server.coach(["deploy", "main"]);
    await server.coach(["rollback"]);
    expect(deployedVersion(server)).toBe("one");
  });

  // Root can look into any process.
  it.skipIf(process.getuid?.() === 0)("changes nothing when it can't tell which copy the service is running", async () => {
    const server = homeServer();
    const repository = new Repository(server);
    await server.coach(["deploy", "v1"]);
    // A process of another user's, which nobody but root can look into.
    server.systemd("ai-running-coach.service", { LoadState: "loaded", ActiveState: "active", MainPID: "1" });
    repository.commit("two");
    const { code, output } = await server.coach(["deploy", "main"]);
    expect(output).toMatch(/which copy.*sudo systemctl stop/s);
    expect(code).toBe(1);
    expect(deployedVersion(server)).toBe("one");
    expect(copies(server)).toHaveLength(1);
  });

  it("does nothing when that commit is already deployed, so the previous copy stays", async () => {
    const server = homeServer();
    const repository = new Repository(server);
    await server.coach(["deploy", "v1"]);
    repository.commit("two");
    await server.coach(["deploy", "main"]);
    const { code, output } = await server.coach(["deploy", "main"]);
    expect(output).toMatch(/already deployed/);
    expect(code).toBe(0);
    await server.coach(["rollback"]);
    expect(deployedVersion(server)).toBe("one");
  });

  it("leaves what's deployed alone when the new copy can't be made", async () => {
    const server = homeServer();
    const repository = new Repository(server);
    await server.coach(["deploy", "v1"]);
    repository.git("rm", "--quiet", "package-lock.json");
    repository.commit("broken");
    const { code, output } = await server.coach(["deploy", "main"]);
    expect(output).toMatch(/npm ci/);
    expect(code).toBe(1);
    expect(deployedVersion(server)).toBe("one");
    expect(copies(server)).toHaveLength(1);
  });

  it("refuses a ref that isn't there, or a version from before the service", async () => {
    const server = homeServer();
    const repository = new Repository(server);
    const unknown = await server.coach(["deploy", "nowhere"]);
    expect(unknown.output).toMatch(/"nowhere"/);
    expect(unknown.code).toBe(1);

    repository.git("rm", "-r", "--quiet", "service");
    repository.commit("no service");
    const older = await server.coach(["deploy", "main"]);
    expect(older.output).toMatch(/can't run as a service/);
    expect(older.code).toBe(1);
    expect(existsSync(join(server.app, "current"))).toBe(false);
  });

  it("says how to create the folder to deploy to when it isn't there", async () => {
    const server = homeServer({ COACH_APP: "/nowhere/coach", COACH_USER: "robin" });
    new Repository(server);
    const { code, output } = await server.coach(["deploy", "v1"]);
    expect(output).toContain("sudo install -d -o robin -m 0755 '/nowhere/coach'");
    expect(code).toBe(1);
  });

  it("puts a coach command beside the copy, which needs no checkout", async () => {
    const server = homeServer();
    const repository = new Repository(server);
    await server.coach(["deploy", "v1"]);
    repository.commit("two");
    const { code } = await server.coach(["deploy", "main"], [join(server.app, "coach")]);
    expect(code).toBe(0);
    expect(deployedVersion(server)).toBe("two");
  });
});

describe("coach rollback", () => {
  it("goes back to the previous copy, and forward again", async () => {
    const server = homeServer();
    const repository = new Repository(server);
    await server.coach(["deploy", "v1"]);
    repository.commit("two");
    await server.coach(["deploy", "main"]);

    const { code, output } = await server.coach(["rollback"]);
    expect(output).toContain("sudo systemctl");
    expect(code).toBe(0);
    expect(deployedVersion(server)).toBe("one");
    await server.coach(["rollback"]);
    expect(deployedVersion(server)).toBe("two");
  });

  it("fails when there's no previous copy", async () => {
    const server = homeServer();
    new Repository(server);
    await server.coach(["deploy", "v1"]);
    const { code, output } = await server.coach(["rollback"]);
    expect(output).toMatch(/no previous copy/);
    expect(code).toBe(1);
    expect(deployedVersion(server)).toBe("one");
  });
});
