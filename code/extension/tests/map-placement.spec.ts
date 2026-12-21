import { expect, test } from '@playwright/test';
import {
  documentVectors,
  freePosition,
  placeSource,
} from '../src/layout/placement';
import { compute2DSpatialLayout } from '../src/layout/umap';
import { quantizeVector } from '../src/storage/quantization';
import type { CanvasItem } from '../src/shared/contracts';

const first: CanvasItem = {
  id: 'a',
  title: 'YouTube',
  sourceType: 'webpage',
  status: 'ready',
  excerpt: 'Music videos and playlists',
  position: { x: 80, y: 80 },
  pinned: false,
};
const second: CanvasItem = {
  ...first,
  id: 'b',
  title: 'Network telemetry',
  excerpt: 'Packet classifier evaluation',
  position: { x: 164, y: 70 },
};

test('placement considers all passages, ignores source type and leaves space for unknown topics', () => {
  const vectors = documentVectors([
    quantizeVector(Float32Array.of(1, 0), {
      id: 'a1',
      documentId: 'a',
      chunkId: '1',
    }),
    quantizeVector(Float32Array.of(0, 1), {
      id: 'a2',
      documentId: 'a',
      chunkId: '2',
    }),
    quantizeVector(Float32Array.of(1, 1), { id: 'b', documentId: 'b' }),
    quantizeVector(Float32Array.of(1, -1), { id: 'c', documentId: 'c' }),
  ]);
  expect(vectors.get('a')![1]).toBeCloseTo(Math.SQRT1_2);
  const near = placeSource('b', [first], vectors);
  const far = placeSource('c', [first], vectors);
  expect(near.x - first.position.x).toBeGreaterThanOrEqual(236 + 32);
  expect(far.x).toBeGreaterThan(near.x + 80);
  expect(placeSource('missing', [first], vectors)).toEqual(far);
  const occupied = [first.position, near, far];
  const dropped = freePosition(near, occupied);
  for (const p of occupied) {
    expect(
      Math.abs(p.x - dropped.x) >= 268 || Math.abs(p.y - dropped.y) >= 184,
    ).toBe(true);
  }
});

test('reorganizing separates unrelated pairs and keeps dense cards clear of a pin', () => {
  const distance = (score: number) => {
    const points = compute2DSpatialLayout([
      { id: 'a', vector: Float32Array.of(1, 0) },
      { id: 'b', vector: Float32Array.of(score, Math.sqrt(1 - score ** 2)) },
    ]);
    return Math.abs(points.get('a')!.x - points.get('b')!.x);
  };
  expect(distance(1)).toBeGreaterThanOrEqual(268);
  expect(distance(0)).toBeGreaterThan(distance(1) + 80);

  const items = Array.from({ length: 32 }, (_, i) => ({
    id: String(i),
    vector: Float32Array.of(1, 0),
    pinned: i === 31,
    position: { x: 80.25, y: 80.5 },
  }));
  const layout = compute2DSpatialLayout(items, {
    canvasWidth: 200,
    canvasHeight: 200,
  });
  expect(layout.get('31')).toEqual(items[31].position);
  const points = [...layout.values()];
  for (const [i, a] of points.entries()) {
    for (const b of points.slice(i + 1)) {
      expect(Math.abs(a.x - b.x) >= 268 || Math.abs(a.y - b.y) >= 184).toBe(
        true,
      );
    }
  }
});
