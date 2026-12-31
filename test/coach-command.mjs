// The stand-in coach of test/stand-ins.ts: one turn of the recorded session.
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { readFileSync } from "node:fs";

const turn = JSON.parse(readFileSync(process.argv[2], "utf8"))[Number(process.env.ACCEPTANCE_TURN) - 1];
const heard = readFileSync(0, "utf8");
if (turn?.runner !== heard) {
  console.error(`The recording has no such message from the runner at this point: ${heard}`);
  process.exit(1);
}

const print = (line) => console.log(JSON.stringify({ ...line, session_id: process.env.ACCEPTANCE_SESSION }));
const assistant = (block) => print({ type: "assistant", message: { role: "assistant", content: [block] } });

const client = new Client({ name: "stand-in-coach", version: "0.0.0" });
await client.connect(new StreamableHTTPClientTransport(new URL(process.env.ACCEPTANCE_SERVER)));
print({ type: "system", subtype: "init", mcp_servers: [{ name: "ai-running-coach", status: "connected" }] });
let said = "";
for (const [index, step] of turn.coach.entries()) {
  if ("says" in step) {
    said = step.says;
    assistant({ type: "text", text: said });
    continue;
  }
  const id = `toolu_${process.env.ACCEPTANCE_TURN}_${index}`;
  if ("uses" in step) {
    assistant({ type: "tool_use", id, name: step.uses, input: step.with ?? {} });
    print({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "Done." }] } });
    continue;
  }
  assistant({ type: "tool_use", id, name: `mcp__ai-running-coach__${step.calls}`, input: step.with ?? {} });
  const { content, isError = false } = await client.callTool({ name: step.calls, arguments: step.with ?? {} });
  const result = { type: "tool_result", tool_use_id: id, content, is_error: isError };
  print({ type: "user", message: { role: "user", content: [result] } });
}
await client.close();
print({ type: "result", subtype: "success", is_error: false, result: said });
