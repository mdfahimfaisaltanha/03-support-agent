import { getPool } from "@/lib/db"
import { requireRole } from "@/lib/auth"
import { threshold } from "@/lib/confidence"
import { activeModel } from "@/lib/embeddings"

export const dynamic = "force-dynamic"

/**
 * GET — the numbers a support lead actually asks for:
 * deflection rate (bot answered / bot handled), escalation reasons,
 * confidence distribution, and thumbs feedback on bot answers.
 */
export async function GET() {
  const user = await requireRole("agent", "admin")
  if (user instanceof Response) return user
  const pool = getPool()

  const counts = await pool.query(`
    SELECT
      (SELECT COUNT(*)::int FROM messages WHERE sender = 'customer') AS customer_messages,
      (SELECT COUNT(*)::int FROM messages WHERE sender = 'bot' AND confidence IS NOT NULL
         AND id NOT IN (SELECT m.id FROM messages m JOIN escalations e ON e.conversation_id = m.conversation_id
                        WHERE m.sender = 'bot' AND m.created_at >= e.created_at - interval '5 seconds' AND m.created_at <= e.created_at + interval '5 seconds')) AS bot_answers,
      (SELECT COUNT(*)::int FROM escalations) AS escalations,
      (SELECT COUNT(*)::int FROM escalations WHERE status = 'open') AS open_queue,
      (SELECT ROUND(AVG(confidence))::int FROM messages WHERE sender = 'bot' AND confidence IS NOT NULL) AS avg_confidence,
      (SELECT COUNT(*)::int FROM messages WHERE feedback = 1) AS feedback_up,
      (SELECT COUNT(*)::int FROM messages WHERE feedback = -1) AS feedback_down
  `)
  const reasons = await pool.query(
    `SELECT reason, COUNT(*)::int AS count FROM escalations GROUP BY reason ORDER BY count DESC`,
  )
  const c = counts.rows[0]
  const handled = c.bot_answers + c.escalations
  return Response.json({
    totalCustomerMessages: c.customer_messages,
    botAnswered: c.bot_answers,
    escalated: c.escalations,
    deflectionRatePct: handled > 0 ? Math.round((c.bot_answers / handled) * 1000) / 10 : null,
    avgConfidence: c.avg_confidence,
    feedbackUp: c.feedback_up,
    feedbackDown: c.feedback_down,
    reasons: reasons.rows,
    openQueue: c.open_queue,
    config: { threshold: threshold(), embeddingModel: activeModel() },
  })
}
