import { boardStore } from './store';
import { NOTE_COLORS, NOTE_SIZES, noteProps, type NoteProps } from './noteLogic';
import type { Item } from './types';

/** Apply a style change to every given note as ONE undo step. */
function apply(notes: Item[], patch: Partial<NoteProps>) {
  const patches: Record<string, Partial<Item>> = {};
  for (const it of notes) patches[it.id] = { props: { ...noteProps(it.props), ...patch } };
  boardStore.edit('note style', patches);
}

/** Floating bar over the selected note(s): colour dots + font size S/M/L. */
export function NoteToolbar({ notes, left, top }: { notes: Item[]; left: number; top: number }) {
  const first = noteProps(notes[0].props);
  const same = <K extends keyof NoteProps>(k: K) => notes.every((n) => noteProps(n.props)[k] === first[k]);
  const keepFocus = (e: React.MouseEvent) => e.preventDefault(); // never steal focus from the note being edited
  return (
    <div
      className="text-toolbar"
      data-nodrag
      style={{ left, top }}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={keepFocus}
      onContextMenu={(e) => e.preventDefault()}
    >
      <span className="tt-group">
        {NOTE_COLORS.map((c) => (
          <button
            key={c.value}
            className={`tt-dot${same('color') && first.color === c.value ? ' on' : ''}`}
            style={{ background: c.value }}
            title={c.name}
            aria-label={`Note colour ${c.name}`}
            onClick={() => apply(notes, { color: c.value })}
          />
        ))}
      </span>
      <span className="tt-sep" />
      <span className="tt-group">
        {NOTE_SIZES.map((s) => (
          <button
            key={s.label}
            className={`tt-btn${same('size') && first.size === s.size ? ' on' : ''}`}
            title={`Font size ${s.label} (${s.size})`}
            onClick={() => apply(notes, { size: s.size })}
          >
            {s.label}
          </button>
        ))}
      </span>
    </div>
  );
}
