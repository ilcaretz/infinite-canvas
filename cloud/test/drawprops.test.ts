import { beforeEach, describe, expect, it } from 'vitest';
import { cleanProps } from '../src/dto';
import { call, loginAs, makeWorld, type World } from './helpers';

const P = (k: string, raw: unknown) => { const s = cleanProps(k, raw); return s === null ? null : JSON.parse(s); };

describe('cleanProps draw / document / group-pdf', () => {
  it('sanitises draw props', () => {
    expect(P('draw', { color: '#00f', width: 9999, vw: 0, vh: 2e9, pts: [1.234, 2.25, 3.96, 4, 5], junk: 1 }))
      .toEqual({ color: '#00f', width: 200, vw: 1, vh: 1e6, pts: [1.2, 2.3, 4, 4] });
    expect(P('draw', {})).toEqual({ color: '#ff3b30', width: 4, vw: 1, vh: 1, pts: [] });
    expect(P('draw', null)).toEqual({ color: '#ff3b30', width: 4, vw: 1, vh: 1, pts: [] });
    expect(P('draw', { width: 0.1, pts: [7] }).width).toBe(0.5);
    expect(P('draw', { pts: [7] }).pts).toEqual([]);
    expect(P('draw', { color: 'x'.repeat(99) }).color).toHaveLength(32);
    expect(P('draw', { pts: Array.from({ length: 30001 }, (_, i) => i) }).pts).toHaveLength(20000);
  });
  it('keeps document page only', () => {
    expect(P('document', { page: 3.6, x: 1 })).toEqual({ page: 4 });
    expect(P('document', { page: 0 })).toEqual({ page: 1 });
    expect(P('document', { page: 9e9 })).toEqual({ page: 100000 });
    expect(P('document', { page: '3' })).toBeNull();
    expect(P('image', { page: 3 })).toBeNull();
  });
  it('keeps valid group pdf fields', () => {
    expect(P('group', { title: 't', pdfMediaId: 'm1', pdfName: 'a.pdf', pdfW: 600, pdfH: 800.5, z: 1 }))
      .toEqual({ title: 't', pdfMediaId: 'm1', pdfName: 'a.pdf', pdfW: 600, pdfH: 800.5 });
    expect(P('group', { title: 't', pdfMediaId: 5, pdfW: 'x', pdfH: NaN })).toEqual({ title: 't' });
    expect(P('group', { title: 't', pdfW: 0 }).pdfW).toBe(1);
  });
});
let w: World;
let cookie: string;
beforeEach(async () => {
  w = await makeWorld();
  cookie = await loginAs(w);
});
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const api = async (method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> => {
  const r = await call(w, method, path, { body, cookie });
  return { status: r.status, body: (r.headers.get('content-type') ?? '').includes('json') ? await r.json() : await r.text() };
};

describe('draw items over the API', () => {
  it('saves, reloads, forces mediaId null, and keeps props after trash/restore', async () => {
    const b = (await api('POST', '/api/boards', { name: 'D' })).body.board;
    const pts = Array.from({ length: 20000 }, (_, i) => i / 3);
    const d = { id: 'd1', kind: 'draw', x: 1, y: 2, w: 100, h: 50, z: 1, mediaId: 'whatever', name: '', version: 1, updatedAt: 1000, props: { color: '#0f0', width: 3, vw: 100, vh: 50, pts } };
    expect((await api('PUT', `/api/boards/${b.id}/items`, { upserts: [d], deletes: [] })).body).toEqual({ ok: true, rejected: [], forbidden: [] });
    const got = (await api('GET', `/api/boards/${b.id}`)).body.items.find((i: { id: string }) => i.id === 'd1');
    expect(got.mediaId).toBeNull();
    expect(got.props.pts).toHaveLength(20000);
    await api('PUT', `/api/boards/${b.id}/items`, { upserts: [], deletes: [{ id: 'd1', updatedAt: 2000 }] });
    expect((await api('POST', '/api/items/d1/restore')).status).toBe(200);
    const again = (await api('GET', `/api/boards/${b.id}`)).body.items.find((i: { id: string }) => i.id === 'd1');
    expect(again.props.pts).toHaveLength(20000);
  });
});

describe('cleanProps note', () => {
  it('sanitises note props', () => {
    expect(P('note', { text: 'hi', color: 'hsl(0, 95%, 72%)', size: 36, junk: 1 })).toEqual({ text: 'hi', color: 'hsl(0, 95%, 72%)', size: 36 });
    expect(P('note', null)).toBeNull();
    expect(P('note', {})).toEqual({ text: '', color: 'hsl(50, 95%, 72%)', size: 24 });
    expect(P('note', { size: 9999 }).size).toBe(600);
  });
});
