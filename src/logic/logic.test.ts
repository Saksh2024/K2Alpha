import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Outcome, PO, Quote } from "./types.ts";
import { rule1, rule2, recommend, ACTIVE_RULE, isLowConfidenceScan } from "./rules.ts";
import { evaluate, ratio } from "./evaluate.ts";
import { applyDelivery, approve, buildQueue, diffVersions } from "./versions.ts";

const load = <T>(p: string): T => JSON.parse(readFileSync(new URL(`../../data/${p}`, import.meta.url), "utf8"));
const quote = load<Quote>("quote.json");
const allPOs = load<PO[]>("purchase-orders.json");
const outcomes = load<Record<string, Outcome>>("verified-outcomes.json");
const v1 = allPOs.filter((p) => p.version === 1);
const po = (id: string, version = 1) => allPOs.find((p) => p.id === id && p.version === version)!;

test("Rule 1 scores 4/8 clears, 1/4 incorrect, scans 3/4 and 1/3", () => {
  const e = evaluate(rule1, allPOs, quote, outcomes);
  assert.deepEqual(e.clearedIds, ["PO-001", "PO-005", "PO-006", "PO-007"]);
  assert.deepEqual(e.incorrectIds, ["PO-006"]);
  assert.equal(e.overall.autoClears.text, "4/8");
  assert.equal(e.overall.incorrect.text, "1/4");
  assert.equal(e.scans.autoClears.text, "3/4");
  assert.equal(e.scans.incorrect.text, "1/3");
});

test("Rule 2 scores 1/8 clears, 0/1 incorrect, scans 0/4 and N/A", () => {
  const e = evaluate(rule2, allPOs, quote, outcomes);
  assert.deepEqual(e.clearedIds, ["PO-001"]);
  assert.equal(e.overall.autoClears.text, "1/8");
  assert.equal(e.overall.incorrect.text, "0/1");
  assert.equal(e.scans.autoClears.text, "0/4");
  assert.equal(e.scans.incorrect.text, "N/A");
});

test("PO-009 is excluded from scoring (it has no verified outcome)", () => {
  assert.equal(evaluate(rule1, allPOs, quote, outcomes).overall.autoClears.den, 8);
});

test("active rule is Rule 2 and sends every scan to review", () => {
  assert.equal(ACTIVE_RULE.id, "rule2");
  for (const id of ["PO-005", "PO-006", "PO-007", "PO-008"]) {
    assert.equal(recommend(po(id), quote).recommendation, "Needs review");
  }
  assert.equal(recommend(po("PO-001"), quote).recommendation, "Eligible for auto-clear");
  assert.match(recommend(po("PO-002"), quote).reason, /price 1350 vs quote 1300/);
  assert.match(recommend(po("PO-006"), quote).reason, /scanned/);
});

test("ratio shows N/A for a zero denominator", () => {
  assert.equal(ratio(0, 0).text, "N/A");
  assert.equal(ratio(0, 4).text, "0/4");
});

test("queue keeps one PO-009, and a higher version replaces the lower one", () => {
  let q = buildQueue(v1);
  assert.equal(Object.keys(q).length, 9);
  q = applyDelivery(q, po("PO-009", 2));
  assert.equal(Object.keys(q).length, 9);
  assert.equal(q["PO-009"].version, 2);
  assert.equal(q["PO-009"].qty, 12);
});

test("replaying v1 after v2 is ignored (same object returned, current stays v2)", () => {
  const q = applyDelivery(buildQueue(v1), po("PO-009", 2));
  const replayed = applyDelivery(q, po("PO-009", 1));
  assert.equal(replayed, q);
  assert.equal(replayed["PO-009"].version, 2);
});

test("approving a stale v1 view is rejected with the qty 10 to 12 diff", () => {
  const viewedV1 = po("PO-009", 1);
  const q = applyDelivery(buildQueue(v1), po("PO-009", 2));
  const result = approve(q, viewedV1);
  assert.equal(result.ok, false);
  if (!result.ok && result.error === "stale-version") {
    assert.deepEqual(result.diff, [{ field: "qty", from: 10, to: 12 }]);
    assert.equal(result.current.version, 2);
    assert.equal(result.snapshot.version, 1);
  } else assert.fail("expected stale-version");
});

test("approving the current version succeeds; unknown PO is rejected", () => {
  const q = applyDelivery(buildQueue(v1), po("PO-009", 2));
  assert.equal(approve(q, po("PO-009", 2)).ok, true);
  assert.equal(approve(buildQueue(v1), po("PO-009", 1)).ok, true);
  assert.deepEqual(approve(q, { ...po("PO-009", 2), id: "PO-999" }), { ok: false, error: "unknown-po" });
});

test("a digital mismatch needs a written review note when one is required", () => {
  const q = buildQueue(v1);
  const po2 = po("PO-002");
  assert.deepEqual(approve(q, po2, { reasonRequired: true }), { ok: false, error: "reason-required" });
  assert.deepEqual(approve(q, po2, { reasonRequired: true, reason: "   " }), { ok: false, error: "reason-required" });
  assert.deepEqual(approve(q, po2, { reasonRequired: true, reason: "ok" }), { ok: false, error: "reason-required" });
  // Long enough but one word, or several words but too short: both are filler.
  assert.deepEqual(approve(q, po2, { reasonRequired: true, reason: "confirmedconfirmed" }), { ok: false, error: "reason-required" });
  assert.deepEqual(approve(q, po2, { reasonRequired: true, reason: "confirm" }), { ok: false, error: "reason-required" });
  assert.deepEqual(approve(q, po2, { reasonRequired: true, reason: "a b c d" }), { ok: false, error: "reason-required" });
  const ok = approve(q, po2, { reasonRequired: true, reason: "  Buyer confirmed 1350 by email  " });
  assert.equal(ok.ok, true);
  if (ok.ok) assert.equal(ok.reason, "Buyer confirmed 1350 by email");
});

test("a clean PO approves without a reason", () => {
  assert.equal(approve(buildQueue(v1), po("PO-001")).ok, true);
});

test("a stale version is blocked before the reason is even checked", () => {
  const q = applyDelivery(buildQueue(v1), po("PO-009", 2));
  const r = approve(q, po("PO-009", 1), { reasonRequired: true, reason: "a perfectly good reason" });
  assert.equal(r.ok === false && r.error, "stale-version");
});

test("a PO that needs review cannot be approved until the follow-up is confirmed done", () => {
  const q = buildQueue(v1);
  for (const id of ["PO-006", "PO-002"]) {
    assert.deepEqual(approve(q, po(id), { confirmationRequired: true }), { ok: false, error: "confirmation-required" });
    assert.equal(approve(q, po(id), { confirmationRequired: true, confirmed: true }).ok, true);
  }
});

test("a stale version is blocked even when the confirmation is missing", () => {
  const q = applyDelivery(buildQueue(v1), po("PO-009", 2));
  const r = approve(q, po("PO-009", 1), { confirmationRequired: true });
  assert.equal(r.ok === false && r.error, "stale-version");
});

test("low-confidence scan means a scan under 0.90 price confidence", () => {
  assert.deepEqual(
    ["PO-005", "PO-006", "PO-007", "PO-008", "PO-001"].map((id) => isLowConfidenceScan(po(id))),
    [false, false, true, true, false],
  );
});

test("v1 cannot be approved while a known v2 is still waiting to be delivered", () => {
  const q = buildQueue(v1);
  const r = approve(q, po("PO-009", 1), { pending: [po("PO-009", 2)] });
  assert.equal(r.ok, false);
  if (!r.ok && r.error === "newer-version-pending") {
    assert.equal(r.pending.version, 2);
    assert.deepEqual(r.diff, [{ field: "qty", from: 10, to: 12 }]);
  } else assert.fail("expected newer-version-pending");
});

test("a pending delivery for another PO, or an older one, does not block", () => {
  const q = buildQueue(v1);
  assert.equal(approve(q, po("PO-001"), { pending: [po("PO-009", 2)] }).ok, true);
  assert.equal(approve(q, po("PO-009", 1), { pending: [po("PO-009", 1)] }).ok, true);
});

test("once v2 is delivered nothing is pending and v2 can be approved", () => {
  const q = applyDelivery(buildQueue(v1), po("PO-009", 2));
  assert.equal(approve(q, po("PO-009", 2), { pending: [] }).ok, true);
});

test("diffVersions lists only changed fields", () => {
  assert.deepEqual(diffVersions(po("PO-009", 1), po("PO-009", 1)), []);
});
