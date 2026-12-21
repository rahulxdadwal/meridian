/// <reference lib="webworker" />
import { db } from '../storage/db';
import { documentVectors } from '../layout/placement';
import { topicLinks, type LinkSource } from '../layout/topic-links';

const scope = self as unknown as DedicatedWorkerGlobalScope;
scope.onmessage = async ({ data: sources }: MessageEvent<LinkSource[]>) => {
  try {
    const [embeddings, documents] = await Promise.all([
      db.listQuantizedVectors(),
      db.listDocuments(),
    ]);
    const byId = new Map(documents.map((doc) => [doc.id, doc]));
    // Reuse existing captures, even if they predate article link extraction.
    for (const source of sources) {
      const doc = byId.get(source.id);
      source.sourceUrl ||= doc?.sourceUrl;
      if (!doc) continue;
      source.text = doc.text;
      source.headings = doc.blocks
        ?.filter((b) => b.kind === 'heading')
        .map((b) => b.text)
        .join(' ');
    }
    scope.postMessage(topicLinks(sources, documentVectors(embeddings)));
  } catch {
    scope.postMessage(null);
  }
};
