// Pure math for `draw` items (scribbles made with the pen). Unit-tested in drawLogic.test.ts.
import type { Rect, Vec } from './geometry';

/** Props of a `draw` item: pts = flattened [x0,y0,x1,y1,...] in the item's original box (0..vw, 0..vh). */
export interface DrawProps { color: string; width: number; vw: number; vh: number; pts: number[] }

export const DRAW_COLORS = [
  { name: 'Red', value: '#ff3b30' }, { name: 'Blue', value: '#2f7bff' },
  { name: 'White', value: '#ffffff' }, { name: 'Black', value: '#111111' },
] as const;
export const DRAW_DEFAULT_COLOR = DRAW_COLORS[0].value;
/** Stroke width on screen (px) at the moment of drawing; the stored width is this / zoom. */
export const DRAW_SCREEN_WIDTH = 4;
/** Points closer than this (screen px) to the previous one are skipped. */
export const DRAW_MIN_STEP = 1.5;

/** Tolerant reader: anything malformed becomes an empty drawing. */
export function drawProps(p: unknown): DrawProps {
  const r = (p && typeof p === 'object' ? p : {}) as Partial<DrawProps>;
  const num = (v: unknown, d: number) => (typeof v === 'number' && isFinite(v) ? v : d);
  return {
    color: typeof r.color === 'string' && r.color ? r.color : DRAW_DEFAULT_COLOR,
    width: Math.max(0.1, num(r.width, DRAW_SCREEN_WIDTH)),
    vw: Math.max(1, num(r.vw, 1)),
    vh: Math.max(1, num(r.vh, 1)),
    pts: Array.isArray(r.pts) ? r.pts.filter((n): n is number => typeof n === 'number' && isFinite(n)) : [],
  };
}

/** New list with `p` appended, or the same list when `p` is closer than `minDist` to the last point. */
export function addPoint(pts: Vec[], p: Vec, minDist = DRAW_MIN_STEP): Vec[] {
  const last = pts[pts.length - 1];
  if (last && Math.hypot(p.x - last.x, p.y - last.y) < minDist) return pts;
  return [...pts, p];
}

const f = (n: number) => String(Math.round(n * 100) / 100);

/**
 * Smooth SVG path through flattened points: quadratic curves whose control points are the samples and whose
 * end points are the midpoints between neighbours (the classic "midpoint" smoothing). Used by the live preview and the item.
 */
export function smoothPath(flat: number[]): string {
  const n = Math.floor(flat.length / 2);
  if (n === 0) return '';
  const px = (i: number) => flat[2 * i];
  const py = (i: number) => flat[2 * i + 1];
  if (n === 1) return `M${f(px(0))} ${f(py(0))}L${f(px(0))} ${f(py(0))}`; // a dot (round caps)
  if (n === 2) return `M${f(px(0))} ${f(py(0))}L${f(px(1))} ${f(py(1))}`;
  let d = `M${f(px(0))} ${f(py(0))}`;
  for (let i = 1; i < n - 1; i++) {
    d += `Q${f(px(i))} ${f(py(i))} ${f((px(i) + px(i + 1)) / 2)} ${f((py(i) + py(i + 1)) / 2)}`;
  }
  return `${d}L${f(px(n - 1))} ${f(py(n - 1))}`;
}

/** World-space stroke -> item box + props, or null for fewer than 2 points. Box = bbox padded by width/2 + 1. */
export function strokeToItem(pts: Vec[], color: string, width: number): { rect: Rect; props: DrawProps } | null {
  if (pts.length < 2) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of pts) {
    x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y);
  }
  const pad = width / 2 + 1;
  const rect: Rect = { x: x0 - pad, y: y0 - pad, w: x1 - x0 + 2 * pad, h: y1 - y0 + 2 * pad };
  const flat: number[] = [];
  for (const p of pts) flat.push(p.x - rect.x, p.y - rect.y);
  return { rect, props: { color, width, vw: rect.w, vh: rect.h, pts: flat } };
}

/** Flatten points for smoothPath. */
export const flatten = (pts: Vec[]): number[] => pts.flatMap((p) => [p.x, p.y]);

const sub = (a: Vec, b: Vec) => ({ x: a.x - b.x, y: a.y - b.y });
const cross = (a: Vec, b: Vec) => a.x * b.y - a.y * b.x;

/** Distance from point p to segment ab (a == b allowed). */
export function distPointSegment(p: Vec, a: Vec, b: Vec): number {
  const ab = sub(b, a);
  const len2 = ab.x * ab.x + ab.y * ab.y;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * ab.x + (p.y - a.y) * ab.y) / len2));
  return Math.hypot(p.x - (a.x + t * ab.x), p.y - (a.y + t * ab.y));
}

/** Distance between segments ab and cd (0 when they cross). */
export function distSegmentSegment(a: Vec, b: Vec, c: Vec, d: Vec): number {
  const r = sub(b, a);
  const s = sub(d, c);
  const den = cross(r, s);
  if (den !== 0) {
    const t = cross(sub(c, a), s) / den;
    const u = cross(sub(c, a), r) / den;
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return 0;
  }
  return Math.min(distPointSegment(a, c, d), distPointSegment(b, c, d), distPointSegment(c, a, b), distPointSegment(d, a, b));
}

/** The stroke's real points in world space (stored pts scaled by w/vw, h/vh and offset by the item's x, y). */
export function strokeWorldPoints(it: { x: number; y: number; w: number; h: number; props?: unknown }): Vec[] {
  const p = drawProps(it.props);
  const out: Vec[] = [];
  for (let i = 0; i + 1 < p.pts.length; i += 2) out.push({ x: it.x + (p.pts[i] * it.w) / p.vw, y: it.y + (p.pts[i + 1] * it.h) / p.vh });
  return out;
}

/** Does the eraser segment from -> to pass within `radius` (world units) of the stroke's path? */
export function eraserHits(it: { x: number; y: number; w: number; h: number; props?: unknown }, from: Vec, to: Vec, radius: number): boolean {
  const pts = strokeWorldPoints(it);
  if (!pts.length) return false;
  if (pts.length === 1) return distPointSegment(pts[0], from, to) <= radius;
  for (let i = 0; i + 1 < pts.length; i++) if (distSegmentSegment(from, to, pts[i], pts[i + 1]) <= radius) return true;
  return false;
}
