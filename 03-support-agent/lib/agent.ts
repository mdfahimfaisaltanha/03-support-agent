import OpenAI from "openai"
import { getPool } from "./db"
import { gate } from "./confidence"
import { searchKb } from "./retrieval"
import type { GateResult, RetrievedArticle } from "./types"

/**
 * The autonomous pipeline for every customer message:
 *
 *   retrieve top-k KB articles → confidence gate → answer OR escalate
 *
 * Two independent layers can stop the bot:
 *   1. The deterministic gate (lib/confidence.ts) — policy triggers and a
 *      similarity-based score vs CONFIDENCE_THRESHOLD.
 *   2. The generator itself — in REAL mode the LLM is instructed to output
 *      {"escalate": true} if the provided articles don't actually answer the
 *      question. Retrieval can look confident and still be wrong; the
 *      generator is the last line of defense against a confident non-answer.
 *
 * Escalation is never a dead end: the bot posts a handoff message, files a
 * ticket in the queue, and attaches a DRAFT reply (from the same retrieval)
 * so the human starts from something — that draft is what makes agents fast.
 */

let client: OpenAI | null | undefined

function getClient(): OpenAI | null {
  if (client !== undefined) return client
  const key = process.env.OPENAI_API_KEY?.trim()
  client = key ? new OpenAI({ apiKey: key }) : null
  return client
}

export type AgentOutcome = {
  kind: "answered" | "escalated"
  botMessage: string
  gateResult: GateResult
  citations: Array<{ articleId: number; slug: string; title: string; similarity: number }>
  escalationId?: number
}

function citationsOf(articles: RetrievedArticle[]) {
  return articles.map((a) => ({
    articleId: a.id,
    slug: a.slug,
    title: a.title,
    similarity: Math.round(a.similarity * 1000) / 1000,
  }))
}

/** Mock-mode answer: stitched from the best articles, honestly labeled. */
function templateAnswer(articles: RetrievedArticle[]): string {
  const top = articles.slice(0, 2)
  const parts = top.map((a, i) => {
    const excerpt = a.body.length > 420 ? `${a.body.slice(0, 420).trimEnd()}…` : a.body
    return `**${a.title}** [${i + 1}]\n${excerpt}`
  })
  return `Here's what our help center says:\n\n${parts.join("\n\n")}\n\nDid that answer your question? If not, just say "talk to a human" and I'll bring someone in.`
}

async function llmAnswer(
  question: string,
  history: Array<{ sender: string; body: string }>,
  articles: RetrievedArticle[],
): Promise<{ answer: string | null; escalate: boolean }> {
  const c = getClient()
  if (!c) return { answer: templateAnswer(articles), escalate: false }

  const kb = articles
    .map((a, i) => `[${i + 1}] "${a.title}" (${a.category})\n${a.body}`)
    .join("\n\n---\n\n")
  const transcript = history
    .slice(-6)
    .map((m) => `${m.sender}: ${m.body}`)
    .join("\n")

  const res = await c.chat.completions.create({
    model: "gpt-4o-mini",
    temperature: 0.2,
    response_format: { type: "json_object" },
    messages: [
      {
        role: "system",
        content:
          "You are CloudCart's support assistant. Answer ONLY from the numbered knowledge-base articles provided. " +
          "Cite articles inline as [1], [2] etc. Be concise and warm. Never invent policies, prices, or steps. " +
           'If the articles do not actually answer the question, respond {"escalate": true}. ' +
          'Otherwise respond {"escalate": false, "answer": "..."}.',
      },
      {
        role: "user",
        content: `KNOWLEDGE BASE:\n${kb}\n\nCONVERSATION SO FAR:\n${transcript}\n\nCUSTOMER QUESTION:\n${question}`,
      },
    ],
  })
  try {
    const parsed = JSON.parse(res.choices[0]?.message?.content ?? "{}")
    if (parsed.escalate === true) return { answer: null, escalate: true }
    if (typeof parsed.answer === "string" && parsed.answer.trim()) {
      return { answer: parsed.answer.trim(), escalate: false }
    }
  } catch {
    /* malformed output → escalate below */
  }
  return { answer: null, escalate: true }
}

const HANDOFF: Record<string, string> = {
  low_confidence:
    "I don't want to guess on this one — I've looped in a human teammate who can give you a reliable answer. They'll reply right here; you'll also get an email copy.",
  human_requested:
    "Of course — connecting you with a human teammate now. They'll reply right here; you'll also get an email copy.",
  customer_frustrated:
    "I'm sorry this has been frustrating — you deserve better than a bot here. A human teammate has been notified and will take over this conversation shortly.",
  legal_or_chargeback:
    "This is something our team should handle personally. I've escalated your case with the full context — a teammate will follow up shortly.",
  account_security:
    "Thanks for flagging this — account security issues always go straight to a human specialist. I've escalated with top priority; please don't share passwords in chat.",
}

export async function handleCustomerMessage(
  conversationId: number,
  message: string,
): Promise<AgentOutcome> {
  const pool = getPool()
  const { articles, model } = await searchKb(message)
  const gateResult = gate(message, articles, model)
  const citations = citationsOf(articles)

  let kind: AgentOutcome["kind"] = "escalated"
  let reason = gateResult.forcedReason ?? "low_confidence"
  let botMessage = ""

  if (gateResult.pass) {
    const history = (
      await pool.query(
        `SELECT sender, body FROM messages WHERE conversation_id = $1 ORDER BY created_at ASC`,
        [conversationId],
      )
    ).rows
    const generated = await llmAnswer(message, history, articles)
    if (generated.escalate || !generated.answer) {
      reason = "low_confidence"
      gateResult.signals.push("generator declined: retrieved articles did not answer the question")
    } else {
      kind = "answered"
      botMessage = generated.answer
    }
  }

  if (kind === "answered") {
    const saved = await pool.query(
      `INSERT INTO messages (conversation_id, sender, body, confidence, citations)
       VALUES ($1, 'bot', $2, $3, $4) RETURNING id`,
      [conversationId, botMessage, gateResult.confidence, JSON.stringify(citations)],
    )
    void saved
    return { kind, botMessage, gateResult, citations }
  }

  // --- Escalation path -------------------------------------------------
  botMessage = HANDOFF[reason]
  const draft = templateAnswer(articles)
  await pool.query(
    `INSERT INTO messages (conversation_id, sender, body, confidence, citations)
     VALUES ($1, 'bot', $2, $3, $4)`,
    [conversationId, botMessage, gateResult.confidence, JSON.stringify(citations)],
  )
  // One open ticket per conversation — a second trigger updates context, not the queue.
  const esc = await pool.query(
    `INSERT INTO escalations (conversation_id, reason, reason_detail, draft)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (conversation_id) WHERE status = 'open'
     DO UPDATE SET reason_detail = escalations.reason_detail || E'\n' || EXCLUDED.reason_detail
     RETURNING id`,
    [conversationId, reason, `${gateResult.signals.join(" · ")}`, draft],
  )
  await pool.query(`UPDATE conversations SET status = 'escalated' WHERE id = $1`, [conversationId])
  return { kind, botMessage, gateResult, citations, escalationId: esc.rows[0]?.id }
}
