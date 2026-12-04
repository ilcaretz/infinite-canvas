import type { ReactElement } from 'react';
import { DRAW_COLORS } from './drawLogic';

export type DrawToolId = 'pen' | 'eraser';

// More tools (eraser, shapes, ...) can be added here later: one entry each, the bar renders them in order.
const TOOLS: Array<{ id: DrawToolId; title: string; icon: ReactElement }> = [
  {
    id: 'pen',
    title: 'Pen (Esc to stop)',
    icon: <svg viewBox="0 0 24 24"><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" /></svg>,
  },
  {
    id: 'eraser',
    title: 'Eraser: drag across strokes (Esc to stop)',
    icon: <svg viewBox="0 0 24 24"><path d="M20 20H9l-5-5a2 2 0 0 1 0-2.8L13.2 3a2 2 0 0 1 2.8 0l5 5a2 2 0 0 1 0 2.8L12 20" /><path d="M7 11l6 6" /></svg>,
  },
];

interface Props {
  /** Active tool, or null when drawing is off. */
  tool: DrawToolId | null;
  color: string;
  onTool: (t: DrawToolId | null) => void;
  onColor: (c: string) => void;
}

/** Small pill at the bottom centre: tool toggle(s) + colour swatches. Picking a colour turns the pen on. */
export function DrawBar({ tool, color, onTool, onColor }: Props) {
  return (
    <div className="drawbar" onPointerDown={(e) => e.stopPropagation()}>
      {TOOLS.map((t) => (
        <button
          key={t.id}
          type="button"
          className={`drawbar-tool${tool === t.id ? ' on' : ''}`}
          title={t.title}
          aria-label={t.title}
          aria-pressed={tool === t.id}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onTool(tool === t.id ? null : t.id)}
        >
          {t.icon}
        </button>
      ))}
      <span className="drawbar-sep" />
      {DRAW_COLORS.map((c) => (
        <button
          key={c.value}
          type="button"
          className={`drawbar-swatch${c.value === color ? ' active' : ''}`}
          style={{ background: c.value }}
          title={c.name}
          aria-label={`Pen colour ${c.name}`}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            onColor(c.value);
            onTool('pen');
          }}
        />
      ))}
    </div>
  );
}
