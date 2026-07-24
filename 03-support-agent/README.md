# SupportPilot — Autonomous Customer Support Agent

An AI support agent for a fictional e-commerce SaaS (“CloudCart”) that answers
customer questions from a knowledge base **and knows when to stop**: every
message runs through a deterministic confidence gate, and anything the bot
shouldn't handle lands in a human escalation queue with the full context and a
draft reply attached.

**Stack:** Next.js 14 (App Router) · TypeScript · PostgreSQL · OpenAI (optional — full mock mode included)

---

## The pipeline

```
customer message
      │
      ▼
┌──────────────────┐   cosine over KB embeddings (same model that
│ 1. RETRIEVE top-4  │   embedded the KB — mixing models is refused)
└─────────┐─────────┘
          ▼
┌──────────────────┐   deterministic score (0-100) + policy overrides
│ 2. CONFIDENCE GATE │   (anger, legal, security, “get me a human”)
└────┐───────────┐──┘
     ▼ pass        ▼ fail or forced
┌───────────┐  ┌──────────────────────┐
│ 3. ANSWER  │  │ 3'. ESCALATE          │  handoff message to customer +
│ with cites │  │ ticket + draft reply  │  ticket (reason, gate signals,
└───────────┘  └──────────────────────┘  transcript, draft) in the queue
```

Two independent layers can stop the bot:

1. **The gate** (`lib/confidence.ts`) — runs *before* any generation.
2. **The generator** (`lib/agent.ts`) — in real-LLM mode the model is
   instructed to output `{"escalate": true}` if the retrieved articles don't
   actually answer the question. Retrieval can look confident and still be
   wrong; this is the last line of defense against a confident non-answer.

## The confidence gate (deterministic, explainable)

No “the model felt unsure.” Every decision ships its numeric signals — they're
shown to the customer under the chat and to agents on every ticket.

| Signal | Contribution |
| --- | --- |
| Top-article similarity, rescaled to the embedding space's working band | 0–70 pts |
| Margin of top article over #2 (a clear winner beats a crowd of look-alikes) | 0–15 pts |
| Coverage: ≥2 articles above the band midpoint (corroboration) | +10 pts |
| Brevity penalty: messages under 4 tokens (“help”, “refund???”) | −10 pts |

Score ≥ `CONFIDENCE_THRESHOLD` (default **55**) → the bot may answer.

**Policy overrides force escalation regardless of score** — these are policy,
not statistics:

| Trigger | Reason code | Why |
| --- | --- | --- |
| “talk to a human / real person / agent” | `human_requested` | Never trap a customer with a bot |
| Anger/frustration language | `customer_frustrated` | A bot arguing with an angry customer is a social-media incident |
| Lawyer, chargeback, lawsuit, regulator | `legal_or_chargeback` | Bots must not negotiate legal exposure |
| Hacked, unauthorized charge, fraud | `account_security` | Requires human identity verification |

The threshold is the business's **risk dial**: raise it and deflection drops but
wrong answers drop too; lower it and the bot absorbs more volume at more risk.
It's a single env var so you can demo the trade-off live.

## Escalation queue design

- Every ticket carries the **reason code, the gate's numeric signals, the full
  transcript, and a draft reply** built from the same retrieval — the human
  starts at 80%, not from zero.
- **One open ticket per conversation**, enforced by a partial unique index
  (`ON escalations (conversation_id) WHERE status = 'open'`). A second trigger
  in the same conversation folds its context into the existing ticket instead
  of spamming the queue.
- Human replies post into the same conversation thread; the customer polls with
  “Check for replies” (WebSockets are out of scope — see limitations).

## Mock mode vs real mode

| | Mock (no key) | Real (`OPENAI_API_KEY` set) |
| --- | --- | --- |
| Embeddings | 256-dim hashed bag-of-words (unigrams + bigrams, djb2, ±1 signs, L2-normalized) — deterministic | `text-embedding-3-small` |
| Answers | Template stitched from top articles, honestly labeled | `gpt-4o-mini`, cites `[n]`, JSON-constrained, may decline |
| Gate | Identical logic; similarity bands adapt per embedding space | Identical |

The KB rows store their `embedding_model`; retrieval **refuses to cosine across
models** (a mock query vector against real article vectors is meaningless).
Switched modes? Re-run `npm run setup`.

## Getting started

```bash
npm install
cp .env.example .env.local   # set DATABASE_URL (Neon/Supabase free tier works)
npm run setup                # schema + KB embeddings + demo conversations
npm run dev                  # http://localhost:3000
```

Seeded sign-ins (password = `SEED_PASSWORD`, default `ChangeMe123!`):

| Email | Role |
| --- | --- |
| `maya@cloudcart.test` | Support agent |
| `lead@cloudcart.test` | Support lead (admin) |

Customers never log in — the chat widget keys conversations by a random token
held client-side (email collected for human follow-ups). The seed includes 3
bot-answered conversations, 2 open tickets, and 1 resolved escalation so the
queue and metrics are alive immediately. See `samples/walkthrough.md` for a
5-minute demo script and `samples/sample-questions.md` for questions sorted by
expected outcome.

## API surface

| Route | Method | Auth | Purpose |
| --- | --- | --- | --- |
| `/api/chat` | POST | conversation token | Send a message → answer or handoff |
| `/api/chat?token=` | GET | conversation token | Transcript (poll for human replies) |
| `/api/feedback` | POST | conversation token | 👍/👎 a bot answer |
| `/api/auth` | GET/POST/DELETE | — | Agent session |
| `/api/agent/queue` | GET/PATCH | agent/admin | Queue · reply · resolve |
| `/api/agent/metrics` | GET | agent/admin | Deflection, reasons, feedback |

## Edge cases handled

| Case | Behavior |
| --- | --- |
| Nothing in the KB matches | Low base score → below threshold → escalate with draft |
| Retrieval confident but articles don't answer | LLM outputs `{"escalate": true}` → escalated as `low_confidence` |
| Very short message (“help”) | −10 brevity penalty — too little signal to trust a match |
| Angry / legal / security / “get me a human” | Forced escalation, score ignored |
| Customer escalates twice in one conversation | Partial unique index → context folds into the existing open ticket |
| Reply to an already-resolved ticket | 409 — a new customer message reopens via a fresh escalation instead |
| Resolve raced by two agents | `UPDATE … WHERE status = 'open'` → second resolver gets 409 |
| KB embedded with a different model than serving | Retrieval throws a clear error telling you to re-run setup |
| Mixed embedding models in the KB | Refused — re-embed |
| Feedback on someone else's conversation | Token is the capability — 404 without it |
| Malformed LLM output | Treated as a decline → escalate (fail toward humans, never toward guessing) |
| Unknown login email vs wrong password | Identical 401 — no account enumeration |

## Interview talking points

- **“Why a deterministic gate instead of asking the LLM if it's confident?”**
  LLM self-reported confidence is poorly calibrated and unauditable. Similarity
  math is reproducible: the same question gives the same decision, and a support
  lead can read the exact signals on every ticket. The LLM still gets a veto
  (it can decline), but it can never *force* an answer past the gate.
- **“Why escalate on anger even when the answer is in the KB?”** Because the
  cost function is asymmetric: a correct answer delivered by a bot to a furious
  customer still reads as “they fobbed me off to a robot.” Escalation reasons
  are policy, and policy beats statistics.
- **“Why in-process cosine instead of pgvector?”** The KB is help-center sized
  (tens of articles). Loading 20 vectors and ranking in Node runs anywhere
  Postgres exists, with no extension. Past ~10k chunks, swap `lib/retrieval.ts`
  to `ORDER BY embedding <=> $1 LIMIT k` — it's deliberately a one-file change.
- **“What makes the human agents fast?”** Every ticket ships with a draft built
  from the same retrieval the bot used. Agents edit instead of compose.
- **Deflection rate** is the product metric: answered / (answered + escalated).
  The reasons breakdown tells you *how to improve it* — `low_confidence` means
  KB gaps; `human_requested` means a trust problem.

## Deploying

- **Vercel** — import the repo, add `DATABASE_URL`, `CONFIDENCE_THRESHOLD`, and
  (optionally) `OPENAI_API_KEY` as environment variables.
- **Neon / Supabase** — free Postgres; run `npm run setup` once against it.

## Limitations (known and deliberate)

- Customer side polls for human replies (“Check for replies”) — real-time
  WebSocket/SSE push is out of scope for this demo.
- In-process cosine ranking — right up to ~10k chunks, then pgvector.
- No article chunking: help-center articles are short enough to embed whole.
- No rate limiting on the public chat endpoint — add one before real traffic.
- Mock embeddings are lexical (hashed n-grams): great for demos and tests,
  weaker on synonym-heavy paraphrases than real embeddings.
