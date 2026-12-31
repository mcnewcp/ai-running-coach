// The stand-in runner of test/stand-ins.ts: the next message of the recorded session.
import { readFileSync } from "node:fs";

const recording = JSON.parse(readFileSync(process.argv[2], "utf8"));
const { conversation } = JSON.parse(readFileSync(0, "utf8"));
const messages = recording.flatMap(({ runner, coach }) => [
  { speaker: "runner", text: runner },
  ...coach.filter((step) => "says" in step).map(({ says }) => ({ speaker: "coach", text: says })),
]);
if (JSON.stringify(conversation) !== JSON.stringify(messages.slice(0, conversation.length))) {
  console.error(`The recording has another conversation: ${JSON.stringify(conversation)}`);
  process.exit(1);
}
const next = messages[conversation.length];
console.log(JSON.stringify({ ...(next ? { says: next.text } : { done: true }), dollars: 0.01 }));
