import type { Outcome, PO, Quote, Rule } from "./types.ts";

export interface Ratio {
  num: number;
  den: number;
  /** "3/4" or "N/A" when the denominator is zero. */
  text: string;
}

export interface Scope {
  autoClears: Ratio; // auto-clears / total POs in scope
  incorrect: Ratio; // incorrect auto-clears / auto-clears
}

export interface Evaluation {
  rule: Rule;
  overall: Scope;
  scans: Scope;
  /** ids that the rule auto-cleared although the verified outcome was Review */
  incorrectIds: string[];
  clearedIds: string[];
}

export function ratio(num: number, den: number): Ratio {
  return { num, den, text: den === 0 ? "N/A" : `${num}/${den}` };
}

/**
 * Score a rule. `outcomes` (the verified human result) is used here and nowhere
 * else: the rule itself only ever sees the PO and the quote.
 * "Incorrect" means: the rule auto-cleared it, but the verified outcome is Review.
 */
export function evaluate(
  rule: Rule,
  pos: PO[],
  quote: Quote,
  outcomes: Record<string, Outcome>,
): Evaluation {
  const scored = pos.filter((po) => po.id in outcomes);
  const cleared = scored.filter((po) => rule.decide(po, quote).recommendation === "Eligible for auto-clear");
  const incorrect = cleared.filter((po) => outcomes[po.id] === "Review");

  const scope = (inScope: (po: PO) => boolean): Scope => {
    const total = scored.filter(inScope).length;
    const c = cleared.filter(inScope).length;
    const i = incorrect.filter(inScope).length;
    return { autoClears: ratio(c, total), incorrect: ratio(i, c) };
  };

  return {
    rule,
    overall: scope(() => true),
    scans: scope((po) => po.source === "Scan"),
    incorrectIds: incorrect.map((p) => p.id),
    clearedIds: cleared.map((p) => p.id),
  };
}
