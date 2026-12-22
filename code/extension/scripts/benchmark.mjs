// Opt-in measurement on a clean, disposable offline profile.
// Report observed values rather than making machine speed a CI requirement.
import { chromium } from 'playwright';
import { resolve } from 'node:path';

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
  const data = {
    schemaVersion: '1.0.0',
    documents: [],
    canvasItems: [],
    chunks: [],
    embeddings: [],
  };
  const text =
    'Research notes on ocean currents and temperature measurements. '.repeat(
      32,
    );
  for (let i = 0; i < 200; i++) {
    const id = 'doc-' + i;
    const title = 'Research log ' + i;
    const sourceType = 'markdown';
    data.documents.push({
      id,
      title,
      sourceType,
      text: text.repeat(10),
      blocks: Array.from({ length: 10 }, () => ({ kind: 'paragraph', text })),
    });
    data.canvasItems.push({
      id,
      title,
      sourceType,
      status: 'ready',
      excerpt: text.slice(0, 160),
      pinned: false,
      position: { x: (i % 16) * 300, y: Math.floor(i / 16) * 200 },
    });
    for (let j = 0; j < 10; j++) {
      const chunkId = id + '-chk-' + j;
      data.chunks.push({
        id: chunkId,
        documentId: id,
        chunkIndex: j,
        text,
        wordCount: text.trim().split(/\s+/).length,
      });
      data.embeddings.push({
        id: chunkId,
        chunkId,
        documentId: id,
        dimensions: 384,
        scale: 0.001,
        min: -0.128,
        quantized: Array.from({ length: 384 }, (_, k) =>
          Math.round(70 * Math.sin(i + j + k)),
        ),
      });
    }
  }
  await page.locator('input[accept^=".json"]').setInputFiles({
    name: 'benchmark.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(data)),
  });
  await page.getByText(/Restored 200 documents/).waitFor();
  await page.locator('.topic-lines path').first().waitFor();
  const payload = await page.evaluate(async () => {
    const db = await new Promise((resolve) => {
      const req = indexedDB.open('meridian-db');
      req.onsuccess = () => resolve(req.result);
    });
    const request = db
      .transaction('embeddings')
      .objectStore('embeddings')
      .getAll();
    const rows = await new Promise(
      (resolve) => (request.onsuccess = () => resolve(request.result)),
    );
    db.close();
    if (
      rows.length !== 2000 ||
      !rows.every((row) => row.quantized instanceof Int8Array)
    )
      throw new Error('Expected 2,000 packed vectors.');
    return rows.reduce((total, row) => total + row.quantized.byteLength, 0);
  });
  await page.getByPlaceholder(/Ask or search/).fill('ocean temperature');
  const times = [];
  for (let i = 0; i < 11; i++) {
    await page.getByRole('button', { name: 'Search Intent' }).click();
    const status = page
      .locator('#search-section [role=status]')
      .filter({ hasText: /matches in/ });
    times.push(Number((await status.innerText()).match(/in ([0-9.]+)/)[1]));
  }
  await page.getByTitle('Research map', { exact: true }).click();
  const motion = await page.evaluate(async () => {
    const atlas = document.querySelector('.atlas');
    const world = atlas.querySelector('.world');
    const rect = atlas.getBoundingClientRect();
    const start = performance.now();
    const frames = [];
    const transforms = new Set();
    while (performance.now() - start < 3000) {
      const t = await new Promise(requestAnimationFrame);
      frames.push(t);
      transforms.add(world.style.transform);
      atlas.dispatchEvent(
        new WheelEvent('wheel', {
          bubbles: true,
          clientX: rect.left + rect.width / 2,
          clientY: rect.top + rect.height / 2,
          deltaY: Math.sin((t - start) / 100) * 10,
        }),
      );
    }
    if (transforms.size < 10) throw new Error('Zoom did not move the map.');
    return {
      cards: atlas.querySelectorAll('[data-card]').length,
      frameRateHz: Number(
        ((1000 * (frames.length - 1)) / (frames.at(-1) - frames[0])).toFixed(1),
      ),
    };
  });
  console.log({
    ...motion,
    passages: data.chunks.length,
    medianRetrievalMs: times.sort((a, b) => a - b)[5],
    signedBytePayload: payload,
    float32Payload: 2000 * 384 * 4,
  });
} finally {
  await context.close();
}
