import { getPool } from "@/lib/db"
import { requireRole } from "@/lib/auth"

export const dynamic = "force-dynamic"

/** GET — the escalation queue (open first), each with its full transcript. */
export async function GET() {
  const user = await requireRole("agent", "admin")
  if (user instanceof Response) return user
  const pool = getPool()
  const escalations = await pool.query(
    `SELECT e.id, e.conversation_id AS "conversationId", e.reason, e.reason_detail AS "reasonDetail",
            e.status, e.draft, e.created_at AS "createdAt", e.resolved_at AS "resolvedAt",
            c.customer_email AS "customerEmail", c.token,
            u.name AS "resolvedByName"
     FROM escalations e
     JOIN conversations c ON c.id = e.conversation_id
     LEFT JOIN users u ON u.id = e.resolved_by
     ORDER BY (e.status = 'open') DESC, e.created_at DESC
     LIMIT 100`,
  )
  const ids = escalations.rows.map((r) => r.conversationId)
  const messages = ids.length
    ? await pool.query(
        `SELECT id, conversation_id AS "conversationId", sender, body, confidence, citations, feedback, created_at AS "createdAt"
         FROM messages WHERE conversation_id = ANY($1) ORDER BY created_at ASC, id ASC`,
        [ids],
      )
    : { rows: [] }
  return Response.json({ escalations: escalations.rows, messages: messages.rows })
}

/**
 * PATCH — work a ticket.
 *   { id, action: "reply", message }    post a human reply into the conversation
 *   { id, action: "resolve" }           close the ticket (conversation → resolved)
 */
export async function PATCH(req: Request) {
  const user = await requireRole("agent", "admin")
  if (user instanceof Response) return user
  const body = await req.json().catch(() => null)
  const id = Number(body?.id)
  if (!Number.isInteger(id)) return Response.json({ error: "id must be an integer." }, { status: 400 })
  const pool = getPool()

  const esc = await pool.query(
    `SELECT id, conversation_id, status FROM escalations WHERE id = $1`,
    [id],
  )
  if (esc.rows.length === 0) return Response.json({ error: "Escalation not found." }, { status: 404 })

  if (body?.action === "reply") {
    const message = String(body.message ?? "").trim().slice(0, 4000)
    if (!message) return Response.json({ error: "Reply message is required." }, { status: 400 })
    if (esc.rows[0].status !== "open") {
      return Response.json({ error: "Ticket is already resolved — reopen happens automatically if the customer escalates again." }, { status: 409 })
    }
    await pool.query(
      `INSERT INTO messages (conversation_id, sender, body) VALUES ($1, 'human', $2)`,
      [esc.rows[0].conversation_id, `${message}\n\n— ${user.name}, CloudCart support`],
    )
    return Response.json({ ok: true })
  }

  if (body?.action === "resolve") {
    const updated = await pool.query(
      `UPDATE escalations SET status = 'resolved', resolved_at = now(), resolved_by = $2
       WHERE id = $1 AND status = 'open' RETURNING conversation_id`,
      [id, user.id],
    )
    if (updated.rows.length === 0) {
      return Response.json({ error: "Ticket is already resolved." }, { status: 409 })
    }
    await pool.query(`UPDATE conversations SET status = 'resolved' WHERE id = $1`, [
      updated.rows[0].conversation_id,
    ])
    return Response.json({ ok: true })
  }

  return Response.json({ error: "Unknown action. Use reply or resolve." }, { status: 400 })
}
