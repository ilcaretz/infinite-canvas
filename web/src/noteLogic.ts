// Pure helpers for `note` items (coloured sticky-note squares). Unit-tested in noteLogic.test.ts.
import type { Item } from './types';

export interface NoteProps { text: string; color: string; size: number }

export const NOTE_COLORS = [ // same saturation + lightness, different hue
  { name: 'Yellow', value: 'hsl(50, 95%, 72%)' },
  { name: 'Red', value: 'hsl(0, 95%, 72%)' },
  { name: 'Green', value: 'hsl(120, 95%, 72%)' },
  { name: 'Blue', value: 'hsl(210, 95%, 72%)' },
] as const;
export const NOTE_SIZES = [{ label: 'S', size: 18 }, { label: 'M', size: 24 }, { label: 'L', size: 36 }] as const;
export const NOTE_DEFAULT: NoteProps = { text: '', color: NOTE_COLORS[0].value, size: 24 };
export const NOTE_DEFAULT_W = 240;
export const NOTE_DEFAULT_H = 240;
export const NOTE_MIN = 60;
export const NOTE_Z_BASE = 10_000_000; // rendered zIndex = NOTE_Z_BASE + item.z: notes sit above every other item

/** Fill in defaults for whatever a stored / remote props object lacks. */
export function noteProps(p: unknown): NoteProps {
  const r = (p && typeof p === 'object' ? p : {}) as Partial<NoteProps>;
  return {
    text: typeof r.text === 'string' ? r.text : '',
    color: typeof r.color === 'string' && r.color ? r.color : NOTE_DEFAULT.color,
    size: typeof r.size === 'number' && isFinite(r.size) && r.size > 0 ? r.size : NOTE_DEFAULT.size,
  };
}

/** Name stored in the items table (also what the trash list shows). */
export function noteName(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, 60) || 'Note';
}

/** z used for stacking / sorting: notes always above every other item. */
export function effectiveZ(item: Pick<Item, 'kind' | 'z'>): number {
  return item.kind === 'note' ? NOTE_Z_BASE + item.z : item.z;
}

/** Colour name for a stored colour value, or the raw value when custom. */
export function noteColorName(color: string): string {
  return NOTE_COLORS.find((c) => c.value === color)?.name ?? color;
}
