// PDF item <-> group of page items: the two board actions (double-click a PDF / "Collapse back to PDF" in the group title bar).
import { newId } from './files';
import { groupContents, groupProps } from './groupLogic';
import { aliasPdfDoc, getPdfDoc } from './pdfDoc';
import { buildCollapsedPdf, buildPdfExpansion, isExpandablePdf, PDF_MAX_PAGES, pdfUrlOf } from './pdfLogic';
import { boardStore } from './store';
import { toast } from './Toast';

const busy = new Set<string>();

/** Replace a PDF item by a group holding one item per page (one undo step). */
export async function expandPdf(id: string) {
  const pdf = boardStore.getState().items[id];
  if (!pdf || !isExpandablePdf(pdf) || busy.has(id)) return;
  const url = pdfUrlOf(pdf)!;
  busy.add(id);
  const slow = window.setTimeout(() => toast('Opening PDF…'), 700);
  try {
    const doc = await getPdfDoc(url);
    const n = Math.min(doc.numPages, PDF_MAX_PAGES);
    const ratios: number[] = [];
    for (let i = 1; i <= n; i++) {
      const v = (await doc.getPage(i)).getViewport({ scale: 1 });
      ratios.push(v.height / v.width);
    }
    const cur = boardStore.getState().items[id];
    if (!cur) return; // deleted while it was loading
    const { group, pages } = buildPdfExpansion(cur, ratios, newId, Date.now());
    for (const p of pages) {
      const u = pdfUrlOf(p);
      if (u) aliasPdfDoc(u, doc); // no second download: the page items share this document
    }
    boardStore.replaceItems([id], [group, ...pages], 'expand', [group.id]);
    if (doc.numPages > n) toast(`Opened the first ${n} pages; the other ${doc.numPages - n} were skipped.`);
  } catch (e) {
    toast(`Can't open this PDF: ${e instanceof Error ? e.message : 'unknown error'}`);
  } finally {
    window.clearTimeout(slow);
    busy.delete(id);
  }
}

/** Replace an expanded-PDF group and its page items by the single PDF item again (one undo step). */
export function collapsePdfGroup(groupId: string) {
  const items = boardStore.getState().items;
  const group = items[groupId];
  if (!group || group.kind !== 'group') return;
  const gp = groupProps(group.props);
  if (!gp.pdfMediaId) return;
  const inside = groupContents(group, Object.values(items)).map((i) => items[i]);
  const pages = inside.filter((it) => it.kind === 'document' && it.mediaId === gp.pdfMediaId);
  const pdf = buildCollapsedPdf(group, pages, newId, Date.now());
  if (!pdf) {
    toast('No page of this PDF is left inside the group.');
    return;
  }
  boardStore.replaceItems([groupId, ...pages.map((p) => p.id)], [pdf], 'collapse', [pdf.id]);
}
