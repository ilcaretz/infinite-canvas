import { describe, expect, it } from 'vitest';
import { addPoint, distSegmentSegment, drawProps, eraserHits, flatten, smoothPath, strokeToItem } from './drawLogic';

describe('drawLogic', () => {
  it('addPoint skips points closer than the step', () => {
    let pts = addPoint([], { x: 0, y: 0 });
    expect(pts).toHaveLength(1);
    expect(addPoint(pts, { x: 1, y: 0 })).toBe(pts);
    pts = addPoint(pts, { x: 2, y: 0 });
    expect(pts).toHaveLength(2);
  });

  it('strokeToItem: padded bbox, pts relative, vw/vh = size', () => {
    const r = strokeToItem([{ x: 100, y: 50 }, { x: 140, y: 90 }], '#f00', 4)!;
    expect(r.rect).toEqual({ x: 97, y: 47, w: 46, h: 46 });
    expect(r.props.pts).toEqual([3, 3, 43, 43]);
    expect(r.props.vw).toBe(46);
    expect(r.props.vh).toBe(46);
    expect(r.props.width).toBe(4);
    expect(strokeToItem([{ x: 0, y: 0 }], '#f00', 4)).toBeNull();
  });

  it('smoothPath: line for 2 points, quadratic midpoints for more', () => {
    expect(smoothPath([])).toBe('');
    expect(smoothPath([0, 0, 10, 10])).toBe('M0 0L10 10');
    expect(smoothPath(flatten([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }]))).toBe('M0 0Q10 0 10 5L10 10');
    expect(smoothPath([1, 2, 3, 4, 5, 6, 7, 8])).toBe('M1 2Q3 4 4 5Q5 6 6 7L7 8');
  });

  it('drawProps tolerates garbage', () => {
    const d = drawProps({ color: 5, pts: [1, 'x', 2] });
    expect(d.pts).toEqual([1, 2]);
    expect(d.color).toBe('#ff3b30');
    expect(drawProps(null).vw).toBe(1);
  });
});

describe('eraser hit test', () => {
  // stroke from (0,0) to (100,0) inside a box scaled 2x horizontally: real path is (10,10)-(210,10)
  const st = { x: 10, y: 10, w: 200, h: 20, props: { color: '#f00', width: 4, vw: 100, vh: 20, pts: [0, 0, 100, 0] } };
  it('segment distance', () => {
    expect(distSegmentSegment({ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }, { x: 10, y: 0 })).toBe(0);
    expect(distSegmentSegment({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 5 }, { x: 10, y: 5 })).toBe(5);
  });
  it('uses the real path (scaled), not the bbox', () => {
    expect(eraserHits(st, { x: 100, y: 15 }, { x: 100, y: 18 }, 8)).toBe(true); // 5 px above the line
    expect(eraserHits(st, { x: 100, y: 25 }, { x: 100, y: 28 }, 8)).toBe(false); // inside the bbox, 15 px away
    expect(eraserHits(st, { x: 100, y: 40 }, { x: 100, y: -20 }, 8)).toBe(true); // sweeps across
    expect(eraserHits(st, { x: 300, y: 10 }, { x: 320, y: 10 }, 8)).toBe(false);
  });
});
