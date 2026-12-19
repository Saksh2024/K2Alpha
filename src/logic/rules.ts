import type { PO, Quote, Rule, Verdict } from "./types.ts";

const REVIEW = "Needs review" as const;
const CLEAR = "Eligible for auto-clear" as const;

/** Human-readable list of fields where the PO differs from the quote. Empty = exact match. */
export function mismatches(po: PO, quote: Quote): string[] {
  const out: string[] = [];
  if (po.sku !== quote.sku) out.push(`SKU ${po.sku} vs quote ${quote.sku}`);
  if (po.qty !== quote.qty) out.push(`qty ${po.qty} vs quote ${quote.qty}`);
  if (po.unitPrice !== quote.unitPrice) out.push(`price ${po.unitPrice} vs quote ${quote.unitPrice}`);
  return out;
}

/** Rule 1: SKU, quantity and unit price all equal the quote. Source is ignored. */
export const rule1: Rule = {
  id: "rule1",
  label: "Exact match",
  description: "Auto-clear when SKU, quantity and unit price exactly match the quote.",
  decide(po, quote): Verdict {
    const diffs = mismatches(po, quote);
    if (diffs.length > 0) return { recommendation: REVIEW, reason: `Does not match quote: ${diffs.join("; ")}.` };
    return { recommendation: CLEAR, reason: "SKU, quantity and price exactly match the quote." };
  },
};

/**
 * Rule 2: Rule 1 AND the PO is a Digital source.
 * Scans are never auto-cleared: a scan that matches the quote can still hide a
 * misread field (PO-006 reads exactly like PO-005 but its real price differed),
 * and nothing visible to the system separates the two. A human checks every scan.
 */
export const rule2: Rule = {
  id: "rule2",
  label: "Exact match + Digital only",
  description: "Auto-clear only Digital POs that exactly match the quote. Every scan goes to a human.",
  decide(po, quote): Verdict {
    const base = rule1.decide(po, quote);
    if (base.recommendation === REVIEW) return base;
    if (po.source === "Scan") {
      return {
        recommendation: REVIEW,
        reason: "Matches the quote, but this PO was scanned. Scans always need a human check against the original.",
      };
    }
    return { recommendation: CLEAR, reason: "Digital PO and SKU, quantity and price exactly match the quote." };
  },
};

/**
 * A scan whose price confidence is below this is "low confidence". It does NOT affect
 * clearing (no rule uses confidence). It only decides whether the draft follow-up must
 * tell the operator to check the original scan before contacting the buyer.
 */
export const LOW_CONFIDENCE_THRESHOLD = 0.9;

export function isLowConfidenceScan(po: PO): boolean {
  return po.source === "Scan" && po.confidence < LOW_CONFIDENCE_THRESHOLD;
}

export const RULES: Rule[] = [rule1, rule2];

/** The rule that drives the queue and the recommendation shown to the operator. */
export const ACTIVE_RULE: Rule = rule2;

export function recommend(po: PO, quote: Quote, rule: Rule = ACTIVE_RULE): Verdict {
  return rule.decide(po, quote);
}
