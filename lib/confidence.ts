import { similarityBands } from "./embeddings"
import type { EscalationReason, GateResult, RetrievedArticle } from "./types"

/**
 * The confidence gate — the decision of WHETHER the bot may answer at all.
 *
 * Deliberately deterministic and explainable (no "the model felt unsure"):
 * every gate decision ships its numeric signals, which is what you want in
 * front of a support lead asking "why did the bot answer this one?".
 *
 * Score (0-100):
 *   base      = top-article similarity, rescaled to the embedding space's
 *               working band (mock and real cosines live in different ranges)
 *               → 0-70 points
 *   margin    = (top1 - top2) × 120, capped at 15 — a clear winner is worth
 *               more than a crowd of look-alikes
 *   coverage  = +10 if at least two articles clear the band's midpoint —
 *               corroboration across articles
 *   length    = -10 if the customer message is under 4 tokens — "help",
 *               "refund???" carry too little signal to trust a match
 *
 * FORCED ESCALATION overrides any score. Policy, not statistics:
 *   - the customer asks for a human
 *   - anger/frustration language (a bot doubling down on an angry customer
 *     is how you end up on social media)
 *   - legal / chargeback / regulator territory
 *   - account-security incidents ("hacked", "unauthorized charge")
 */

const HUMAN_RE = /\b(human|real person|agent|representative|rep|someone real|speak to (a )?person|talk to (a )?person)\b/i
const ANGER_RE = /\b(angry|furious|outraged|ridiculous|unacceptable|worst|terrible|awful|scam|fed up|sick of|useless)\b|!{3,}/i
const LEGAL_RE = /\b(lawyer|attorney|legal action|sue|lawsuit|chargeback|dispute (the )?charge|better business bureau|consumer protection|regulator)\b/i
const SECURITY_RE = /\b(hacked|hacker|compromised|stolen|identity theft|unauthorized (charge|access|transaction)|fraud(ulent)?)\b/i

export function threshold(): number {
  const raw = Number(process.env.CONFIDENCE_THRESHOLD)
  if (!Number.isFinite(raw)) return 55
  return Math.min(95, Math.max(5, Math.round(raw)))
}

export function forcedEscalation(message: string): { reason: EscalationReason; detail: string } | null {
  if (HUMAN_RE.test(message)) {
    return { reason: "human_requested", detail: "Customer explicitly asked for a human." }
  }
  if (LEGAL_RE.test(message)) {
    return { reason: "legal_or_chargeback", detail: "Legal/chargeback language — bots must not negotiate here." }
  }
  if (SECURITY_RE.test(message)) {
    return { reason: "account_security", detail: "Possible account-security incident — human verification required." }
  }
  if (ANGER_RE.test(message)) {
    return { reason: "customer_frustrated", detail: "Frustration signals — de-escalate with a person, not a bot." }
  }
  return null
}

export function gate(message: string, articles: RetrievedArticle[], model: string): GateResult {
  const th = threshold()
  const forced = forcedEscalation(message)
  const signals: string[] = []

  const { floor, ceiling } = similarityBands(model)
  const top1 = articles[0]?.similarity ?? 0
  const top2 = articles[1]?.similarity ?? 0
  const mid = (floor + ceiling) / 2

  const base = Math.max(0, Math.min(1, (top1 - floor) / (ceiling - floor))) * 70
  signals.push(`top similarity ${top1.toFixed(3)} → base ${base.toFixed(1)}/70`)

  const margin = Math.min(15, Math.max(0, (top1 - top2) * 120))
  signals.push(`margin over #2 ${(top1 - top2).toFixed(3)} → +${margin.toFixed(1)}/15`)

  const corroborating = articles.filter((a) => a.similarity >= mid).length
  const coverage = corroborating >= 2 ? 10 : 0
  signals.push(`${corroborating} article(s) above band midpoint → +${coverage}/10`)

  const tokens = (message.match(/[a-z0-9']+/gi) ?? []).length
  const brevity = tokens < 4 ? -10 : 0
  if (brevity !== 0) signals.push(`very short message (${tokens} tokens) → ${brevity}`)

  const confidence = Math.round(Math.max(0, Math.min(100, base + margin + coverage + brevity)))

  if (forced) {
    signals.push(`FORCED: ${forced.detail}`)
  }

  return {
    confidence,
    threshold: th,
    pass: !forced && confidence >= th,
    forcedReason: forced?.reason ?? null,
    signals,
  }
}
