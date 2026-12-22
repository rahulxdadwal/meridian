import { StrictMode, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { EmbeddingClient } from '../workers/embedding-client';
import { layoutClient } from '../workers/layout-client';
import {
  collides,
  documentVectors,
  freePosition,
  placeSource,
} from '../layout/placement';
import {
  EMBEDDING_DIMENSIONS,
  MAX_INPUT_CHARACTERS,
  type CanvasItem,
  type EmbeddingResult,
  type ExtractedDocument,
  type SearchResult,
} from '../shared/contracts';
import {
  extractMarkdown,
  extractPdfFromBuffer,
  extractSnippet,
  extractWebpageFromHtml,
} from '../extraction';
import { db, snapshotStore } from '../storage';
import { sourceUrl } from '../shared/source-url';
import { capturePreview } from '../shared/preview';
import { withWorkspaceLock } from '../storage/db';
import { matchingPage, rebuildIndex, saveSource } from '../storage/save-source';
import { searchEngine } from '../search';
import {
  exportStandaloneHtml,
  exportWorkspaceJson,
  importWorkspaceJson,
} from '../export/workspace';
import {
  Map as MapIcon,
  Library,
  Pin,
  Archive,
  Settings2,
  HardDrive,
  PanelLeft,
  Search,
  CornerDownLeft,
  Plus,
  X,
  List,
  Trash2,
  Globe,
} from 'lucide-react';
import { Landscape } from './Landscape';
import { SpatialCanvas, Source } from './SpatialCanvas';
import { PassageInspector } from './PassageInspector';
import { TopicControls, useTopicLinks } from './TopicLinks';
import './styles.css';

export function App() {
  const client = useRef<EmbeddingClient | null>(null);

  // Diagnostic State (Milestone 1 test compliance)
  const [text, setText] = useState(
    'Meridian organizes research into a private, searchable knowledge map.',
  );
  const [status, setStatus] = useState('Ready to load the packaged model.');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<EmbeddingResult | null>(null);
  const [error, setError] = useState('');

  // Storage and Workspace State
  const [canvasItems, setCanvasItems] = useState<CanvasItem[]>([]);
  const [selectedItem, setSelectedItem] = useState<
    (CanvasItem & { showRelated?: boolean; chunkId?: string }) | null
  >(null);
  const [indexRevision, setIndexRevision] = useState(0);
  const graph = useTopicLinks(canvasItems, indexRevision);
  const [isReorganizing, setIsReorganizing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [stats, setStats] = useState({
    documentsCount: 0,
    canvasItemsCount: 0,
    embeddingsCount: 0,
    usage: undefined as number | undefined,
    quota: undefined as number | undefined,
  });

  // Search State
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [searchLatency, setSearchLatency] = useState<number | null>(null);
  const [isSearching, setIsSearching] = useState(false);

  // Ingestion / Manual Input State
  const [importType, setImportType] = useState<
    'markdown' | 'webpage' | 'snippet' | 'pdf'
  >('markdown');
  const [importTitle, setImportTitle] = useState('');
  const [captureUrl, setCaptureUrl] = useState('');
  const [importUrl, setImportUrl] = useState('');
  const [importContent, setImportContent] = useState('');
  const [importMode, setImportMode] = useState<'lightweight' | 'deep'>(
    'lightweight',
  );
  const [captureStatus, setCaptureStatus] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const importFileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const instance = new EmbeddingClient();
    client.current = instance;
    void refreshWorkspace(true);
    const updates = new BroadcastChannel('meridian-map');
    updates.onmessage = () => void refreshWorkspace();
    return () => {
      updates.close();
      instance.dispose();
      layoutClient.dispose();
      client.current = null;
    };
  }, []);

  async function refreshWorkspace(cleanup = false) {
    try {
      const items = await db.listCanvasItems();
      // Reserve pins and clear positions before repairing old or imported maps.
      const placed = items.filter((item) => item.pinned);
      const displaced: CanvasItem[] = [];
      for (const item of items) {
        if (item.pinned) continue;
        const occupied = placed.some((other) =>
          collides(item.position, other.position, 0),
        );
        (occupied ? displaced : placed).push(item);
      }
      if (displaced.length) {
        const vectors = documentVectors(await db.listQuantizedVectors());
        for (const item of displaced) {
          item.position = placeSource(item.id, placed, vectors);
          await db.updateCanvasItem(item.id, { position: item.position });
          placed.push(item);
        }
      }
      setCanvasItems(items);
      // Use the persisted pin state before React renders the first set of cards.
      if (cleanup) {
        await purgePreviews().catch(() =>
          setCaptureStatus(
            'Preview cleanup failed. Retry from storage settings.',
          ),
        );
      }
      const currentStats = await db.getStorageStats();
      setStats(currentStats);
    } catch {
      setError('Could not open the workspace. Reload Meridian to try again.');
    } finally {
      setLoading(false);
    }
  }

  // --- Diagnostic Inference Execution ---
  async function runDiagnostic() {
    if (!client.current) return;
    setBusy(true);
    setError('');
    setResult(null);
    try {
      setResult(await client.current.embed(text, setStatus));
      setStatus('Embedding generated locally.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setStatus('Embedding could not be generated.');
    } finally {
      setBusy(false);
    }
  }

  const searchGeneration = useRef(0);
  function resetResults() {
    searchGeneration.current++;
    setIsSearching(false);
    setSearchResults([]);
    setSearchLatency(null);
    setSelectedItem(null);
  }

  // --- Semantic Cosine Search Execution ---
  async function handleSearch() {
    if (!client.current || !searchQuery.trim()) return;
    const generation = ++searchGeneration.current;
    setIsSearching(true);
    try {
      const queryEmb = await client.current.embed(searchQuery.trim());
      const { results, searchLatencyMs } = await searchEngine.search(
        queryEmb.vector,
        {
          topK: 10,
          minScore: 0.05,
        },
      );
      if (generation !== searchGeneration.current) return;
      setSearchResults(results);
      setSearchLatency(searchLatencyMs);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (generation === searchGeneration.current) setIsSearching(false);
    }
  }

  // --- Layout Reorganization: UMAP & Spring Physics Worker ---
  async function handleReorganizeMap() {
    if (canvasItems.length === 0) return;
    setIsReorganizing(true);
    try {
      const vectorMap = documentVectors(await db.listQuantizedVectors());

      const layoutInputs = canvasItems.map((item) => ({
        id: item.id,
        vector:
          vectorMap.get(item.id) ?? new Float32Array(EMBEDDING_DIMENSIONS),
        pinned: item.pinned,
        position: item.position,
      }));

      const newPositions = await layoutClient.computeLayout(layoutInputs, {
        canvasWidth: 1400,
        canvasHeight: 900,
        iterations: 80,
      });

      for (const [id, pos] of Object.entries(newPositions)) {
        await db.updateCanvasItem(id, { position: pos });
      }

      await refreshWorkspace();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsReorganizing(false);
    }
  }

  // --- Ingestion Pipeline: Parse -> Chunk -> Embed -> Quantize -> Store ---
  async function processAndSaveDocument(
    doc: ExtractedDocument,
    snapshotUrl?: string,
    mode: 'lightweight' | 'deep' = 'lightweight',
  ) {
    if (!client.current) throw new Error('Embedding engine client not ready.');

    const previous =
      doc.sourceType === 'webpage'
        ? matchingPage(await db.listCanvasItems(), doc.sourceUrl)
        : undefined;
    if (
      previous &&
      !window.confirm(
        'This page is already saved. Update its content and search index? Its position and pin will be kept.',
      )
    ) {
      setCaptureStatus('Already on your map. The saved page is unchanged.');
      return false;
    }
    const outcome = await saveSource(
      client.current,
      doc,
      mode,
      snapshotUrl,
      previous?.id,
    );
    if (outcome === 'duplicate') {
      setCaptureStatus('This page is already on your map.');
      await refreshWorkspace();
      return false;
    }
    if (previous) resetResults();
    setIndexRevision((n) => n + 1);
    await refreshWorkspace();
    return true;
  }

  // --- Manual Ingestion Handler ---
  async function handleManualImport() {
    setBusy(true);
    setCaptureStatus('Indexing your source…');
    try {
      let doc: ExtractedDocument;
      if (importType === 'markdown') {
        doc = extractMarkdown(importContent, {
          defaultTitle: importTitle || undefined,
          sourceUrl: importUrl || undefined,
        });
      } else if (importType === 'webpage') {
        doc = extractWebpageFromHtml(importContent, {
          fallbackTitle: importTitle || undefined,
          url: importUrl || undefined,
        });
      } else if (importType === 'snippet') {
        doc = extractSnippet(importContent, {
          title: importTitle || undefined,
          sourceUrl: importUrl.trim() || undefined,
        });
      } else {
        throw new Error('Please select a PDF file using the file selector.');
      }

      if (!(await processAndSaveDocument(doc, undefined, importMode))) return;
      setCaptureStatus(
        `Successfully saved "${doc.title}" to Meridian workspace.`,
      );
      setImportContent('');
      setImportTitle('');
      setImportUrl('');
    } catch (err) {
      setCaptureStatus(
        `Import failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setBusy(false);
    }
  }

  // --- PDF Ingestion Handler ---
  async function handlePdfUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;

    setBusy(true);
    setCaptureStatus(`Reading PDF: ${file.name}…`);
    try {
      const arrayBuffer = await file.arrayBuffer();
      const doc = await extractPdfFromBuffer(arrayBuffer, {
        fallbackTitle: file.name.replace(/\.[^/.]+$/, ''),
        sourceUrl: file.name,
      });

      if (!(await processAndSaveDocument(doc, undefined, importMode))) return;
      setCaptureStatus(
        `Successfully parsed PDF "${doc.title}" (${doc.blocks.length} blocks).`,
      );
    } catch (err) {
      setCaptureStatus(
        `PDF parsing failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setBusy(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  // Helper: Resilient webpage HTML fetcher handling CORS via Wikipedia REST API and Background Worker
  async function fetchWebpageHtml(
    rawUrl: string,
  ): Promise<{ html: string; title?: string }> {
    let url = rawUrl.trim();
    if (
      !/^https?:\/\//i.test(url) &&
      (url.includes('.') || url.startsWith('localhost'))
    ) {
      url = `https://${url}`;
    }

    // 1. Wikipedia REST API optimization (open CORS with access-control-allow-origin: *)
    const wikiMatch = url.match(
      /^https?:\/\/([a-z0-9_-]+)\.wikipedia\.org\/wiki\/([^#?]+)/i,
    );
    if (wikiMatch) {
      const lang = wikiMatch[1];
      const pageTitle = wikiMatch[2];
      const apiUrl = `https://${lang}.wikipedia.org/api/rest_v1/page/html/${encodeURIComponent(decodeURIComponent(pageTitle))}`;
      try {
        // Standard GET without custom headers avoids preflight OPTIONS blocking
        const res = await fetch(apiUrl);
        if (res.ok) {
          const html = await res.text();
          const cleanTitle = decodeURIComponent(pageTitle).replace(/_/g, ' ');
          return { html, title: cleanTitle };
        }
      } catch {
        // Fallback to service worker
      }
    }

    // 2. Background Service Worker fetch (uses MV3 host_permissions for cross-origin bypass)
    if (
      typeof chrome !== 'undefined' &&
      chrome.runtime &&
      chrome.runtime.sendMessage
    ) {
      try {
        const response = await new Promise<any>((resolve, reject) => {
          chrome.runtime.sendMessage({ type: 'fetch-url', url }, (res) => {
            if (chrome.runtime.lastError)
              reject(new Error(chrome.runtime.lastError.message));
            else resolve(res);
          });
        });
        if (response && response.success && response.html) {
          return { html: response.html };
        }
      } catch {
        // Fallback to direct fetch
      }
    }

    // 3. Fallback direct fetch (for CORS-enabled endpoints)
    try {
      const res = await fetch(url);
      if (!res.ok)
        throw new Error(`HTTP error ${res.status}: ${res.statusText}`);
      const html = await res.text();
      return { html };
    } catch {
      throw new Error(
        `Unable to fetch ${url}. Please ensure the extension is reloaded at chrome://extensions and this tab refreshed.`,
      );
    }
  }

  async function captureTargetTabDirectly(requestedUrl?: string) {
    // A pasted address must identify this exact tab. Topic and duplicate
    // matching can be more permissive about tracking parameters and anchors.
    const key = requestedUrl ? new URL(requestedUrl).href : undefined;
    const tabs = await chrome.tabs.query({ currentWindow: true });
    const candidates = tabs.filter((tab) => {
      const url = sourceUrl(tab.url);
      return tab.id != null && url && (!key || key === tab.url);
    });
    candidates.sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0));
    const target = candidates[0];
    if (!target?.id) return;
    const [result] = await chrome.scripting.executeScript({
      target: { tabId: target.id },
      func: () => ({
        html: document.documentElement.outerHTML,
        url: location.href,
        title: document.title,
      }),
    });
    const page = result?.result;
    if (!page?.html || page.url !== target.url) return;
    return { ...page, snapshotUrl: await capturePreview(target.id, page.url) };
  }

  async function handleTabCapture() {
    setBusy(true);
    setCaptureStatus('Extracting content from web page…');
    try {
      let url = captureUrl.trim();
      if (url && !/^https?:\/\//i.test(url)) {
        if (!/^[^\s/:]+\.[^\s/:]+|^localhost(?:[:/]|$)/i.test(url)) {
          throw new Error('Enter a valid web address.');
        }
        url = 'https://' + url;
      }
      if (url && !sourceUrl(url)) throw new Error('Enter a valid web address.');
      let capturedData = await captureTargetTabDirectly(url).catch(
        () => undefined,
      );
      if (!capturedData) {
        if (!url)
          throw new Error(
            'No accessible web page found. Open a page or paste its address.',
          );
        setCaptureStatus('Fetching content from ' + url + '…');
        const { html, title } = await fetchWebpageHtml(url);
        capturedData = {
          html,
          title: title || url,
          url,
          snapshotUrl: undefined,
        };
      }
      const doc = extractWebpageFromHtml(capturedData.html, {
        url: capturedData.url,
        fallbackTitle: capturedData.title,
      });

      if (
        !(await processAndSaveDocument(
          doc,
          capturedData.snapshotUrl,
          importMode,
        ))
      )
        return;
      setCaptureStatus(`Successfully captured and indexed "${doc.title}"`);
      setCaptureUrl('');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (
        msg.includes('Extension context invalidated') ||
        msg.includes('Receiving end does not exist') ||
        msg.includes('Could not establish connection')
      ) {
        setCaptureStatus(
          'Extension was recently reloaded in Chrome. Please refresh this tab (Cmd+R or F5) to reconnect.',
        );
      } else {
        setCaptureStatus(`Capture failed: ${msg}`);
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleItemMove(id: string, target: { x: number; y: number }) {
    const pos = freePosition(
      target,
      canvasItems.filter((item) => item.id !== id).map((item) => item.position),
    );
    await db.updateCanvasItem(id, { position: pos });
    setCanvasItems((prev) =>
      prev.map((it) => (it.id === id ? { ...it, position: pos } : it)),
    );
  }

  async function togglePin(item: CanvasItem) {
    await withWorkspaceLock(() =>
      db.updateCanvasItem(item.id, { pinned: !item.pinned }),
    );
    await refreshWorkspace();
  }

  async function deleteItem(id: string) {
    if (!window.confirm('Delete this source and its indexed passages?')) return;
    try {
      await withWorkspaceLock(async () => {
        await snapshotStore.removeFiles(id);
        await db.deleteDocument(id);
      });
      resetResults();
      await refreshWorkspace();
    } catch {
      setError('Could not finish deleting this source. Please try again.');
    }
  }

  async function clearWorkspace() {
    if (
      !window.confirm(
        'Delete all sources, indexed passages and previews? This cannot be undone.',
      )
    )
      return;
    setBusy(true);
    try {
      await withWorkspaceLock(async () => {
        await snapshotStore.removeFiles();
        await db.clearWorkspace();
      });
      resetResults();
      await refreshWorkspace();
      setCaptureStatus('All sources, indexed passages and previews deleted.');
    } catch {
      setError('Could not finish deleting workspace data. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  // --- Workspace JSON Import Handler ---
  async function handleWorkspaceFileImport(
    e: React.ChangeEvent<HTMLInputElement>,
  ) {
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      setBusy(true);
      setError('');
      setCaptureStatus('');
      const textData = await file.text();
      const res = await importWorkspaceJson(textData);
      resetResults();
      setIndexRevision((n) => n + 1);
      setCaptureStatus(
        `Restored ${res.documentsRestored} ${res.documentsRestored === 1 ? 'document' : 'documents'}.` +
          (res.needsIndex
            ? ' Rebuild the search index to include sources without vectors.'
            : ''),
      );
      await refreshWorkspace();
    } catch (err) {
      setError(
        `Workspace import failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setBusy(false);
      if (importFileRef.current) importFileRef.current.value = '';
    }
  }

  async function handleRebuild() {
    if (!client.current || busy) return;
    setBusy(true);
    setError('');
    try {
      await rebuildIndex(client.current, setCaptureStatus);
      resetResults();
      setIndexRevision((n) => n + 1);
      await refreshWorkspace();
      setCaptureStatus(
        'Search index rebuilt. Your map and pins are unchanged.',
      );
    } catch (err) {
      setCaptureStatus('');
      setError(
        'Rebuild failed. Your previous index is intact. ' +
          (err instanceof Error ? err.message : ''),
      );
    } finally {
      setBusy(false);
    }
  }

  async function handlePurgeSnapshots() {
    try {
      const count = await purgePreviews();
      await refreshWorkspace();
      setCaptureStatus(`Removed ${count} unpinned previews older than 7 days.`);
    } catch {
      setError('Could not remove old previews. Try again.');
    }
  }

  async function purgePreviews() {
    return withWorkspaceLock(async () => {
      const cards = await db.listCanvasItems();
      return snapshotStore.purgeOldSnapshots(
        new Set(cards.filter((i) => i.pinned).map((i) => i.id)),
      );
    });
  }

  async function downloadWorkspace(exportFile: () => Promise<string>) {
    try {
      await exportFile();
    } catch {
      setError(
        'Could not create the file. Check available storage and try again.',
      );
    }
  }

  const [page, setPage] = useState('canvas');
  const [filter, setFilter] = useState('All sources');
  const [compact, setCompact] = useState(false);
  const deck = useRef<HTMLDivElement>(null);
  const query = useRef<HTMLInputElement>(null);
  const pinned = canvasItems.filter((i) => i.pinned);
  const visible = canvasItems.filter(
    (i) =>
      filter === 'All sources' ||
      (filter === 'Pinned' ? i.pinned : i.sourceType === filter),
  );
  const pages = [
    'canvas',
    'library',
    'search',
    'ingestion',
    'export',
    'diagnostic',
  ];
  function go(id: string) {
    const target = document.getElementById(id + '-section')!;
    deck.current!.scrollTop = target.offsetTop;
    target.scrollTop = 0;
    setPage(id);
    if (!busy) setCaptureStatus('');
  }
  function library(kind: string) {
    setFilter(kind);
    go('library');
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        (e.metaKey || e.ctrlKey) &&
        e.key.toLowerCase() === 'k' &&
        !document.querySelector('dialog[open]')
      ) {
        e.preventDefault();
        query.current?.focus();
        query.current?.select();
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  useEffect(() => {
    if (!captureStatus || busy || !captureStatus.startsWith('Successfully'))
      return;
    const timer = window.setTimeout(() => setCaptureStatus(''), 8000);
    return () => window.clearTimeout(timer);
  }, [captureStatus, busy]);
  const submit = () => {
    if (isSearching || !searchQuery.trim()) return;
    setCaptureStatus('');
    setError('');
    setSearchResults([]);
    setSearchLatency(null);
    go('search');
    void handleSearch();
  };
  const add = () => {
    setCaptureStatus('');
    go('ingestion');
  };
  return (
    <main className={compact ? 'compact' : ''}>
      <aside>
        <div className="wordmark">
          <svg viewBox="0 0 36 36" aria-hidden="true">
            <circle cx="18" cy="18" r="16" />
            <ellipse
              cx="18"
              cy="18"
              rx="9"
              ry="16"
              transform="rotate(28 18 18)"
            />
            <path d="M2 18h32M10 34L26 2" />
          </svg>
          <span>Meridian</span>
        </div>
        <nav aria-label="Workspace">
          <button
            title="Research map"
            aria-current={page === 'canvas'}
            onClick={() => go('canvas')}
          >
            <MapIcon />
            <span>Research map</span>
          </button>
          <button
            title="All sources"
            aria-current={page === 'library' && filter === 'All sources'}
            onClick={() => library('All sources')}
          >
            <Library />
            <span>All sources</span>
            <small className="stats-value">{stats.documentsCount}</small>
          </button>
          <button
            title="Pinned"
            aria-current={page === 'library' && filter === 'Pinned'}
            onClick={() => library('Pinned')}
          >
            <Pin />
            <span>Pinned</span>
            <small>{pinned.length}</small>
          </button>
        </nav>
        <nav className="types" aria-label="Source types">
          <p>Source types</p>
          {(['webpage', 'pdf', 'markdown', 'snippet'] as const).map((kind) => (
            <button
              key={kind}
              title={kind}
              aria-current={page === 'library' && filter === kind}
              onClick={() => library(kind)}
            >
              <Source kind={kind} />
              <small>
                {canvasItems.filter((i) => i.sourceType === kind).length}
              </small>
            </button>
          ))}
        </nav>
        <nav className="below" aria-label="Tools">
          <button
            title="Import and export"
            aria-current={page === 'export'}
            onClick={() => go('export')}
          >
            <Archive />
            <span>Import &amp; export</span>
          </button>
          <button
            title="Model settings"
            aria-current={page === 'diagnostic'}
            onClick={() => go('diagnostic')}
          >
            <Settings2 />
            <span>Model settings</span>
          </button>
          <div className="local">
            <HardDrive />
            <span>Stored on this device</span>
          </div>
        </nav>
      </aside>
      <div className="space">
        <header>
          <button
            className="collapse"
            aria-label="Toggle sidebar"
            onClick={() => setCompact(!compact)}
          >
            <PanelLeft />
          </button>
          <div className="lookup">
            <Search />
            <input
              ref={query}
              aria-label="Search your sources"
              placeholder="Ask or search by concept…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') submit();
                if (e.key === 'Escape') {
                  e.currentTarget.blur();
                  go('canvas');
                }
              }}
            />
            <button
              title="Search Intent"
              aria-label="Search Intent"
              onClick={submit}
              disabled={isSearching || !searchQuery.trim()}
            >
              {searchQuery ? <CornerDownLeft /> : <kbd>⌘ K</kbd>}
            </button>
          </div>
          <button className="primary" aria-label="Add source" onClick={add}>
            <Plus />
            <span>Add source</span>
          </button>
        </header>
        {captureStatus && (
          <div className="notice" role="status" data-testid="capture-status">
            {captureStatus}
            <button
              onClick={() => {
                setCaptureStatus('');
                go('canvas');
              }}
            >
              View map
            </button>
            <button
              aria-label="Dismiss notification"
              onClick={() => setCaptureStatus('')}
            >
              <X />
            </button>
          </div>
        )}
        {error && (
          <div role="alert">
            {error}
            <button aria-label="Dismiss" onClick={() => setError('')}>
              <X />
            </button>
          </div>
        )}
        <div
          className="deck"
          ref={deck}
          onScroll={(e) => {
            const el = e.currentTarget;
            setPage(
              pages[Math.round(el.scrollTop / el.clientHeight)] ?? 'canvas',
            );
          }}
        >
          <section id="canvas-section" aria-labelledby="canvas-heading">
            <div className="maphead">
              <h1 id="canvas-heading" aria-label="Spatial Knowledge Engine">
                Research map
              </h1>
              <button
                className="source-count"
                title="View source list"
                aria-label={`View source list, ${canvasItems.length} ${canvasItems.length === 1 ? 'source' : 'sources'}`}
                onClick={() => library('All sources')}
              >
                <List />
                {canvasItems.length}
                <span>{canvasItems.length === 1 ? 'source' : 'sources'}</span>
              </button>
              {canvasItems.length >= 2 && <TopicControls graph={graph} />}
            </div>
            {loading ? (
              <div className="blank" role="status">
                Opening workspace…
              </div>
            ) : canvasItems.length === 0 ? (
              <div className="blank">
                <Landscape />
                <h2>Start your research map</h2>
                <p>
                  Save a tab, paper or note, then arrange your sources by topic
                  or search them by meaning.
                </p>
                <button className="primary" onClick={add}>
                  <Plus />
                  Add your first source
                </button>
                <button className="plain" onClick={() => go('export')}>
                  Import a workspace
                </button>
              </div>
            ) : (
              <SpatialCanvas
                items={canvasItems}
                graph={graph}
                onShowRelated={(item) =>
                  setSelectedItem({ ...item, showRelated: true })
                }
                onItemMove={handleItemMove}
                onItemPin={togglePin}
                onItemSelect={setSelectedItem}
                onReorganize={handleReorganizeMap}
                isReorganizing={isReorganizing}
              />
            )}
          </section>
          <section id="library-section">
            <div className="sheet">
              <h2>
                {filter === 'webpage'
                  ? 'Web pages'
                  : filter === 'pdf'
                    ? 'PDFs'
                    : filter === 'snippet'
                      ? 'Snippets'
                      : filter === 'markdown'
                        ? 'Markdown'
                        : filter}
              </h2>
              {!visible.length && (
                <p>
                  {filter === 'Pinned'
                    ? 'Pin a source on the map to keep it here.'
                    : 'No sources here yet.'}
                </p>
              )}
              {visible.map((item) => (
                <div className="canvas-card" key={item.id}>
                  <button className="row" onClick={() => setSelectedItem(item)}>
                    <Source kind={item.sourceType} />
                    <h4>{item.title}</h4>
                    <span>{item.excerpt}</span>
                  </button>
                  {item.pinned && <span className="sr">📌 Pinned</span>}
                  <button
                    aria-label={item.pinned ? 'Unpin' : '📌 Pin'}
                    aria-pressed={item.pinned}
                    onClick={() => togglePin(item)}
                  >
                    <Pin fill={item.pinned ? 'currentColor' : 'none'} />
                  </button>
                  <button
                    aria-label={'Delete ' + item.title}
                    onClick={() => deleteItem(item.id)}
                  >
                    <Trash2 />
                  </button>
                </div>
              ))}
            </div>
          </section>
          <section id="search-section" aria-labelledby="search-heading">
            <div className="sheet">
              <h2 id="search-heading">Search results</h2>
              <p role="status">
                {isSearching
                  ? 'Searching your sources…'
                  : searchLatency === null
                    ? 'Enter a question in the search field.'
                    : searchResults.length
                      ? searchResults.length +
                        (searchResults.length === 1
                          ? ' match in '
                          : ' matches in ') +
                        searchLatency.toFixed(1) +
                        ' ms'
                      : 'No matches. Try different words or add another source.'}
              </p>
              {searchResults.length > 0 && (
                <div className="search-results-grid">
                  {searchResults.map((res) => (
                    <article
                      tabIndex={0}
                      role="button"
                      onKeyDown={(e) => {
                        if (
                          e.target === e.currentTarget &&
                          (e.key === 'Enter' || e.key === ' ')
                        ) {
                          e.preventDefault();
                          e.currentTarget.click();
                        }
                      }}
                      key={res.documentId}
                      className="search-result-card"
                      style={{ cursor: 'pointer' }}
                      onClick={() => {
                        const matchItem = canvasItems.find(
                          (i) => i.id === res.documentId,
                        );
                        if (matchItem)
                          setSelectedItem({
                            ...matchItem,
                            chunkId: res.chunkId,
                          });
                      }}
                    >
                      <div className="card-header">
                        <h4 style={{ margin: 0 }}>{res.title}</h4>
                        <span className="score-badge">
                          Cosine: {res.score.toFixed(4)}
                        </span>
                      </div>
                      {res.heading && (
                        <p className="hint" style={{ margin: '4px 0' }}>
                          Under: <em>{res.heading}</em>
                        </p>
                      )}
                      {res.bestChunkText && (
                        <div className="match-excerpt">
                          "{res.bestChunkText}"
                        </div>
                      )}
                      {res.sourceUrl && /^https?:\/\//i.test(res.sourceUrl) && (
                        <p className="hint" style={{ marginTop: '8px' }}>
                          Source:{' '}
                          <a
                            onClick={(e) => e.stopPropagation()}
                            href={res.sourceUrl}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {res.sourceUrl}
                          </a>
                        </p>
                      )}
                    </article>
                  ))}
                </div>
              )}
            </div>
          </section>

          {/* SECTION 3: INGESTION STATION */}
          <section id="ingestion-section" aria-labelledby="capture-heading">
            <div className="sheet capture">
              <h2 id="capture-heading">Add source</h2>
              <p className="hint">
                Paste a web address or leave the field blank to capture your
                most recently visited web tab in this window.
              </p>

              <div
                style={{
                  margin: '16px 0',
                  display: 'flex',
                  gap: '10px',
                  flexWrap: 'wrap',
                }}
              >
                <input
                  type="text"
                  placeholder="https://example.org/article"
                  id="capture-url"
                  value={captureUrl}
                  onChange={(e) => setCaptureUrl(e.target.value)}
                  aria-label="Web address"
                  style={{ flex: '1 1 260px' }}
                />
                <button
                  aria-label={
                    captureUrl.trim()
                      ? '🌐 Capture from URL'
                      : '🌐 Capture Active Browser Tab'
                  }
                  onClick={() => void handleTabCapture()}
                  disabled={busy}
                >
                  <Globe />{' '}
                  {captureUrl.trim() ? 'Capture from URL' : 'Capture tab'}
                </button>
              </div>

              <hr style={{ margin: '24px 0', borderColor: '#e9ecef' }} />

              <h3>Import a document</h3>
              <div className="pair">
                <div>
                  <label htmlFor="import-type">Format</label>
                  <select
                    id="import-type"
                    value={importType}
                    onChange={(e) =>
                      setImportType(
                        e.target.value as
                          'markdown' | 'webpage' | 'snippet' | 'pdf',
                      )
                    }
                  >
                    <option value="markdown">Markdown Document (.md)</option>
                    <option value="webpage">Webpage Raw HTML</option>
                    <option value="pdf">Research Paper PDF (.pdf)</option>
                    <option value="snippet">Code / Text Snippet</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="import-mode">Indexing</label>
                  <select
                    id="import-mode"
                    value={importMode}
                    onChange={(e) =>
                      setImportMode(e.target.value as 'lightweight' | 'deep')
                    }
                  >
                    <option value="lightweight">Lightweight · Document</option>
                    <option value="deep">Deep Focus · Passages</option>
                  </select>
                </div>
              </div>
              {importType === 'pdf' ? (
                <div style={{ marginTop: '16px' }}>
                  <label htmlFor="pdf-upload">Upload Local PDF Document</label>
                  <input
                    id="pdf-upload"
                    ref={fileInputRef}
                    type="file"
                    accept=".pdf,application/pdf"
                    onChange={(e) => void handlePdfUpload(e)}
                    disabled={busy}
                  />
                  <p className="hint">
                    Preserves 1-based page numbers and segments text blocks
                    automatically.
                  </p>
                </div>
              ) : (
                <>
                  <label htmlFor="import-title">Title (optional)</label>
                  <input
                    id="import-title"
                    type="text"
                    placeholder="e.g., Attention Is All You Need"
                    value={importTitle}
                    onChange={(e) => {
                      setImportTitle(e.target.value);
                      if (!busy) setCaptureStatus('');
                    }}
                  />

                  <label htmlFor="import-url">Source URL (optional)</label>
                  <input
                    id="import-url"
                    type="text"
                    placeholder="e.g., https://arxiv.org/abs/1706.03762"
                    value={importUrl}
                    onChange={(e) => setImportUrl(e.target.value)}
                  />

                  <label htmlFor="import-content">Text</label>
                  <textarea
                    id="import-content"
                    rows={4}
                    placeholder="Paste raw Markdown, HTML, or code snippet here…"
                    value={importContent}
                    onChange={(e) => setImportContent(e.target.value)}
                  />

                  <div style={{ marginTop: '16px' }}>
                    <button
                      aria-label="Ingest Document"
                      onClick={() => void handleManualImport()}
                      disabled={busy || !importContent.trim()}
                    >
                      {busy ? 'Saving…' : 'Save source'}
                    </button>
                  </div>
                </>
              )}
            </div>
          </section>

          {/* SECTION 4: EXPORT, IMPORT & STORAGE POLICIES */}
          <section id="export-section" aria-labelledby="export-heading">
            <div className="sheet">
              <h2 id="export-heading">Import &amp; export</h2>
              <p className="hint">
                Back up your sources and map as JSON, or save a copy for offline
                reading as HTML. Importing JSON updates matching source IDs and
                keeps other sources.
              </p>

              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '16px',
                  marginTop: '16px',
                }}
              >
                <div>
                  <h3 style={{ marginBottom: 12 }}>Workspace files</h3>
                  <div
                    style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}
                  >
                    <button
                      onClick={() =>
                        void downloadWorkspace(exportWorkspaceJson)
                      }
                    >
                      Export Workspace JSON
                    </button>
                    <button
                      onClick={() =>
                        void downloadWorkspace(exportStandaloneHtml)
                      }
                    >
                      Export Standalone HTML Archive
                    </button>
                    <label
                      className="button secondary"
                      style={{
                        margin: 0,
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                      }}
                    >
                      Import Workspace JSON
                      <input
                        ref={importFileRef}
                        disabled={busy}
                        type="file"
                        accept=".json,application/json"
                        className="sr"
                        onChange={(e) => void handleWorkspaceFileImport(e)}
                      />
                    </label>
                  </div>
                </div>

                <hr style={{ borderColor: '#e9ecef', margin: '16px 0' }} />

                <div>
                  <h3>Local storage</h3>
                  <p className="hint">
                    {stats.documentsCount}{' '}
                    {stats.documentsCount === 1 ? 'source' : 'sources'},{' '}
                    {stats.embeddingsCount}{' '}
                    {stats.embeddingsCount === 1 ? 'vector' : 'vectors'}.{' '}
                    {stats.usage != null &&
                      stats.quota != null &&
                      `Using about ${(stats.usage / 1048576).toFixed(2)} MB of ${(stats.quota / 1073741824).toFixed(1)} GB of local storage. `}
                    Unpinned previews older than 7 days are removed when the
                    workspace opens. Pinned previews are kept.
                  </p>
                  <div style={{ display: 'flex', gap: '12px' }}>
                    <button
                      disabled={busy || !canvasItems.length}
                      onClick={() => void handleRebuild()}
                    >
                      Rebuild search index
                    </button>
                    <button
                      className="secondary"
                      disabled={busy}
                      onClick={() => void handlePurgeSnapshots()}
                    >
                      Remove old previews
                    </button>
                    <button
                      className="danger"
                      disabled={busy}
                      onClick={() => void clearWorkspace()}
                    >
                      Delete workspace data
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </section>

          <section id="diagnostic-section" aria-labelledby="diagnostic-title">
            <div className="sheet">
              <h2 id="diagnostic-title">Embedding diagnostic</h2>
              <p>
                MiniLM runs locally and produces 384 dimensions per embedding.
              </p>
              <label htmlFor="text">Text to embed</label>
              <textarea
                id="text"
                rows={4}
                maxLength={MAX_INPUT_CHARACTERS}
                value={text}
                onChange={(event) => setText(event.target.value)}
                disabled={busy}
              />
              <p className="hint">
                Use a short sample. The model may truncate longer inputs.
              </p>
              <button
                onClick={() => void runDiagnostic()}
                disabled={busy || !text.trim()}
              >
                {busy ? 'Generating…' : 'Generate embedding'}
              </button>
              <p role="status" data-testid="diagnostic-status">
                {status}
              </p>
              {result && (
                <div data-testid="embedding-result">
                  <dl>
                    <div>
                      <dt>Dimensions</dt>
                      <dd data-testid="dimensions">{result.dimensions}</dd>
                    </div>
                    <div>
                      <dt>Backend</dt>
                      <dd>{result.backend}</dd>
                    </div>
                    <div>
                      <dt>Elapsed</dt>
                      <dd>{result.elapsedMs.toFixed(1)} ms</dd>
                    </div>
                    <div>
                      <dt>Vector norm</dt>
                      <dd>{Math.hypot(...result.vector).toFixed(6)}</dd>
                    </div>
                  </dl>
                  <details>
                    <summary>Inspect all vector values</summary>
                    <pre data-testid="vector">
                      {JSON.stringify(Array.from(result.vector), null, 2)}
                    </pre>
                  </details>
                </div>
              )}
            </div>
          </section>
        </div>
      </div>
      {/* Slide-over Passage Inspector */}
      {selectedItem && (
        <PassageInspector
          key={selectedItem.id}
          graph={graph}
          startRelated={selectedItem.showRelated}
          matchedChunkId={selectedItem.chunkId}
          onSelect={setSelectedItem}
          item={
            canvasItems.find((i) => i.id === selectedItem.id) ?? selectedItem
          }
          onClose={() => setSelectedItem(null)}
          onTogglePin={togglePin}
          onDelete={deleteItem}
        />
      )}
    </main>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
