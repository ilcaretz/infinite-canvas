import { describe, expect, it } from 'vitest';
import { NOTE_COLORS, NOTE_DEFAULT, NOTE_Z_BASE, effectiveZ, noteColorName, noteName, noteProps } from './noteLogic';

describe('noteProps', () => {
  it('returns defaults for missing or bad input', () => {
    for (const bad of [undefined, null, 5, 'x', [], {}]) expect(noteProps(bad)).toEqual(NOTE_DEFAULT);
    expect(noteProps({ text: 5, color: '', size: NaN })).toEqual(NOTE_DEFAULT);
    expect(noteProps({ size: -3 }).size).toBe(24);
    expect(noteProps({ size: Infinity }).size).toBe(24);
  });
  it('keeps valid values', () => {
    expect(noteProps({ text: 'hi', color: NOTE_COLORS[2].value, size: 36 })).toEqual({ text: 'hi', color: NOTE_COLORS[2].value, size: 36 });
  });
  it('colours share saturation and lightness', () => {
    for (const c of NOTE_COLORS) expect(c.value).toMatch(/^hsl\(\d+, 95%, 72%\)$/);
  });
});

describe('noteName', () => {
  it('is Note when empty', () => {
    expect(noteName('')).toBe('Note');
    expect(noteName('  \n ')).toBe('Note');
  });
  it('collapses whitespace and truncates to 60', () => {
    expect(noteName(' a\n  b ')).toBe('a b');
    expect(noteName('x'.repeat(100))).toHaveLength(60);
  });
});

describe('effectiveZ / noteColorName', () => {
  it('lifts only notes', () => {
    expect(effectiveZ({ kind: 'image', z: 5 })).toBe(5);
    expect(effectiveZ({ kind: 'note', z: 5 })).toBe(NOTE_Z_BASE + 5);
  });
  it('names colours', () => {
    expect(noteColorName(NOTE_COLORS[3].value)).toBe('Blue');
    expect(noteColorName('red')).toBe('red');
  });
});
