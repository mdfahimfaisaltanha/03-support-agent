import { getPool } from "@/lib/db"

export const dynamic = "force-dynamic"

/**
 * POST — thumbs up/down on a bot message.
 * Body: { token, messageId, rating: 1 | -1 }
 * The conversation token acts as the capability: you can only rate messages
 * in a conversation whose token you hold.
 */
export async function POST(req: Request) {
  const body = await req.json().catch(() => null)
  const token = String(body?.token ?? "")
  const messageId = Number(body?.messageId)
  const rating = Number(body?.rating)
  if (!token || !Number.isInteger(messageId) || ![1, -1].includes(rating)) {
    return Response.json({ error: "token, messageId and rating (1 or -1) are required." }, { status: 400 })
  }
  const res = await getPool().query(
    `UPDATE messages m SET feedback = $1
     FROM conversations c
     WHERE m.id = $2 AND m.conversation_id = c.id AND c.token = $3 AND m.sender = 'bot'
     RETURNING m.id`,
    [rating, messageId, token],
  )
  if (res.rows.length === 0) {
    return Response.json({ error: "Message not found in your conversation." }, { status: 404 })
  }
  return Response.json({ ok: true })
}
