// The stand-in judge of test/stand-ins.ts: the answer it was given for the statement it's asked about.
import { readFileSync } from "node:fs";

const answers = JSON.parse(readFileSync(process.argv[2], "utf8"));
const { statement } = JSON.parse(readFileSync(0, "utf8"));
if (!Object.hasOwn(answers, statement)) {
  console.error(`The stand-in judge has no answer about this statement: ${statement}`);
  process.exit(1);
}
console.log(JSON.stringify(answers[statement]));
