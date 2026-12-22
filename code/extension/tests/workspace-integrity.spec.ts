import { chromium, expect, test as base, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { MeridianWorkspaceBundle } from '../src/export/workspace';
import { parseWorkspace } from '../src/export/validate';

const test = base.extend<{ map: Page }>({
  map: async ({}, use) => {
    const path = resolve('dist');
    const context = await chromium.launchPersistentContext('', {
      channel: 'chromium',
      headless: true,
      args: ['--disable-extensions-except=' + path, '--load-extension=' + path],
    });
    try {
      await context.setOffline(true);
      const worker =
        context.serviceWorkers()[0] ??
        (await context.waitForEvent('serviceworker'));
      const page = await context.newPage();
      await page.goto(new URL('/index.html', worker.url()).href);
      await expect(page.getByText('Start your research map')).toBeVisible();
      await use(page);
    } finally {
      await context.close();
    }
  },
});

async function download(map: Page, name: string) {
  const pending = map.waitForEvent('download');
  await map.getByText(name, { exact: true }).click();
  return readFile(await (await pending).path(), 'utf8');
}
async function backup(map: Page): Promise<MeridianWorkspaceBundle> {
  return JSON.parse(await download(map, 'Export Workspace JSON'));
}
async function restore(map: Page, data: unknown) {
  await map.locator('input[accept^=".json"]').setInputFiles({
    name: 'backup.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(data)),
  });
}
async function save(map: Page, text: string, title = 'Research notes') {
  await map.locator('#import-type').selectOption('snippet');
  await map.locator('#import-mode').selectOption('deep');
  await map.locator('#import-title').fill(title);
  await map.locator('#import-content').fill(text);
  await map.getByRole('button', { name: 'Ingest Document' }).click();
  await expect(map.locator('#import-content')).toHaveValue('', {
    timeout: 15000,
  });
}
async function clear(map: Page) {
  map.once('dialog', (d) => d.accept());
  await map.getByText('Delete workspace data').click();
  await expect(map.getByTestId('capture-status')).toContainText(
    'previews deleted',
  );
}
test('requested URL ignores decoys, duplicate decisions preserve pins and replace stale passages', async ({
  map,
}) => {
  const other = await map.context().newPage();
  const target = 'https://en.wikipedia.org/wiki/Research';
  await other.route('**/*', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<title>Decoy</title><article><p>This page must not be saved.</p></article>',
    }),
  );
  await other.goto(target + '_decoy');
  await map.bringToFront();
  let body = 'Original notes about satellite measurements.';
  await map.route('**/api/rest_v1/page/html/Research', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body:
        '<title>Research</title><article><h1>Research</h1><p>' +
        body +
        '</p></article>',
    }),
  );
  const capture = async (url: string) => {
    await map.locator('#capture-url').fill(url);
    await map.getByRole('button', { name: /Capture from URL/ }).click();
    await expect(map.locator('#ingestion-section button').first()).toBeEnabled({
      timeout: 15000,
    });
  };
  await map.locator('#import-mode').selectOption('deep');
  await capture(target);
  await expect(map.getByTestId('capture-status')).toContainText(
    'Successfully captured',
  );
  await map.locator('.marker').click();
  await expect(map.locator('.marker')).toHaveAttribute('aria-pressed', 'true');
  const original = await backup(map);
  expect(original.documents[0].sourceUrl).toBe(target);
  expect(original.chunks.length).toBeGreaterThan(0);
  body = 'Updated notes about ocean currents.';
  map.once('dialog', (d) => d.dismiss());
  await capture(target + '?utm_source=test#fragment');
  await expect(map.getByTestId('capture-status')).toContainText('unchanged');
  expect((await backup(map)).documents).toEqual(original.documents);
  await map.locator('#import-mode').selectOption('lightweight');
  map.once('dialog', (d) => d.accept());
  await capture(target);
  const updated = await backup(map);
  expect(updated.documents).toHaveLength(1);
  expect(updated.documents[0].text).toContain(body);
  expect(updated.canvasItems[0]).toMatchObject({
    id: original.documents[0].id,
    pinned: true,
    position: original.canvasItems[0].position,
  });
  expect(updated.chunks).toEqual([]);
  expect(updated.embeddings).toHaveLength(1);
  await capture('invalid address');
  await expect(map.getByTestId('capture-status')).toContainText(
    'valid web address',
  );
  expect((await backup(map)).documents).toEqual(updated.documents);
});

test('dense code keeps distinct endings, JSON round trips, search opens the matched passage', async ({
  map,
}) => {
  const prefix = 'user.getData(id); '.repeat(125);
  const endings = [
    'tropical rainforest flora birds and amphibians',
    'distributed databases leader election and consensus',
  ];
  for (const end of endings) await save(map, prefix + end, end);
  const initial = await backup(map);
  const tails = endings.map((end) =>
    initial.chunks.find((c) => c.text.endsWith(end))!,
  );
  expect(tails.every((c) => c.chunkIndex > 0)).toBe(true);
  const vectors = tails.map((c) =>
    initial.embeddings.find((v) => v.chunkId === c.id)!,
  );
  expect(vectors[0].quantized).not.toEqual(vectors[1].quantized);
  expect(Array.isArray(vectors[0].quantized)).toBe(true);
  await clear(map);
  await restore(map, initial);
  await expect(map.getByTestId('capture-status')).toContainText(
    'Restored 2 documents',
  );
  await map.reload();
  const result = await backup(map);
  for (const key of [
    'documents',
    'chunks',
    'canvasItems',
    'embeddings',
  ] as const)
    expect(result[key]).toEqual(initial[key]);
  await map.getByPlaceholder(/Ask or search/).fill(endings[1]);
  await map.getByRole('button', { name: 'Search Intent' }).click();
  const match = map.locator('.search-result-card').first();
  await expect(match.locator('h4')).toHaveText(endings[1], { timeout: 10000 });
  await match.press('Enter');
  const passage = map.locator('.passage[aria-current=true]');
  await expect(passage).toContainText(endings[1]);
  await expect(passage).toBeInViewport();
});

test('a legacy archive can be reindexed locally without moving cards or changing text', async ({
  map,
}) => {
  await save(map, 'Evidence of changing sea temperatures in tropical regions.');
  const data = await backup(map);
  await clear(map);
  await restore(map, {
    schemaVersion: '1.0.0',
    documents: data.documents,
    canvasItems: data.canvasItems,
    chunks: data.chunks,
  });
  await expect(map.getByTestId('capture-status')).toContainText('Restored 1');
  await map.getByRole('button', { name: 'Rebuild search index' }).click();
  await expect(map.getByTestId('capture-status')).toContainText(
    'Search index rebuilt',
  );
  const result = await backup(map);
  expect(result.embeddings).toEqual(data.embeddings);
  expect(result.canvasItems).toEqual(data.canvasItems);
  expect(result.documents).toEqual(data.documents);
  expect(result.unindexedIds).toEqual([]);
});

test('invalid and conflicting restores cannot leave partial changes', async ({
  map,
}) => {
  await save(map, 'Independent laboratory records.');
  const data = await backup(map);
  for (const bad of [
    { ...data, schemaVersion: '2' },
    { ...data, documents: [...data.documents, {}] },
    { ...data, canvasItems: [] },
    { ...data, embeddings: [] },
    { ...data, embeddings: [{ ...data.embeddings[0], quantized: [0] }] },
    { ...data, chunks: [{ ...data.chunks[0], documentId: 'missing' }] },
  ])
    expect(() => parseWorkspace(JSON.stringify(bad))).toThrow();
  await restore(map, {
    ...data,
    documents: [{ ...data.documents[0], title: 'Corrupt' }, {}],
  });
  await expect(map.getByRole('alert')).toContainText('Workspace import failed');
  await map.getByRole('button', { name: 'Dismiss', exact: true }).click();
  // A valid bundle with a child key already owned by a different document
  // must abort the entire transaction, including its newly inserted card.
  const id = 'other';
  await restore(map, {
    ...data,
    documents: [{ ...data.documents[0], id }],
    canvasItems: [{ ...data.canvasItems[0], id }],
    chunks: data.chunks.map((c) => ({ ...c, documentId: id })),
    embeddings: data.embeddings.map((v) => ({ ...v, documentId: id })),
  });
  await expect(map.getByRole('alert')).toContainText('Workspace import failed');
  await map.reload();
  const result = await backup(map);
  for (const key of [
    'documents',
    'chunks',
    'canvasItems',
    'embeddings',
  ] as const)
    expect(result[key]).toEqual(data[key]);
});

test('static HTML preserves literal markup and full source text', async ({
  map,
}) => {
  const text =
    '<b>sample</b> & </script> ' + 'example '.repeat(30) + 'final notes';
  await save(map, text, '<em>Field notes</em>');
  const html = await download(map, 'Export Standalone HTML Archive');
  const archive = await map.context().newPage();
  await archive.setContent(html);
  await expect(archive.locator('script, b, em')).toHaveCount(0);
  await expect(archive.locator('nav strong')).toHaveText(
    '<em>Field notes</em>',
  );
  await archive.locator('nav a').press('Enter');
  await expect(archive.locator('article p')).toHaveText(text);
  for (const width of [390, 1440]) {
    await archive.setViewportSize({ width, height: 820 });
    expect(
      await archive.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  }
});

test('explicit deletion clears pinned previews, legacy fallback data and orphan files', async ({
  map,
}) => {
  await save(map, 'Field notes from the shore.');
  await map.locator('.marker').click();
  const {
    documents: [{ id }],
  } = await backup(map);
  await map.evaluate(async (id) => {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('snapshots', { create: true });
    for (const name of [id, 'orphan'])
      await dir.getFileHandle(name + '.webp', { create: true });
    const db = await new Promise<IDBDatabase>((resolve) => {
      const r = indexedDB.open('meridian-db');
      r.onsuccess = () => resolve(r.result);
    });
    const tx = db.transaction('snapshots', 'readwrite');
    for (const key of [id, 'orphan'])
      tx.objectStore('snapshots').put({ id: key, timestamp: Date.now() });
    await new Promise<void>((resolve) => (tx.oncomplete = () => resolve()));
    db.close();
  }, id);
  const previews = () =>
    map.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      const files = [];
      for await (const [name] of root.entries())
        if (name === 'snapshots') {
          for await (const file of (await root.getDirectoryHandle(name)).keys())
            files.push(file);
        }
      const db = await new Promise<IDBDatabase>((resolve) => {
        const r = indexedDB.open('meridian-db');
        r.onsuccess = () => resolve(r.result);
      });
      const req = db
        .transaction('snapshots')
        .objectStore('snapshots')
        .getAllKeys();
      const keys = await new Promise<IDBValidKey[]>(
        (resolve) => (req.onsuccess = () => resolve(req.result)),
      );
      db.close();
      return { files, keys };
    });
  await map.getByRole('button', { name: 'Remove old previews' }).click();
  await expect(map.getByTestId('capture-status')).toContainText('Removed 0');
  expect((await previews()).files).toContain(id + '.webp');
  map.once('dialog', (d) => d.accept());
  await map.getByRole('button', { name: 'Delete Research notes' }).click();
  await expect(map.locator('[data-card]')).toHaveCount(0);
  expect(await previews()).toEqual({
    files: ['orphan.webp'],
    keys: ['orphan'],
  });
  await clear(map);
  expect(await previews()).toEqual({ files: [], keys: [] });
  expect(await backup(map)).toMatchObject({
    documents: [],
    canvasItems: [],
    embeddings: [],
    chunks: [],
  });
});
