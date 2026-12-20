import type { PO } from "./types.ts";

/** The queue holds exactly one entry per PO id: its current (highest) version. */
export type Queue = Record<string, PO>;

export interface FieldDiff {
  field: "sku" | "qty" | "unitPrice" | "source" | "confidence";
  from: string | number;
  to: string | number;
}

const DIFF_FIELDS: FieldDiff["field"][] = ["sku", "qty", "unitPrice", "source", "confidence"];

export function buildQueue(pos: PO[]): Queue {
  return pos.reduce<Queue>((queue, po) => applyDelivery(queue, po), {});
}

/**
 * Apply a delivery. It replaces the current entry only if its version is higher.
 * Older or repeated versions ("Replay v1 delivery") are ignored, so the queue
 * never holds duplicates and never goes backwards.
 */
export function applyDelivery(queue: Queue, delivery: PO): Queue {
  const current = queue[delivery.id];
  if (current && delivery.version <= current.version) return queue;
  return { ...queue, [delivery.id]: delivery };
}

export function diffVersions(from: PO, to: PO): FieldDiff[] {
  return DIFF_FIELDS.filter((f) => from[f] !== to[f]).map((f) => ({
    field: f,
    from: from[f],
    to: to[f],
  }));
}

/** A required review note must be a real sentence: not "ok" and not "xxxxx". */
export const MIN_REASON_LENGTH = 15;
export const MIN_REASON_WORDS = 3;

export function isValidReason(text: string | undefined): boolean {
  const t = text?.trim() ?? "";
  return t.length >= MIN_REASON_LENGTH && t.split(/\s+/).length >= MIN_REASON_WORDS;
}

export interface ApproveOptions {
  /**
   * Deliveries the app already knows about but has not applied to the queue yet
   * (for example the simulated v2 waiting behind the "Deliver v2" button).
   * A known higher version blocks approval of the lower one.
   */
  pending?: PO[];
  /** True when approving over a Needs-review recommendation or a manual hold. */
  reasonRequired?: boolean;
  reason?: string;
  /**
   * True for any PO that needs review. The operator must confirm the follow-up step is done
   * (checked the original scan, confirmed the discrepancy with the buyer, or finished manual review).
   */
  confirmationRequired?: boolean;
  confirmed?: boolean;
}

export type ApproveResult =
  | { ok: true; approved: PO; reason?: string }
  | { ok: false; error: "unknown-po" }
  | { ok: false; error: "newer-version-pending"; pending: PO; diff: FieldDiff[]; snapshot: PO }
  | { ok: false; error: "reason-required" }
  | { ok: false; error: "confirmation-required" }
  | { ok: false; error: "stale-version"; viewed: number; current: PO; diff: FieldDiff[]; snapshot: PO };

/**
 * Approve what the operator is looking at. `viewed` is the snapshot the operator
 * has open, not a fresh read of the queue. If the queue has moved on to a newer
 * version, the approval is rejected and the diff is returned. This check is the
 * safeguard; disabling a button in the UI is not.
 *
 * The version check comes first, then a check for a newer version the app already knows about
 * but has not delivered yet (`pending`). A PO that needs review then requires the operator's
 * confirmation that the follow-up step is done (`confirmationRequired`). Finally, if
 * `reasonRequired`, a written reason (see isValidReason) is needed.
 */
export function approve(queue: Queue, viewed: PO, options: ApproveOptions = {}): ApproveResult {
  const current = queue[viewed.id];
  if (!current) return { ok: false, error: "unknown-po" };
  if (viewed.version !== current.version) {
    return {
      ok: false,
      error: "stale-version",
      viewed: viewed.version,
      current,
      diff: diffVersions(viewed, current),
      snapshot: viewed,
    };
  }
  const newer = (options.pending ?? [])
    .filter((p) => p.id === viewed.id && p.version > current.version)
    .sort((a, b) => b.version - a.version)[0];
  if (newer) {
    return { ok: false, error: "newer-version-pending", pending: newer, diff: diffVersions(viewed, newer), snapshot: viewed };
  }
  if (options.confirmationRequired && !options.confirmed) {
    return { ok: false, error: "confirmation-required" };
  }
  const reason = options.reason?.trim();
  if (options.reasonRequired && !isValidReason(reason)) {
    return { ok: false, error: "reason-required" };
  }
  return { ok: true, approved: current, ...(reason ? { reason } : {}) };
}
