/**
 * SupportPilot — schema + seed.
 *
 * Usage: node scripts/setup.mjs   (or: npm run setup)
 *
 * - Creates all tables (idempotent).
 * - Seeds the CloudCart knowledge base (~20 articles) WITH embeddings:
 *   mock deterministic embeddings by default, or text-embedding-3-small if
 *   OPENAI_API_KEY is set in .env.local. The KB stores which model embedded
 *   it — retrieval refuses to mix models, so re-run setup after switching.
 * - Seeds 2 support agents and 6 past conversations (answered + escalated)
 *   so the queue and metrics dashboards are alive on first sign-in.
 * - Skips seeding if users already exist.
 */

import { readFileSync } from "node:fs"
import { randomBytes, scryptSync } from "node:crypto"
import pg from "pg"

// ---- .env.local loader (no dotenv dependency) ------------------------------
try {
  const env = readFileSync(new URL("../.env.local", import.meta.url), "utf8")
  for (const line of env.split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2]
  }
} catch {
  /* .env.local optional if env vars are set another way */
}

if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is not set. Copy .env.example to .env.local and fill it in.")
  process.exit(1)
}

const SEED_PASSWORD = process.env.SEED_PASSWORD || "ChangeMe123!"
const OPENAI_KEY = (process.env.OPENAI_API_KEY || "").trim()
const EMBEDDING_MODEL = OPENAI_KEY ? "text-embedding-3-small" : "mock-v1"

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 3 })

// ---- mirrors of lib/auth.ts + lib/embeddings.ts (scripts can't import TS) --
function hashPassword(password) {
  const salt = randomBytes(16)
  const hash = scryptSync(password, salt, 32, { N: 16384 })
  return `scrypt:${salt.toString("hex")}:${hash.toString("hex")}`
}

function djb2(s) {
  let h = 5381
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0
  return h
}

function mockEmbed(text) {
  const MOCK_DIM = 256
  const tokens = text.toLowerCase().match(/[a-z0-9']+/g) ?? []
  const features = [...tokens]
  for (let i = 0; i < tokens.length - 1; i++) features.push(`${tokens[i]} ${tokens[i + 1]}`)
  const v = new Array(MOCK_DIM).fill(0)
  for (const f of features) {
    const h = djb2(f)
    const idx = h % MOCK_DIM
    const sign = (h >>> 8) & 1 ? 1 : -1
    v[idx] += sign
  }
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1
  return v.map((x) => x / norm)
}

async function embed(text) {
  if (!OPENAI_KEY) return mockEmbed(text)
  const res = await fetch("https://api.openai.com/v1/embeddings", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${OPENAI_KEY}` },
    body: JSON.stringify({ model: EMBEDDING_MODEL, input: text.slice(0, 8000) }),
  })
  if (!res.ok) {
    throw new Error(`OpenAI embeddings failed (${res.status}): ${await res.text()}`)
  }
  const data = await res.json()
  return data.data[0].embedding
}

// ---- schema ----------------------------------------------------------------
async function createSchema() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('agent', 'admin')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TIMESTAMPTZ NOT NULL
    );

    CREATE TABLE IF NOT EXISTS kb_articles (
      id SERIAL PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      category TEXT NOT NULL,
      body TEXT NOT NULL,
      embedding JSONB NOT NULL,
      embedding_model TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS conversations (
      id SERIAL PRIMARY KEY,
      token TEXT NOT NULL UNIQUE,
      customer_email TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'escalated', 'resolved')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS messages (
      id SERIAL PRIMARY KEY,
      conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      sender TEXT NOT NULL CHECK (sender IN ('customer', 'bot', 'human')),
      body TEXT NOT NULL,
      confidence INTEGER,
      citations JSONB,
      feedback SMALLINT NOT NULL DEFAULT 0 CHECK (feedback IN (-1, 0, 1)),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS idx_messages_convo ON messages (conversation_id, created_at);

    CREATE TABLE IF NOT EXISTS escalations (
      id SERIAL PRIMARY KEY,
      conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      reason TEXT NOT NULL CHECK (reason IN ('low_confidence', 'human_requested', 'customer_frustrated', 'legal_or_chargeback', 'account_security')),
      reason_detail TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
      draft TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      resolved_at TIMESTAMPTZ,
      resolved_by INTEGER REFERENCES users(id)
    );
    -- One OPEN ticket per conversation; a second trigger folds into it.
    CREATE UNIQUE INDEX IF NOT EXISTS idx_escalations_open_convo
      ON escalations (conversation_id) WHERE status = 'open';
  `)
}

// ---- knowledge base ---------------------------------------------------------
const ARTICLES = [
  {
    slug: "track-order",
    title: "Tracking an order",
    category: "Orders",
    body: "Customers can track any order from the confirmation email or from Account > Orders. As a store owner, open Dashboard > Orders and click an order to see its fulfillment status, carrier, and tracking number. Tracking numbers are added automatically when you buy a shipping label through CloudCart, or manually via Edit fulfillment. If a package shows no movement for 5 business days, contact the carrier first — they own the tracking feed.",
  },
  {
    slug: "refund-policy",
    title: "Issuing refunds",
    category: "Orders",
    body: "To refund an order, open Dashboard > Orders > select the order > Refund. You can refund the full amount or individual line items; shipping can be included or excluded. Refunds go back to the original payment method in 5–10 business days. Partial refunds are supported. Refunds cannot be reversed once issued. The customer receives an automatic email with the refund breakdown. Note: transaction fees from your payment provider are not returned on refunds.",
  },
  {
    slug: "free-shipping",
    title: "Setting up free shipping",
    category: "Shipping",
    body: "Go to Settings > Shipping > Shipping profiles. Inside a profile, add a Free shipping rate and set a condition: order value above a threshold (e.g. $50) or specific products. Free shipping displays automatically at checkout when the cart qualifies. You can combine it with a discount code of type Free shipping for promotions. Tip: many stores recover margin by setting the threshold slightly above their average order value.",
  },
  {
    slug: "shipping-zones",
    title: "Shipping zones and rates",
    category: "Shipping",
    body: "Shipping zones group countries or regions that share rates. Create them under Settings > Shipping. Each zone can have flat rates, weight-based rates, or live carrier rates (UPS, FedEx, DHL — available on Growth plan and above). If a customer's address doesn't match any zone, checkout shows 'no shipping available' — always add a rest-of-world zone if you ship internationally.",
  },
  {
    slug: "payment-methods",
    title: "Accepted payment methods",
    category: "Billing & payments",
    body: "CloudCart Payments supports cards (Visa, Mastercard, Amex), Apple Pay, Google Pay, and local methods like iDEAL and SEPA depending on your country. Enable them under Settings > Payments. You can also connect PayPal alongside CloudCart Payments. Payouts land in your bank account on a 2-business-day rolling schedule. A 2.9% + 30¢ processing fee applies on the Starter plan; lower rates on Growth and Scale.",
  },
  {
    slug: "password-reset",
    title: "Resetting your password",
    category: "Account",
    body: "On the sign-in page, click Forgot password and enter your account email. A reset link valid for 60 minutes is sent — check spam if it doesn't arrive within a few minutes. If you use Google sign-in, there is no password to reset; use Google's account recovery instead. Store staff passwords can be reset by the store owner under Settings > Staff > Reset password.",
  },
  {
    slug: "custom-domain",
    title: "Connecting a custom domain",
    category: "Store setup",
    body: "Go to Settings > Domains > Connect existing domain. Add a CNAME record pointing www to shops.cloudcart.com and an A record pointing the root (@) to 23.227.38.70 at your DNS provider. Verification usually completes within an hour but DNS can take up to 48h to propagate. SSL certificates are issued automatically after verification — no configuration needed. You can also buy a new domain directly in the dashboard.",
  },
  {
    slug: "csv-import",
    title: "Importing products via CSV",
    category: "Products",
    body: "Dashboard > Products > Import lets you upload a CSV of up to 10,000 rows. Download our template first — required columns are Title, Price, and SKU; images are referenced by URL. Variants use one row per variant sharing the same Handle. Imports are additive by default; enable 'Overwrite existing products with matching SKU' to update in place. A summary email lists any rows that failed validation and why.",
  },
  {
    slug: "inventory-sync",
    title: "Inventory tracking and low-stock alerts",
    category: "Products",
    body: "Enable inventory tracking per product under Product > Inventory. When stock hits zero the product shows as sold out (you can allow overselling per product). Set low-stock alerts under Settings > Notifications to get an email when quantity falls below your threshold. Multi-location inventory is available on Growth: each location tracks its own quantities and orders route to the nearest location with stock.",
  },
  {
    slug: "tax-settings",
    title: "Configuring taxes",
    category: "Billing & payments",
    body: "Under Settings > Taxes, CloudCart calculates US sales tax, EU VAT, and UK VAT automatically based on your registrations — add each region where you're registered. Prices can be entered tax-inclusive or tax-exclusive. Tax reports for filing live under Analytics > Taxes. CloudCart calculates and collects but does not remit taxes for you; consult your accountant for filing obligations.",
  },
  {
    slug: "discount-codes",
    title: "Creating discount codes",
    category: "Marketing",
    body: "Dashboard > Discounts > Create. Types: percentage, fixed amount, free shipping, or buy-X-get-Y. Limit usage per customer, set start/end dates, or restrict to specific products or collections. Automatic discounts apply without a code and take priority over manual codes — only one discount applies per order unless you enable stacking under Discounts > Settings.",
  },
  {
    slug: "abandoned-cart",
    title: "Abandoned cart recovery emails",
    category: "Marketing",
    body: "CloudCart automatically emails customers who leave items in checkout, at 1 hour, 24 hours, and 72 hours (each toggleable). Customize templates under Marketing > Automations > Abandoned checkout. Emails only send to customers who entered an email before abandoning. Recovery revenue is attributed in Analytics > Marketing. Typical stores recover 5–10% of abandoned checkouts.",
  },
  {
    slug: "api-rate-limits",
    title: "API rate limits",
    category: "Developers",
    body: "The Admin API allows 2 requests/second sustained with bursts to 40 (leaky bucket) per store on Starter, and 4/s with bursts to 80 on Growth and above. Exceeding the limit returns HTTP 429 with a Retry-After header — back off and retry. Webhooks are not rate limited. For bulk reads, use the Bulk Operations API instead of paginating the REST API; it's asynchronous and doesn't consume your rate budget.",
  },
  {
    slug: "webhooks",
    title: "Using webhooks",
    category: "Developers",
    body: "Register webhooks under Settings > Notifications > Webhooks or via the API. Events include order.created, order.paid, product.updated, and refund.created. Deliveries are signed with an HMAC-SHA256 header (X-CloudCart-Signature) — always verify it. We retry failed deliveries with exponential backoff for 48 hours; endpoints failing for 7 days straight are disabled and you're emailed.",
  },
  {
    slug: "store-themes",
    title: "Changing and customizing themes",
    category: "Store setup",
    body: "Browse themes under Online store > Themes. Customize colors, fonts, and sections with the visual editor — changes are saved as drafts until you press Publish. Developers can edit theme code (Liquid-style templates) under Actions > Edit code; duplicate the theme first so you can roll back. Your store keeps up to 20 themes; only one is live at a time.",
  },
  {
    slug: "multi-currency",
    title: "Selling in multiple currencies",
    category: "Billing & payments",
    body: "With CloudCart Payments, enable additional display currencies under Settings > Markets. Prices convert using daily mid-market rates plus your optional rounding rules (e.g. always end in .99). Customers pay in their local currency; you're paid out in your store currency with a 1.5% conversion fee. Fixed per-currency pricing (no auto conversion) is available on the Scale plan.",
  },
  {
    slug: "subscription-plans",
    title: "CloudCart plans and pricing",
    category: "Account",
    body: "Starter is $19/month (2.9% + 30¢ payments, 2 staff seats). Growth is $59/month (2.6% + 30¢, 5 staff, live carrier rates, multi-location inventory). Scale is $199/month (2.4% + 30¢, 15 staff, fixed multi-currency pricing, priority support). Annual billing saves 20%. Upgrades apply immediately with prorated charges; downgrades apply at the next renewal.",
  },
  {
    slug: "cancel-subscription",
    title: "Cancelling or pausing your store",
    category: "Account",
    body: "Under Settings > Plan you can pause your store for $9/month (checkout disabled, data kept) or cancel entirely. Cancelling stops future charges at the end of the current billing period — we don't refund partial months. Your data is retained for 90 days after cancellation in case you reactivate; after that it's permanently deleted. Export your data first via Settings > Export.",
  },
  {
    slug: "staff-accounts",
    title: "Staff accounts and permissions",
    category: "Account",
    body: "Add staff under Settings > Staff. Each staff member gets their own login — never share credentials. Permissions are granular: Orders, Products, Marketing, Analytics, Settings. Only the store owner can manage billing, close the store, or change payment providers. Staff seat limits depend on your plan (2 on Starter, 5 on Growth, 15 on Scale).",
  },
  {
    slug: "data-export",
    title: "Exporting your data",
    category: "Account",
    body: "Settings > Export lets you download CSVs of products, customers, and orders — either everything or filtered by date range. Exports over 5,000 rows are emailed as a download link within a few minutes. Analytics reports export separately from each report page. For continuous sync into a warehouse, use the API or a data connector app from the App Store.",
  },
]

// ---- seed -------------------------------------------------------------------
async function seed() {
  const existing = await pool.query(`SELECT COUNT(*)::int AS n FROM users`)
  if (existing.rows[0].n > 0) {
    console.log("Users already exist — skipping seed. (Drop tables to reseed.)")
    return
  }

  console.log(`Embedding ${ARTICLES.length} KB articles with ${EMBEDDING_MODEL}…`)
  const idBySlug = {}
  for (const a of ARTICLES) {
    const vec = await embed(`${a.title}\n\n${a.body}`)
    const res = await pool.query(
      `INSERT INTO kb_articles (slug, title, category, body, embedding, embedding_model)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [a.slug, a.title, a.category, a.body, JSON.stringify(vec), EMBEDDING_MODEL],
    )
    idBySlug[a.slug] = res.rows[0].id
  }

  const pw = hashPassword(SEED_PASSWORD)
  const users = await pool.query(
    `INSERT INTO users (name, email, password_hash, role) VALUES
     ('Maya Rahman', 'maya@cloudcart.test', $1, 'agent'),
     ('Omar Siddiq', 'lead@cloudcart.test', $1, 'admin')
     RETURNING id, email`,
    [pw],
  )
  const maya = users.rows.find((u) => u.email === "maya@cloudcart.test").id

  const cite = (slug, sim, extra = []) =>
    JSON.stringify([
      { articleId: idBySlug[slug], slug, title: ARTICLES.find((a) => a.slug === slug).title, similarity: sim },
      ...extra.map(([s, x]) => ({
        articleId: idBySlug[s],
        slug: s,
        title: ARTICLES.find((a) => a.slug === s).title,
        similarity: x,
      })),
    ])

  async function convo(email, status, daysAgo, msgs) {
    const token = randomBytes(24).toString("hex")
    const c = await pool.query(
      `INSERT INTO conversations (token, customer_email, status, created_at)
       VALUES ($1, $2, $3, now() - ($4 || ' days')::interval) RETURNING id`,
      [token, email, status, String(daysAgo)],
    )
    const id = c.rows[0].id
    let minute = 0
    for (const m of msgs) {
      minute += 1
      await pool.query(
        `INSERT INTO messages (conversation_id, sender, body, confidence, citations, feedback, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, now() - ($7 || ' days')::interval + ($8 || ' minutes')::interval)`,
        [id, m.sender, m.body, m.confidence ?? null, m.citations ?? null, m.feedback ?? 0, String(daysAgo), String(minute)],
      )
    }
    return id
  }

  // 1–3: answered autonomously (with feedback) --------------------------------
  await convo("nadia@brightloom.shop", "resolved", 6, [
    { sender: "customer", body: "How do I offer free shipping on orders over $50?" },
    {
      sender: "bot",
      body: "Go to Settings > Shipping > Shipping profiles, add a Free shipping rate, and set the condition to order value above $50 [1]. It shows automatically at checkout when the cart qualifies — and a tip from our docs: set the threshold slightly above your average order value to protect margin.",
      confidence: 81,
      citations: cite("free-shipping", 0.41, [["shipping-zones", 0.24]]),
      feedback: 1,
    },
  ])

  await convo("tomas@perkkaffe.dk", "resolved", 4, [
    { sender: "customer", body: "A customer wants their money back for one item in an order, can I refund just that item?" },
    {
      sender: "bot",
      body: "Yes — partial refunds are supported. Open Dashboard > Orders, select the order, click Refund, and choose just that line item [1]. The money returns to their original payment method in 5–10 business days, and they get an automatic email with the breakdown.",
      confidence: 74,
      citations: cite("refund-policy", 0.38, [["track-order", 0.21]]),
      feedback: 1,
    },
  ])

  await convo("dev@northpine.io", "resolved", 3, [
    { sender: "customer", body: "We keep getting 429 errors from the admin API, what are the rate limits?" },
    {
      sender: "bot",
      body: "The Admin API allows 2 requests/second sustained with bursts to 40 on Starter, and 4/s with bursts to 80 on Growth [1]. A 429 comes with a Retry-After header — back off and retry. For bulk reads, the asynchronous Bulk Operations API doesn't consume your rate budget.",
      confidence: 78,
      citations: cite("api-rate-limits", 0.4, [["webhooks", 0.26]]),
      feedback: -1,
    },
    { sender: "customer", body: "Thanks, the burst numbers were what I needed. The thumbs down was a misclick, sorry!" },
    {
      sender: "bot",
      body: "No problem at all — glad the burst limits helped! Anything else I can look up for you?",
      confidence: 62,
      citations: cite("api-rate-limits", 0.33),
    },
  ])

  // 4: OPEN escalation — low confidence (not in KB) ---------------------------
  const c4 = await convo("procurement@velvetandvine.com", "escalated", 1, [
    { sender: "customer", body: "Do you offer volume-based wholesale pricing contracts with net-60 payment terms for B2B buyers?" },
    {
      sender: "bot",
      body: "I don't want to guess on this one — I've looped in a human teammate who can give you a reliable answer. They'll reply right here; you'll also get an email copy.",
      confidence: 24,
      citations: cite("subscription-plans", 0.19, [["multi-currency", 0.17]]),
    },
  ])
  await pool.query(
    `INSERT INTO escalations (conversation_id, reason, reason_detail, draft, created_at)
     VALUES ($1, 'low_confidence', $2, $3, now() - interval '1 day')`,
    [
      c4,
      "top similarity 0.190 → base 9.8/70 · margin over #2 0.020 → +2.4/15 · 0 article(s) above band midpoint → +0/10",
      "Here's what our help center says:\n\n**CloudCart plans and pricing** [1]\nStarter is $19/month… (the KB has nothing on wholesale contracts — this likely needs the sales team.)",
    ],
  )

  // 5: OPEN escalation — account security -------------------------------------
  const c5 = await convo("sofia@lunamarket.mx", "escalated", 0, [
    { sender: "customer", body: "I think my store was hacked — there are orders I never shipped and an unauthorized charge on my payout account!" },
    {
      sender: "bot",
      body: "Thanks for flagging this — account security issues always go straight to a human specialist. I've escalated with top priority; please don't share passwords in chat.",
      confidence: 35,
      citations: cite("staff-accounts", 0.27, [["password-reset", 0.25]]),
    },
  ])
  await pool.query(
    `INSERT INTO escalations (conversation_id, reason, reason_detail, draft)
     VALUES ($1, 'account_security', $2, $3)`,
    [
      c5,
      "FORCED: Possible account-security incident — human verification required.",
      "Suggested first steps while we investigate: reset your password (sign-in page > Forgot password), review Settings > Staff for unfamiliar accounts, and enable two-factor authentication. We are reviewing the flagged orders and payout activity now.",
    ],
  )

  // 6: RESOLVED escalation — frustrated customer, human replied ---------------
  const c6 = await convo("marco@ferraroleather.it", "resolved", 2, [
    { sender: "customer", body: "This is the third time my payout has been late. Absolutely unacceptable!!!" },
    {
      sender: "bot",
      body: "I'm sorry this has been frustrating — you deserve better than a bot here. A human teammate has been notified and will take over this conversation shortly.",
      confidence: 41,
      citations: cite("payment-methods", 0.29),
    },
    {
      sender: "human",
      body: "Hi Marco — I checked your payout schedule and found the delay: your bank returned the last transfer due to an account digit mismatch. I've corrected it and re-initiated today's payout; you should see it within 2 business days. I've also added payout alerts to your account so you're notified immediately if a transfer bounces.\n\n— Maya Rahman, CloudCart support",
    },
  ])
  await pool.query(
    `INSERT INTO escalations (conversation_id, reason, reason_detail, status, draft, created_at, resolved_at, resolved_by)
     VALUES ($1, 'customer_frustrated', $2, 'resolved', NULL, now() - interval '2 days', now() - interval '2 days' + interval '35 minutes', $3)`,
    [c6, "FORCED: Frustration signals — de-escalate with a person, not a bot.", maya],
  )

  console.log("\nSeed complete ✅")
  console.log(`\nKnowledge base: ${ARTICLES.length} articles embedded with ${EMBEDDING_MODEL}`)
  console.log("\nAgent dashboard sign-ins (password: " + SEED_PASSWORD + ")")
  console.log("  maya@cloudcart.test   — support agent")
  console.log("  lead@cloudcart.test   — support lead (admin)")
  console.log("\nSeeded: 3 bot-answered conversations, 2 OPEN tickets in the queue,")
  console.log("and 1 resolved escalation with a human reply — metrics are live.")
  console.log("\nCustomer chat needs no login — just open http://localhost:3000")
}

try {
  await createSchema()
  await seed()
} catch (err) {
  console.error(err)
  process.exitCode = 1
} finally {
  await pool.end()
}
