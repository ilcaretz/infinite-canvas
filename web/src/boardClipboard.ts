// Cross-board copy / paste: pure logic (the DOM wiring lives in App.tsx).
import { boundsOf } from './geometry';
import type { Item } from './types';

export const CLIP_KEY = 'ic-clipboard';
export const MARKER_PREFIX = 'infinite-canvas-clip:';
export const ONLY_ADMIN_PASTE = 'Only Andrea can paste between boards.';

export interface BoardClip { v: 1; id: string; boardId: string; copiedAt: number; items: Item[] }

/** `/api/config` has no `admin` field on the local server (single user): missing means admin. */
export const isAdminConfig = (cfg: { admin?: boolean } | null | undefined): boolean => cfg?.admin !== false;

/** Only what is worth keeping: no local object URL, nothing upload-only. */
export function cleanItem(it: Item): Item {
  return { ...it, src: null };
}

/** Clipboard payload for the selected items (media still uploading and empty texts are skipped). Null when nothing is copyable. */
export function buildClip(items: Item[], boardId: string, id: string, now: number): BoardClip | null {
  const list = items
    .filter((it) => it.kind === 'group' || it.kind === 'text' || it.kind === 'draw' || it.kind === 'note' || !!it.mediaId)
    .map(cleanItem);
  if (!list.length) return null;
  return { v: 1, id, boardId, copiedAt: now, items: list };
}

export const markerText = (clip: Pick<BoardClip, 'id'>) => `${MARKER_PREFIX}${clip.id}`;

/** The clip id inside a marker text, or null when the text is something else. */
export function parseMarker(text: string | null | undefined): string | null {
  const t = (text ?? '').trim();
  return t.startsWith(MARKER_PREFIX) && t.length > MARKER_PREFIX.length ? t.slice(MARKER_PREFIX.length) : null;
}

/** Stored clip, only when it is well formed. */
export function parseStoredClip(raw: string | null): BoardClip | null {
  if (!raw) return null;
  try {
    const c = JSON.parse(raw) as Partial<BoardClip>;
    if (c && c.v === 1 && typeof c.id === 'string' && typeof c.boardId === 'string' && Array.isArray(c.items) && c.items.length) {
      return c as BoardClip;
    }
  } catch {
    /* ignore */
  }
  return null;
}

/** The stored clip when the system clipboard text is its marker. */
export function clipForText(text: string | null | undefined, stored: BoardClip | null): BoardClip | null {
  const id = parseMarker(text);
  return id && stored && stored.id === id ? stored : null;
}

/** May this clip be pasted onto `boardId`? Within a board always; between boards only for the admin. */
export function canPasteHere(clip: Pick<BoardClip, 'boardId'>, boardId: string, admin: boolean): boolean {
  return admin || clip.boardId === boardId;
}

/**
 * New copies of the clip: fresh ids, same relative layout, group centred on `at`, z in the old order
 * (the store puts them on top), no local `src`.
 */
export function placeClip(clip: BoardClip, at: { x: number; y: number }, newId: () => string, now: number): Item[] {
  const b = boundsOf(clip.items);
  if (!b) return [];
  const dx = at.x - (b.x + b.w / 2);
  const dy = at.y - (b.y + b.h / 2);
  return [...clip.items]
    .sort((a, c) => a.z - c.z)
    .map((it) => ({ ...cleanItem(it), id: newId(), x: it.x + dx, y: it.y + dy, version: 1, updatedAt: now }));
}
