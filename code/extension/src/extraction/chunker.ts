import {
  MAX_INPUT_CHARACTERS,
  type DocumentChunk,
  type ExtractedDocument,
} from '../shared/contracts';

type CountTokens = (text: string) => number;

// Keep the original text, casing and whitespace. A decoded WordPiece sequence
// would lose information in code, tables and non-English text.
function* windows(text: string, count: CountTokens) {
  if (text.length <= MAX_INPUT_CHARACTERS && count(text) <= 256) {
    yield text;
    return;
  }

  // Prefer whole words. Also provide breakpoints for minified code, CJK and
  // identifiers longer than the tokenizer's single-word limit.
  const ends = [0];
  for (const match of text.matchAll(
    /[\p{L}\p{N}\p{M}]{1,80}|[^\s\p{L}\p{N}\p{M}]/gu,
  )) {
    ends.push(match.index + match[0].length);
  }
  const span = (a: number, b: number) => text.slice(ends[a], ends[b]).trim();
  let start = 0;
  while (start < ends.length - 1) {
    // Bound the probe size even when processing a book in a single block.
    let lo = start + 1;
    let hi = Math.min(ends.length - 1, start + 256);
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      const candidate = span(start, mid);
      if (candidate.length <= MAX_INPUT_CHARACTERS && count(candidate) <= 256)
        lo = mid;
      else hi = mid - 1;
    }
    const end = lo;
    const passage = span(start, end);
    if (passage.length > MAX_INPUT_CHARACTERS || count(passage) > 256) {
      throw new Error(
        'Unable to split this passage within the model input limit.',
      );
    }
    yield passage;
    if (end === ends.length - 1) break;

    // Longest suffix within the overlap budget, without cutting a word.
    lo = Math.max(start + 1, end - 50);
    hi = end;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (count(span(mid, end)) <= 50) hi = mid;
      else lo = mid + 1;
    }
    start = lo;
  }
}

export function chunkDocument(
  doc: ExtractedDocument,
  count: CountTokens,
): DocumentChunk[] {
  const chunks: DocumentChunk[] = [];
  const blocks = doc.blocks.some((block) => block.text.trim())
    ? doc.blocks
    : [{ text: doc.text }];
  for (const block of blocks) {
    if (!block.text.trim()) continue;
    for (const text of windows(block.text, count)) {
      const chunkIndex = chunks.length;
      chunks.push({
        id: `${doc.id}-chk-${chunkIndex}`,
        documentId: doc.id,
        chunkIndex,
        text,
        heading: 'heading' in block ? block.heading : undefined,
        page: 'page' in block ? block.page : undefined,
        wordCount: text.trim().split(/\s+/).length,
      });
    }
  }
  return chunks;
}
