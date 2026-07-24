# Sample questions by expected outcome

Use these to demo the gate. Outcomes assume the default threshold (55) and mock
embeddings; exact scores vary slightly with a real OpenAI key.

## Should answer autonomously (strong KB matches)

- How do I set up free shipping for orders over $50?
- What are the API rate limits on the Starter plan?
- Can I refund just one line item of an order?
- How do I connect a custom domain to my store?
- How do I import products from a CSV file?
- What payment methods can my customers use?
- How do abandoned cart recovery emails work?
- How do I reset a staff member's password?
- What's the difference between the Starter and Growth plans?
- How do I export my orders to CSV?

## Should escalate — low confidence (not covered by the KB)

- Do you offer wholesale pricing contracts with net-60 payment terms?
- Can CloudCart integrate with my SAP warehouse system?
- What's your carbon-neutral shipping program?
- help  *(too short — the brevity penalty kicks in)*

## Should escalate — policy overrides (score is ignored)

| Trigger | Example |
| --- | --- |
| Human requested | “I want to talk to a real person.” |
| Frustration | “This is ridiculous, worst platform I've ever used!!!” |
| Legal / chargeback | “Refund me or I'm filing a chargeback and calling my attorney.” |
| Account security | “Someone hacked my account and placed fraudulent orders.” |

## Nice demo sequence

1. Ask a strong question → answered with citations.
2. Ask the wholesale question → low-confidence escalation.
3. Say “actually just let me talk to a human” → the SAME conversation's open
   ticket absorbs the new trigger (one open ticket per conversation — no queue
   spam).
4. Sign in as an agent, send the draft reply, resolve.
