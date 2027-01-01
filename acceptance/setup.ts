// What a scenario was played with. Only an Acceptance Run with the real coach,
// runner and judge and the usual limits is what `org-verify` means by one that passed.
import { realpathSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { type Limits, LIMITS } from "./limits";
import type { ScenarioRun } from "./run";
import type { Spoken } from "./session";

const CHECKOUT = resolve(import.meta.dirname, "..");

export type Player = Spoken["speaker"] | "judge";

export type Played = {
  /** The program's path from the root of the repo, or null if it isn't in it: where it is then is the machine's own business. */
  program: string | null;
  /** Whether it's the one in acceptance/claude/. */
  real: boolean;
  /** Whether it was told which model to use. The real ones have a choice of their own. */
  modelNamed: boolean;
};

export type Setup = {
  /** Without the judge if the scenario doesn't need one. */
  players: Partial<Record<Player, Played>>;
  limits: Limits;
};

export function played(player: Player, program: string, model: string | undefined): Played {
  const path = relative(CHECKOUT, resolve(program));
  return {
    program: path === ".." || path.startsWith(`..${sep}`) ? null : path,
    real: real(program) === real(join(CHECKOUT, "acceptance/claude", player)),
    modelNamed: model !== undefined,
  };
}

/** Where a program really is. One that isn't there is nowhere else than it says. */
function real(program: string): string {
  try {
    return realpathSync(program);
  } catch {
    return resolve(program);
  }
}

/** What marks an Acceptance Run in the table, a few words each. Empty for one that can be taken as it is. */
export const marks = ({ ended, setup }: ScenarioRun): string[] => [...(ended ? [ended] : []), ...oddities(setup)];

/** What's out of the ordinary in how it was played. */
export function oddities({ players, limits }: Setup): string[] {
  const those = (what: (played: Played) => boolean) => (Object.entries(players) as [Player, Played][]).filter(([, played]) => what(played)).map(([player]) => player);
  const standIns = those(({ real }) => !real);
  const named = those(({ modelNamed }) => modelNamed);
  return [
    ...(standIns.length > 0 ? [`${standIns.length > 1 ? "stand-ins" : "a stand-in"} for ${listed(standIns)}`] : []),
    ...(named.length > 0 ? [`${named.length > 1 ? "models" : "a model"} named for ${listed(named)}`] : []),
    ...(isUsual(limits) ? [] : ["other limits"]),
  ];
}

export const isUsual = (limits: Limits): boolean => (Object.keys(LIMITS) as (keyof Limits)[]).every((limit) => limits[limit] === LIMITS[limit]);

const listed = (players: Player[]): string => players.map((player) => `the ${player}`).join(", ").replace(/, (?=[^,]*$)/, " and ");
