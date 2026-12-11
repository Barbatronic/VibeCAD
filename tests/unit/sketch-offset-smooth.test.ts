import { describe, expect, it } from 'vitest';
import type { Vec2 } from '../../src/math/vec';
import { polylineArea, sampleBeziers, sampleEllipse, splineBeziers } from '../../src/sketch/curves';
import { addEllipse, addLine, addSpline, emptySketch } from '../../src/sketch/model';
import { offsetSmoothCurve, smoothLoopOfCurve } from '../../src/sketch/offset-smooth';

const XY = { kind: 'plane', plane: 'XY', offset: 0 } as const;

/** Contour de la spline fermée qui passe par `through`. */
const splineOutline = (through: Vec2[], per = 64) => sampleBeziers(splineBeziers(through, true), per, false);

const perimeter = (pts: readonly Vec2[]) => pts.reduce((s, p, i) => s + Math.hypot(pts[(i + 1) % pts.length]!.x - p.x, pts[(i + 1) % pts.length]!.y - p.y), 0);

/** Écart entre chaque point de `pts` et sa distance attendue `d` à la courbe `curve`. */
function worstGap(pts: readonly Vec2[], curve: readonly Vec2[], d: number): number {
  let worst = 0;
  for (const p of pts) {
    let best = Infinity;
    for (const q of curve) best = Math.min(best, Math.hypot(p.x - q.x, p.y - q.y));
    worst = Math.max(worst, Math.abs(best - Math.abs(d)));
  }
  return worst;
}

function ellipseSketch(a: number, b: number) {
  const r = addEllipse(emptySketch(XY), { x: 5, y: -3 }, { x: 5 + a * Math.cos(0.4), y: -3 + a * Math.sin(0.4) }, b);
  return { sketch: r.sketch, id: r.ellipseId, outline: sampleEllipse({ center: { x: 5, y: -3 }, a, b, angle: 0.4 }, 4000) };
}

describe('décalage d’une ellipse ou d’une spline', () => {
  it('ellipse vers l’extérieur : à la bonne distance partout, aire de Steiner', () => {
    const { sketch, id, outline } = ellipseSketch(20, 10);
    const seg = smoothLoopOfCurve(sketch, id)!;
    expect(seg.kind).toBe('ellipse');
    const r = offsetSmoothCurve(seg, 3, 0.01);
    if ('error' in r) throw new Error(r.error);
    expect(r.deviation).toBeLessThanOrEqual(0.01);
    const result = splineOutline(r.points);
    expect(worstGap(result, outline, 3)).toBeLessThan(0.02);
    // Courbe convexe décalée de d : A + L·d + π·d².
    const expected = Math.PI * 200 + perimeter(outline) * 3 + Math.PI * 9;
    expect(Math.abs(polylineArea(result))).toBeCloseTo(expected, 0);
  });

  it('ellipse vers l’intérieur, tant que la distance reste sous le plus petit rayon de courbure', () => {
    const { sketch, id, outline } = ellipseSketch(20, 10);
    const seg = smoothLoopOfCurve(sketch, id)!;
    // Plus petit rayon de courbure : b²/a = 5 mm.
    const inside = offsetSmoothCurve(seg, -3);
    if ('error' in inside) throw new Error(inside.error);
    expect(worstGap(splineOutline(inside.points), outline, 3)).toBeLessThan(0.02);
    expect(offsetSmoothCurve(seg, -6)).toHaveProperty('error');
  });

  it('spline fermée quelconque, dans les deux sens', () => {
    const through = [
      { x: 0, y: 0 },
      { x: 30, y: -5 },
      { x: 45, y: 15 },
      { x: 25, y: 35 },
      { x: 5, y: 25 },
    ];
    const r = addSpline(emptySketch(XY), through, true);
    const seg = smoothLoopOfCurve(r.sketch, r.splineId)!;
    expect(seg.kind).toBe('spline');
    const outline = splineOutline(through, 800);
    for (const d of [2, -2]) {
      const o = offsetSmoothCurve(seg, d);
      if ('error' in o) throw new Error(o.error);
      expect(worstGap(splineOutline(o.points), outline, d)).toBeLessThan(0.02);
      // Vers l'extérieur l'aire grandit, vers l'intérieur elle diminue.
      expect(Math.sign(Math.abs(polylineArea(splineOutline(o.points))) - Math.abs(polylineArea(outline)))).toBe(Math.sign(d));
    }
  });

  it('une courbe qui n’est pas seule dans son contour n’est pas prise en charge', () => {
    const s = addLine(emptySketch(XY), { x: 0, y: 0 }, { x: 10, y: 0 });
    expect(smoothLoopOfCurve(s.sketch, s.lineId)).toBeNull();
  });
});
