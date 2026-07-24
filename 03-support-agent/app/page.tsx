"use client"

import { useCallback, useEffect, useRef, useState } from "react"

type User = { id: number; name: string; email: string; role: string }
type Citation = { articleId: number; slug: string; title: string; similarity: number }
type Msg = {
  id: number
  sender: "customer" | "bot" | "human"
  body: string
  confidence: number | null
  citations: Citation[] | null
  feedback: number
  created_at?: string
  createdAt?: string
  conversationId?: number
}
type Ticket = {
  id: number
  conversationId: number
  reason: string
  reasonDetail: string
  status: "open" | "resolved"
  draft: string | null
  createdAt: string
  resolvedAt: string | null
  customerEmail: string
  resolvedByName: string | null
}
type MetricsData = {
  totalCustomerMessages: number
  botAnswered: number
  escalated: number
  deflectionRatePct: number | null
  avgConfidence: number | null
  feedbackUp: number
  feedbackDown: number
  reasons: Array<{ reason: string; count: number }>
  openQueue: number
  config: { threshold: number; embeddingModel: string }
}

const REASON_LABEL: Record<string, string> = {
  low_confidence: "Low confidence",
  human_requested: "Human requested",
  customer_frustrated: "Customer frustrated",
  legal_or_chargeback: "Legal / chargeback",
  account_security: "Account security",
}

export default function Home() {
  const [user, setUser] = useState<User | null>(null)
  const [booted, setBooted] = useState(false)
  const [view, setView] = useState<"chat" | "login" | "dashboard">("chat")

  useEffect(() => {
    fetch("/api/auth")
      .then((r) => r.json())
      .then((d) => {
        if (d.user) {
          setUser(d.user)
          setView("dashboard")
        }
      })
      .finally(() => setBooted(true))
  }, [])

  if (!booted) return <main className="meta">Loading…</main>

  return (
    <main>
      <div className="topbar">
        <div className="brand">
          <span className="logo">🛰️</span>
          <div>
            <h1>SupportPilot</h1>
            <div className="meta">CloudCart support — an AI agent that knows when to stop</div>
          </div>
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          {user ? (
            <>
              <span className="meta">
                {user.name} <span className="badge accent">{user.role}</span>
              </span>
              <button
                className="ghost"
                onClick={() => setView(view === "dashboard" ? "chat" : "dashboard")}
              >
                {view === "dashboard" ? "Customer chat" : "Agent dashboard"}
              </button>
              <button
                className="ghost"
                onClick={async () => {
                  await fetch("/api/auth", { method: "DELETE" })
                  setUser(null)
                  setView("chat")
                }}
              >
                Sign out
              </button>
            </>
          ) : view === "login" ? (
            <button className="ghost" onClick={() => setView("chat")}>
              Back to chat
            </button>
          ) : (
            <button className="ghost" onClick={() => setView("login")}>
              Agent sign-in
            </button>
          )}
        </div>
      </div>

      {view === "chat" && <CustomerChat />}
      {view === "login" && (
        <Login
          onLogin={(u) => {
            setUser(u)
            setView("dashboard")
          }}
        />
      )}
      {view === "dashboard" && user && <Dashboard />}
    </main>
  )
}

/* ------------------------------------------------------------------ */
/* Customer chat                                                       */
/* ------------------------------------------------------------------ */

function CustomerChat() {
  const [token, setToken] = useState<string | null>(null)
  const [email, setEmail] = useState("")
  const [messages, setMessages] = useState<Msg[]>([])
  const [status, setStatus] = useState<string>("open")
  const [input, setInput] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [lastGate, setLastGate] = useState<{ confidence: number; threshold: number; signals: string[] } | null>(null)
  const boxRef = useRef<HTMLDivElement>(null)

  const loadTranscript = useCallback(async (t: string) => {
    const res = await fetch(`/api/chat?token=${encodeURIComponent(t)}`)
    const data = await res.json()
    if (res.ok) {
      setMessages(data.messages)
      setStatus(data.conversation.status)
    } else {
      localStorage.removeItem("sp_convo_token")
      setToken(null)
    }
  }, [])

  useEffect(() => {
    const t = localStorage.getItem("sp_convo_token")
    if (t) {
      setToken(t)
      loadTranscript(t)
    }
  }, [loadTranscript])

  useEffect(() => {
    boxRef.current?.scrollTo({ top: boxRef.current.scrollHeight })
  }, [messages])

  async function send() {
    if (!input.trim() || busy) return
    setBusy(true)
    setError(null)
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: input, token: token ?? undefined, email: email || undefined }),
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data.error ?? "Something went wrong.")
        return
      }
      if (!token) {
        localStorage.setItem("sp_convo_token", data.token)
        setToken(data.token)
      }
      setInput("")
      setLastGate({ confidence: data.confidence, threshold: data.threshold, signals: data.signals })
      await loadTranscript(data.token)
    } finally {
      setBusy(false)
    }
  }

  async function rate(messageId: number, rating: 1 | -1) {
    if (!token) return
    await fetch("/api/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, messageId, rating }),
    })
    await loadTranscript(token)
  }

  return (
    <>
      <div className="card">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
          <h2 style={{ margin: 0 }}>💬 Chat with support</h2>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            {status === "escalated" && <span className="badge warn">escalated — a human will reply here</span>}
            {status === "resolved" && <span className="badge ok">resolved</span>}
            {token && (
              <>
                <button className="ghost" onClick={() => loadTranscript(token)}>
                  ↻ Check for replies
                </button>
                <button
                  className="ghost"
                  onClick={() => {
                    localStorage.removeItem("sp_convo_token")
                    setToken(null)
                    setMessages([])
                    setStatus("open")
                    setLastGate(null)
                  }}
                >
                  New conversation
                </button>
              </>
            )}
          </div>
        </div>

        {messages.length === 0 && (
          <p className="meta">
            Ask about orders, refunds, shipping, billing, or your CloudCart store. Try “How do I set up
            free shipping?” — then try “I want to talk to a human” and watch the escalation queue.
          </p>
        )}

        <div className="chat-box" ref={boxRef}>
          {messages.map((m) => (
            <div key={m.id} className={`bubble ${m.sender}`}>
              <div className="who">
                {m.sender === "bot" ? "🤖 SupportPilot" : m.sender === "human" ? "🧑‍💻 Human agent" : "You"}
                {m.sender === "bot" && m.confidence !== null && (
                  <span> · confidence {m.confidence}</span>
                )}
              </div>
              {m.body}
              {m.sender === "bot" && (m.citations?.length ?? 0) > 0 && (
                <div className="cites">
                  {m.citations!.map((c, i) => (
                    <span key={c.articleId} className="badge info" title={`similarity ${c.similarity}`}>
                      [{i + 1}] {c.title}
                    </span>
                  ))}
                </div>
              )}
              {m.sender === "bot" && (
                <div className="fb">
                  <button className={m.feedback === 1 ? "sel" : ""} onClick={() => rate(m.id, 1)}>
                    👍
                  </button>
                  <button className={m.feedback === -1 ? "sel" : ""} onClick={() => rate(m.id, -1)}>
                    👎
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>

        {error && <div className="error-box">{error}</div>}

        {!token && (
          <>
            <label>Your email (so a human can follow up if needed)</label>
            <input
              type="email"
              placeholder="you@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </>
        )}
        <label>Message</label>
        <div style={{ display: "flex", gap: 8 }}>
          <input
            placeholder="Type your question…"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && send()}
          />
          <button className="primary" onClick={send} disabled={busy} style={{ whiteSpace: "nowrap" }}>
            {busy ? "Thinking…" : "Send"}
          </button>
        </div>
      </div>

      {lastGate && (
        <div className="card">
          <h3>🔬 Why the bot decided what it did (last message)</h3>
          <div className="gate-panel">
            <span className="sig">
              <b>
                confidence {lastGate.confidence} vs threshold {lastGate.threshold} →{" "}
                {lastGate.confidence >= lastGate.threshold ? "eligible to answer" : "below threshold"}
              </b>
            </span>
            {lastGate.signals.map((s, i) => (
              <span className="sig" key={i}>
                · {s}
              </span>
            ))}
          </div>
        </div>
      )}
    </>
  )
}

/* ------------------------------------------------------------------ */
/* Agent login                                                         */
/* ------------------------------------------------------------------ */

function Login({ onLogin }: { onLogin: (u: User) => void }) {
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit() {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch("/api/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data.error ?? "Login failed.")
        return
      }
      onLogin(data.user)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="login-wrap">
      <div className="card">
        <h2>Agent sign-in</h2>
        <p className="meta">
          Seeded agents: <span className="mono">maya@cloudcart.test</span> ·{" "}
          <span className="mono">lead@cloudcart.test</span> (password: your SEED_PASSWORD, default{" "}
          <span className="mono">ChangeMe123!</span>)
        </p>
        {error && <div className="error-box">{error}</div>}
        <label>Email</label>
        <input value={email} onChange={(e) => setEmail(e.target.value)} />
        <label>Password</label>
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && submit()}
        />
        <div style={{ marginTop: 14 }}>
          <button className="primary" onClick={submit} disabled={busy}>
            {busy ? "Signing in…" : "Sign in"}
          </button>
        </div>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Agent dashboard                                                     */
/* ------------------------------------------------------------------ */

function Dashboard() {
  const [tab, setTab] = useState<"queue" | "metrics">("queue")
  return (
    <>
      <div className="tabs">
        <button className={tab === "queue" ? "active" : ""} onClick={() => setTab("queue")}>
          ⏳ Escalation queue
        </button>
        <button className={tab === "metrics" ? "active" : ""} onClick={() => setTab("metrics")}>
          📊 Metrics
        </button>
      </div>
      {tab === "queue" ? <Queue /> : <Metrics />}
    </>
  )
}

function Queue() {
  const [tickets, setTickets] = useState<Ticket[]>([])
  const [messages, setMessages] = useState<Msg[]>([])
  const [error, setError] = useState<string | null>(null)
  const [drafts, setDrafts] = useState<Record<number, string>>({})
  const [openTranscript, setOpenTranscript] = useState<Record<number, boolean>>({})

  const load = useCallback(async () => {
    const res = await fetch("/api/agent/queue")
    const data = await res.json()
    if (!res.ok) {
      setError(data.error ?? "Failed to load queue.")
      return
    }
    setTickets(data.escalations)
    setMessages(data.messages)
  }, [])

  useEffect(() => {
    load()
  }, [load])

  async function act(id: number, action: "reply" | "resolve", message?: string) {
    setError(null)
    const res = await fetch("/api/agent/queue", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, action, message }),
    })
    const data = await res.json()
    if (!res.ok) {
      setError(data.error ?? "Action failed.")
      return
    }
    if (action === "reply") setDrafts((d) => ({ ...d, [id]: "" }))
    await load()
  }

  const open = tickets.filter((t) => t.status === "open")
  const resolved = tickets.filter((t) => t.status === "resolved")

  return (
    <>
      {error && <div className="error-box">{error}</div>}
      <p className="meta">
        {open.length} open · {resolved.length} resolved — every ticket ships with the bot's retrieval
        context and a draft reply, so you start at 80%, not 0%.
      </p>
      {tickets.length === 0 && <div className="card meta">Queue is empty — nice.</div>}
      {[...open, ...resolved].map((t) => {
        const transcript = messages.filter((m) => m.conversationId === t.conversationId)
        return (
          <div key={t.id} className={`card ticket ${t.status === "resolved" ? "resolved" : ""}`}>
            <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
              <div>
                <b>#{t.id}</b> · <span className="mono">{t.customerEmail}</span>{" "}
                <span className={`badge ${t.status === "open" ? "warn" : "ok"}`}>{t.status}</span>{" "}
                <span className="badge accent">{REASON_LABEL[t.reason] ?? t.reason}</span>
              </div>
              <span className="meta">
                {new Date(t.createdAt).toLocaleString()}
                {t.resolvedByName ? ` · resolved by ${t.resolvedByName}` : ""}
              </span>
            </div>
            <div className="gate-panel" style={{ margin: "10px 0" }}>
              {t.reasonDetail.split("\n").map((line, i) => (
                <span className="sig" key={i}>
                  {line}
                </span>
              ))}
            </div>
            <button
              className="ghost"
              onClick={() => setOpenTranscript((o) => ({ ...o, [t.id]: !o[t.id] }))}
            >
              {openTranscript[t.id] ? "Hide transcript" : `Show transcript (${transcript.length})`}
            </button>
            {openTranscript[t.id] && (
              <div className="chat-box" style={{ marginTop: 10 }}>
                {transcript.map((m) => (
                  <div key={m.id} className={`bubble ${m.sender}`}>
                    <div className="who">
                      {m.sender === "bot" ? "🤖 bot" : m.sender === "human" ? "🧑‍💻 human" : "customer"}
                      {m.sender === "bot" && m.confidence !== null && <span> · confidence {m.confidence}</span>}
                      {m.feedback === 1 && <span> · 👍</span>}
                      {m.feedback === -1 && <span> · 👎</span>}
                    </div>
                    {m.body}
                  </div>
                ))}
              </div>
            )}
            {t.status === "open" && (
              <>
                <label>Reply to customer {t.draft ? "(bot draft below — edit before sending)" : ""}</label>
                <textarea
                  rows={4}
                  value={drafts[t.id] ?? t.draft ?? ""}
                  onChange={(e) => setDrafts((d) => ({ ...d, [t.id]: e.target.value }))}
                />
                <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
                  <button
                    className="primary"
                    onClick={() => act(t.id, "reply", drafts[t.id] ?? t.draft ?? "")}
                  >
                    Send reply
                  </button>
                  <button className="ghost" onClick={() => act(t.id, "resolve")}>
                    Resolve ticket
                  </button>
                </div>
              </>
            )}
          </div>
        )
      })}
    </>
  )
}

function Metrics() {
  const [data, setData] = useState<MetricsData | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    fetch("/api/agent/metrics")
      .then(async (r) => {
        const d = await r.json()
        if (!r.ok) throw new Error(d.error ?? "Failed to load metrics.")
        setData(d)
      })
      .catch((e) => setError(e.message))
  }, [])

  if (error) return <div className="error-box">{error}</div>
  if (!data) return <p className="meta">Loading…</p>

  return (
    <>
      <div className="grid">
        <div className="stat">
          <div className="num">{data.deflectionRatePct !== null ? `${data.deflectionRatePct}%` : "—"}</div>
          <div className="lbl">Deflection rate (bot answered / bot handled)</div>
        </div>
        <div className="stat">
          <div className="num">{data.botAnswered}</div>
          <div className="lbl">Answered autonomously</div>
        </div>
        <div className="stat">
          <div className="num">{data.escalated}</div>
          <div className="lbl">Escalated to humans ({data.openQueue} open)</div>
        </div>
        <div className="stat">
          <div className="num">{data.avgConfidence ?? "—"}</div>
          <div className="lbl">Avg. bot confidence</div>
        </div>
        <div className="stat">
          <div className="num">
            👍 {data.feedbackUp} · 👎 {data.feedbackDown}
          </div>
          <div className="lbl">Customer feedback on bot answers</div>
        </div>
      </div>

      <div className="card">
        <h3>Escalation reasons</h3>
        {data.reasons.length === 0 ? (
          <p className="meta">No escalations yet.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Reason</th>
                <th>Count</th>
              </tr>
            </thead>
            <tbody>
              {data.reasons.map((r) => (
                <tr key={r.reason}>
                  <td>{REASON_LABEL[r.reason] ?? r.reason}</td>
                  <td>{r.count}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="card">
        <h3>Live configuration</h3>
        <p className="meta">
          Confidence threshold: <b>{data.config.threshold}</b> (set CONFIDENCE_THRESHOLD in .env.local
          and watch deflection move) · Embedding model:{" "}
          <span className="mono">{data.config.embeddingModel}</span>
        </p>
      </div>
    </>
  )
}
