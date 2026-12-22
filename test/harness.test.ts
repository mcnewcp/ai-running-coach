// Checks the harness itself: the other tests rely on these pieces being there.
import { describe, expect, it } from "vitest";
import { appliedMigrations, connect, migrations, obsidian } from "./mcp";

describe("test harness", () => {
  it("reaches the Worker's tools through an MCP client", async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toContain("today");
  });

  it("has a local database with every migration applied", async () => {
    expect(await appliedMigrations()).toEqual(migrations);
  });

  it("has a local vault", async () => {
    await obsidian.save("harness-check.md", "# Synthetic");
    expect(await obsidian.read("harness-check.md")).toBe("# Synthetic");
  });
});
