import { isLowConfidenceScan, mismatches, recommend } from "@/logic/rules";
import type { PO, Quote } from "@/logic/types";

export const maxDuration = 30;

// Groq exposes an OpenAI-compatible chat completions API.
const GROQ_MODEL = process.env.GROQ_MODEL || "openai/gpt-oss-20b";
const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";

/** Added to the note of every low-confidence scan, whatever the model says. */
const LOW_CONFIDENCE_LINE =
  "This is a low-confidence scan. Check the original scan first and compare its SKU, quantity and price with the extracted values. Contact the buyer only if the original also differs from the quote.";

function bad(message: string, status: number) {
  return Response.json({ error: message }, { status });
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isStr = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length < 64;

/** Rebuild PO and quote from known fields only, so nothing else from the request reaches the prompt. */
function parse(body: unknown): { po: PO; quote: Quote } | null {
  const b = body as { po?: Record<string, unknown>; quote?: Record<string, unknown> } | null;
  const p = b?.po;
  const q = b?.quote;
  if (!p || !q) return null;
  if (!isStr(p.id) || !isNum(p.version) || !isStr(p.sku) || !isNum(p.qty) || !isNum(p.unitPrice) || !isNum(p.confidence)) return null;
  if (p.source !== "Digital" && p.source !== "Scan") return null;
  if (!isStr(q.sku) || !isNum(q.qty) || !isNum(q.unitPrice) || !isStr(q.currency)) return null;
  return {
    po: { id: p.id, version: p.version, source: p.source, sku: p.sku, qty: p.qty, unitPrice: p.unitPrice, confidence: p.confidence },
    quote: { sku: q.sku, qty: q.qty, unitPrice: q.unitPrice, currency: q.currency },
  };
}

function buildPrompt(po: PO, quote: Quote, held: boolean): string {
  const verdict = recommend(po, quote);
  const diffs = mismatches(po, quote); // e.g. "price 1350 vs quote 1300"
  return [
    "You help a distributor's operator review a purchase order (PO) against an approved quote.",
    "Write a short follow-up note the operator can edit. Plain text only, no markdown, under 120 words.",
    "Use exactly two parts: 'What to check:' then 'Next step:'. Be specific to the fields below.",
    "Only use the facts given. Do not invent buyer names, dates or amounts.",
    diffs.length > 0
      ? `Fields that differ from the quote: ${diffs.join("; ")}. 'What to check:' must name each differing field and give the PO value and the quote value. Do not list fields that match.`
      : "No field differs from the quote, so say what the operator still needs to verify.",
    isLowConfidenceScan(po)
      ? "This PO is a low-confidence scan, so the note must tell the operator to check the original scan before contacting the buyer."
      : po.source === "Scan"
        ? "This PO is a scan with high reported confidence and the operator is reviewing it manually. If the original scan also differs from the quote, the next step is to ask the buyer to confirm or correct it."
        : diffs.length > 0
          ? "This PO is a digital order, so the extracted values are what the buyer sent. 'Next step:' must tell the operator to contact the buyer to confirm the discrepancy, and ask whether the PO value is intended or should be corrected to match the quote."
          : "This PO is a digital order, so the extracted values are what the buyer sent.",
    "",
    `PO ${po.id}, version ${po.version}, source ${po.source}`,
    `  SKU ${po.sku}, quantity ${po.qty}, unit price ${po.unitPrice} ${quote.currency}, price confidence ${po.confidence}`,
    `Approved quote: SKU ${quote.sku}, quantity ${quote.qty}, unit price ${quote.unitPrice} ${quote.currency}`,
    `Rule recommendation: ${verdict.recommendation}. ${verdict.reason}`,
    ...(held ? ["The operator has put this PO into manual review, so it will not be auto-cleared whatever the rule says."] : []),
  ].join("\n");
}

export async function POST(request: Request) {
  const key = process.env.GROQ_API_KEY;
  if (!key) return bad("Draft unavailable: no API key configured.", 503);

  let input: ReturnType<typeof parse>;
  let held = false;
  try {
    const body = await request.json();
    input = parse(body);
    held = (body as { held?: unknown }).held === true;
  } catch {
    return bad("Invalid JSON.", 400);
  }
  if (!input) return bad("Invalid PO or quote.", 400);
  const { po, quote } = input;

  let res: Response;
  try {
    res = await fetch(GROQ_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: GROQ_MODEL,
        messages: [{ role: "user", content: buildPrompt(po, quote, held) }],
        temperature: 0.3,
        // gpt-oss models reason before answering; keep that short and leave room for the note.
        ...(GROQ_MODEL.includes("gpt-oss") ? { reasoning_effort: "low", max_completion_tokens: 1500 } : { max_tokens: 400 }),
      }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    return bad("Draft unavailable: the model could not be reached.", 502);
  }
  if (!res.ok) return bad(`Draft unavailable: model returned ${res.status}.`, 502);

  const data = (await res.json().catch(() => null)) as {
    choices?: { message?: { content?: string } }[];
  } | null;
  let note = (data?.choices?.[0]?.message?.content ?? "").trim();
  if (!note) return bad("Draft unavailable: empty response from the model.", 502);

  if (isLowConfidenceScan(po) && !/original/i.test(note)) note = `${LOW_CONFIDENCE_LINE}\n\n${note}`;
  return Response.json({ note });
}
