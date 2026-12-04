import { describe, expect, it } from 'vitest';
import { buildCollapsedPdf, buildPdfExpansion, isExpandablePdf, pageNo, pdfPageRects } from './pdfLogic';
import { GROUP_PAD, GROUP_TITLE_H, groupContents, groupProps } from './groupLogic';
import type { Item } from './types';

const pdf: Item = {
  id: 'pdf1', kind: 'document', x: 100, y: 200, w: 300, h: 400, z: 3, version: 2, updatedAt: 1,
  name: 'a.pdf', ext: 'pdf', mime: 'application/pdf', sizeBytes: 9, src: null, durationMs: null,
  mediaId: 'm1', status: 'ready', thumbUrl: '/t', previewUrl: '/p', originalUrl: '/api/items/pdf1/original', pages: 5,
};
const ids = () => { let n = 0; return () => `n${++n}`; };

describe('pdfLogic', () => {
  it('pageNo / isExpandablePdf', () => {
    expect(pageNo(pdf)).toBeNull();
    expect(pageNo({ kind: 'document', props: { page: 3 } })).toBe(3);
    expect(pageNo({ kind: 'image', props: { page: 3 } })).toBeNull();
    expect(isExpandablePdf(pdf)).toBe(true);
    expect(isExpandablePdf({ ...pdf, props: { page: 1 } })).toBe(false);
    expect(isExpandablePdf({ ...pdf, status: 'processing' })).toBe(false);
  });

  it('pdfPageRects: ceil(sqrt(n)) columns, gap 24', () => {
    const r = pdfPageRects([1.5, 1.5, 1.5, 1.5, 1.5], 0, 0, 100);
    expect(r).toHaveLength(5);
    expect(r[1].x).toBe(124);
    expect(r[3]).toMatchObject({ x: 0, y: 174, h: 150 }); // 3 columns: the 4th page starts row 2
    expect(r[2].y).toBe(0);
  });

  it('expand then collapse round-trips the PDF item box', () => {
    const { group, pages } = buildPdfExpansion(pdf, [1.4, 1.4, 1.4], ids(), 5);
    expect(pages.map((p) => pageNo(p))).toEqual([1, 2, 3]);
    expect(pages[0].name).toBe('a.pdf — p1');
    expect(pages[0].mediaId).toBe('m1');
    expect(group.x).toBe(pdf.x);
    expect(group.y).toBe(pdf.y);
    expect(pages[0].x).toBe(pdf.x + GROUP_PAD);
    expect(pages[0].y).toBe(pdf.y + GROUP_PAD + GROUP_TITLE_H);
    expect(groupProps(group.props)).toMatchObject({ title: 'a.pdf', pdfMediaId: 'm1', pdfW: 300, pdfH: 400 });
    expect(groupContents(group, pages).length).toBe(3);
    const back = buildCollapsedPdf(group, pages, ids(), 6)!;
    expect(back).toMatchObject({ kind: 'document', x: 100, y: 200, w: 300, h: 400, name: 'a.pdf', mediaId: 'm1', ext: 'pdf', props: null });
    expect(buildCollapsedPdf(group, [], ids(), 6)).toBeNull();
  });
});
