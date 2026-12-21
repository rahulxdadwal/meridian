/// <reference lib="webworker" />
import { db } from '../storage/db';
import { documentVectors } from '../layout/placement';
import { topicLinks, type LinkSource } from '../layout/topic-links';

const scope = self as unknown as DedicatedWorkerGlobalScope;
scope.onmessage = async ({ data: sources }: MessageEvent<LinkSource[]>) => {
  try {
    const vectors = documentVectors(await db.listQuantizedVectors());
    scope.postMessage(topicLinks(sources, vectors));
  } catch {
    scope.postMessage(null);
  }
};
