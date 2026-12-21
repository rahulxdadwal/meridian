import { referenceKey } from '../shared/source-url';
import { chunkDocument } from '../extraction/chunker';
import { documentVectors, placeSource } from '../layout/placement';
import type {
  CanvasItem,
  ExtractedDocument,
  QuantizedVector,
} from '../shared/contracts';
import type { EmbeddingClient } from '../workers/embedding-client';
import { db } from './db';
import { snapshotStore } from './opfs';
import { quantizeVector } from './quantization';

export async function saveSource(
  client: EmbeddingClient,
  { outboundUrls, ...doc }: ExtractedDocument & { outboundUrls?: string[] },
  mode: 'lightweight' | 'deep',
  snapshotUrl?: string,
) {
  if (outboundUrls?.length) {
    doc.referenceKeys = await Promise.all(outboundUrls.map(referenceKey));
  }
  const chunks = mode === 'deep' ? chunkDocument(doc) : [];
  const vectors: QuantizedVector[] = [];
  if (chunks.length) {
    for (const chunk of chunks) {
      const emb = await client.embed(chunk.text);
      vectors.push(
        quantizeVector(emb.vector, {
          id: chunk.id,
          documentId: doc.id,
          chunkId: chunk.id,
        }),
      );
    }
  } else {
    const emb = await client.embed(doc.text.slice(0, 1500).trim() || doc.title);
    vectors.push(
      quantizeVector(emb.vector, { id: doc.id, documentId: doc.id }),
    );
  }

  // The map and the background capture document share this workspace. Choose
  // a free position against the last committed card, even on concurrent saves.
  await navigator.locks.request('meridian-place-source', async () => {
    const [items, embeddings] = await Promise.all([
      db.listCanvasItems(),
      db.listQuantizedVectors(),
    ]);
    const card: CanvasItem = {
      id: doc.id,
      title: doc.title,
      sourceType: doc.sourceType,
      sourceUrl: doc.sourceUrl,
      excerpt: doc.text.slice(0, 160) + (doc.text.length > 160 ? '…' : ''),
      position: placeSource(
        doc.id,
        items,
        documentVectors([...embeddings, ...vectors]),
      ),
      pinned: false,
      status: 'ready',
      createdAt: Date.now(),
    };
    await db.saveIndexedSource(doc, card, chunks, vectors);
  });

  if (snapshotUrl) await snapshotStore.saveSnapshot(doc.id, snapshotUrl);
}
