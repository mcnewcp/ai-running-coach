// The fence around every Claude Code session of an Acceptance Run (README,
// "The real coach, runner and judge"). It uses the developer's own login, on a
// machine that can hold private data, so it gets nothing else of theirs.
import { existsSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { filled } from "../../service/coach-project.ts";

/** The checkout this file is in. */
export const CHECKOUT = resolve(import.meta.dirname, "../..");

/** The server's name, in the coach's .mcp.json and in what its tools are called. */
const SERVER = "ai-running-coach";

/** All the environment a session has, besides PATH and HOME. */
export const ENVIRONMENT = {
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
  CLAUDE_CODE_DISABLE_ARTIFACT: "1",
  ENABLE_CLAUDEAI_MCP_SERVERS: "false",
};

/** What a session has of Claude Code's own tools, and whether it has the server's. */
export type Has = { tools: string[]; server: boolean };

/** Flags for every session. Those of `has` are among them. */
export const flags = (has: Has, settings: object): string[] => [
  "--print",
  "--output-format", "stream-json",
  "--verbose",
  "--tools", has.tools.join(","),
  "--strict-mcp-config",
  "--disable-slash-commands",
  "--no-chrome",
  "--permission-mode", "dontAsk",
  "--permission-prompts", "none",
  "--settings", JSON.stringify(settings),
];

type Settings = { permissions: { allow: string[]; deny: string[] } & Record<string, unknown> } & Record<string, unknown>;

/**
 * The settings the coach has in its VM, made to work outside it and fenced in
 * harder: it reads nothing outside `folder`. Without a `server` they're for a
 * session that has no tools, and allow none.
 */
export function settingsFor(folder: string, server?: string): Settings {
  const inVm = JSON.parse(filled(CHECKOUT, "managed-settings.json", { URL: server ?? "" })) as Settings;
  const {
    // Claude Code takes these only from the machine's own managed settings.
    allowManagedPermissionRulesOnly: _rules,
    allowManagedMcpServersOnly: _servers,
    allowManagedHooksOnly: _managedHooks,
    // Its command is only in the VM.
    hooks: _hooks,
    permissions: { allow, deny, ...permissions },
    ...rest
  } = inVm;
  return {
    ...rest,
    ...(!server && { allowedMcpServers: [] }),
    permissions: {
      ...permissions,
      allow: server ? allow.map((rule) => (rule === "Read" ? `Read(/${folder}/**)` : rule)) : [],
      deny: [...deny, "Read(~/.claude/**)", "Read(~/.claude.json)"],
      blockReadsOutsideWorkingDirectories: true,
      blockWritesOutsideWorkingDirectories: true,
    },
    disableAllHooks: true,
    disableBundledSkills: true,
  };
}

/**
 * What a session has that it shouldn't, or lacks, by its `init` line. Names
 * go to the terminal only: they're the developer's, and what's returned is
 * for the Walkthrough.
 */
export function leaks(init: Record<string, unknown>, has: Has): string[] {
  const list = (key: string) => (Array.isArray(init[key]) ? (init[key] as unknown[]) : null);
  const extra = (what: string, items: unknown[]) => {
    if (items.length === 0) return [];
    console.error(`Claude Code started with ${what} it isn't to have: ${JSON.stringify(items)}`);
    return [`${what} it isn't to have (${items.length})`];
  };
  const missing = ["tools", "mcp_servers", "skills", "plugins", "slash_commands"].filter((key) => list(key) === null);
  if (missing.length > 0) return [`it doesn't say which ${missing.join(", ")} it has`];

  const tools = list("tools")!.map(String);
  const servers = list("mcp_servers") as { name?: unknown; status?: unknown }[];
  const own = (tool: string) => has.tools.includes(tool) || (has.server && tool.startsWith(`mcp__${SERVER}__`));
  return [
    ...extra("tools", tools.filter((tool) => !own(tool))),
    ...extra("MCP servers", servers.filter(({ name }) => !has.server || name !== SERVER)),
    ...extra("skills", list("skills")!),
    ...extra("plugins", list("plugins")!.filter((plugin) => !partOfClaudeCode(plugin))),
    ...extra("commands", list("slash_commands")!),
    ...(has.server && !servers.some(({ name, status }) => name === SERVER && status === "connected") ? ["the coach's server isn't connected"] : []),
  ];
}

/** Claude Code has plugins of its own, in the coach's VM too. What they add still has to be among the session's tools. */
function partOfClaudeCode(plugin: unknown): boolean {
  const { path, source } = plugin as { path?: unknown; source?: unknown };
  return path === "builtin" && String(source).endsWith("@builtin");
}

/**
 * Why a session in `folder` wouldn't go by the Coaching Framework and only
 * that, or null if it would. Claude Code doesn't say which CLAUDE.md files it
 * read, so this can't be seen from the session.
 */
export function unfit(folder: string): string | null {
  // Seen with 2.1.358: in its own temporary folder, it doesn't read the CLAUDE.md it's started beside.
  if (folder.split(sep).some((name) => /^claude-\d+$/.test(name))) return "Claude Code reads no CLAUDE.md in its own temporary folder, where the coach's is";
  for (let above = dirname(folder); ; above = dirname(above)) {
    if (["CLAUDE.md", "CLAUDE.local.md", "AGENTS.md", ".claude"].some((name) => existsSync(join(above, name)))) {
      return "a folder above the coach's has instructions for Claude Code, which it would follow";
    }
    if (above === dirname(above)) return null;
  }
}
