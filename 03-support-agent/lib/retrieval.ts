import { getPool } from "./db"
import { cosine, embedText } from "./embeddings"
import type { RetrievedArticle } from "./types"

/**
 * KB retrieval: embed the query with the SAME model that embedded the
 * articles, cosine-rank in Node, return the top-k.
 *
 * Why in-process instead of pgvector? The KB is help-center sized (tens of
 * articles, not millions of chunks). Loading ~20 vectors and ranking in Node
 * is simpler to run anywhere Postgres exists, with no extension required.
 * The swap to pgvector (`ORDER BY embedding <=> $1 LIMIT k`) is a one-file
 * change here and is the right move past ~10k chunks — stated in the README.
 */

export const TOP_K = 4

export type RetrievalResult = {
  articles: RetrievedArticle[]
  model: string
}

export async function searchKb(query: string, topK: number = TOP_K): Promise<RetrievalResult> {
  const res = await getPool().query(
    `SELECT id, slug, title, category, body, embedding, embedding_model FROM kb_articles`,
  )
  if (res.rows.length === 0) {
    throw new Error("The knowledge base is empty — run `npm run setup`.")
  }

  // The KB must be embedded consistently; refuse to cosine across models.
  const models = new Set<string>(res.rows.map((r) => r.embedding_model))
  if (models.size > 1) {
    throw new Error("Knowledge base has mixed embedding models — re-run `npm run setup` to re-embed.")
  }
  const model: string = res.rows[0].embedding_model

  const queryVec = await embedText(query, model)
  const scored: RetrievedArticle[] = res.rows.map((r) => ({
    id: r.id,
    slug: r.slug,
    title: r.title,
    category: r.category,
    body: r.body,
    similarity: cosine(queryVec, r.embedding as number[]),
  }))
  scored.sort((a, b) => b.similarity - a.similarity)
  return { articles: scored.slice(0, topK), model }
}
