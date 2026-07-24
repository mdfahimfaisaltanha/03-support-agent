import OpenAI from "openai"

/**
 * Embeddings with a deterministic mock fallback.
 *
 * - REAL mode (OPENAI_API_KEY set): text-embedding-3-small (1536 dims).
 * - MOCK mode: a 256-dim hashed bag-of-words vector — unigrams + bigrams are
 *   djb2-hashed into buckets with ±1 signs and L2-normalized. Zero API calls,
 *   fully deterministic, and good enough for KB-sized retrieval demos.
 *
 * THE CARDINAL RULE: query embeddings must come from the SAME model that
 * embedded the knowledge base. The KB rows carry their embedding_model, and
 * retrieval refuses to mix models rather than silently returning garbage
 * (cosine similarity across embedding spaces is meaningless).
 */

export const MOCK_MODEL = "mock-v1"
export const REAL_MODEL = "text-embedding-3-small"
const MOCK_DIM = 256

let client: OpenAI | null | undefined

function getClient(): OpenAI | null {
  if (client !== undefined) return client
  const key = process.env.OPENAI_API_KEY?.trim()
  client = key ? new OpenAI({ apiKey: key }) : null
  return client
}

/** The model this deployment would use for NEW embeddings. */
export function activeModel(): string {
  return getClient() ? REAL_MODEL : MOCK_MODEL
}

function djb2(s: string): number {
  let h = 5381
  for (let i = 0; i < s.length; i++) {
    h = ((h << 5) + h + s.charCodeAt(i)) >>> 0
  }
  return h
}

export function mockEmbed(text: string): number[] {
  const tokens = text.toLowerCase().match(/[a-z0-9']+/g) ?? []
  const features: string[] = [...tokens]
  for (let i = 0; i < tokens.length - 1; i++) {
    features.push(`${tokens[i]} ${tokens[i + 1]}`)
  }
  const v = new Array<number>(MOCK_DIM).fill(0)
  for (const f of features) {
    const h = djb2(f)
    const idx = h % MOCK_DIM
    const sign = (h >>> 8) & 1 ? 1 : -1
    v[idx] += sign
  }
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1
  return v.map((x) => x / norm)
}

export async function embedText(text: string, model: string): Promise<number[]> {
  if (model === MOCK_MODEL) return mockEmbed(text)
  const c = getClient()
  if (!c) {
    throw new Error(
      `The knowledge base was embedded with ${model} but OPENAI_API_KEY is not set. ` +
        `Either set the key, or re-run \`npm run setup\` to re-embed in mock mode.`,
    )
  }
  const res = await c.embeddings.create({ model, input: text.slice(0, 8000) })
  return res.data[0].embedding
}

export function cosine(a: number[], b: number[]): number {
  if (a.length !== b.length) {
    throw new Error(`Embedding dimension mismatch (${a.length} vs ${b.length}) — re-run npm run setup.`)
  }
  let dot = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]
    na += a[i] * a[i]
    nb += b[i] * b[i]
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb)
  return denom === 0 ? 0 : dot / denom
}

/** Similarity bands differ per embedding space — the confidence gate needs to know. */
export function similarityBands(model: string): { floor: number; ceiling: number } {
  return model === MOCK_MODEL ? { floor: 0.12, ceiling: 0.55 } : { floor: 0.3, ceiling: 0.72 }
}
