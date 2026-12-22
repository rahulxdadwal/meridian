import { extractWebpageFromHtml } from '../extraction/webpage';
import type { CaptureOutcome, PageCapture } from '../shared/contracts';
import { db } from '../storage/db';
import { matchingPage, saveSource } from '../storage/save-source';
import { EmbeddingClient } from '../workers/embedding-client';

async function capture(page: PageCapture): Promise<CaptureOutcome> {
  // A repeated click should leave an existing source, its passages and pin intact.
  const items = await db.listCanvasItems();
  if (matchingPage(items, page.url)) return 'duplicate';
  const doc = extractWebpageFromHtml(page.html, {
    url: page.url,
    fallbackTitle: page.title || page.url,
  });
  if (!doc.text.trim()) return 'empty';

  const client = new EmbeddingClient();
  try {
    const outcome = await saveSource(client, doc, 'lightweight', page.snapshotUrl);
    if (outcome === 'duplicate') return outcome;
    const updates = new BroadcastChannel('meridian-map');
    updates.postMessage(doc.id);
    updates.close();
    return 'saved';
  } finally {
    client.dispose();
  }
}

chrome.runtime.onMessage.addListener(
  (message: PageCapture, sender, respond) => {
    if (
      sender.id !== chrome.runtime.id ||
      sender.tab ||
      message.type !== 'index-captured-page'
    )
      return;
    capture(message).then(respond, () => respond('failed'));
    return true;
  },
);
