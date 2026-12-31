// The stand-in `claude` of test/claude.ts: records how it was started, and
// prints what Claude Code's stream-json would have for a session set up so.
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";

const [folder, ...args] = process.argv.slice(2);
const answers = JSON.parse(readFileSync(join(folder, "answers.json"), "utf8"));
const calls = join(folder, "calls");
const already = readFileSync(calls, "utf8").split("\n").length - 1;
appendFileSync(calls, `${JSON.stringify({ args, env: process.env, cwd: process.cwd(), input: readFileSync(0, "utf8") })}\n`);

const answer = answers[already];
if (!answer) {
  console.error("The stand-in has no answer for this call.");
  process.exit(1);
}
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const print = (line) => console.log(JSON.stringify({ ...line, session_id: option("--session-id") ?? option("--resume") }));

const config = option("--mcp-config");
const servers = config ? Object.keys(JSON.parse(readFileSync(config, "utf8")).mcpServers) : [];
print({
  type: "system",
  subtype: "init",
  cwd: process.cwd(),
  tools: [...option("--tools").split(",").filter(Boolean), ...servers.flatMap((name) => ["today", "log_run"].map((tool) => `mcp__${name}__${tool}`))],
  mcp_servers: servers.map((name) => ({ name, status: "connected" })),
  model: option("--model") ?? "claude-account-default",
  permissionMode: option("--permission-mode"),
  claude_code_version: "2.1.358",
  slash_commands: [],
  skills: [],
  // Its own, which it always has.
  plugins: [{ name: "cc-plugin-verbs", path: "builtin", source: "cc-plugin-verbs@builtin" }],
  ...answer.init,
});
const end = (line) => print({ type: "result", num_turns: 1, total_cost_usd: 0.01, ...line });
const say = (text) => print({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] } });
if (answer.waits) {
  say(answer.waits);
  process.once("SIGINT", () => {
    end({ subtype: "error_during_execution", is_error: true });
    process.exit(0);
  });
  setInterval(() => {}, 1000);
} else {
  if (answer.says) say(answer.says);
  end({ subtype: "success", is_error: false, result: answer.says, ...answer.result });
}
