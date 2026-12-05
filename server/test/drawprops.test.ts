import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, cleanProps, type App } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { FFMPEG, FFPROBE } from './samples.js';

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
let ctx: App;
let dataDir = '';
beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'board draw '));
  ctx = await buildApp(loadConfig({ dataDir, ffmpeg: FFMPEG, ffprobe: FFPROBE, maxFileBytes: 1024 * 1024, webDist: path.join(dataDir, 'none') }));
});
afterAll(async () => {
  await ctx.app.close();
  ctx.repo.db.close();
  fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

describe('cleanProps note', () => {
  it('sanitises note props', () => {
    expect(P('note', { text: 'hi', color: 'hsl(0, 95%, 72%)', size: 36, junk: 1 })).toEqual({ text: 'hi', color: 'hsl(0, 95%, 72%)', size: 36 });
    expect(P('note', null)).toBeNull();
    expect(P('note', {})).toEqual({ text: '', color: 'hsl(50, 95%, 72%)', size: 24 });
    expect(P('note', { text: 'x'.repeat(60000), color: 'c'.repeat(99), size: 9999 })).toMatchObject({ color: 'c'.repeat(32), size: 600 });
    expect(P('note', { text: 'x'.repeat(60000) }).text).toHaveLength(50000);
    expect(P('note', { size: 1 }).size).toBe(6);
    expect(P('note', { size: NaN }).size).toBe(24);
  });
});

describe('draw items over the API', () => {
  it('saves, reloads, forces mediaId null, and trash/restore keeps props', async () => {
    const boardId = (await ctx.app.inject({ method: 'POST', url: '/api/boards', payload: { name: 'D' } })).json().board.id;
    const pts = Array.from({ length: 20000 }, (_, i) => i / 3);
    const d = { id: 'd1', kind: 'draw', x: 1, y: 2, w: 100, h: 50, z: 1, mediaId: 'whatever', name: '', version: 1, updatedAt: 1000, props: { color: '#0f0', width: 3, vw: 100, vh: 50, pts } };
    const put = await ctx.app.inject({ method: 'PUT', url: `/api/boards/${boardId}/items`, payload: { upserts: [d], deletes: [] } });
    expect(put.json()).toEqual({ ok: true, rejected: [] });
    const got = (await ctx.app.inject({ method: 'GET', url: `/api/boards/${boardId}` })).json().items.find((i: { id: string }) => i.id === 'd1');
    expect(got.mediaId).toBeNull();
    expect(got.props.pts).toHaveLength(20000);
    expect(got.props.color).toBe('#0f0');
    await ctx.app.inject({ method: 'PUT', url: `/api/boards/${boardId}/items`, payload: { upserts: [], deletes: [{ id: 'd1', updatedAt: 2000 }] } });
    expect((await ctx.app.inject({ method: 'POST', url: '/api/items/d1/restore' })).statusCode).toBe(200);
    const again = (await ctx.app.inject({ method: 'GET', url: `/api/boards/${boardId}` })).json().items.find((i: { id: string }) => i.id === 'd1');
    expect(again.props.pts).toHaveLength(20000);
  });
});
