// Pure helpers for PDF page items and PDF <-> group conversion. Unit-tested in pdfLogic.test.ts.
import type { Rect } from './geometry';
import { GROUP_DEFAULT, GROUP_PAD, GROUP_TITLE_H, groupProps, groupRectFromSelection } from './groupLogic';
import type { Item } from './types';

export const PDF_MAX_PAGES = 300;
export const PDF_PAGE_GAP = 24;
export const PDF_PAGE_MIN_W = 200;

/** 1-based page number of a PDF page item, else null. */
export function pageNo(it: Pick<Item, 'kind' | 'props'>): number | null {
  if (it.kind !== 'document') return null;
  const p = (it.props as { page?: unknown } | null | undefined)?.page;
  return typeof p === 'number' && p >= 1 && isFinite(p) ? Math.floor(p) : null;
}

/** A whole, ready PDF item (not a page item) that can be expanded into pages. */
export function isExpandablePdf(it: Item): boolean {
  return it.kind === 'document' && pageNo(it) == null && it.status === 'ready'
    && (it.ext === 'pdf' || (it.pages ?? 0) >= 1) && !!(it.previewUrl ?? it.originalUrl);
}

/** URL of the PDF file behind a PDF / page item. */
export const pdfUrlOf = (it: Pick<Item, 'previewUrl' | 'originalUrl'>): string | null => it.previewUrl ?? it.originalUrl ?? null;

/** Page boxes in a grid (cols = ceil(sqrt(n))), rows as tall as their tallest page; top-left at (x, y). */
export function pdfPageRects(ratios: number[], x: number, y: number, w: number, gap = PDF_PAGE_GAP): Rect[] {
  const n = ratios.length;
  const cols = Math.max(1, Math.ceil(Math.sqrt(n)));
  const hs = ratios.map((r) => w * (r > 0 && isFinite(r) ? r : Math.SQRT2));
  const out: Rect[] = [];
  let cy = y;
  for (let row = 0; row * cols < n; row++) {
    const rowH = Math.max(...hs.slice(row * cols, row * cols + cols));
    for (let c = 0; c < cols && row * cols + c < n; c++) {
      const i = row * cols + c;
      out.push({ x: x + c * (w + gap), y: cy, w, h: hs[i] });
    }
    cy += rowH + gap;
  }
  return out;
}

/** Group + page items replacing `pdf`. The group's top-left is the PDF's top-left. */
export function buildPdfExpansion(pdf: Item, ratios: number[], newId: () => string, now: number): { group: Item; pages: Item[] } {
  const w = Math.max(PDF_PAGE_MIN_W, pdf.w);
  const rects = pdfPageRects(ratios, pdf.x + GROUP_PAD, pdf.y + GROUP_PAD + GROUP_TITLE_H, w);
  const pages: Item[] = rects.map((r, i) => {
    const id = newId();
    return {
      ...pdf, id, x: r.x, y: r.y, w: r.w, h: r.h, z: 0, version: 1, updatedAt: now,
      name: `${pdf.name} — p${i + 1}`, props: { page: i + 1 }, src: null,
      // the page's own file URL (same file); the PDF item it came from is gone
      originalUrl: pdf.mediaId ? `/api/items/${id}/original` : null,
    };
  });
  const gr = groupRectFromSelection(rects)!;
  const group: Item = {
    id: newId(), kind: 'group', x: gr.x, y: gr.y, w: gr.w, h: gr.h, z: 0, version: 1, updatedAt: now,
    name: pdf.name, ext: '', mime: '', sizeBytes: 0, src: null, durationMs: null,
    props: { ...GROUP_DEFAULT, title: pdf.name, pdfMediaId: pdf.mediaId, pdfName: pdf.name, pdfW: pdf.w, pdfH: pdf.h },
  };
  return { group, pages };
}

/** The single PDF item that replaces an expanded group, built from one of its page items (null when it has none). */
export function buildCollapsedPdf(group: Item, pageItems: Item[], newId: () => string, now: number): Item | null {
  const gp = groupProps(group.props);
  const t = [...pageItems].sort((a, b) => (pageNo(a) ?? 0) - (pageNo(b) ?? 0))[0];
  if (!t || !gp.pdfMediaId) return null;
  const id = newId();
  return {
    ...t, id, kind: 'document', x: group.x, y: group.y, w: gp.pdfW ?? t.w, h: gp.pdfH ?? t.h, z: 0, version: 1, updatedAt: now,
    name: gp.pdfName ?? t.name, ext: 'pdf', mediaId: gp.pdfMediaId, status: 'ready', props: null, src: null,
    originalUrl: `/api/items/${id}/original`,
  };
}
