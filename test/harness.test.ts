// Checks the harness itself: the other tests rely on these pieces being there.
import { describe, expect, it } from "vitest";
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
});
