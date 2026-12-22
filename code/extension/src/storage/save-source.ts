import { referenceKey, sourceUrl } from '../shared/source-url';
import { documentVectors, placeSource } from '../layout/placement';
import type {
  CanvasItem,
  ExtractedDocument,
  QuantizedVector,
} from '../shared/contracts';
import type { EmbeddingClient } from '../workers/embedding-client';
import { db, withWorkspaceLock } from './db';
import { snapshotStore } from './opfs';
import { quantizeVector } from './quantization';

export function matchingPage(items: CanvasItem[], url?: string) {
  const key = sourceUrl(url)?.href;
  if (!key) return;
  return items.find(
    (item) =>
      item.sourceType === 'webpage' && sourceUrl(item.sourceUrl)?.href === key,
  );
}

export async function saveSource(
  client: EmbeddingClient,
  { outboundUrls, ...doc }: ExtractedDocument & { outboundUrls?: string[] },
  mode: 'lightweight' | 'deep',
  snapshotUrl?: string,
  replaceId?: string,
) {
  if (!doc.text.trim())
    throw new Error('No readable text found in this source.');
  if (replaceId) doc.id = replaceId;
  if (outboundUrls?.length) {
    doc.referenceKeys = await Promise.all(outboundUrls.map(referenceKey));
  }

  const { chunks, vectors } = await indexDocument(client, doc, mode);

  return withWorkspaceLock(async () => {
    const items = await db.listCanvasItems();
    const existing =
      doc.sourceType === 'webpage'
        ? matchingPage(items, doc.sourceUrl)
        : undefined;
    if (existing && existing.id !== replaceId) return 'duplicate' as const;
    if (replaceId && !existing)
      throw new Error('The source changed while indexing. Try again.');
    const card: CanvasItem = {
      id: doc.id,
      title: doc.title,
      sourceType: doc.sourceType,
      sourceUrl: doc.sourceUrl,
      excerpt: doc.text.slice(0, 160) + (doc.text.length > 160 ? '…' : ''),
      position:
        existing?.position ??
        placeSource(
          doc.id,
          items,
          documentVectors([...(await db.listQuantizedVectors()), ...vectors]),
        ),
      pinned: existing?.pinned ?? false,
      status: 'ready',
      createdAt: existing?.createdAt ?? Date.now(),
    };
    await db.mergeWorkspace({
      documents: [doc],
      canvasItems: [card],
      chunks,
      embeddings: vectors,
    });
    if (snapshotUrl)
      await snapshotStore.saveSnapshot(doc.id, snapshotUrl).catch(() => {});
    return 'saved' as const;
  });
}

async function indexDocument(
  client: EmbeddingClient,
  doc: ExtractedDocument,
  mode: 'lightweight' | 'deep',
) {
  // Lightweight stores a single normalized mean. Long sources still contribute
  // their entire text, even if it takes several model calls to read them.
  const deep = mode === 'deep';
  const passages = await client.chunk(deep ? doc : { ...doc, blocks: [] });
  const vectors: QuantizedVector[] = [];
  let sum: Float32Array | undefined;
  for (const chunk of passages) {
    const { vector } = await client.embed(chunk.text);
    if (deep) {
      vectors.push(
        quantizeVector(vector, {
          id: chunk.id,
          documentId: doc.id,
          chunkId: chunk.id,
        }),
      );
    } else {
      sum ??= new Float32Array(vector.length);
      for (let i = 0; i < vector.length; i++) sum[i] += vector[i];
    }
  }
  if (sum) {
    const norm = Math.hypot(...sum) || 1;
    vectors.push(
      quantizeVector(
        sum.map((value) => value / norm),
        { id: doc.id, documentId: doc.id },
      ),
    );
  }
  if (!vectors.length) throw new Error('No searchable passages found.');

  return { chunks: deep ? passages : [], vectors };
}

// Revise old word-based indexes without changing original documents or map state.
export async function rebuildIndex(
  client: EmbeddingClient,
  progress: (message: string) => void,
) {
  return withWorkspaceLock(async () => {
    const records = await db.readWorkspace();
    const deep = new Set(records.chunks.map((c) => c.documentId));
    records.embeddings = [];
    records.chunks = [];
    let done = 0;
    for (const doc of records.documents) {
      progress(`Indexing source ${++done} of ${records.documents.length}…`);
      const { chunks, vectors } = await indexDocument(
        client,
        doc,
        deep.has(doc.id) || !doc.text.trim() ? 'deep' : 'lightweight',
      );
      for (const chunk of chunks) records.chunks.push(chunk);
      for (const vector of vectors) records.embeddings.push(vector);
    }
    await db.replaceIndex(records.chunks, records.embeddings);
  });
}
