import type { CanvasItem, QuantizedVector } from '../shared/contracts';
import { dequantizeVector } from '../storage/quantization';

type Point = CanvasItem['position'];
export const CARD_WIDTH = 236;
export const CARD_HEIGHT = 152;
export const CARD_GAP = 32;

export function collides(a: Point, b: Point, gap = CARD_GAP) {
  return (
    Math.abs(a.x - b.x) < CARD_WIDTH + gap &&
    Math.abs(a.y - b.y) < CARD_HEIGHT + gap
  );
}

// Slide along each axis past every blocking rectangle. The map can grow beyond
// the initial viewport, so even a densely packed row has a free end.
export function freePosition(
  target: Point,
  occupied: Point[],
  gap = CARD_GAP,
): Point {
  if (!occupied.some((p) => collides(target, p, gap))) return target;

  const step = { x: CARD_WIDTH + gap, y: CARD_HEIGHT + gap };
  let best = target;
  let cost = Infinity;
  for (const axis of ['x', 'y'] as const) {
    const other = axis === 'x' ? 'y' : 'x';
    const blockers = occupied
      .filter((p) => Math.abs(p[other] - target[other]) < step[other])
      .sort((a, b) => a[axis] - b[axis]);
    for (const direction of [1, -1]) {
      let value = target[axis];
      if (direction < 0) blockers.reverse();
      for (const p of blockers) {
        if (Math.abs(value - p[axis]) < step[axis]) {
          value = p[axis] + direction * step[axis];
        }
      }
      const distance = Math.abs(value - target[axis]) / step[axis];
      if (distance < cost) {
        best = { ...target, [axis]: value };
        cost = distance;
      }
    }
  }
  return best;
}

// Deep indexing stores one vector per passage. Normalize their sum so every
// passage contributes to the direction used for document-level similarity.
export function documentVectors(embeddings: QuantizedVector[]) {
  const vectors = new Map<string, Float32Array>();
  const whole = new Set<string>();
  for (const qv of embeddings) {
    if (whole.has(qv.documentId)) continue;
    const vector = dequantizeVector(qv);
    const sum = vectors.get(qv.documentId);
    if (!qv.chunkId) whole.add(qv.documentId);
    if (!qv.chunkId || !sum) {
      vectors.set(qv.documentId, vector);
    } else if (sum.length === vector.length) {
      for (let i = 0; i < sum.length; i++) sum[i] += vector[i];
    }
  }
  for (const vector of vectors.values()) {
    const norm = Math.hypot(...vector);
    if (!norm) continue;
    for (let i = 0; i < vector.length; i++) vector[i] /= norm;
  }
  return vectors;
}

export function similarity(a?: Float32Array, b?: Float32Array) {
  if (!a || !b || a.length !== b.length) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return Number.isFinite(dot) ? Math.max(-1, Math.min(1, dot)) : 0;
}

// Give weak or missing matches extra whitespace. Never collapse even identical sources.
export function topicGap(score: number) {
  return CARD_GAP + Math.round(128 * (1 - Math.max(0, score)));
}

export function placeSource(
  id: string,
  items: CanvasItem[],
  vectors: Map<string, Float32Array>,
) {
  let score = 0;
  let anchor = items[0]?.position ?? { x: 80, y: 80 };
  for (const item of items) {
    const match = similarity(vectors.get(id), vectors.get(item.id));
    if (match > score) {
      score = match;
      anchor = item.position;
    }
  }
  return freePosition(
    anchor,
    items.map((item) => item.position),
    topicGap(score),
  );
}
