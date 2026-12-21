import { UMAP } from 'umap-js';
import { CARD_GAP, CARD_WIDTH, freePosition, similarity, topicGap } from './placement';
export interface LayoutItemInput {
  id: string;
  vector: Float32Array;
  pinned?: boolean;
  position?: { x: number; y: number };
}

export interface LayoutOptions {
  canvasWidth?: number; // default 1200
  canvasHeight?: number; // default 800
  iterations?: number; // default 60
  minCardDistance?: number; // optional extra minimum for the springs
}

/**
 * High-dimensional dimensionality reduction (384d -> 2D) with spring-force collision relaxation.
 * 1. Converts pairwise cosine similarities to target distances.
 * 2. Uses UMAP for four or more cards to seed 2D positions.
 * 3. Applies iterative spring-force collision relaxation to prevent card overlapping while preserving semantic clusters.
 * 4. Pinned cards remain locked in place.
 */
export function compute2DSpatialLayout(
  items: LayoutItemInput[],
  options: LayoutOptions = {}
): Map<string, { x: number; y: number }> {
  const n = items.length;
  const positions = new Map<string, { x: number; y: number }>();
  if (n === 0) return positions;

  const width = options.canvasWidth ?? 1200;
  const height = options.canvasHeight ?? 800;
  const iterations = options.iterations ?? 60;
  const minCardDistance = Math.max(CARD_WIDTH + CARD_GAP, options.minCardDistance ?? 0);

  if (n === 1) {
    const item = items[0];
    positions.set(item.id, item.position ?? { x: width / 2, y: height / 2 });
    return positions;
  }

  const distances: number[][] = Array.from({ length: n }, () => new Array(n).fill(0));
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const score = similarity(items[i].vector, items[j].vector);
      const distance = Math.max(minCardDistance, CARD_WIDTH + topicGap(score));
      distances[i][j] = distances[j][i] = distance;
    }
  }

  // Seed the worker deterministically so reopening a workspace keeps its orientation.
  let seed = 42;
  const points = n >= 4 ? new UMAP({
    nNeighbors: Math.min(15, n - 1),
    nEpochs: 150,
    random: () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296,
  }).fit(items.map(item => Array.from(item.vector))) :
    items.map((_, i) => [Math.cos(2 * Math.PI * i / n), Math.sin(2 * Math.PI * i / n)]);
  const xs = points.map(p => p[0]);
  const ys = points.map(p => p[1]);
  const centerX = (Math.max(...xs) + Math.min(...xs)) / 2;
  const centerY = (Math.max(...ys) + Math.min(...ys)) / 2;
  const scale = 0.75 * Math.min(width / Math.max(1, Math.max(...xs) - Math.min(...xs)),
    height / Math.max(1, Math.max(...ys) - Math.min(...ys)));
  const coords = items.map((item, i) => item.pinned && item.position ? { ...item.position } : {
    x: width / 2 + scale * (xs[i] - centerX),
    y: height / 2 + scale * (ys[i] - centerY),
  });

  // 3. Spring-Force Collision Relaxation Simulation
  const kSpring = 0.05;
  const kRepulsion = 15000;
  const damping = 0.85;

  const velocities: Array<{ vx: number; vy: number }> = Array.from({ length: n }, () => ({ vx: 0, vy: 0 }));

  for (let iter = 0; iter < iterations; iter++) {
    const stepDecay = (iterations - iter) / iterations;

    for (let i = 0; i < n; i++) {
      if (items[i].pinned) continue; // Pinned items do not move

      let fx = 0;
      let fy = 0;

      for (let j = 0; j < n; j++) {
        if (i === j) continue;

        const dx = coords[i].x - coords[j].x;
        const dy = coords[i].y - coords[j].y;
        const currentDist = Math.max(1, Math.hypot(dx, dy));
        const targetDist = distances[i][j];

        // Attractive / Restorative spring force toward semantic distance
        const springDelta = currentDist - targetDist;
        const fSpring = -kSpring * springDelta;
        fx += (dx / currentDist) * fSpring;
        fy += (dy / currentDist) * fSpring;

        // Repulsive force when cards collide / overlap (distance < minCardDistance)
        if (currentDist < minCardDistance) {
          const overlap = minCardDistance - currentDist;
          const fRep = (kRepulsion / (currentDist * currentDist)) * overlap;
          fx += (dx / currentDist) * fRep;
          fy += (dy / currentDist) * fRep;
        }
      }

      // Gravitational pull toward center of canvas
      const dcx = width / 2 - coords[i].x;
      const dcy = height / 2 - coords[i].y;
      fx += dcx * 0.002;
      fy += dcy * 0.002;

      // Update velocity & position
      velocities[i].vx = (velocities[i].vx + fx) * damping;
      velocities[i].vy = (velocities[i].vy + fy) * damping;

      coords[i].x += velocities[i].vx * stepDecay;
      coords[i].y += velocities[i].vy * stepDecay;

      // Keep within bounds
      coords[i].x = Math.max(80, Math.min(width - 80, coords[i].x));
      coords[i].y = Math.max(80, Math.min(height - 80, coords[i].y));
    }
  }

  // Springs approximate distances. Enforce actual card bounds after rounding,
  // reserving exact pin coordinates first, even when the seed area is full.
  const occupied = coords.filter((_, i) => items[i].pinned);
  for (let i = 0; i < n; i++) {
    let point = coords[i];
    if (!items[i].pinned) {
      point = freePosition({ x: Math.round(point.x), y: Math.round(point.y) }, occupied);
      occupied.push(point);
    }
    positions.set(items[i].id, point);
  }

  return positions;
}
