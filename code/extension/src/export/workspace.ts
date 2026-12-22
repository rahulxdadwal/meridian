import { parseWorkspace } from './validate';
import { db, withWorkspaceLock } from '../storage/db';
import type { CanvasItem, DocumentChunk, ExtractedDocument, QuantizedVector } from '../shared/contracts';

export interface MeridianWorkspaceBundle {
  schemaVersion: '1.0.0';
  exportedAt: number;
  generator: string;
  unindexedIds?: string[];
  documents: ExtractedDocument[];
  chunks: DocumentChunk[];
  canvasItems: CanvasItem[];
  embeddings: QuantizedVector[];
}

/**
 * Serializes the complete local workspace into a versioned JSON bundle.
 */
export async function exportWorkspaceJson(): Promise<string> {
  const records = await db.readWorkspace();
  const indexed = new Set(records.embeddings.map(v => v.documentId));
  const bundle: MeridianWorkspaceBundle = {
    schemaVersion: '1.0.0',
    exportedAt: Date.now(),
    generator: 'Meridian ' + chrome.runtime.getManifest().version,
    ...records,
    unindexedIds: records.documents.map(doc => doc.id).filter(id => !indexed.has(id)),
    embeddings: records.embeddings.map(v => ({ ...v, quantized: Array.from(v.quantized) })),
  };

  const jsonStr = JSON.stringify(bundle, null, 2);
  downloadFile(jsonStr, `meridian-workspace-${new Date().toISOString().slice(0, 10)}.json`, 'application/json');
  return jsonStr;
}

/**
 * Restores a workspace JSON bundle into the local database with full coordinate and vector fidelity.
 */
export async function importWorkspaceJson(rawJson: string): Promise<{
  documentsRestored: number;
  needsIndex: boolean;
}> {
  const bundle = parseWorkspace(rawJson);
  await withWorkspaceLock(() => db.mergeWorkspace(bundle));
  return {
    documentsRestored: bundle.documents.length,
    needsIndex: new Set(bundle.embeddings.map(v => v.documentId)).size < bundle.documents.length,
  };
}

/**
 * Generates a self-contained, standalone HTML file that can be opened in any web browser without server dependencies.
 */
export async function exportStandaloneHtml(): Promise<string> {
  const { documents, canvasItems } = await db.readWorkspace();
  const byId = new Map(documents.map(doc => [doc.id, doc]));
  const escape = (value: string) => value.replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const left = canvasItems.reduce((min, item) => Math.min(min, item.position.x), 0);
  const top = canvasItems.reduce((min, item) => Math.min(min, item.position.y), 0);
  const cards = canvasItems.map((item, i) => `
    <a href="#source-${i}" style="left:${item.position.x - left + 24}px;top:${item.position.y - top + 24}px">
      <strong>${escape(item.title)}</strong>
      <small>${escape(item.sourceType)}${item.pinned ? ' · Pinned' : ''}</small>
      <span>${escape(item.excerpt)}</span>
    </a>`).join('');
  const reading = canvasItems.map((item, i) => `
    <article id="source-${i}"><h2>${escape(item.title)}</h2>
      <p>${escape(byId.get(item.id)?.text || item.excerpt)}</p>
      <a href="#map">Back to map</a></article>`).join('');
  // The archive works offline with scripts disabled. Source text never becomes markup.
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Meridian research archive</title>
<style>
body{margin:0;background:#faf8f2;color:#302c24;font:16px/1.6 system-ui;overflow-wrap:anywhere}
header,article{max-width:48rem;margin:auto;padding:1.5rem}
article{border-bottom:1px solid #ded9cc}
h1,h2,strong{font:500 2rem/1.15 Georgia,serif}
a{color:#803d25}
nav{position:relative;height:65vh;overflow:auto;background:#f2efe6}
nav a{position:absolute;width:236px;height:152px;padding:14px;box-sizing:border-box;background:#fffefa;border:1px solid #ded9cc;border-radius:9px;color:inherit;text-decoration:none}
nav a:focus-visible,nav a:hover{outline:2px solid #a43e20}
small{color:#676f4b;display:block;margin:.4rem 0}
strong,span{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}
strong{font-size:1.15rem}span{font-size:.88rem}p{white-space:pre-wrap}
</style></head><body>
<header id="map"><h1>Meridian research archive</h1>${canvasItems.length} saved ${canvasItems.length === 1 ? "source" : "sources"}</header>
<nav aria-label="Research map">${cards}</nav>
<main>${reading}</main></body></html>`;

  downloadFile(html, `meridian-archive-${new Date().toISOString().slice(0, 10)}.html`, 'text/html');
  return html;
}

function downloadFile(content: string, filename: string, mimeType: string) {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
