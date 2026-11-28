import { describe, expect, it } from 'vitest';
import {
  booleanOperand,
  circlePrim,
  filletCorners,
  primsArea,
  rectanglePrims,
  regularPolygonPoints,
  roundedPolygon,
  simpleOperand,
  slotPrims,
  type Prim,
} from '../../src/sketch/boolean2d';

const rect = (x: number, y: number, w: number, h: number, r = 0) => simpleOperand(rectanglePrims({ x, y }, w, h, r));
const disc = (x: number, y: number, r: number) => simpleOperand([circlePrim({ x, y }, r)]);
const kinds = (prims: Prim[]) => prims.map((p) => p.kind).sort().join(',');

describe('formes de base', () => {
  it('rectangle aux coins arrondis : 4 segments, 4 arcs, aire exacte', () => {
    const prims = rectanglePrims({ x: 0, y: 0 }, 40, 20, 5);
    expect(kinds(prims)).toBe('arc,arc,arc,arc,line,line,line,line');
    const area = 40 * 20 - (4 - Math.PI) * 25;
    expect(Math.abs(primsArea(booleanOperand('union', [simpleOperand(prims)]).prims))).toBeCloseTo(area, 6);
  });

  it('oblong : aire d’un rectangle plus un disque', () => {
    const r = booleanOperand('union', [simpleOperand(slotPrims({ x: 0, y: 0 }, { x: 30, y: 0 }, 10))]);
    expect(primsArea(r.prims)).toBeCloseTo(30 * 10 + Math.PI * 25, 6);
  });

  it('hexagone aux coins arrondis : 6 arcs tangents', () => {
    const prims = roundedPolygon(regularPolygonPoints({ x: 0, y: 0 }, 6, 20), 3);
    expect(prims.filter((p) => p.kind === 'arc')).toHaveLength(6);
    expect(prims.filter((p) => p.kind === 'line')).toHaveLength(6);
  });
});

describe('booléens', () => {
  it('union de deux rectangles qui se chevauchent', () => {
    const r = booleanOperand('union', [rect(0, 0, 20, 10), rect(10, 5, 20, 10)]);
    expect(primsArea(r.prims)).toBeCloseTo(200 + 200 - 50, 6);
    expect(r.prims.every((p) => p.kind === 'line')).toBe(true);
  });

  it('union de rectangles bord à bord : l’arête commune disparaît', () => {
    const r = booleanOperand('union', [rect(0, 0, 10, 10), rect(10, 0, 10, 10)]);
    expect(primsArea(r.prims)).toBeCloseTo(200, 6);
    expect(r.prims.some((p) => p.kind === 'line' && Math.abs(p.a.x - 10) < 1e-9 && Math.abs(p.b.x - 10) < 1e-9)).toBe(false);
  });

  it('différence : rectangle moins un disque qui mord le bord', () => {
    const r = booleanOperand('difference', [rect(0, 0, 40, 20), disc(40, 10, 5)]);
    expect(primsArea(r.prims)).toBeCloseTo(800 - (Math.PI * 25) / 2, 6);
    expect(r.prims.filter((p) => p.kind === 'arc')).toHaveLength(1);
  });

  it('différence : disque entièrement à l’intérieur → trou', () => {
    const r = booleanOperand('difference', [rect(0, 0, 40, 20), disc(20, 10, 5)]);
    expect(primsArea(r.prims)).toBeCloseTo(800 - Math.PI * 25, 6);
  });

  it('intersection de deux disques (lentille)', () => {
    const r = booleanOperand('intersection', [disc(0, 0, 10), disc(10, 0, 10)]);
    const lens = 2 * 100 * Math.acos(0.5) - 5 * Math.sqrt(400 - 100);
    expect(primsArea(r.prims)).toBeCloseTo(lens, 6);
    expect(kinds(r.prims)).toBe('arc,arc');
  });

  it('booléens imbriqués : (union) moins un trou', () => {
    const u = booleanOperand('union', [rect(0, 0, 20, 10), disc(20, 5, 5)]);
    const r = booleanOperand('difference', [u, disc(5, 5, 2)]);
    expect(primsArea(r.prims)).toBeCloseTo(200 + (Math.PI * 25) / 2 - Math.PI * 4, 6);
  });

  it('différence sans contact : la forme reste entière', () => {
    const r = booleanOperand('difference', [rect(0, 0, 10, 10), disc(50, 50, 3)]);
    expect(primsArea(r.prims)).toBeCloseTo(100, 6);
  });
});

/** Parcours orienté (matière à gauche) : extrémités et directions de chaque courbe, pour vérifier les raccords. */
function ends(p: Prim) {
  if (p.kind === 'line') {
    const [a, b] = p.rev ? [p.b, p.a] : [p.a, p.b];
    const l = Math.hypot(b.x - a.x, b.y - a.y);
    const d = { x: (b.x - a.x) / l, y: (b.y - a.y) / l };
    return { s: a, e: b, ts: d, te: d };
  }
  const at = (t: number) => ({ x: p.c.x + p.r * Math.cos(t), y: p.c.y + p.r * Math.sin(t) });
  const tan = (t: number, k: number) => ({ x: -Math.sin(t) * k, y: Math.cos(t) * k });
  const [t0, t1] = [p.a0, p.a0 + p.sweep];
  return p.rev ? { s: at(t1), e: at(t0), ts: tan(t1, -1), te: tan(t0, -1) } : { s: at(t0), e: at(t1), ts: tan(t0, 1), te: tan(t1, 1) };
}

/** Chaque courbe se raccorde à une suivante sans coin (même point, même direction). */
function expectSmooth(prims: Prim[]) {
  const runs = prims.map(ends);
  for (const r of runs) {
    const next = runs.find((q) => Math.hypot(q.s.x - r.e.x, q.s.y - r.e.y) < 1e-6);
    expect(next, 'contour fermé').toBeDefined();
    expect(Math.abs(r.te.x * next!.ts.y - r.te.y * next!.ts.x)).toBeLessThan(1e-6);
    expect(r.te.x * next!.ts.x + r.te.y * next!.ts.y).toBeGreaterThan(0);
  }
}

describe('coins arrondis d’un résultat de booléen', () => {
  const corner = (r: number) => (1 - Math.PI / 4) * r * r;

  it('L (union de deux rectangles) : 5 coins saillants et 1 rentrant, aire exacte', () => {
    const u = booleanOperand('union', [rect(0, 0, 40, 10), rect(0, 0, 10, 30)]);
    const f = filletCorners(u.prims, 2);
    expect(f).toMatchObject({ filleted: 6, skipped: 0 });
    expectSmooth(f.prims);
    expect(primsArea(f.prims)).toBeCloseTo(600 - 5 * corner(2) + corner(2), 6);
  });

  it('union de deux disques : les deux creux entre arcs sont arrondis', () => {
    const u = booleanOperand('union', [disc(0, 0, 10), disc(16, 0, 10)]);
    const f = filletCorners(u.prims, 2);
    expect(f).toMatchObject({ filleted: 2, skipped: 0 });
    expectSmooth(f.prims);
    // Triangle centre 1 – centre de l'arrondi – centre 2, moins les secteurs qu'il contient.
    const h = Math.sqrt(144 - 64);
    const theta = Math.atan2(h, 8);
    const lens = 200 * Math.acos(0.8) - 8 * Math.sqrt(400 - 256);
    const added = 8 * h - (100 * theta - lens / 2) - 2 * (Math.PI - 2 * theta);
    expect(primsArea(f.prims)).toBeCloseTo(2 * Math.PI * 100 - lens + 2 * added, 6);
  });

  it('encoche ronde dans un rectangle : coins entre segment et arc arrondis, contour lisse', () => {
    const d = booleanOperand('difference', [rect(0, 0, 40, 20), disc(20, 20, 5)]);
    const f = filletCorners(d.prims, 1.5);
    expect(f).toMatchObject({ filleted: 6, skipped: 0 });
    expectSmooth(f.prims);
    expect(primsArea(f.prims)).toBeLessThan(primsArea(d.prims));
    expect(primsArea(f.prims)).toBeGreaterThan(primsArea(d.prims) - 6 * 1.5 * 1.5);
  });

  it('trou : un cercle entier reste tel quel, les coins du contour extérieur sont arrondis', () => {
    const d = booleanOperand('difference', [rect(0, 0, 30, 20), disc(15, 10, 4)]);
    const f = filletCorners(d.prims, 3);
    expect(f.filleted).toBe(4);
    expect(primsArea(f.prims)).toBeCloseTo(600 - Math.PI * 16 - 4 * corner(3), 6);
  });

  it('rayon trop grand pour un coin : il reste vif et est compté', () => {
    const u = booleanOperand('union', [rect(0, 0, 40, 10), rect(0, 0, 4, 30)]);
    const f = filletCorners(u.prims, 3);
    expect(f.skipped).toBeGreaterThan(0);
    expect(f.filleted + f.skipped).toBe(6);
  });
});
