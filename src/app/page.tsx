import quote from "../../data/quote.json";
import purchaseOrders from "../../data/purchase-orders.json";
import verifiedOutcomes from "../../data/verified-outcomes.json";
import { evaluate } from "@/logic/evaluate";
import { ACTIVE_RULE, RULES } from "@/logic/rules";
import type { Outcome, PO, Quote } from "@/logic/types";
import ReviewApp, { type RuleSummary } from "./ReviewApp";

/** PO-009 v1 starts in manual review for the correction demo. */
const HELD_FOR_MANUAL_REVIEW = ["PO-009"];

/**
 * Server component. Verified outcomes are read here only to score the rules;
 * only the resulting counts are passed to the browser, never the outcomes.
 */
export default function Page() {
  const pos = purchaseOrders as PO[];
  const q = quote as Quote;
  const outcomes = verifiedOutcomes as Record<string, Outcome>;

  const summaries: RuleSummary[] = RULES.map((rule) => {
    const e = evaluate(rule, pos, q, outcomes);
    return {
      id: rule.id,
      label: rule.label,
      description: rule.description,
      active: rule.id === ACTIVE_RULE.id,
      overall: { clears: e.overall.autoClears.text, incorrect: e.overall.incorrect.text },
      scans: { clears: e.scans.autoClears.text, incorrect: e.scans.incorrect.text },
    };
  });

  return (
    <ReviewApp
      initialPOs={pos.filter((p) => p.version === 1)}
      deliveries={pos.filter((p) => p.version > 1)}
      quote={q}
      held={HELD_FOR_MANUAL_REVIEW}
      activeRuleLabel={ACTIVE_RULE.label}
      rules={summaries}
    />
  );
}
