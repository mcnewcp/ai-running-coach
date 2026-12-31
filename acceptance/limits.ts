// What a scenario may take, and what it took. A coach stuck in a loop, or a
// runner who is never done, ends by one of these.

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
  /** Whether a program ended without saying what it took, so that it's more than this. */
  atLeast?: boolean;
  /** The model the coach's session said it was. */
  model?: string;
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
  /** What the coach's session cost so far, as it last said. */
  #coach = 0;
  #others = 0;
  #atLeast = false;
  /** The model the coach's session said it was. */
  model: string | undefined;

  constructor(limits: Limits) {
    this.#limits = limits;
  }

  /** The coach's `turns` since the last time, and what its whole session cost so far. */
  addCoach(turns: number, sessionDollars: number): void {
    this.#turns += turns;
    this.#coach = sessionDollars;
  }

  addDollars(dollars: number): void {
    this.#others += dollars;
  }

  /** A program ended without saying what it took. The coach had made `calls` by then. */
  missed(calls = 0): void {
    this.#turns += calls;
    this.#atLeast = true;
  }

  get usage(): Usage {
    const cost = this.#coach + this.#others;
    return {
      cost: this.#atLeast && cost === 0 ? null : cost,
      turns: this.#turns,
      seconds: (performance.now() - this.#started) / 1000,
      ...(this.#atLeast && { atLeast: true }),
      ...(this.model !== undefined && { model: this.model }),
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
    throw new LimitReached(limit, this.#limits);
  }
}
