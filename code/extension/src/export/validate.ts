import { EMBEDDING_DIMENSIONS } from '../shared/contracts';
import type { WorkspaceRecords } from '../storage/db';

function check(ok: unknown, part: string): asserts ok {
  if (!ok) throw new Error('Invalid Meridian workspace ' + part + '.');
}
function optionalText(value: unknown) {
  return value === undefined || typeof value === 'string';
}
function validPage(value?: number) {
  return value === undefined || (Number.isInteger(value) && value > 0);
}
function unique<T extends {id: string}>(rows: T[], name: string) {
  const map = new Map<string, T>();
  for (const row of rows) {
    check(typeof row?.id === 'string' && row.id.trim() && !map.has(row.id), name + ' ID');
    map.set(row.id, row);
  }
  return map;
}

export function parseWorkspace(json: string): WorkspaceRecords {
  const raw = JSON.parse(json);
  check(raw?.schemaVersion === '1.0.0', 'version');
  check(Array.isArray(raw.documents) && Array.isArray(raw.canvasItems), 'format');
  // Early v1 reading archives could omit the entire search index.
  check(raw.chunks === undefined || Array.isArray(raw.chunks), 'passages');
  check(raw.embeddings === undefined || Array.isArray(raw.embeddings), 'index');
  const records: WorkspaceRecords = {
    documents: raw.documents, canvasItems: raw.canvasItems,
    chunks: raw.chunks ?? [], embeddings: raw.embeddings ?? [],
  };
  const docs = unique(records.documents, 'document');
  const cards = unique(records.canvasItems, 'card');
  const chunks = unique(records.chunks, 'passage');
  unique(records.embeddings, 'vector');
  check(docs.size === cards.size, 'card count');
  for (const doc of docs.values()) {
    check(['webpage', 'markdown', 'snippet', 'pdf'].includes(doc.sourceType) &&
      typeof doc.title === 'string' && typeof doc.text === 'string' &&
      optionalText(doc.sourceUrl) && Array.isArray(doc.blocks) &&
      (doc.createdAt === undefined || Number.isFinite(doc.createdAt)) &&
      (doc.referenceKeys === undefined || (Array.isArray(doc.referenceKeys) &&
        doc.referenceKeys.every(key => typeof key === 'string'))), 'document');
    for (const block of doc.blocks) {
      check(['paragraph', 'heading', 'code', 'table'].includes(block?.kind) &&
        typeof block.text === 'string' && optionalText(block.heading) &&
        optionalText(block.language) && validPage(block.page), 'block');
    }
    const item = cards.get(doc.id);
    check(item && item.sourceType === doc.sourceType && typeof item.title === 'string' &&
      typeof item.excerpt === 'string' && typeof item.pinned === 'boolean' &&
      optionalText(item.sourceUrl) && item.status === 'ready' &&
      (item.createdAt === undefined || Number.isFinite(item.createdAt)) &&
      Number.isFinite(item.position?.x) && Number.isFinite(item.position?.y), 'card');
  }
  const indices = new Set<string>();
  for (const chunk of chunks.values()) {
    const key = JSON.stringify([chunk.documentId, chunk.chunkIndex]);
    check(docs.has(chunk.documentId) && Number.isInteger(chunk.chunkIndex) &&
      chunk.chunkIndex >= 0 && !indices.has(key) && typeof chunk.text === 'string' &&
      optionalText(chunk.heading) && validPage(chunk.page) &&
      Number.isInteger(chunk.wordCount) && chunk.wordCount >= 0, 'passage');
    indices.add(key);
  }
  const indexed = new Set<string>();
  const passages = new Set<string>();
  for (const v of records.embeddings) {
    check(docs.has(v.documentId) && v.dimensions === EMBEDDING_DIMENSIONS &&
      Number.isFinite(v.min) && Number.isFinite(v.scale) && v.scale > 0 &&
      Array.isArray(v.quantized) && v.quantized.length === v.dimensions &&
      v.quantized.every(n => Number.isInteger(n) && n >= -128 && n <= 127), 'vector');
    if (v.chunkId !== undefined) {
      check(chunks.get(v.chunkId)?.documentId === v.documentId && !passages.has(v.chunkId), 'passage link');
      passages.add(v.chunkId);
    }
    indexed.add(v.documentId);
  }
  if (records.embeddings.length) {
    check(indexed.size === docs.size && passages.size === chunks.size, 'index coverage');
  }
  return records;
}
