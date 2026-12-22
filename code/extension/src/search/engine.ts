import type { SearchResult } from '../shared/contracts';
import { cosineSimilarityQuantized } from '../storage/quantization';
import { db } from '../storage/db';

export interface SearchOptions {
  topK?: number;
  minScore?: number;
}

export class VectorSearchEngine {
  async search(
    queryVector: Float32Array,
    options: SearchOptions = {},
  ): Promise<{ results: SearchResult[]; searchLatencyMs: number }> {
    const start = performance.now();
    const topK = options.topK ?? 10;
    const minScore = options.minScore ?? 0.05;

    const quantizedVectors = await db.listQuantizedVectors();

    // Map to track highest score per document
    const scoreMap = new Map<string, { score: number; chunkId?: string }>();

    for (const qv of quantizedVectors) {
      if (qv.dimensions !== queryVector.length) continue;
      const score = cosineSimilarityQuantized(queryVector, qv);
      if (score < minScore) continue;

      const existing = scoreMap.get(qv.documentId);
      if (!existing || score > existing.score) {
        scoreMap.set(qv.documentId, { score, chunkId: qv.chunkId });
      }
    }

    // Sort by descending similarity score
    const sortedEntries = Array.from(scoreMap.entries())
      .sort((a, b) => b[1].score - a[1].score)
      .slice(0, topK);

    // Only read the winning documents and their exact passages, in parallel.
    const matches = await Promise.all(
      sortedEntries.map(async ([id, { score, chunkId }]) => {
        const [doc, chunk] = await Promise.all([
          db.getDocument(id),
          chunkId ? db.getChunk(chunkId) : undefined,
        ]);
        if (!doc || (chunkId && chunk?.documentId !== id)) return;
        const match: SearchResult = {
          documentId: id,
          title: doc.title,
          sourceUrl: doc.sourceUrl,
          sourceType: doc.sourceType,
          score,
          chunkId,
          heading: chunk?.heading,
          bestChunkText: chunk?.text ?? doc.text.slice(0, 200),
        };
        return match;
      }),
    );
    const results = matches.filter(
      (result): result is SearchResult => !!result,
    );

    const searchLatencyMs = performance.now() - start;
    return { results, searchLatencyMs };
  }
}

export const searchEngine = new VectorSearchEngine();
