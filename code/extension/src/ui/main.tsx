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
import { saveSource } from '../storage/save-source';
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
    (CanvasItem & { showRelated?: boolean }) | null
  >(null);
  const [indexRevision, setIndexRevision] = useState(0);
  const graph = useTopicLinks(canvasItems, indexRevision);
  const [isReorganizing, setIsReorganizing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [stats, setStats] = useState({
    documentsCount: 0,
    canvasItemsCount: 0,
    embeddingsCount: 0,
    estimatedSavedBytes: 0,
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
        const pinned = new Set(
          items.filter((item) => item.pinned).map((item) => item.id),
        );
        await snapshotStore
          .purgeOldSnapshots(pinned)
          .catch(() =>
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

  // --- Semantic Cosine Search Execution ---
  async function handleSearch() {
    if (!client.current || !searchQuery.trim()) return;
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
      setSearchResults(results);
      setSearchLatency(searchLatencyMs);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsSearching(false);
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

    await saveSource(client.current, doc, mode, snapshotUrl);
    await refreshWorkspace();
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
        });
      } else {
        throw new Error('Please select a PDF file using the file selector.');
      }

      await processAndSaveDocument(doc, undefined, importMode);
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

      await processAndSaveDocument(doc, undefined, importMode);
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
      /https?:\/\/([a-z0-9_-]+)\.wikipedia\.org\/wiki\/([^#?]+)/i,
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

  // Helper: Direct capture from extension page without background messaging dependency
  async function captureTargetTabDirectly(requestedUrl?: string): Promise<{
    html: string;
    url: string;
    title: string;
    snapshotUrl?: string;
  }> {
    if (typeof chrome === 'undefined' || !chrome.tabs) {
      throw new Error('Chrome extension tabs API is not available.');
    }

    const currentTab = (await chrome.tabs.getCurrent?.()) || null;
    const allTabs = await chrome.tabs.query({});

    // Filter out our own Meridian extension tab and internal browser system URLs
    const candidateTabs = allTabs.filter((t) => {
      if (currentTab && t.id === currentTab.id) return false;
      const url = t.url || t.pendingUrl;
      if (
        url &&
        (url.startsWith('chrome://') ||
          url.startsWith('chrome-extension://') ||
          url.startsWith('devtools://') ||
          url.startsWith('about:') ||
          url.startsWith('edge://'))
      ) {
        return false;
      }
      return true;
    });

    if (candidateTabs.length === 0) {
      throw new Error(
        'No open web page found in browser tabs. You can also paste the URL directly into the URL field above.',
      );
    }

    // If a specific URL was requested, prioritize the open tab that matches that URL
    if (requestedUrl) {
      const cleanReq = requestedUrl
        .toLowerCase()
        .replace(/^https?:\/\//, '')
        .replace(/\/$/, '');
      candidateTabs.sort((a, b) => {
        const uA = (a.url || a.pendingUrl || '').toLowerCase();
        const uB = (b.url || b.pendingUrl || '').toLowerCase();
        const matchA =
          uA.includes(cleanReq) ||
          (cleanReq.includes('wikipedia.org/wiki/') &&
            uA.includes(cleanReq.split('wikipedia.org/wiki/')[1] || ''));
        const matchB =
          uB.includes(cleanReq) ||
          (cleanReq.includes('wikipedia.org/wiki/') &&
            uB.includes(cleanReq.split('wikipedia.org/wiki/')[1] || ''));
        if (matchA && !matchB) return -1;
        if (!matchA && matchB) return 1;
        return 0;
      });
    } else {
      // Prioritize active tab in other windows or highest lastAccessed
      candidateTabs.sort((a, b) => {
        if (a.active && !b.active) return -1;
        if (!a.active && b.active) return 1;
        return (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0);
      });
    }

    // Try candidate tabs to extract DOM
    let extracted: {
      html: string;
      url: string;
      title: string;
      snapshotUrl?: string;
    } | null = null;
    let lastError: Error | null = null;

    for (const targetTab of candidateTabs) {
      if (!targetTab.id) continue;
      try {
        let snapshotUrl: string | undefined;
        if (chrome.tabs.captureVisibleTab && targetTab.windowId) {
          try {
            snapshotUrl = await chrome.tabs.captureVisibleTab(
              targetTab.windowId,
              { format: 'png' },
            );
          } catch {
            // non-fatal
          }
        }

        if (chrome.scripting && chrome.scripting.executeScript) {
          const results = await chrome.scripting.executeScript({
            target: { tabId: targetTab.id },
            func: () => ({
              html: document.documentElement.outerHTML,
              url: window.location.href,
              title: document.title,
            }),
          });

          const pageData = results[0]?.result;
          if (pageData && pageData.html) {
            extracted = {
              html: pageData.html,
              url: pageData.url || targetTab.url || '',
              title: pageData.title || targetTab.title || 'Untitled Web Page',
              snapshotUrl,
            };
            break;
          }
        }
      } catch (tabErr) {
        lastError =
          tabErr instanceof Error ? tabErr : new Error(String(tabErr));
      }
    }

    if (!extracted) {
      // If scripting injection was blocked on the tab, but the tab has a valid http/https url:
      const tabWithUrl = candidateTabs.find((t) => {
        const u = t.url || t.pendingUrl;
        return u && /^https?:\/\//i.test(u);
      });
      if (tabWithUrl) {
        const tabUrl = tabWithUrl.url || tabWithUrl.pendingUrl || '';
        const fetched = await fetchWebpageHtml(tabUrl);
        return {
          html: fetched.html,
          url: tabUrl,
          title: tabWithUrl.title || fetched.title || 'Untitled Web Page',
        };
      }
      throw (
        lastError ||
        new Error(
          'Could not extract content from open tabs. You can paste the URL directly into the URL field.',
        )
      );
    }

    return extracted;
  }

  // --- Browser Extension Tab Capture Handler ---
  async function handleTabCapture() {
    setBusy(true);
    setCaptureStatus('Extracting content from web page…');
    try {
      let capturedData: {
        html: string;
        url: string;
        title: string;
        snapshotUrl?: string;
      } | null = null;

      let trimmedUrl = captureUrl.trim();
      if (
        trimmedUrl &&
        !/^https?:\/\//i.test(trimmedUrl) &&
        (trimmedUrl.includes('.') || trimmedUrl.startsWith('localhost'))
      ) {
        trimmedUrl = `https://${trimmedUrl}`;
      }

      // Step 1: If tab is already open in browser, extract DOM directly (instant, zero network, zero CORS)
      if (typeof chrome !== 'undefined' && chrome.tabs) {
        try {
          capturedData = await captureTargetTabDirectly(
            trimmedUrl || undefined,
          );
        } catch {
          // Tab direct capture fallback below
        }
      }

      // Step 2: If not extracted from an open tab, fetch via Wikipedia REST / background service worker
      if (!capturedData) {
        if (trimmedUrl && /^https?:\/\//i.test(trimmedUrl)) {
          setCaptureStatus(`Fetching content from ${trimmedUrl}…`);
          const { html, title } = await fetchWebpageHtml(trimmedUrl);
          capturedData = {
            html,
            url: trimmedUrl,
            title: importTitle || title || trimmedUrl,
          };
        } else {
          // Fallback to background worker active tab capture
          if (
            typeof chrome !== 'undefined' &&
            chrome.runtime &&
            chrome.runtime.sendMessage
          ) {
            const response = await new Promise<any>((resolve, reject) => {
              chrome.runtime.sendMessage(
                { type: 'capture-active-tab', mode: importMode },
                (res) => {
                  if (chrome.runtime.lastError) {
                    reject(new Error(chrome.runtime.lastError.message));
                  } else {
                    resolve(res);
                  }
                },
              );
            });

            if (response && response.success) {
              capturedData = response;
            } else {
              throw new Error(
                response?.error ||
                  'Unable to capture open tab. Please open a webpage in another tab.',
              );
            }
          } else {
            throw new Error(
              'Chrome extension APIs unavailable. Please paste the webpage URL into the field above.',
            );
          }
        }
      }

      if (!capturedData || !capturedData.html) {
        throw new Error('No content could be extracted from the target page.');
      }

      const doc = extractWebpageFromHtml(capturedData.html, {
        url: capturedData.url,
        fallbackTitle: capturedData.title,
      });

      await processAndSaveDocument(doc, capturedData.snapshotUrl, importMode);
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
    await db.updateCanvasItem(item.id, { pinned: !item.pinned });
    await refreshWorkspace();
  }

  async function deleteItem(id: string) {
    if (!window.confirm('Delete this source and its indexed passages?')) return;
    await db.deleteDocument(id);
    setSelectedItem(null);
    setSearchResults((results) => results.filter((r) => r.documentId !== id));
    await refreshWorkspace();
  }

  // --- Workspace JSON Import Handler ---
  async function handleWorkspaceFileImport(
    e: React.ChangeEvent<HTMLInputElement>,
  ) {
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      const textData = await file.text();
      const res = await importWorkspaceJson(textData);
      setIndexRevision((n) => n + 1);
      setCaptureStatus(
        `Restored ${res.documentsRestored} documents, ${res.itemsRestored} cards, and ${res.embeddingsRestored} vectors!`,
      );
      await refreshWorkspace();
    } catch (err) {
      setError(
        `Workspace import failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      if (importFileRef.current) importFileRef.current.value = '';
    }
  }

  async function handlePurgeSnapshots() {
    const pinnedIds = new Set(
      canvasItems.filter((i) => i.pinned).map((i) => i.id),
    );
    const count = await snapshotStore.purgeOldSnapshots(
      pinnedIds,
      7 * 24 * 60 * 60 * 1000,
    );
    setCaptureStatus(`Purged ${count} unpinned snapshots older than 7 days.`);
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
                        if (matchItem) setSelectedItem(matchItem);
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
                active tab.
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
                  placeholder="Paste webpage URL (e.g. https://en.wikipedia.org/...) or leave blank to capture active tab"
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
                    <option value="lightweight">
                      Lightweight — search by document
                    </option>
                    <option value="deep">
                      Deep Focus — search individual passages
                    </option>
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
                Export your spatial map as a portable JSON bundle or a
                standalone self-contained HTML archive.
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
                  <h3>Workspace files</h3>
                  <div
                    style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}
                  >
                    <button onClick={() => void exportWorkspaceJson()}>
                      Export Workspace JSON
                    </button>
                    <button onClick={() => void exportStandaloneHtml()}>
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
                    {stats.documentsCount} sources, {stats.embeddingsCount}{' '}
                    vectors. Compression saves{' '}
                    {(stats.estimatedSavedBytes / 1024).toFixed(1)} KB. Unpinned
                    previews older than 7 days are removed when the workspace
                    opens. Pinned previews are kept.
                  </p>
                  <div style={{ display: 'flex', gap: '12px' }}>
                    <button
                      className="secondary"
                      onClick={() => void handlePurgeSnapshots()}
                    >
                      Purge Unpinned Snapshots (7 days)
                    </button>
                    <button
                      className="danger"
                      onClick={async () => {
                        if (
                          window.confirm(
                            'Delete all sources and their indexed passages? This cannot be undone.',
                          )
                        ) {
                          for (const item of canvasItems) {
                            await db.deleteDocument(item.id);
                          }
                          await refreshWorkspace();
                        }
                      }}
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
