// What a scenario may take, and what it took. A coach stuck in a loop, or a
// runner who is never done, ends by one of these.
import type { Player } from "./setup";

export type Limits = {
  /** The coach's turns as Claude Code counts them: each tool call, and the reply it ends with. */
  turns: number;
  minutes: number;
  /** For the coach, the runner and the judge together. */
  dollars: number;
};

export const LIMITS: Limits = { turns: 60, minutes: 15, dollars: 3 };

/** What playing a scenario took, judging it included. */
export type Usage = {
  /** In US dollars, by what the coach, the runner and the judge said. Null if none of them did. */
  cost: number | null;
  /** The coach's, counted as for the limit. */
  turns: number;
  /** From starting the server to having checked the expectations. */
  seconds: number;
  /** Whether a program didn't say what it took, so that it's at least this and can be more. */
  atLeast?: boolean;
  /** The model each player said it was on. */
  models: Partial<Record<Player, string>>;
};

/** Ends a scenario. The message says which limit it was. */
export class LimitReached extends Error {
  constructor(limit: keyof Limits, limits: Limits) {
    const named = {
      turns: `turn limit (${limits.turns} turns)`,
      minutes: `time limit (${limits.minutes} minutes)`,
      dollars: `spending limit ($${limits.dollars.toFixed(2)})`,
    };
    super(`The scenario reached its ${named[limit]}.`);
  }
}

/** Keeps count of what one scenario takes, from when it's made. */
export class Meter {
  readonly #limits: Limits;
  readonly #started = performance.now();
  #turns = 0;
  /** What the coach's session cost so far: the most it has said. */
  #coach = 0;
  #others = 0;
  #atLeast = false;
  #reached: LimitReached | undefined;
  /** The model each player last said it was on. */
  readonly #models: Usage["models"] = {};

  constructor(limits: Limits) {
    this.#limits = limits;
  }

  /**
   * What the coach said of a turn it was started for: how many `turns` it took
   * by its own count, and what its whole session cost so far. What it didn't
   * say is undefined, and then the `calls` it was seen to make are its turns.
   * A session that costs less than before has lost count.
   */
  addCoach({ turns, sessionDollars }: { turns?: number; sessionDollars?: number }, calls: number): void {
    this.#turns += turns ?? calls;
    if (turns === undefined || sessionDollars === undefined || sessionDollars < this.#coach) this.#atLeast = true;
    this.#coach = Math.max(this.#coach, sessionDollars ?? 0);
  }

  /** What an answer of the runner or the judge cost, or undefined if it didn't say. */
  addDollars(dollars: number | undefined): void {
    this.#others += dollars ?? 0;
    if (dollars === undefined) this.#atLeast = true;
  }

  /** Which model `player` said it was on, or undefined if it didn't say. */
  addModel(player: Player, model: string | undefined): void {
    if (model !== undefined) this.#models[player] = model;
  }

  get usage(): Usage {
    return this.#usage(this.#atLeast);
  }

  /** The same for a scenario that's cut off here: what the program that's at it takes isn't in it. */
  get usageSoFar(): Usage {
    return this.#usage(true);
  }

  #usage(atLeast: boolean): Usage {
    const cost = this.#coach + this.#others;
    return {
      cost: atLeast && cost === 0 ? null : cost,
      turns: this.#turns,
      seconds: (performance.now() - this.#started) / 1000,
      ...(atLeast && { atLeast }),
      models: { ...this.#models },
    };
  }

  /** What's left, for the next program. */
  get left(): { turns: number; milliseconds: number; dollars: number } {
    const { cost, turns, seconds } = this.usage;
    return {
      turns: this.#limits.turns - turns,
      milliseconds: Math.ceil((this.#limits.minutes * 60 - seconds) * 1000),
      dollars: this.#limits.dollars - (cost ?? 0),
    };
  }

  /** Ends the scenario if there's no time or money left. */
  check(): void {
    if (this.left.milliseconds <= 0) this.end("minutes");
    if (this.left.dollars <= 0) this.end("dollars");
  }

  /** Ends the scenario at `limit`. */
  end(limit: keyof Limits): never {
    throw (this.#reached = new LimitReached(limit, this.#limits));
  }

  /** Notes that the time is up while a program is still to be stopped. The scenario ends when it has. */
  timeIsUp(): void {
    this.#reached ??= new LimitReached("minutes", this.#limits);
  }

  /** The limit that was reached, if one was, also if the scenario hasn't ended yet. */
  get reached(): LimitReached | undefined {
    return this.#reached;
  }
}
