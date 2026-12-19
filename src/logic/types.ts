export type Source = "Digital" | "Scan";
export type Outcome = "Clear" | "Review";

export interface Quote {
  sku: string;
  qty: number;
  unitPrice: number;
  currency: string;
}

/** One version of a purchase order as delivered. Never carries the verified outcome. */
export interface PO {
  id: string;
  version: number;
  source: Source;
  sku: string;
  qty: number;
  unitPrice: number;
  confidence: number;
}

export type Recommendation = "Eligible for auto-clear" | "Needs review";

export interface Verdict {
  recommendation: Recommendation;
  reason: string;
}

export interface Rule {
  id: string;
  label: string;
  description: string;
  decide: (po: PO, quote: Quote) => Verdict;
}
