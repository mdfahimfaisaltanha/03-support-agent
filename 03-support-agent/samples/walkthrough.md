# 5-minute demo walkthrough

Run `npm run setup` then `npm run dev`, open http://localhost:3000, and follow this script.

## 1. Watch the bot answer autonomously (no login needed)

In the customer chat, enter any email and ask:

> How do I set up free shipping for orders over $50?

- The bot answers with **citations** to the KB articles it used.
- Below the chat, the **“Why the bot decided” panel** shows the exact gate math:
  top similarity → base points, margin over #2, coverage bonus, and the final
  confidence vs the threshold.
- Leave a 👍 or 👎 — it shows up in the metrics tab.

More questions that answer well: *“What are the API rate limits?” · “Can I refund
just one item?” · “How do I connect my own domain?”*

## 2. Trigger every escalation path

Still in the chat (use **New conversation** between tests to keep transcripts clean):

| Say this | What happens |
| --- | --- |
| “Do you offer wholesale pricing contracts with net-60 terms?” | **Low confidence** — nothing in the KB matches, score falls below the threshold |
| “I want to talk to a human” | **Human requested** — policy override, score is ignored |
| “This is unacceptable, worst service ever!!!” | **Customer frustrated** — bots must not argue with angry customers |
| “I'll do a chargeback and call my lawyer” | **Legal / chargeback** — bots must not negotiate here |
| “My account was hacked, there's an unauthorized charge” | **Account security** — straight to a human specialist |

Each one posts a polite handoff message and files a ticket.

## 3. Work the queue as a human agent

Click **Agent sign-in** → `maya@cloudcart.test` / your `SEED_PASSWORD` (default `ChangeMe123!`).

- The **Escalation queue** already has 2 seeded open tickets plus everything you
  just triggered. Each ticket shows the reason, the gate's numeric signals, the
  full transcript, and a **pre-written draft reply** built from the same
  retrieval — edit it and hit **Send reply**.
- Go back to the customer chat (button in the top bar) and press **↻ Check for
  replies** — the human reply appears in the transcript.
- **Resolve** the ticket; the conversation closes.

## 4. Read the metrics like a support lead

Switch to the **Metrics** tab:

- **Deflection rate** — the headline number: how much volume the bot absorbed.
- **Escalation reasons** — lots of `low_confidence`? Your KB has gaps. Lots of
  `human_requested`? Customers don't trust the bot's answers.
- **Feedback** — 👍/👎 on autonomous answers.

## 5. Tune the gate live

Edit `.env.local`: set `CONFIDENCE_THRESHOLD=80`, restart, and ask the free
shipping question again — the same retrieval now escalates. Set it to `20` and
borderline questions start getting answered. That single number is the
business's risk dial: deflection rate vs wrong-answer rate.
