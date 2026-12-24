// Checks the harness itself: the other tests rely on these pieces being there.
import { describe, expect, it } from "vitest";
import { homeServer } from "./home-server";
import { callTool, connect, obsidian } from "./mcp";

describe("test harness", () => {
  it("reaches the server's tools through an MCP client", async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toContain("today");
  });

  it("has the runner's files and the coach's documents in the same vault", async () => {
    obsidian.save("harness-check.md", "# Synthetic");
    const client = await connect();
    expect(await callTool(client, "read_document", { path: "harness-check.md" })).toMatchObject({ content: "# Synthetic" });
  });

  it("has an Incus that fails at a command in the VM it doesn't know, as the VM would at a mistyped one", async () => {
    const server = homeServer();
    server.incus.haveVm();
    const inVm = (...command: string[]) => server.run(["incus", "exec", "running-coach", "-T", "--", ...command]);
    expect((await inVm("systemctl", "stop", "coach-remote-control.service")).code).toBe(0);
    expect(await inVm("systemctl", "stpo", "coach-remote-control.service")).toEqual({ code: 127, output: expect.stringContaining("stpo") });
    // Not even with a reply for it, or a test could make up a command.
    server.incus.reply("stpo", {});
    expect((await inVm("systemctl", "stpo", "coach-remote-control.service")).code).toBe(127);
  });
});
