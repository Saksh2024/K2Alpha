# PO review

A one-screen app for checking purchase orders (POs) against an approved quote. Built with Next.js (App Router, TypeScript).

An operator opens a PO from the queue, compares it with the quote, sees the rule's recommendation and reason, handles a mid-review correction (PO-009), compares two auto-clear rules, and can draft a follow-up note with an LLM.

## Run it

```
npm install
cp .env.example .env.local     # then put your Groq key in .env.local
npm run dev                    # http://localhost:3000
npm test                       # logic tests
```

`GROQ_API_KEY` is read only on the server (`src/app/api/draft/route.ts`). Without it the app still works; Draft follow-up shows "Draft unavailable". `GROQ_MODEL` is optional and overrides the default model (`openai/gpt-oss-20b`).

## Layout

```
src/app/page.tsx            server component: scores the rules, passes only the counts to the client
src/app/ReviewApp.tsx       the one-screen UI
src/app/api/draft/route.ts  server-side LLM endpoint (Groq)
src/logic/                  versions.ts, rules.ts, evaluate.ts: pure functions, no UI, with tests
data/                       quote.json, purchase-orders.json, verified-outcomes.json
.env.example                GROQ_API_KEY=your-key-here
```

Verified outcomes live in their own file. They are read only by `evaluate.ts` on the server, to score rules. The rules, the UI and the LLM prompt never see them.

## The two rules, and the choice

| Rule | Auto-clears / total | Incorrect / auto-clears | Scans: auto-clears / total | Scans: incorrect / auto-clears |
|---|---|---|---|---|
| 1. Exact match on SKU, qty and unit price | 4/8 | 1/4 | 3/4 | 1/3 |
| 2. Rule 1 and the source is Digital | 1/8 | 0/1 | 0/4 | N/A |

**Active rule: Rule 2 ("Exact match + Digital only").** The queue uses it and the UI names it.

Why not Rule 1: it clears PO-006, a scan that reads exactly like PO-005 (A100, 10, 1,300, confidence 0.98) but whose real price was 1,800. Nothing the system can see tells those two apart, so any rule that clears scans will clear PO-006. The assignment says scans can be wrong even when confidence is high, and an auto-cleared price error is only found after the order is placed.

Why not a confidence threshold: PO-006 is wrong at 0.98 and PO-007 is right at 0.62. A threshold that blocks 006 also blocks 005 and 007, so it is Rule 2 with an arbitrary number in it. For reference, "exact match and confidence >= 0.90" scores 3/8 clears, 1/3 incorrect, scans 2/4 and 1/2, which is worse than Rule 2.

The cost: no scan is ever auto-cleared, so scans always take a human check. That trade is deliberate.

## Review flow

"Needs review" is the rule's label. Approve is the final step, after the operator has cross-checked the PO:

1. Draft follow-up is available on any Needs-review PO. The note names the fields that differ and says what to do next. For a digital mismatch it says to contact the buyer. For a low-confidence scan (price confidence below 0.90) it also says to check the original scan before contacting the buyer.
2. The operator confirms the follow-up is done: "I checked the original scan" (scans), "I followed up with the buyer" (digital), or "I completed the manual review" (PO-009).
3. For a digital mismatch only, the operator then picks what the buyer said from a short fixed list ("Buyer confirmed the PO as sent is correct", "Buyer agreed to the quote terms", "Resolved with the buyer another way"). It is a list, not free text, so it cannot be filler. The operator may follow up with the draft or in their own way. Scans, the held PO-009 and cleared POs need no outcome.

The confirmation and the outcome are enforced in `approve()` in `src/logic/versions.ts`, not only by disabled buttons. The 0.90 low-confidence cut-off only changes the draft wording. No rule uses confidence.

## PO-009 correction

PO-009 v1 starts in manual review. Open it, click **Deliver v2**, then try to approve from the v1 view. The approval is rejected in the logic, which returns the diff (Quantity 10 → 12) and the UI offers **Open v2**. **Replay v1 delivery** is ignored. The queue keeps one PO-009, with v2 current.

- The queue is keyed by PO id. A delivery replaces the current entry only if its version is higher.
- `approve()` compares the version the operator is viewing with the current version. The check runs before any other approval check.
- A higher version the app already knows about but has not yet delivered (the v2 behind the "Deliver v2" button) also blocks approving v1, so the lower version cannot be approved by mistake before the correction is delivered.
- **Replay v1 delivery** is ignored by the queue, which still holds v2. The details panel shows the replayed v1 on its own, read-only, with a notice and **Open v2**. Approve and Draft follow-up are not offered on it. **Open v2** shows v2 alone. What changed between the versions is shown by the blocked-approval message (Quantity 10 → 12), which is the part the assignment asks for.
- Only the current version can be approved. The assignment only requires blocking v1 once v2 exists, so blocking v1 while a known v2 is still undelivered is a design decision.
- The open view is a snapshot and never refreshes by itself.

## Draft follow-up

`POST /api/draft` takes the PO and the quote, rebuilds those fields from a whitelist, adds the rule's reason and the list of differing fields, and calls Groq server-side. The result goes into an editable text box. Any failure (missing key, network, model error) returns an error and the UI shows "Draft unavailable". The review keeps working, because the draft is optional and nothing waits on it.

## State

PO state (queue, approvals, buyer answers) is held in the browser and resets on refresh, as the assignment allows. The approve step does not call any backend.

## Design decisions beyond the assignment

The assignment specifies the four parts. These are the choices I made where it was silent, and why.

| Decision | Why |
|---|---|
| **Approve is gated** on a Needs-review PO: the operator ticks a confirmation first. A digital mismatch also needs the buyer's answer chosen from a fixed list (no free text). Both are enforced in `approve()`, not just by disabled buttons. | Without it, one click approves a PO with a visible mismatch and places a wrong order. The list records the buyer's answer without allowing filler. Scans and the held PO-009 have no buyer to quote, so they need only the tick. |
| **Draft follow-up is available at any time** on a Needs-review PO. It is an aid, not a required step: the operator may follow up with the buyer in their own way. | The assignment only says the operator can click Draft follow-up. |
| **A known higher version blocks approving the lower one**, even before the "Deliver v2" button is pressed. Only the current version can be approved. | An operator must not approve v1 by mistake while a correction is waiting. The assignment only requires the block once v2 has been delivered. |
| **Deliver v2 is disabled once v2 is in the queue.** Replay v1 stays available. | Delivering the same version twice does nothing, so an active button only invites confusion. |
| **A held PO leads with an "In manual review" banner**; the rule recommendation and reason sit as a small line under the PO title. | PO-009 v1 matches the quote, so the rule alone says "Eligible for auto-clear", which contradicts "start in manual review". The assignment still asks to show the recommendation, so it stays visible without competing with the hold. |
| **Low-confidence cut-off of 0.90** (price confidence) for scans, used only to decide whether the draft must say "check the original scan first". | The assignment asks for that advice on low-confidence scans without defining "low". No rule uses confidence. |
| **Rules are scored on PO-001 to PO-008 only.** PO-009 has no verified outcome and is excluded. | As the assignment specifies. The outcomes stay on the server and never reach the browser. |
| **Operators cannot edit PO fields.** | The data is supplied. Corrections come from the buyer as a new version. |
| **LLM: Groq, `openai/gpt-oss-20b`**, overridable with `GROQ_MODEL`. The key stays server-side. | The assignment allows any provider with your own key. Model names are retired over time, so the model is configurable. |

## Deployment

Set `GROQ_API_KEY` as a Sensitive environment variable on Vercel before the deploy that needs it, and turn Deployment Protection off so the link opens without sign-in.
