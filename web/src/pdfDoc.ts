// Shared pdfjs loader + document cache (viewer, page items on the board, PDF expand).
import type { PDFDocumentProxy } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

type PdfLib = typeof import('pdfjs-dist');
let pdfLib: Promise<PdfLib> | null = null;
export function loadPdfjs(): Promise<PdfLib> {
  return (pdfLib ??= import('pdfjs-dist').then((m) => {
    m.GlobalWorkerOptions.workerSrc = workerUrl;
    return m;
  }));
}

// One document per URL, shared by every page item of that PDF. Never destroyed (a handful of PDFs per session).
const docs = new Map<string, Promise<PDFDocumentProxy>>();

export function getPdfDoc(url: string): Promise<PDFDocumentProxy> {
  let p = docs.get(url);
  if (!p) {
    p = loadPdfjs().then((lib) => lib.getDocument({ url, useSystemFonts: true }).promise);
    docs.set(url, p);
    p.catch(() => docs.delete(url)); // a failed load can be retried
  }
  return p;
}

/** Make `url` resolve to an already loaded document (page items get their own URL, the file is the same). */
export function aliasPdfDoc(url: string, doc: PDFDocumentProxy) {
  if (!docs.has(url)) docs.set(url, Promise.resolve(doc));
}
