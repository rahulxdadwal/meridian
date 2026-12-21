import { chromium, expect, test } from '@playwright/test';
import { resolve } from 'node:path';
import { topicLinks } from '../src/layout/topic-links';
import { quantizeVector } from '../src/storage/quantization';

test('topic links reject weak, missing and incompatible vectors and bound dense graphs', () => {
  const source = (id: string) => ({ id, title: id });
  const vector = Float32Array.of(1, 0);
  const vectors = new Map([
    ['a', vector],
    ['b', vector],
    ['other', Float32Array.of(0, 1)],
    ['old', Float32Array.of(1)],
  ]);
  expect(
    topicLinks([...vectors.keys(), 'missing'].map(source), vectors),
  ).toEqual([{ a: 'a', b: 'b', score: 1 }]);
  const many = Array.from({ length: 32 }, (_, i) => String(i));
  const edges = topicLinks(
    many.map(source),
    new Map(many.map((id) => [id, vector])),
  );
  expect(edges.length).toBeLessThanOrEqual(3 * many.length);
  expect(new Set(edges.flatMap(({ a, b }) => [a, b])).size).toBe(many.length);
  expect(new Set(edges.map(({ a, b }) => [a, b].sort().join('/'))).size).toBe(
    edges.length,
  );
});

test('map links track the cards, respect match strength, and update after removal', async () => {
  const path = resolve(process.env.MERIDIAN_TEST_BUILD ?? 'dist');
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
    const documents = [
      {
        id: 'a',
        title: 'Ocean currents',
        text: 'Sea temperature observations',
      },
      {
        id: 'b',
        title: 'Water temperature',
        text: 'Tracking changes in ocean temperature',
      },
      {
        id: 'c',
        title: 'Not Found',
        text: 'HTTP Error 404. The requested resource is not found.',
      },
    ].map((doc) => ({ ...doc, sourceType: 'webpage', blocks: [] }));
    const canvasItems = documents.map((doc, i) => ({
      ...doc,
      excerpt: doc.text,
      position: { x: 80 + i * 300, y: 80 },
      status: 'ready',
      pinned: false,
    }));
    // Give the error page an identical vector. It still must stay isolated.
    const embeddings = documents.map(({ id }) =>
      quantizeVector(
        id === 'b' ? Float32Array.of(0.53, 0.85) : Float32Array.of(1, 0),
        { id, documentId: id },
      ),
    );
    await page.locator('input[accept^=".json"]').setInputFiles({
      name: 'map.json',
      mimeType: 'application/json',
      buffer: Buffer.from(
        JSON.stringify({
          schemaVersion: '1.0.0',
          documents,
          canvasItems,
          embeddings,
        }),
      ),
    });
    await page.getByText('View map').click();
    const line = page.locator('.topic-lines path');
    const count = page.locator('.topic-count');
    await expect(count).toHaveText('1 link');
    await expect(line).toHaveCount(1);
    await expect(page.locator('[data-card="c"] .related-count')).toHaveCount(0);
    const first = page.locator('[data-card="a"] .read');
    const before = await line.getAttribute('d');
    await first.press('ArrowDown');
    await expect(line).not.toHaveAttribute('d', before!);
    await expect(line).toHaveClass('highlight');
    await count.click();
    await page.getByRole('button', { name: 'Strong' }).click();
    await expect(count).toHaveText('0 links');
    await expect(line).toHaveCount(0);
    await expect(page.getByText(/No close matches yet/)).toBeVisible();
    await page.reload();
    await expect(count).toHaveText('0 links');
    await count.click();
    await page.getByRole('button', { name: 'Broad' }).click();
    await page.keyboard.press('Escape');
    await expect(line).toHaveCount(1);
    await first.click();
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: 'Delete source' }).click();
    await expect(page.locator('[data-card]')).toHaveCount(2);
    await expect(count).toHaveText('0 links');
    await expect(line).toHaveCount(0);
    await expect(page.locator('.related-count')).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test('two saved profile tabs link across reloads even with dissimilar bodies and Strong selected', async () => {
  const path = resolve(process.env.MERIDIAN_TEST_BUILD ?? 'dist');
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
    const documents = [
      [
        'https://github.com/atlas',
        'atlas - Overview',
        'Applied machine learning and Python',
      ],
      [
        'https://github.com/atlas?tab=repositories',
        'atlas - Overview',
        'A local-first browser extension',
      ],
      ['https://github.com/other', 'other - Overview', 'Weather data'],
      ['https://youtube.com', 'YouTube', 'Video recommendations'],
      [
        'https://example.org',
        'Not Found',
        'HTTP Error 404. The requested resource is not found.',
      ],
    ].map(([sourceUrl, title, text], i) => ({
      id: String(i),
      sourceType: 'webpage',
      title,
      sourceUrl,
      text,
      blocks: [],
    }));
    const canvasItems = documents.map((doc, i) => ({
      ...doc,
      excerpt: doc.text,
      status: 'ready',
      pinned: false,
      position: { x: 320 * (i % 3), y: 240 * Math.floor(i / 3) },
    }));
    const embeddings = documents.map(({ id }, i) =>
      quantizeVector(
        Float32Array.from(documents, (_, j) => Number(i === j)),
        { id, documentId: id },
      ),
    );
    await page.locator('input[accept^=".json"]').setInputFiles({
      name: 'profiles.json',
      mimeType: 'application/json',
      buffer: Buffer.from(
        JSON.stringify({
          schemaVersion: '1.0.0',
          documents,
          canvasItems,
          embeddings,
        }),
      ),
    });
    await page.getByText('View map').click();
    const links = page.locator('.topic-count');
    await expect(links).toHaveText('1 link');
    await links.click();
    await page.getByRole('button', { name: 'Strong' }).click();
    await page.reload();
    await expect(links).toHaveText('1 link');
    await expect(page.locator('.topic-lines path[data-direct]')).toHaveCount(1);
    await expect(page.locator('.related-count')).toHaveCount(2);
    await page.locator('[data-card="0"] .related-count').press('Enter');
    const entry = page.locator('.related-source');
    await expect(entry).toContainText('Same GitHub account · @atlas');
    await expect(entry).toContainText('A local-first browser extension');
    await entry.press('Enter');
    await expect(
      page.getByRole('region', { name: 'Source content' }),
    ).toContainText('A local-first browser extension');
  } finally {
    await context.close();
  }
});
