"use client";

import { useState } from "react";
import { isLowConfidenceScan, recommend } from "@/logic/rules";
import type { PO, Quote } from "@/logic/types";
import { applyDelivery, approve, buildQueue, MIN_REASON_LENGTH, type FieldDiff, type Queue } from "@/logic/versions";

export interface RuleSummary {
  id: string;
  label: string;
  description: string;
  active: boolean;
  overall: { clears: string; incorrect: string };
  scans: { clears: string; incorrect: string };
}

interface Props {
  initialPOs: PO[];
  deliveries: PO[];
  quote: Quote;
  held: string[];
  activeRuleLabel: string;
  rules: RuleSummary[];
}

/** `newer` is the higher version. `delivered` is false when it is still waiting behind the Deliver button. */
type Blocked = { snapshotVersion: number; newer: PO; diff: FieldDiff[]; delivered: boolean };
type Draft =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ok"; text: string }
  | { status: "error"; message: string };

const FIELD_LABEL: Record<FieldDiff["field"], string> = {
  sku: "SKU",
  qty: "Quantity",
  unitPrice: "Unit price",
  source: "Source",
  confidence: "Price confidence",
};

const money = (n: number | string, currency: string) =>
  typeof n === "number" ? `${currency === "INR" ? "₹" : ""}${n.toLocaleString("en-IN")}` : n;

export default function ReviewApp({ initialPOs, deliveries, quote, held, activeRuleLabel, rules }: Props) {
  const [queue, setQueue] = useState<Queue>(() => buildQueue(initialPOs));
  const [viewed, setViewed] = useState<PO | null>(null); // snapshot: never refreshed behind the operator's back
  const [approved, setApproved] = useState<Record<string, { version: number; reason?: string }>>({});
  const [confirmed, setConfirmed] = useState(false); // operator confirms the follow-up step is done
  const [needConfirm, setNeedConfirm] = useState(false); // Approve was clicked before confirming
  const [askReason, setAskReason] = useState(false);
  const [reason, setReason] = useState("");
  const [blocked, setBlocked] = useState<Blocked | null>(null);
  const [draft, setDraft] = useState<Draft>({ status: "idle" });
  const [log, setLog] = useState<string[]>([]);
  const [replayShown, setReplayShown] = useState(false); // the previous version in the split view was just replayed (and ignored)

  /** Higher versions the app already knows about but has not delivered yet. They block approving the lower version. */
  const pending = deliveries.filter((d) => queue[d.id] && d.version > queue[d.id].version);

  const rows = Object.values(queue).sort((a, b) => a.id.localeCompare(b.id));

  function open(po: PO) {
    setViewed(po);
    setReplayShown(false);
    setBlocked(null);
    setAskReason(false);
    setReason("");
    setConfirmed(false);
    setNeedConfirm(false);
    setDraft({ status: "idle" });
  }

  function deliver(po: PO, label: string) {
    const next = applyDelivery(queue, po);
    const applied = next !== queue;
    setQueue(next);
    setLog((l) => [
      applied
        ? `${label}: applied. ${po.id} is now v${po.version}.`
        : `${label}: ignored. ${po.id} v${queue[po.id].version} is already current.`,
      ...l,
    ]);
  }

  /** Runs the logic's approve(). Without a reason on an override, the logic asks for one and we show the form. */
  function tryApprove(withReason?: string) {
    if (!viewed) return;
    const result = approve(queue, viewed, {
      pending,
      reasonRequired: overrideNeeded,
      reason: withReason,
      confirmationRequired: needsReview,
      confirmed,
    });
    setNeedConfirm(false);
    if (result.ok) {
      setApproved((a) => ({ ...a, [viewed.id]: { version: viewed.version, reason: result.reason } }));
      setBlocked(null);
      setAskReason(false);
      setReason("");
    } else if (result.error === "stale-version") {
      setAskReason(false);
      setBlocked({ snapshotVersion: result.viewed, newer: result.current, diff: result.diff, delivered: true });
    } else if (result.error === "newer-version-pending") {
      setAskReason(false);
      setBlocked({ snapshotVersion: result.snapshot.version, newer: result.pending, diff: result.diff, delivered: false });
    } else if (result.error === "confirmation-required") {
      setAskReason(false);
      setNeedConfirm(true);
    } else if (result.error === "reason-required") {
      setBlocked(null);
      setAskReason(true);
    }
  }

  async function requestDraft() {
    if (!viewed) return;
    setDraft({ status: "loading" });
    try {
      const res = await fetch("/api/draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ po: viewed, quote, held: held.includes(viewed.id) }),
      });
      const data = (await res.json().catch(() => null)) as { note?: string; error?: string } | null;
      if (!res.ok || !data?.note) throw new Error(data?.error ?? "Draft unavailable.");
      setDraft({ status: "ok", text: data.note });
    } catch (e) {
      setDraft({ status: "error", message: e instanceof Error ? e.message : "Draft unavailable." });
    }
  }

  /** The version just before the one on screen, if any, for the split view. Only shown when the latest is on screen. */
  const previous = viewed
    ? [...initialPOs, ...deliveries]
        .filter((p) => p.id === viewed.id && p.version < viewed.version)
        .sort((a, b) => b.version - a.version)[0]
    : undefined;
  const isLatestView = viewed ? queue[viewed.id]?.version === viewed.version : false;

  const verdict = viewed ? recommend(viewed, quote) : null;
  const isHeld = viewed ? held.includes(viewed.id) : false;
  const needsReview = verdict?.recommendation === "Needs review" || isHeld;
  const lowConfidenceScan = viewed ? isLowConfidenceScan(viewed) : false;
  /** A digital mismatch needs a buyer follow-up, so its confirmation unlocks only after a draft was requested. */
  const followUpFirst = viewed ? needsReview && viewed.source === "Digital" && !isHeld : false;
  const draftAttempted = draft.status === "ok" || draft.status === "error"; // a failed draft must not lock the review
  /** Approving something the rule did not clear is an override and needs a written reason. */
  const overrideNeeded = needsReview;
  const approval = viewed && approved[viewed.id]?.version === viewed.version ? approved[viewed.id] : null;
  const isApproved = approval !== null;
  const v1Replay = initialPOs.find((p) => p.id === "PO-009");
  const latestDelivery = [...deliveries].sort((a, b) => b.version - a.version)[0];

  return (
    <main className="app">
      <header className="top">
        <div>
          <h1>PO review</h1>
          <p className="sub">
            Quote: {quote.sku} · qty {quote.qty} · {money(quote.unitPrice, quote.currency)} per unit
          </p>
        </div>
        <p className="active-rule" data-testid="active-rule">
          Active rule: <strong>{activeRuleLabel}</strong>
        </p>
      </header>

      <div className="grid">
        <section className="panel queue" aria-label="Queue">
          <h2>Queue ({rows.length})</h2>
          <ul>
            {rows.map((po) => {
              const v = recommend(po, quote);
              const isHeldRow = held.includes(po.id);
              return (
                <li key={po.id}>
                  <button
                    className={`row ${viewed?.id === po.id ? "selected" : ""}`}
                    onClick={() => open(po)}
                    aria-current={viewed?.id === po.id}
                  >
                    <span className="row-main">
                      <strong>{po.id}</strong>
                      <span className="tag">v{po.version}</span>
                      <span className="muted">{po.source}</span>
                    </span>
                    <span className="row-status">
                      {approved[po.id]?.version === po.version ? (
                        <span className="chip ok">Approved</span>
                      ) : isHeldRow ? (
                        <span className="chip warn">In manual review</span>
                      ) : v.recommendation === "Needs review" ? (
                        <span className="chip warn">Needs review</span>
                      ) : (
                        <span className="chip ok">Eligible for auto-clear</span>
                      )}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>

        <section className="panel detail" aria-label="PO detail">
          {!viewed || !verdict ? (
            <p className="empty">Select a PO from the queue to compare it with the quote.</p>
          ) : (
            <>
              <p className="panel-label">PO details · snapshot of v{viewed.version}</p>
              <div className="detail-head">
                <h2>{viewed.id}</h2>
                <span className="tag big">Version {viewed.version}</span>
                <span className="tag big">{viewed.source}</span>
              </div>
              {queue[viewed.id] && queue[viewed.id].version > viewed.version && (
                <div className="note stale stale-row">
                  <span>
                    A newer version has been delivered: the queue now holds v{queue[viewed.id].version} of {viewed.id}.
                    This view still shows v{viewed.version} and does not refresh by itself.
                  </span>
                  <button className="primary" onClick={() => open(queue[viewed.id])}>
                    Open v{queue[viewed.id].version}
                  </button>
                </div>
              )}

              {isHeld ? (
                // A held PO leads with the hold. The rule's verdict is still shown, but as secondary text.
                <div className="verdict warn">
                  <strong>In manual review</strong>
                  <span>The operator is holding this PO for review, whatever the rule says.</span>
                  <span className="rule-line">
                    Rule recommendation: <strong>{verdict.recommendation}</strong>. {verdict.reason}
                  </span>
                </div>
              ) : (
                <div className={`verdict ${verdict.recommendation === "Needs review" ? "warn" : "ok"}`}>
                  <strong>{verdict.recommendation}</strong>
                  <span>{verdict.reason}</span>
                </div>
              )}
              {lowConfidenceScan && (
                <p className="note">
                  Low-confidence scan (price confidence {viewed.confidence}): check the original before contacting the
                  buyer.
                </p>
              )}

              <table className="compare">
                <thead>
                  <tr>
                    <th>Field</th>
                    <th>PO</th>
                    <th>Quote</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  <Row label="SKU" po={viewed.sku} q={quote.sku} />
                  <Row label="Quantity" po={viewed.qty} q={quote.qty} />
                  <Row
                    label="Unit price"
                    po={money(viewed.unitPrice, quote.currency)}
                    q={money(quote.unitPrice, quote.currency)}
                    same={viewed.unitPrice === quote.unitPrice}
                  />
                </tbody>
              </table>
              <p className="muted small">
                Source {viewed.source} · price confidence {viewed.confidence}
              </p>

              {previous && isLatestView && (
                <div className="split">
                  <p className="panel-label">Version comparison · latest vs previous</p>
                  <table className="compare">
                    <thead>
                      <tr>
                        <th>Field</th>
                        <th>
                          v{previous.version} {replayShown ? "(replayed, ignored)" : "(previous)"}
                        </th>
                        <th>v{viewed.version} (latest)</th>
                        <th>Quote</th>
                      </tr>
                    </thead>
                    <tbody>
                      <SplitRow label="SKU" prev={previous.sku} cur={viewed.sku} q={quote.sku} />
                      <SplitRow label="Quantity" prev={previous.qty} cur={viewed.qty} q={quote.qty} />
                      <SplitRow
                        label="Unit price"
                        prev={money(previous.unitPrice, quote.currency)}
                        cur={money(viewed.unitPrice, quote.currency)}
                        q={money(quote.unitPrice, quote.currency)}
                        changed={previous.unitPrice !== viewed.unitPrice}
                      />
                    </tbody>
                  </table>
                  <p className="muted small">
                    Highlighted rows changed between v{previous.version} and v{viewed.version}. Approve applies to v
                    {viewed.version}, the version on screen.
                  </p>
                </div>
              )}

              {viewed.id === "PO-009" && latestDelivery && v1Replay && (
                <div className="demo">
                  <strong>Buyer deliveries (simulated)</strong>
                  <div className="btns">
                    <button onClick={() => deliver(latestDelivery, `Deliver v${latestDelivery.version}`)}>
                      Deliver v{latestDelivery.version}
                    </button>
                    <button
                      onClick={() => {
                        deliver(v1Replay, "Replay v1 delivery"); // ignored by the queue
                        // Never leave an outdated version on screen: switch to the latest, and show v1 beside it.
                        const latest = queue[v1Replay.id];
                        if (viewed && viewed.version !== latest.version) open(latest);
                        setReplayShown(true);
                      }}
                    >
                      Replay v1 delivery
                    </button>
                  </div>
                  <p className="queue-state">
                    Queue holds 1 entry for PO-009: <strong>v{queue["PO-009"].version}</strong> (current)
                    {pending.some((p) => p.id === "PO-009") && (
                      <>
                        {" "}
                        · v{Math.max(...pending.filter((p) => p.id === "PO-009").map((p) => p.version))} is waiting to
                        be delivered. Approving v{queue["PO-009"].version} is blocked until it is delivered and reviewed.
                      </>
                    )}
                  </p>
                  {log.length > 0 && (
                    <ul className="log">
                      {log.map((l, i) => (
                        <li key={i}>{l}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {needsReview && !isApproved && (
                <div className="manual">
                  <strong>{viewed.source === "Scan" || isHeld ? "Manual review" : "Follow up with the buyer"}</strong>
                  <p>
                    {viewed.source === "Scan"
                      ? "Open the original scan (outside this app) and compare its SKU, quantity and price with the extracted values and the quote."
                      : isHeld
                        ? "This PO is held for manual review."
                        : "Click Draft follow-up, contact the buyer about the discrepancy above, then confirm below."}{" "}
                    Approve unlocks once you confirm.
                  </p>
                  <label className={`check ${followUpFirst && !draftAttempted ? "locked" : ""}`}>
                    <input
                      type="checkbox"
                      checked={confirmed}
                      disabled={followUpFirst && !draftAttempted}
                      onChange={(e) => setConfirmed(e.target.checked)}
                    />
                    {viewed.source === "Scan"
                      ? "I checked the original scan"
                      : isHeld
                        ? "I completed the manual review"
                        : "I confirmed the discrepancy with the buyer"}
                    {followUpFirst && !draftAttempted && <span className="muted small"> (draft a follow-up first)</span>}
                  </label>
                  {needConfirm && (
                    <p className="need-confirm" role="alert">
                      {followUpFirst && !draftAttempted
                        ? "Draft a follow-up and contact the buyer first, then tick the box."
                        : "Tick the box above before approving."}
                    </p>
                  )}
                </div>
              )}

              <div className="btns">
                <button className="primary" onClick={() => tryApprove()} disabled={isApproved || askReason}>
                  {isApproved
                    ? `Approved v${viewed.version}`
                    : overrideNeeded
                      ? `Approve v${viewed.version}…`
                      : `Approve v${viewed.version}`}
                </button>
                {needsReview && (
                  <button onClick={requestDraft} disabled={draft.status === "loading"}>
                    {draft.status === "loading" ? "Drafting…" : "Draft follow-up"}
                  </button>
                )}
              </div>

              {approval?.reason && (
                <p className="note">
                  <strong>Approved. Review note:</strong> {approval.reason}
                </p>
              )}

              {askReason && !isApproved && (
                <div className="reason">
                  <label>
                    Review note: what did you find, and why are you approving it?
                    <textarea
                      autoFocus
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      rows={3}
                      placeholder={
                        viewed.source === "Scan"
                          ? "e.g. Checked the original scan: SKU, qty and price match the quote"
                          : "e.g. Buyer confirmed the corrected price by email"
                      }
                    />
                  </label>
                  <div className="btns">
                    <button
                      className="primary"
                      onClick={() => tryApprove(reason)}
                      disabled={reason.trim().length < MIN_REASON_LENGTH}
                    >
                      Confirm approval
                    </button>
                    <button
                      onClick={() => {
                        setAskReason(false);
                        setReason("");
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              {blocked && (
                <div className="blocked" role="alert">
                  <strong>
                    {blocked.delivered
                      ? `Approval blocked: you are viewing v${blocked.snapshotVersion}, but v${blocked.newer.version} is current.`
                      : `Approval blocked: v${blocked.newer.version} of ${blocked.newer.id} is waiting to be delivered. Do not approve v${blocked.snapshotVersion}.`}
                  </strong>
                  <ul>
                    {blocked.diff.map((d) => (
                      <li key={d.field}>
                        {FIELD_LABEL[d.field]}: {d.from} → {d.to}
                      </li>
                    ))}
                  </ul>
                  {blocked.delivered ? (
                    <button className="primary" onClick={() => open(blocked.newer)}>
                      Open v{blocked.newer.version}
                    </button>
                  ) : (
                    <button
                      className="primary"
                      onClick={() => {
                        deliver(blocked.newer, `Deliver v${blocked.newer.version}`);
                        setBlocked(null);
                      }}
                    >
                      Deliver v{blocked.newer.version}
                    </button>
                  )}
                </div>
              )}

              {draft.status === "ok" && (
                <label className="draft">
                  Draft follow-up (editable)
                  <textarea
                    value={draft.text}
                    onChange={(e) => setDraft({ status: "ok", text: e.target.value })}
                    rows={8}
                  />
                </label>
              )}
              {draft.status === "error" && (
                <p className="draft-error" role="status">
                  Draft unavailable. {draft.message} The review above still works.
                </p>
              )}
            </>
          )}
        </section>
      </div>

      <section className="panel rules" aria-label="Rule comparison">
        <h2>Rule comparison</h2>
        <p className="muted small">Scored on PO-001 to PO-008 against their verified outcomes. N/A means no auto-clears.</p>
        <table>
          <thead>
            <tr>
              <th>Rule</th>
              <th>Auto-clears / total</th>
              <th>Incorrect / auto-clears</th>
              <th>Scans: auto-clears / total</th>
              <th>Scans: incorrect / auto-clears</th>
            </tr>
          </thead>
          <tbody>
            {rules.map((r) => (
              <tr key={r.id} className={r.active ? "active" : ""}>
                <td>
                  <strong>{r.label}</strong> {r.active && <span className="chip ok">Active</span>}
                  <div className="muted small">{r.description}</div>
                </td>
                <td>{r.overall.clears}</td>
                <td>{r.overall.incorrect}</td>
                <td>{r.scans.clears}</td>
                <td>{r.scans.incorrect}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </main>
  );
}

function SplitRow({
  label,
  prev,
  cur,
  q,
  changed,
}: {
  label: string;
  prev: string | number;
  cur: string | number;
  q: string | number;
  changed?: boolean;
}) {
  const diff = changed ?? prev !== cur;
  return (
    <tr className={diff ? "changed" : ""}>
      <td>{label}</td>
      <td>{prev}</td>
      <td>{cur}</td>
      <td>{q}</td>
    </tr>
  );
}

function Row({
  label,
  po,
  q,
  same,
}: {
  label: string;
  po: string | number;
  q: string | number;
  same?: boolean;
}) {
  const match = same ?? po === q;
  return (
    <tr className={match ? "" : "diff"}>
      <td>{label}</td>
      <td>{po}</td>
      <td>{q}</td>
      <td>{match ? "✓" : "✗ differs"}</td>
    </tr>
  );
}
