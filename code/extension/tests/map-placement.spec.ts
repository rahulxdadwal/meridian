import { chromium, expect, test } from '@playwright/test';
import { resolve } from 'node:path';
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

test('the map repairs saved overlaps and keeps cards separate through drag, arrow keys and reload', async () => {
  const path = resolve('dist');
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${path}`, `--load-extension=${path}`],
  });
  try {
    await context.setOffline(true);
    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent('serviceworker'));
    const page = await context.newPage();
    await page.goto(new URL('/index.html', worker.url()).href);
    await expect(page.getByText('Start your research map')).toBeVisible();
    await page.locator('input[accept^=".json"]').setInputFiles({
      name: 'overlap.json',
      mimeType: 'application/json',
      buffer: Buffer.from(
        JSON.stringify({
          schemaVersion: '1.0.0',
          documents: [first, second].map(card => ({ ...card, text: card.excerpt, blocks: [] })),
          canvasItems: [first, second],
        }),
      ),
    });
    await page.getByText('View map').click();
    const a = page.locator('[data-card="a"]');
    const b = page.locator('[data-card="b"]');
    const x = () => b.evaluate((el) => (el as HTMLElement).offsetLeft);
    await expect.poll(x).toBeGreaterThan(348);
    await a.locator('.marker').click();
    await expect(a.locator('.marker')).toHaveAttribute('aria-pressed', 'true');
    await b.dragTo(a, { targetPosition: { x: 180, y: 76 } });
    await expect.poll(x).toBe(348);
    const read = b.locator('.read');
    await read.focus();
    await read.press('ArrowLeft');
    await expect(read).toBeFocused();
    await expect(read).toHaveCSS('outline-style', 'solid');
    await read.press('ArrowRight');
    await expect.poll(x).toBe(364);
    await page.reload();
    await expect.poll(x).toBe(364);
    // Fit the same saved positions in portrait without shrinking both cards.
    await page.setViewportSize({ width: 390, height: 844 });
    // Wait for the ResizeObserver to actually transpose the map. The previous
    // desktop frame can also satisfy the card-width assertion below.
    await expect.poll(x).toBeLessThan(200);
    await expect
      .poll(async () => (await b.boundingBox())!.width)
      .toBeGreaterThan(225);
    const mobileTop = () => b.evaluate((el) => (el as HTMLElement).offsetTop);
    const before = await mobileTop();
    await read.press('ArrowDown');
    await expect.poll(mobileTop).toBe(before + 16);
    await page.setViewportSize({ width: 1440, height: 844 });
    await expect.poll(x).toBeGreaterThan(364);
    await page.getByText('Reorganize map').click();
    await expect(page.getByText('Reorganize map')).toBeEnabled();
    expect(
      await a.evaluate((el) => [
        (el as HTMLElement).offsetLeft,
        (el as HTMLElement).offsetTop,
      ]),
    ).toEqual([80, 80]);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(a).toBeInViewport({ ratio: 0.999 });
      await expect(b).toBeInViewport({ ratio: 0.999 });
      const boxA = (await a.boundingBox())!;
      const boxB = (await b.boundingBox())!;
      expect(
        Math.abs(boxA.x - boxB.x) > boxA.width ||
          Math.abs(boxA.y - boxB.y) > boxA.height,
      ).toBe(true);
    }
  } finally {
    await context.close();
  }
});
