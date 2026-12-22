import { useMemo, useRef, useState, useLayoutEffect } from 'react';
import {
  Pin,
  Link2,
  Minus,
  Plus,
  Scan,
  Orbit,
  Globe,
  FileText,
  NotebookPen,
  CodeXml,
} from 'lucide-react';
import {
  CARD_WIDTH as width,
  CARD_HEIGHT as height,
} from '../layout/placement';
import type { TopicGraph } from './TopicLinks';
import type { CanvasItem } from '../shared/contracts';

// Transpose in card-sized units so a portrait fit preserves separation.
// Applying this twice converts a drag or keyboard move back to saved coordinates.
const aspect = width / height;
function orient(point: CanvasItem['position'], transpose: boolean) {
  return transpose ? { x: point.y * aspect, y: point.x / aspect } : point;
}

type Point = CanvasItem['position'];

// Draw in map coordinates so the same transform applies to cards and links.
// Bend long links around a row or column instead of crossing through its middle.
function connector(a: Point, b: Point) {
  const dx = b.x - a.x,
    dy = b.y - a.y;
  const horizontal = Math.abs(dx) > Math.abs(dy) * aspect;
  const x = a.x + width / 2,
    y = a.y + height / 2;
  const endX = x + dx,
    endY = y + dy;
  if (horizontal && Math.abs(dx) > width * 2 && Math.abs(dy) < height / 2) {
    const top = Math.min(a.y, b.y) - 40;
    return `M${x} ${a.y} C${x} ${top} ${endX} ${top} ${endX} ${b.y}`;
  }
  if (!horizontal && Math.abs(dy) > height * 2 && Math.abs(dx) < width / 2) {
    const left = Math.min(a.x, b.x) - 36;
    return `M${a.x} ${y} C${left} ${y} ${left} ${endY} ${b.x} ${endY}`;
  }
  if (horizontal) {
    const side = (Math.sign(dx) * width) / 2;
    const middle = x + dx / 2;
    return `M${x + side} ${y} C${middle} ${y} ${middle} ${endY} ${endX - side} ${endY}`;
  }
  const side = (Math.sign(dy) * height) / 2;
  const middle = y + dy / 2;
  return `M${x} ${y + side} C${x} ${middle} ${endX} ${middle} ${endX} ${endY - side}`;
}

interface SpatialCanvasProps {
  graph: TopicGraph;
  onShowRelated: (item: CanvasItem) => void;
  items: CanvasItem[];
  onItemMove: (id: string, pos: { x: number; y: number }) => void;
  onItemPin: (item: CanvasItem) => void;
  onItemSelect: (item: CanvasItem) => void;
  onReorganize: () => void;
  isReorganizing?: boolean;
}

export function SpatialCanvas({
  items,
  graph,
  onShowRelated,
  onItemMove,
  onItemPin,
  onItemSelect,
  onReorganize,
  isReorganizing = false,
}: SpatialCanvasProps) {
  const surface = useRef<HTMLDivElement>(null);
  const suppress = useRef(false);
  const [hovered, setHovered] = useState<string>();
  const [focused, setFocused] = useState<string>();
  const drag = useRef<{
    id?: string;
    x: number;
    y: number;
    left: number;
    top: number;
    moved: boolean;
  } | null>(null);
  const [view, setView] = useState({ x: 0, y: 0, z: 1, transpose: false });
  const [preview, setPreview] = useState<{
    id: string;
    x: number;
    y: number;
  } | null>(null);
  function fit() {
    if (!surface.current || !items.length) return;
    const { clientWidth: W, clientHeight: H } = surface.current;
    function fitted(transpose: boolean) {
      const points = items.map((item) => orient(item.position, transpose));
      const xs = points.map((p) => p.x),
        ys = points.map((p) => p.y);
      const left = Math.min(...xs),
        top = Math.min(...ys);
      const w = Math.max(...xs) - left + width;
      const h = Math.max(...ys) - top + height;
      const z = Math.max(0.05, Math.min(1.12, (W - 56) / w, (H - 200) / h));
      return {
        x: (W - w * z) / 2 - left * z,
        y: (H - h * z) / 2 - top * z + 4,
        z,
        transpose,
      };
    }
    const normal = fitted(false);
    const portrait = W < H ? fitted(true) : normal;
    setView(portrait.z > normal.z ? portrait : normal);
  }
  function move(id: string, point: CanvasItem['position']) {
    onItemMove(id, orient(point, view.transpose));
  }
  const currentFit = useRef(fit);
  useLayoutEffect(() => {
    currentFit.current = fit;
  });
  // Refit on collection changes, but preserve the viewport during manual moves.
  const ids = items
    .map((i) => i.id)
    .sort()
    .join();
  useLayoutEffect(() => {
    if (!surface.current) return;
    const observer = new ResizeObserver(() => currentFit.current());
    observer.observe(surface.current);
    if (!isReorganizing) fit();
    return () => observer.disconnect();
  }, [ids, isReorganizing]);
  function zoom(
    factor: number,
    x = surface.current!.clientWidth / 2,
    y = surface.current!.clientHeight / 2,
  ) {
    setView((v) => {
      const z = Math.min(2, Math.max(0.05, v.z * factor));
      return {
        ...v,
        z,
        x: x - ((x - v.x) * z) / v.z,
        y: y - ((y - v.y) * z) / v.z,
      };
    });
  }
  // Pan and zoom only change the parent transform. Keep the entire scene
  // mounted and reuse its elements until the cards, links or selection change.
  const scene = useMemo(() => {
    const positions = new Map(
      items.map((item) => [
        item.id,
        preview?.id === item.id
          ? preview
          : orient(item.position, view.transpose),
      ]),
    );
    const active = preview?.id ?? hovered ?? focused;
    const neighbours = new Set(
      active ? graph.related.get(active)?.map((n) => n.item.id) : [],
    );
    return (
      <>
        <svg className="topic-lines" aria-hidden="true">
          {graph.links.map(({ a, b, reason }) => (
            <path
              key={JSON.stringify([a, b])}
              data-direct={reason ? true : undefined}
              className={active === a || active === b ? 'highlight' : undefined}
              d={connector(positions.get(a)!, positions.get(b)!)}
            />
          ))}
        </svg>
        {items.map((item) => {
          const pos = positions.get(item.id)!;
          const matches = graph.related.get(item.id) ?? [];
          const count = matches.length;
          return (
            <div
              key={item.id}
              className={neighbours.has(item.id) ? 'paper linked' : 'paper'}
              onPointerEnter={() => setHovered(item.id)}
              onPointerLeave={() => setHovered(undefined)}
              onFocus={() => setFocused(item.id)}
              onBlur={() => setFocused(undefined)}
              data-card={item.id}
              style={{
                left: pos.x,
                top: pos.y,
                width,
                height,
                zIndex: preview?.id === item.id ? 2 : 1,
              }}
            >
              <button
                className="read"
                onKeyDown={(e) => {
                  const shifts: Record<string, number[]> = {
                    ArrowLeft: [-16, 0],
                    ArrowRight: [16, 0],
                    ArrowUp: [0, -16],
                    ArrowDown: [0, 16],
                  };
                  const delta = shifts[e.key];
                  if (delta) {
                    e.preventDefault();
                    move(item.id, {
                      x: pos.x + delta[0],
                      y: pos.y + delta[1],
                    });
                  }
                }}
                onClick={() => onItemSelect(item)}
              >
                <Source kind={item.sourceType} />
                <strong>{item.title}</strong>
                <span>{item.excerpt}</span>
              </button>
              {count > 0 && (
                <button
                  className="related-count"
                  aria-label={`Related sources for ${item.title} (${count})`}
                  title={
                    count === 1
                      ? matches[0].explanation
                      : 'Open related sources'
                  }
                  onClick={() => onShowRelated(item)}
                >
                  <Link2 />
                  {count}
                </button>
              )}
              <button
                className="marker"
                aria-label={(item.pinned ? 'Unpin ' : 'Pin ') + item.title}
                aria-pressed={item.pinned}
                onClick={() => onItemPin(item)}
              >
                <Pin fill={item.pinned ? 'currentColor' : 'none'} />
              </button>
            </div>
          );
        })}
      </>
    );
  }, [
    items,
    graph,
    preview,
    hovered,
    focused,
    view.transpose,
    onItemMove,
    onItemPin,
    onItemSelect,
    onShowRelated,
  ]);
  return (
    <div
      className="atlas"
      ref={surface}
      style={{
        backgroundPosition: view.x + 'px ' + view.y + 'px',
        backgroundSize:
          Math.max(10, 22 * view.z) + 'px ' + Math.max(10, 22 * view.z) + 'px',
      }}
      onWheel={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        zoom(
          Math.exp(-e.deltaY * 0.0015),
          e.clientX - rect.left,
          e.clientY - rect.top,
        );
      }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        suppress.current = false;
        const target = e.target as HTMLElement;
        if (target.closest('.tools,.marker,.related-count')) return;
        const item = items.find(
          (i) =>
            i.id === target.closest<HTMLElement>('[data-card]')?.dataset.card,
        );
        const origin = item ? orient(item.position, view.transpose) : view;
        drag.current = {
          id: item?.id,
          x: e.clientX,
          y: e.clientY,
          left: origin.x,
          top: origin.y,
          moved: false,
        };
        target.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        const dx = e.clientX - d.x,
          dy = e.clientY - d.y;
        if (!d.moved && Math.hypot(dx, dy) < 5) return;
        d.moved = true;
        suppress.current = true;
        if (d.id)
          setPreview({
            id: d.id,
            x: d.left + dx / view.z,
            y: d.top + dy / view.z,
          });
        else setView({ ...view, x: d.left + dx, y: d.top + dy });
      }}
      onPointerCancel={() => {
        drag.current = null;
        setPreview(null);
      }}
      onPointerUp={(e) => {
        const d = drag.current;
        if (d?.id && d.moved)
          move(d.id, {
            x: d.left + (e.clientX - d.x) / view.z,
            y: d.top + (e.clientY - d.y) / view.z,
          });
        drag.current = null;
        setPreview(null);
      }}
      onClickCapture={(e) => {
        if (suppress.current && e.detail !== 0) {
          suppress.current = false;
          e.stopPropagation();
        }
      }}
    >
      <div
        className="world"
        style={{
          transform:
            'translate(' +
            view.x +
            'px,' +
            view.y +
            'px) scale(' +
            view.z +
            ')',
        }}
      >
        {scene}
      </div>
      <div className="tools">
        <button onClick={() => zoom(0.85)} aria-label="Zoom out">
          <Minus />
        </button>
        <button onClick={fit} title="Fit all sources">
          {Math.round(view.z * 100)}%
        </button>
        <button onClick={() => zoom(1.18)} aria-label="Zoom in">
          <Plus />
        </button>
        <button onClick={fit} aria-label="Fit all sources">
          <Scan />
        </button>
        <button
          onClick={onReorganize}
          disabled={isReorganizing || !items.length}
        >
          <Orbit />
          {isReorganizing ? 'Arranging…' : 'Reorganize map'}
        </button>
      </div>
    </div>
  );
}
export function Source({ kind }: { kind: CanvasItem['sourceType'] }) {
  const [Icon, label] = (
    {
      webpage: [Globe, 'Web'],
      pdf: [FileText, 'PDF'],
      markdown: [NotebookPen, 'Markdown'],
      snippet: [CodeXml, 'Snippet'],
    } as const
  )[kind];
  return (
    <small className={'source ' + kind}>
      <Icon />
      {label}
    </small>
  );
}
