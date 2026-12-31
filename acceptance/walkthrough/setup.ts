import type { Limits } from "../limits";
import { LIMITS } from "../limits";
import type { ScenarioRun } from "../run";
import { isUsual, oddities, type Player } from "../setup";
import { list } from "./markdown";

/** Who played it, on which models and within what limits. What's out of the ordinary comes first. */
export function setup({ setup, usage: { models } }: ScenarioRun): string {
  const odd = oddities(setup);
  const players = (Object.entries(setup.players) as [Player, NonNullable<(typeof setup.players)[Player]>][]).map(([player, { program }]) => {
    const model = models[player];
    return `**The ${player}** was ${program === null ? "a program from outside the repo" : `\`${program}\``}${model ? `, on ${model}` : ""}.`;
  });
  return [
    "### How it was played",
    ...(odd.length === 0 ? [] : [`**⚠️ Not played as it is to verify a commit: ${odd.join(", ")}. It doesn't show what the real coach does within the usual limits.**`]),
    list([...players, `It may take ${inWords(setup.limits)}.${isUsual(setup.limits) ? "" : ` The usual is ${inWords(LIMITS)}.`}`]),
  ].join("\n\n");
}

const inWords = ({ turns, minutes, dollars }: Limits): string => `${turns} turns, ${minutes} minutes and $${dollars.toFixed(2)}`;
