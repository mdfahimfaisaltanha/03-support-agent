export type Role = "agent" | "admin"

export type SessionUser = {
  id: number
  name: string
  email: string
  role: Role
}

export type KbArticle = {
  id: number
  slug: string
  title: string
  category: string
  body: string
}

export type RetrievedArticle = KbArticle & { similarity: number }

export type Sender = "customer" | "bot" | "human"

export type Message = {
  id: number
  conversationId: number
  sender: Sender
  body: string
  confidence: number | null
  citations: Array<{ articleId: number; slug: string; title: string; similarity: number }> | null
  feedback: -1 | 0 | 1
  createdAt: string
}

export type ConversationStatus = "open" | "escalated" | "resolved"

export type Conversation = {
  id: number
  token: string
  customerEmail: string
  status: ConversationStatus
  createdAt: string
}

export type EscalationReason =
  | "low_confidence"
  | "human_requested"
  | "customer_frustrated"
  | "legal_or_chargeback"
  | "account_security"

export type Escalation = {
  id: number
  conversationId: number
  customerEmail: string
  reason: EscalationReason
  reasonDetail: string
  status: "open" | "resolved"
  draft: string | null
  createdAt: string
  resolvedAt: string | null
  resolvedByName: string | null
}

export type GateResult = {
  confidence: number
  threshold: number
  pass: boolean
  forcedReason: EscalationReason | null
  signals: string[]
}

export type Metrics = {
  totalCustomerMessages: number
  botAnswered: number
  escalated: number
  deflectionRatePct: number | null
  avgConfidence: number | null
  feedbackUp: number
  feedbackDown: number
  reasons: Array<{ reason: string; count: number }>
  openQueue: number
}
