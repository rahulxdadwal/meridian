/// <reference lib="webworker" />
import { db } from '../storage/db';
import { documentVectors } from '../layout/placement';
import { topicLinks, type LinkSource } from '../layout/topic-links';
import { referenceKey, sourceUrl } from '../shared/source-url';

const scope = self as unknown as DedicatedWorkerGlobalScope;
scope.onmessage = async ({ data: sources }: MessageEvent<LinkSource[]>) => {
  try {
    const [embeddings, documents] = await Promise.all([
      db.listQuantizedVectors(),
      db.listDocuments(),
    ]);
    const byId = new Map(documents.map((doc) => [doc.id, doc]));
    // Reuse existing captures, even if they predate article link extraction.
    const destinations = new Map<string, string>();
    const hasReferences = documents.some((doc) => doc.referenceKeys?.length);
    await Promise.all(
      sources.map(async (source) => {
        const doc = byId.get(source.id);
        source.sourceUrl ||= doc?.sourceUrl;
        const url = sourceUrl(source.sourceUrl);
        if (hasReferences && url)
          destinations.set(await referenceKey(url.href), url.href);
        if (!doc) return;
        source.text = doc.text;
        source.headings = doc.blocks
          ?.filter((b) => b.kind === 'heading')
          .map((b) => b.text)
          .join(' ');
      }),
    );
    for (const source of sources) {
      const keys = byId.get(source.id)?.referenceKeys;
      if (Array.isArray(keys))
        source.references = keys.flatMap((key) => destinations.get(key) ?? []);
    }
    scope.postMessage(topicLinks(sources, documentVectors(embeddings)));
  } catch {
    scope.postMessage(null);
  }
};
