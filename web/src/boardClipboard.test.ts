import { describe, expect, it } from 'vitest';
import {
  buildClip, canPasteHere, clipForText, isAdminConfig, markerText, parseMarker, parseStoredClip, placeClip,
} from './boardClipboard';
import type { Item } from './types';

const mk = (id: string, x: number, y: number, extra: Partial<Item> = {}): Item => ({
  id, kind: 'image', x, y, w: 100, h: 100, z: 1, version: 5, updatedAt: 1,
  name: id, ext: 'png', mime: 'image/png', sizeBytes: 9, src: 'blob:abc', durationMs: null,
  mediaId: `m-${id}`, status: 'ready', thumbUrl: '/t', previewUrl: '/p', pxW: 640, pxH: 480, fps: 24, source: 'ComfyUI', ...extra,
});

describe('boardClipboard', () => {
  it('builds a payload without src and skips uploads in flight', () => {
    const pending = mk('c', 0, 0, { mediaId: null });
    const text = mk('t', 0, 0, { kind: 'text', mediaId: null, props: { text: 'hi' } });
    const clip = buildClip([mk('a', 0, 0), pending, text], 'b1', 'cid', 99)!;
    expect(clip).toMatchObject({ v: 1, id: 'cid', boardId: 'b1', copiedAt: 99 });
    expect(clip.items.map((i) => i.id)).toEqual(['a', 't']);
    expect(clip.items.every((i) => i.src === null)).toBe(true);
    expect(clip.items[0]).toMatchObject({ mediaId: 'm-a', thumbUrl: '/t', pxW: 640, fps: 24, source: 'ComfyUI' });
    expect(buildClip([pending], 'b1', 'x', 1)).toBeNull();
  });

  it('marker text round trips and rejects other text', () => {
    expect(markerText({ id: 'abc' })).toBe('infinite-canvas-clip:abc');
    expect(parseMarker(' infinite-canvas-clip:abc\n')).toBe('abc');
    expect(parseMarker('hello')).toBeNull();
    expect(parseMarker('infinite-canvas-clip:')).toBeNull();
    expect(parseMarker(null)).toBeNull();
  });

  it('only a well formed stored clip counts, and only when the marker matches', () => {
    const clip = buildClip([mk('a', 0, 0)], 'b1', 'cid', 1)!;
    const stored = parseStoredClip(JSON.stringify(clip));
    expect(stored?.id).toBe('cid');
    expect(parseStoredClip('nope')).toBeNull();
    expect(parseStoredClip(JSON.stringify({ ...clip, v: 2 }))).toBeNull();
    expect(parseStoredClip(JSON.stringify({ ...clip, items: [] }))).toBeNull();
    expect(clipForText('infinite-canvas-clip:cid', stored)).toBe(stored);
    expect(clipForText('infinite-canvas-clip:other', stored)).toBeNull();
    expect(clipForText('infinite-canvas-clip:cid', null)).toBeNull();
  });

  it('may paste: admin anywhere, others only on the same board', () => {
    expect(canPasteHere({ boardId: 'a' }, 'b', true)).toBe(true);
    expect(canPasteHere({ boardId: 'a' }, 'b', false)).toBe(false);
    expect(canPasteHere({ boardId: 'a' }, 'a', false)).toBe(true);
  });

  it('missing admin flag means admin', () => {
    expect(isAdminConfig({})).toBe(true);
    expect(isAdminConfig(undefined)).toBe(true);
    expect(isAdminConfig({ admin: true })).toBe(true);
    expect(isAdminConfig({ admin: false })).toBe(false);
  });

  it('places copies with new ids, same layout, centred on the cursor', () => {
    const clip = buildClip([mk('a', 0, 0, { z: 2 }), mk('b', 200, 100, { z: 1 })], 'b1', 'cid', 1)!;
    let n = 0;
    const out = placeClip(clip, { x: 1000, y: 500 }, () => `n${++n}`, 7);
    // bounds 0..300 x 0..200 -> centre (150,100) -> shift (850,400)
    expect(out.map((i) => i.id)).toEqual(['n1', 'n2']);
    expect(out.map((i) => i.name)).toEqual(['b', 'a']); // old z order
    expect(out[0]).toMatchObject({ x: 1050, y: 500, version: 1, updatedAt: 7, mediaId: 'm-b', src: null });
    expect(out[1]).toMatchObject({ x: 850, y: 400 });
    expect(clip.items[0].x).toBe(0); // input untouched
  });
});
