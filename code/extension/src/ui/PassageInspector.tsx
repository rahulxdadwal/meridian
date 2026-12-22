import { useRef, useEffect, useLayoutEffect, useState } from 'react';
import type {
  CanvasItem,
  DocumentChunk,
  ExtractedBlock,
  ExtractedDocument,
} from '../shared/contracts';
import {
  X,
  Pin,
  Trash2,
  ArrowUpRight,
  BookOpen,
  TextQuote,
  Link2,
  ArrowRight,
  CalendarDays,
  Globe,
  FileText,
  NotebookPen,
  CodeXml,
} from 'lucide-react';
import type { TopicGraph } from './TopicLinks';
import { db } from '../storage/db';

interface PassageInspectorProps {
  item: CanvasItem;
  graph: TopicGraph;
  startRelated?: boolean;
  matchedChunkId?: string;
  onSelect: (item: CanvasItem) => void;
  onClose: () => void;
  onTogglePin: (item: CanvasItem) => void;
  onDelete: (id: string) => void;
}

export function PassageInspector({
  item,
  graph,
  startRelated,
  matchedChunkId,
  onSelect,
  onClose,
  onTogglePin,
  onDelete,
}: PassageInspectorProps) {
  const [failed, setFailed] = useState(false);
  const [doc, setDoc] = useState<ExtractedDocument | null>(null);
  const [chunks, setChunks] = useState<DocumentChunk[]>([]);
  const [activeTab, setActiveTab] = useState<'blocks' | 'chunks' | 'related'>(
    startRelated ? 'related' : matchedChunkId ? 'chunks' : 'blocks',
  );
  const related = graph.related.get(item.id) ?? [];

  useEffect(() => {
    let active = true;
    void (async () => {
      const documentRecord = await db.getDocument(item.id);
      const chunkRecords = await db.getChunksByDocumentId(item.id);
      if (active) {
        setFailed(!documentRecord);
        setDoc(documentRecord ?? null);
        // IndexedDB returns string keys in lexical order (10 before 2).
        setChunks(chunkRecords.sort((a, b) => a.chunkIndex - b.chunkIndex));
      }
    })().catch(() => {
      if (active) setFailed(true);
    });
    return () => {
      active = false;
    };
  }, [item.id]);

  const match = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (activeTab === 'chunks')
      match.current?.scrollIntoView({ block: 'center' });
  }, [chunks, activeTab]);

  const panel = useRef<HTMLDialogElement>(null);
  // Close before React removes the dialog so the browser restores focus.
  useLayoutEffect(() => {
    const node = panel.current!;
    node.showModal();
    return () => node.close();
  }, []);
  const [Icon, label] = (
    {
      webpage: [Globe, 'Web page'],
      pdf: [FileText, 'PDF'],
      snippet: [CodeXml, 'Snippet'],
      markdown: [NotebookPen, 'Markdown'],
    } as const
  )[item.sourceType];
  const date = item.createdAt ?? doc?.createdAt;
  const source = item.sourceUrl;
  const select = (tab: typeof activeTab) => {
    setActiveTab(tab);
    panel.current?.scrollTo({ top: 0 });
  };
  return (
    <dialog
      ref={panel}
      aria-labelledby="reader-title"
      onCancel={onClose}
      onClick={(e) => {
        if (e.target === panel.current) onClose();
      }}
    >
      <div className="reader">
        <div className="cover">
          <svg className="contours" viewBox="0 0 320 300" aria-hidden="true">
            {Array.from({ length: 21 }, (_, i) => (
              <ellipse
                key={i}
                cx={252 - i * 2}
                cy={122 + i * 2}
                rx={40 + i * 8}
                ry={83 + i * 8}
                transform="rotate(38 236 126)"
              />
            ))}
          </svg>
          <div className="folio">
            <span>
              <Icon />
              {label}
            </span>
            <button
              aria-pressed={item.pinned}
              onClick={() => onTogglePin(item)}
            >
              <Pin fill={item.pinned ? 'currentColor' : 'none'} />
              {item.pinned ? 'Pinned' : 'Pin source'}
            </button>
            <button
              title="Delete source"
              aria-label="Delete source"
              onClick={() => onDelete(item.id)}
            >
              <Trash2 />
            </button>
            <button title="Close" aria-label="Close" onClick={onClose}>
              <X />
            </button>
          </div>
          <h2 id="reader-title">{item.title}</h2>
          <div className="byline">
            {date != null && (
              <span>
                <CalendarDays />
                Saved{' '}
                {new Date(date).toLocaleDateString('en-US', {
                  month: 'short',
                  day: 'numeric',
                  year: 'numeric',
                })}
              </span>
            )}
            {source && /^https?:\/\//i.test(source) && (
              <a href={source} target="_blank" rel="noreferrer">
                Open original source <ArrowUpRight />
              </a>
            )}
          </div>
        </div>
        <div className="modes">
          <button
            aria-pressed={activeTab === 'blocks'}
            onClick={() => select('blocks')}
          >
            <BookOpen />
            Document
          </button>
          <button
            aria-pressed={activeTab === 'chunks'}
            onClick={() => select('chunks')}
          >
            <TextQuote />
            Passages <span>{chunks.length}</span>
          </button>
          <button
            aria-pressed={activeTab === 'related'}
            onClick={() => select('related')}
          >
            <Link2 />
            Related <span>{related.length}</span>
          </button>
        </div>
        <div
          className="pages"
          tabIndex={0}
          role="region"
          aria-label="Source content"
        >
          {activeTab === 'related' ? (
            related.length ? (
              related.map(({ item: neighbour, explanation }) => (
                <button
                  className="related-source"
                  key={neighbour.id}
                  onClick={() => onSelect(neighbour)}
                >
                  <span>
                    <small>{explanation}</small>
                    <strong>{neighbour.title}</strong>
                    {neighbour.excerpt}
                  </span>
                  <ArrowRight />
                </button>
              ))
            ) : (
              <p role="status">
                {graph.checking
                  ? 'Finding related sources…'
                  : graph.failed
                    ? 'Topic links are unavailable. Reload the map to try again.'
                    : 'No close topic matches for this source yet.'}
              </p>
            )
          ) : failed ? (
            <p role="status">
              This source could not be opened. Close the panel and try again.
            </p>
          ) : !doc ? (
            <p role="status">Loading document…</p>
          ) : activeTab === 'blocks' ? (
            <DocumentBody doc={doc} title={item.title} />
          ) : chunks.length ? (
            chunks.map((c, i) => (
              <article
                className="reading-card passage"
                key={c.id}
                ref={c.id === matchedChunkId ? match : undefined}
                aria-current={c.id === matchedChunkId || undefined}
              >
                <small>
                  {c.id === matchedChunkId && 'Search match · '}Passage {i + 1}
                  {c.page ? ' / Page ' + c.page : ''}
                </small>
                {c.heading && <h3>{c.heading}</h3>}
                {c.text !== c.heading && <p>{c.text}</p>}
              </article>
            ))
          ) : (
            <p>
              Import this source in Deep Focus mode to index individual
              passages.
            </p>
          )}
        </div>
      </div>
    </dialog>
  );
}

interface ReadingGroup {
  page?: number;
  headings: string[];
  body: ExtractedBlock[];
}

function groupBlocks(blocks: ExtractedBlock[], title: string) {
  const groups: ReadingGroup[] = [];
  for (const [i, block] of blocks.entries()) {
    const heading = block.kind === 'heading';
    // The cover already shows the title of many imported Markdown documents.
    if (
      i === 0 &&
      heading &&
      block.text === title &&
      blocks.length > 1 &&
      !block.page
    )
      continue;

    // Keep consecutive headings together as a compact list. Start a new
    // section after prose, or whenever a PDF page changes.
    let group = groups.at(-1);
    if (!group || group.page !== block.page || (heading && group.body.length)) {
      group = { page: block.page, headings: [], body: [] };
      groups.push(group);
    }
    if (heading) group.headings.push(block.text);
    else group.body.push(block);
  }
  return groups;
}

function DocumentBody({
  doc,
  title,
}: {
  doc: ExtractedDocument;
  title: string;
}) {
  const groups = groupBlocks(doc.blocks ?? [], title);
  if (!groups.length)
    return <p>{doc.text || 'No readable text in this source.'}</p>;

  let section = 0;
  return groups.map(({ headings, page, body }, i) => {
    const [heading, ...entries] = headings;
    const intro =
      i === 0 &&
      !heading &&
      !page &&
      groups.length > 1 &&
      body[0]?.kind === 'paragraph';
    const caption =
      !!heading &&
      body.length === 1 &&
      body[0].kind === 'paragraph' &&
      body[0].text.length <= 80;
    return (
      <article
        className={intro ? 'reading-card intro' : 'reading-card'}
        key={i}
      >
        {page != null && <small>Page {page}</small>}
        {heading && (
          <h3>
            <span aria-hidden="true">{String(++section).padStart(2, '0')}</span>
            {heading}
          </h3>
        )}
        {entries.length > 0 && (
          <ul className="heading-list">
            {entries.map((text, j) => (
              <li key={j}>{text}</li>
            ))}
          </ul>
        )}
        {body.map((block, j) => (
          <DocumentBlock key={j} block={block} caption={caption} />
        ))}
      </article>
    );
  });
}

function DocumentBlock({
  block,
  caption,
}: {
  block: ExtractedBlock;
  caption: boolean;
}) {
  if (block.kind === 'code')
    return (
      <pre>
        <code>{block.text}</code>
      </pre>
    );

  if (block.kind === 'table')
    return (
      <div className="tabular">
        <table>
          <tbody>
            {block.text.split('\n').map((row, j) => (
              <tr key={j}>
                {row
                  .replace(/^\||\|$/g, '')
                  .split(/(?<!\\)\|/)
                  .map((cell, k) => (
                    <td key={k}>{cell.trim()}</td>
                  ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );

  return <p className={caption ? 'caption' : undefined}>{block.text}</p>;
}
