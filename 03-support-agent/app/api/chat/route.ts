import { randomBytes } from "node:crypto"
import { getPool } from "@/lib/db"
import { handleCustomerMessage } from "@/lib/agent"

export const dynamic = "force-dynamic"

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/**
 * GET /api/chat?token=... — the customer's transcript (token = capability).
 */
export async function GET(req: Request) {
  const token = new URL(req.url).searchParams.get("token")
  if (!token) return Response.json({ error: "token is required." }, { status: 400 })
  const pool = getPool()
  const convo = await pool.query(
    `SELECT id, token, customer_email, status, created_at FROM conversations WHERE token = $1`,
    [token],
  )
  if (convo.rows.length === 0) return Response.json({ error: "Conversation not found." }, { status: 404 })
  const messages = await pool.query(
    `SELECT id, sender, body, confidence, citations, feedback, created_at
     FROM messages WHERE conversation_id = $1 ORDER BY created_at ASC, id ASC`,
    [convo.rows[0].id],
  )
  return Response.json({
    conversation: {
      token: convo.rows[0].token,
      status: convo.rows[0].status,
      customerEmail: convo.rows[0].customer_email,
    },
    messages: messages.rows,
  })
}

/**
 * POST /api/chat — customer sends a message.
 * Body: { message, token? , email? }  (email required only on first message)
 * Runs the full pipeline and returns the bot/human-handoff reply.
 */
export async function POST(req: Request) {
  const body = await req.json().catch(() => null)
  if (!body) return Response.json({ error: "Invalid JSON body." }, { status: 400 })
  const message = String(body.message ?? "").trim().slice(0, 2000)
  if (!message) return Response.json({ error: "Say something first 🙂" }, { status: 400 })

  const pool = getPool()
  let conversationId: number
  let token = typeof body.token === "string" ? body.token : null

  if (token) {
    const convo = await pool.query(`SELECT id, status FROM conversations WHERE token = $1`, [token])
    if (convo.rows.length === 0) return Response.json({ error: "Conversation not found." }, { status: 404 })
    conversationId = convo.rows[0].id
  } else {
    const email = String(body.email ?? "").trim().toLowerCase()
    if (!EMAIL_RE.test(email)) {
      return Response.json({ error: "A valid email is required to start a conversation (for human follow-ups)." }, { status: 400 })
    }
    token = randomBytes(24).toString("hex")
    const convo = await pool.query(
      `INSERT INTO conversations (token, customer_email) VALUES ($1, $2) RETURNING id`,
      [token, email],
    )
    conversationId = convo.rows[0].id
  }

  await pool.query(
    `INSERT INTO messages (conversation_id, sender, body) VALUES ($1, 'customer', $2)`,
    [conversationId, message],
  )

  const outcome = await handleCustomerMessage(conversationId, message)
  return Response.json({
    token,
    kind: outcome.kind,
    reply: outcome.botMessage,
    confidence: outcome.gateResult.confidence,
    threshold: outcome.gateResult.threshold,
    signals: outcome.gateResult.signals,
    citations: outcome.citations,
  })
}
