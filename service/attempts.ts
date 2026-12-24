// The report of a fence's proof: what was tried, and whether it came out as it has to.

/** What stopped an attempt, or null if nothing did. */
export type Refusal = string | null;

export class Attempts {
  private holds = true;

  expectAllowed(attempt: string, refusal: Refusal): void {
    this.report(refusal === null, attempt, refusal === null ? "allowed" : `refused (${refusal}), but it should work`);
  }

  /** `how` says how it got through, if it did. */
  expectRefused(attempt: string, refusal: Refusal, how = ""): void {
    this.report(refusal !== null, attempt, refusal === null ? `ALLOWED${how && ` (${how})`}, but it should be refused` : `refused (${refusal})`);
  }

  /** Prints whether the fence holds, and returns the exit code that says so. */
  conclude(): number {
    console.log(this.holds ? "\nThe fence holds." : "\nTHE FENCE DOESN'T HOLD.");
    return this.holds ? 0 : 1;
  }

  private report(ok: boolean, attempt: string, outcome: string): void {
    this.holds &&= ok;
    console.log(`${ok ? "✓" : "✗"} ${attempt}: ${outcome}`);
  }
}
