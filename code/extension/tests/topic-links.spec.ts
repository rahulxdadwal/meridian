import { chromium, expect, test } from '@playwright/test';
import { resolve } from 'node:path';
import { strengths, topicLinks } from '../src/layout/topic-links';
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
        Float32Array.from({ length: 384 }, (_, i) =>
          (id === 'b' ? [0.53, 0.85] : [1, 0])[i] ?? 0),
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

test('different domains use identical rules for resource views, sections and independent pages', () => {
  function match(left: string, right: string, title = 'Overview') {
    return topicLinks(
      [
        { id: 'left', sourceUrl: left, title },
        { id: 'right', sourceUrl: right, title },
      ],
      new Map(),
    );
  }
  for (const site of [
    'https://files.example',
    'https://github.com',
    'https://my.school.test',
  ]) {
    const parent = site + '/atlas';
    expect(match(parent, parent + '?tab=activity')[0].reason).toBe(
      'Same source URL',
    );
    expect(match(parent, parent + '/maps')[0].reason).toContain('/atlas');
    expect(
      match(parent + '/maps/issues', parent + '/maps/pulls')[0].reason,
    ).toContain('/atlas/maps');
    expect(match(parent + '/maps', parent + '/other')).toEqual([]);
    expect(match(site + '/search?q=a', site + '/search?q=b')).toEqual([]);
    expect(match(site + '/watch?v=a', site + '/watch?v=b', 'Videos')).toEqual(
      [],
    );
    expect(match(site + '/#/tasks/1', site + '/#/tasks/2')).toEqual([]);
    expect(match(site + '/news/2026/one', site + '/news/2026/two')).toEqual([]);
    expect(match(site + '/docs', site + '/docs/astronomy')).toEqual([]);
  }
  expect(
    match(
      'https://one.example/projects/atlas',
      'https://two.example/projects/atlas',
    ),
  ).toEqual([]);
  expect(match('', '', 'Landing page')).toEqual([]);
  expect(match('', '', 'Code Snippet')).toEqual([]);
  expect(match('', '', 'Atmospheric measurements')[0].reason).toBe(
    'Matching title terms',
  );
  expect(match('', '', 'researcher42 - Overview')[0].reason).toBe(
    'Matching title terms',
  );
});

test('distinctive terms across sites or formats rescue weak vectors without forcing single-word matches', () => {
  const links = topicLinks(
    [
      {
        id: 'a',
        title: 'Glacier retreat measurements',
        sourceUrl: 'https://climate.example/paper',
      },
      {
        id: 'b',
        title: 'Monitoring glacier retreat',
        sourceUrl: 'field-report.pdf',
      },
      { id: 'c', title: 'Yoga retreat exercises' },
      {
        id: 'd',
        title: 'Code Snippet',
        text: 'def torque_calibration(): pass',
      },
      {
        id: 'e',
        title: 'Untitled Markdown Document',
        headings: 'Torque calibration',
      },
    ],
    new Map(),
  );
  expect(links.map((link) => [link.a, link.b])).toEqual(
    expect.arrayContaining([
      ['a', 'b'],
      ['d', 'e'],
    ]),
  );
  expect(links).toHaveLength(2);
  for (const link of links) {
    expect(link.score).toBeGreaterThanOrEqual(strengths.Balanced);
    expect(link.reason).toBeUndefined();
    expect(link.shared).toHaveLength(2);
  }
});

test('an explicit reference in old saved text resolves across sites without confusing different URL IDs', () => {
  const links = topicLinks(
    [
      {
        id: 'note',
        title: 'Field notes',
        text: 'Read [original](https://study.example/view?id=83&utm_source=feed#methods).',
      },
      {
        id: 'target',
        title: 'Experiment',
        sourceUrl: 'https://study.example/view?id=83',
      },
      {
        id: 'different',
        title: 'Other paper',
        sourceUrl: 'https://study.example/view?id=39',
      },
    ],
    new Map(),
  );
  expect(links).toEqual([
    {
      a: 'note',
      b: 'target',
      score: 0,
      reason: 'One source links to the other',
    },
  ]);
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
        Float32Array.from({ length: 384 }, (_, j) => Number(i === j)),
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
    await expect(entry).toContainText('Same source URL');
    await expect(entry).toContainText('A local-first browser extension');
    await entry.press('Enter');
    await expect(
      page.getByRole('region', { name: 'Source content' }),
    ).toContainText('A local-first browser extension');
  } finally {
    await context.close();
  }
});

test('restored PDF, notes, snippet and web sources connect from saved headings and citations without reindexing', async () => {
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
        id: 'pdf',
        sourceType: 'pdf',
        title: 'Document',
        text: '',
        blocks: [{ kind: 'heading', text: 'Torque calibration' }],
      },
      {
        id: 'script',
        sourceType: 'snippet',
        title: 'Code Snippet',
        text: 'torque_calibration()',
        blocks: [],
      },
      {
        id: 'notes',
        sourceType: 'markdown',
        title: 'Reading list',
        text: '[Original](https://lab.example/studies/42#results)',
        blocks: [],
      },
      {
        id: 'web',
        sourceType: 'webpage',
        title: 'Alpine plants',
        text: 'Meadow vegetation',
        sourceUrl: 'https://lab.example/studies/42',
        blocks: [],
      },
      {
        id: 'unrelated',
        sourceType: 'webpage',
        title: 'Classical music',
        text: 'Cello concertos',
        sourceUrl: 'https://lab.example/studies/9',
        blocks: [],
      },
    ];
    const canvasItems = documents.map((doc, i) => ({
      ...doc,
      excerpt: doc.text,
      status: 'ready',
      pinned: false,
      position: { x: (i % 2) * 350, y: Math.floor(i / 2) * 210 },
    }));
    await page.locator('input[accept^=".json"]').setInputFiles({
      name: 'mixed.json',
      mimeType: 'application/json',
      buffer: Buffer.from(
        JSON.stringify({ schemaVersion: '1.0.0', documents, canvasItems }),
      ),
    });
    await page.getByText('View map').click();
    await expect(page.locator('.topic-count')).toHaveText('2 links');
    await expect(
      page.locator('[data-card=unrelated] .related-count'),
    ).toHaveCount(0);
    await expect(
      page.locator('[data-card=pdf] .related-count'),
    ).toHaveAttribute('title', /Shared terms .*torque, calibration/);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await expect(page.locator('.topic-count')).toHaveText('2 links');
    await page.locator('[data-card=notes] .related-count').press('Enter');
    await expect(page.locator('.related-source')).toContainText(
      'Alpine plants',
    );
    await page.keyboard.press('Escape');
    await expect(
      page.locator('[data-card=notes] .related-count'),
    ).toBeFocused();
  } finally {
    await context.close();
  }
});
