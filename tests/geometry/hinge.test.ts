import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020';
import { beforeAll, describe, expect, it } from 'vitest';
import { addFeature, addPart, createDocument, findPart, makeHingeFeature, makePrimitiveFeature, replaceFeature } from '../../src/domain/document';
import type { CadDocument, HingeFeature, PrimitiveFeature } from '../../src/domain/model';
import { RecomputeEngine } from '../../src/features/engine';
import { hingeAxis, hingeLayout, hingeReach } from '../../src/features/hinge/definition';
import type { GeometryKernel, KernelShape } from '../../src/geometry/kernel';
import { canonicalFrame } from '../../src/math/frame';
import { identity4 } from '../../src/math/mat4';
import { jointMatrix, lcsFrame } from '../../src/app/assembly';
import { parseNativeFile, serializeDocument } from '../../src/io/native-format';
import { getKernel } from '../helpers/kernel';

let kernel: GeometryKernel;
beforeAll(async () => {
  kernel = await getKernel();
});

/** Évaluation de la boîte puis du couvercle (les deux dernières pièces du projet). */
const evaluate = (doc: CadDocument) => new RecomputeEngine(kernel, { get: () => undefined }).evaluateDocument(doc).slice(-2);

/**
 * Boîte 40 × 30 × 20 (x de −20 à 20, y de −15 à 15, z de 0 à 20) et couvercle 40 × 30 × 5 posé
 * dessus ; charnière sur l'arête arrière du dessus de la boîte (y = 15, z = 20).
 */
function boxWithLid(params: Partial<HingeFeature['params']> = {}) {
  let doc = createDocument();
  const a = addPart(doc, 'Boîte');
  doc = a.doc;
  const b = addPart(doc, 'Couvercle');
  doc = b.doc;
  const box = makePrimitiveFeature(doc, findPart(doc, a.partId)!);
  doc = addFeature(doc, a.partId, { ...box, params: { ...box.params, width: 40, depth: 30, height: 20, position: { x: -20, y: -15, z: 0 } } } as PrimitiveFeature);
  const lid = makePrimitiveFeature(doc, findPart(doc, b.partId)!);
  doc = addFeature(doc, b.partId, { ...lid, params: { ...lid.params, width: 40, depth: 30, height: 5, position: { x: -20, y: -15, z: 20 } } } as PrimitiveFeature);
  const axis = { start: { x: -20, y: 15, z: 20 }, end: { x: 20, y: 15, z: 20 } };
  const h1 = makeHingeFeature(doc, findPart(doc, a.partId)!, { axis, ...params });
  doc = addFeature(doc, a.partId, h1);
  const h2 = makeHingeFeature(doc, findPart(doc, b.partId)!, { ...h1.params, side: h1.params.side === 'odd' ? 'even' : 'odd', partner: { partId: a.partId, featureId: h1.id } });
  doc = addFeature(doc, b.partId, h2);
  doc = replaceFeature(doc, { ...h1, params: { ...h1.params, partner: { partId: b.partId, featureId: h2.id } } });
  return doc;
}

/** Rotation d'angle `deg` autour de l'axe X passant par (0, 15, 20), matrice colonne par colonne. */
function aroundHinge(deg: number): number[] {
  const t = (deg * Math.PI) / 180;
  const c = Math.cos(t);
  const s = Math.sin(t);
  const y0 = 15;
  const z0 = 20;
  return [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, y0 - c * y0 + s * z0, z0 - s * y0 - c * z0, 1];
}

function overlap(a: KernelShape, b: KernelShape): number {
  const c = kernel.common(a, b);
  try {
    return kernel.volumeOf(c).volume;
  } finally {
    kernel.dispose(c);
  }
}

describe('charnière', () => {
  it('répartit les charnons en alternance, jeu compris', () => {
    const p = { axis: { start: { x: 0, y: 0, z: 0 }, end: { x: 50, y: 0, z: 0 } }, knuckles: 5, diameter: 6, clearance: 0.4, pinDiameter: 2, side: 'odd' as const };
    const odd = hingeLayout(p);
    expect(odd.own).toEqual([
      { from: 0, to: 9.8 },
      { from: 20.2, to: 29.8 },
      { from: 40.2, to: 50 },
    ]);
    expect(odd.other.map((s) => [s.from, s.to])).toEqual([
      [9.8, 20.2],
      [29.8, 40.2],
    ]);
    const even = hingeLayout({ ...p, side: 'even' });
    expect(even.own.map((s) => [s.from, s.to])).toEqual([
      [10.2, 19.8],
      [30.2, 39.8],
    ]);
  });

  it('boîte et couvercle : un seul solide chacun, sans se toucher, ouvrable jusqu’à 180°', () => {
    const doc = boxWithLid();
    const [box, lid] = evaluate(doc);
    for (const part of [box!, lid!]) {
      expect(part.failedFeatureId).toBeNull();
      expect(part.statuses.every((s) => s.state === 'ok'), JSON.stringify(part.statuses)).toBe(true);
      expect(part.analysis!.solidCount).toBe(1);
      // Les charnons dépassent derrière l'arête de 3 mm (Ø 6).
      expect(part.analysis!.bbox!.max.y).toBeCloseTo(18, 3);
    }
    expect(overlap(box!.shape!, lid!.shape!)).toBeLessThan(1e-3);
    for (const angle of [-45, -90, -135, -180]) {
      const turned = kernel.transformed(lid!.shape!, aroundHinge(angle));
      try {
        expect(overlap(box!.shape!, turned), `ouvert à ${-angle}°`).toBeLessThan(1e-3);
      } finally {
        kernel.dispose(turned);
      }
    }
    // Le trou de l'axe traverse les charnons des deux pièces.
    const pin = kernel.makePrism({ featureId: 'pin', regions: [{ outer: { segments: [{ kind: 'circle', entityId: 'c', center: { x: 0, y: 0 }, radius: 0.9, clockwise: false }], signedArea: Math.PI * 0.81 }, holes: [], area: Math.PI * 0.81 }], frame: { ...canonicalFrame({ x: -20, y: 15, z: 20 }, { x: 1, y: 0, z: 0 }), origin: { x: -20, y: 15, z: 20 } }, from: 0, to: 40 });
    try {
      expect(overlap(box!.shape!, pin)).toBeLessThan(1e-3);
      expect(overlap(lid!.shape!, pin)).toBeLessThan(1e-3);
    } finally {
      kernel.dispose(pin);
    }
  });

  it('sans trou ni jeu, la boîte gagne exactement ses charnons hors de la boîte', () => {
    const [box] = evaluate(boxWithLid({ clearance: 0, pinDiameter: 0 }));
    // Charnons 1, 3 et 5 de 8 mm : trois quarts de cylindre hors de la boîte ; charnons 2 et 4 : un
    // quart de cylindre retiré de la boîte.
    const quarter = (Math.PI * 9) / 4;
    expect(box!.analysis!.volume).toBeCloseTo(40 * 30 * 20 + 3 * quarter * 3 * 8 - 2 * quarter * 8, 3);
  });

  it('pivot de l’assemblage sur l’axe de la charnière : angle négatif, le couvercle s’ouvre sans rien toucher', () => {
    const [box, lid] = evaluate(boxWithLid());
    const lcs = { kind: 'axis' as const, origin: { x: -20, y: 15, z: 20 }, direction: { x: 40, y: 0, z: 0 } };
    const frame = lcsFrame(null as never, lcs)!; // un axe donné n'a pas besoin du maillage
    expect(frame.origin).toEqual({ x: -20, y: 15, z: 20 });
    const placed = (angle: number) => kernel.transformed(lid!.shape!, jointMatrix({ kind: 'revolute', angle, offset: 0, flip: true }, identity4(), frame, frame));
    for (const [angle, touches] of [
      [0, false],
      [-90, false],
      [-180, false],
      [90, true],
    ] as const) {
      const turned = placed(angle);
      try {
        expect(overlap(box!.shape!, turned) > 1, `angle ${angle}`).toBe(touches);
      } finally {
        kernel.dispose(turned);
      }
    }
  });

  it('axe imprimé en place : pointes coniques dans des creux, rien ne se touche et le couvercle est retenu', () => {
    const [plain] = evaluate(boxWithLid({ pinDiameter: 0 }));
    const [box, lid] = evaluate(boxWithLid({ pin: 'cones' }));
    for (const part of [box!, lid!]) {
      expect(part.statuses.every((s) => s.state === 'ok'), JSON.stringify(part.statuses)).toBe(true);
      expect(part.analysis!.solidCount).toBe(1);
    }
    // La boîte (charnons 1, 3, 5) porte 4 pointes : r = h = 2 mm.
    expect(box!.analysis!.volume - plain!.analysis!.volume).toBeCloseTo((4 * Math.PI * 4 * 2) / 3, 3);
    for (const angle of [0, -90, -180]) {
      const turned = kernel.transformed(lid!.shape!, aroundHinge(angle));
      try {
        expect(overlap(box!.shape!, turned), `ouvert à ${-angle}°`).toBeLessThan(1e-3);
      } finally {
        kernel.dispose(turned);
      }
    }
    // Retenu le long de l'axe : décalé d'1 mm, le couvercle bute sur les pointes.
    for (const dx of [-1, 1]) {
      const slid = kernel.transformed(lid!.shape!, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, dx, 0, 0, 1]);
      try {
        expect(overlap(box!.shape!, slid), `décalé de ${dx}`).toBeGreaterThan(0.01);
      } finally {
        kernel.dispose(slid);
      }
    }
  });

  it.each([undefined, 3.4])('deux plaques à plat écartées de 6 mm (dégagement %s) : pattes jusqu’aux charnons, repli sans se toucher', (relief) => {
    // Plaque 1 : 22 × 40 × 10 à l'origine. Plaque 2 : 40 × 40 × 10 dessinée à l'origine, posée à
    // x = 28 dans l'assemblage. Axe au milieu de l'écart, sur le dessus (x = 25, z = 10).
    let doc = createDocument();
    const a = addPart(doc, 'Plaque 1');
    doc = a.doc;
    const b = addPart(doc, 'Plaque 2');
    doc = b.doc;
    const plate = (partId: string, width: number) => {
      const f = makePrimitiveFeature(doc, findPart(doc, partId)!);
      doc = addFeature(doc, partId, { ...f, params: { ...f.params, width, depth: 40, height: 10, position: { x: 0, y: 0, z: 0 } } } as PrimitiveFeature);
    };
    plate(a.partId, 22);
    plate(b.partId, 40);
    const common = { knuckles: 5, diameter: 6, clearance: 0.4, pinDiameter: 2, ...(relief !== undefined ? { relief } : {}) };
    const h1 = makeHingeFeature(doc, findPart(doc, a.partId)!, { ...common, side: 'odd', axis: { start: { x: 25, y: 0, z: 10 }, end: { x: 25, y: 40, z: 10 } }, reach: { gap: 3, direction: { x: -1, y: 0, z: 0 } }, partnerGap: 3 });
    doc = addFeature(doc, a.partId, h1);
    const h2 = makeHingeFeature(doc, findPart(doc, b.partId)!, { ...common, side: 'even', axis: { start: { x: -3, y: 0, z: 10 }, end: { x: -3, y: 40, z: 10 } }, reach: { gap: 3, direction: { x: 1, y: 0, z: 0 } }, partnerGap: 3 });
    doc = addFeature(doc, b.partId, h2);
    const [p1, p2] = evaluate(doc);
    for (const part of [p1!, p2!]) {
      expect(part.statuses.every((s) => s.state === 'ok'), JSON.stringify(part.statuses)).toBe(true);
      expect(part.analysis!.solidCount).toBe(1);
    }
    // Plaque 2 à sa place, puis repliée autour de l'axe (rotation autour de +Y, vers le haut).
    const place = (deg: number) => {
      const t = (deg * Math.PI) / 180;
      const c = Math.cos(t);
      const s = Math.sin(t);
      // Translation de 28 en X, puis rotation autour de la droite x = 25, z = 10.
      const x0 = 25;
      const z0 = 10;
      return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, x0 + c * (28 - x0) + s * (0 - z0), 0, z0 - s * (28 - x0) + c * (0 - z0), 1];
    };
    // Dégagement minimal : la plaque 1 garde plus de matière que le dégagement calculé (5,4 mm).
    if (relief !== undefined) expect(p1!.analysis!.volume).toBeGreaterThan(22 * 40 * 10 - 200);
    for (const angle of [0, -45, -90, -135, -170]) {
      const moved = kernel.transformed(p2!.shape!, place(angle));
      try {
        expect(overlap(p1!.shape!, moved), `replié de ${-angle}°`).toBeLessThan(1e-3);
      } finally {
        kernel.dispose(moved);
      }
    }
  });

  it('écart de l’axe à la plaque mesuré sur les faces, axe décalé à mi-épaisseur', () => {
    let doc = createDocument();
    const a = addPart(doc, 'Plaque');
    doc = a.doc;
    const f = makePrimitiveFeature(doc, findPart(doc, a.partId)!);
    doc = addFeature(doc, a.partId, { ...f, params: { ...f.params, width: 22, depth: 40, height: 10, position: { x: 0, y: 0, z: 0 } } } as PrimitiveFeature);
    const engine = new RecomputeEngine(kernel, { get: () => undefined });
    const [res] = engine.evaluateDocument(doc).slice(-1);
    const mesh = engine.meshOf(res!, { linearDeflection: 0.05, angularDeflection: 0.3 })!;
    const edge = { start: { x: 25, y: 0, z: 10 }, end: { x: 25, y: 40, z: 10 } };
    // Sur le dessus : l'arête du haut est à 3 mm.
    const top = hingeReach(mesh, edge)!;
    expect(top.gap).toBeCloseTo(3, 6);
    // Décalé de −5 en Z : la face du bout est à 3 mm, droit devant (pas le coin, à 5,8 mm).
    const mid = hingeReach(mesh, hingeAxis({ axis: edge, offset: { x: 0, y: 0, z: -5 } })!)!;
    expect(mid.gap).toBeCloseTo(3, 6);
    expect(mid.direction.x).toBeCloseTo(-1, 6);
    expect(mid.direction.z).toBeCloseTo(0, 6);
  });

  it.each(['cones', 'hole'] as const)('réédition d’une charnière (axe %s) : faces étiquetées, l’écart ne retombe pas à 0', (pin) => {
    let doc = createDocument();
    const a = addPart(doc, 'Plaque');
    doc = a.doc;
    const f = makePrimitiveFeature(doc, findPart(doc, a.partId)!);
    doc = addFeature(doc, a.partId, { ...f, params: { ...f.params, width: 22, depth: 40, height: 10, position: { x: 0, y: 0, z: 0 } } } as PrimitiveFeature);
    const axis = { start: { x: 25, y: 0, z: 10 }, end: { x: 25, y: 40, z: 10 } };
    const offset = { x: 0, y: 0, z: -5 };
    const h = makeHingeFeature(doc, findPart(doc, a.partId)!, { knuckles: 3, diameter: 6, clearance: 0.4, pinDiameter: 2, side: 'odd', pin, axis, offset, reach: { gap: 3, direction: { x: -1, y: 0, z: 0 } } });
    doc = addFeature(doc, a.partId, h);
    const engine = new RecomputeEngine(kernel, { get: () => undefined });
    const [res] = engine.evaluateDocument(doc).slice(-1);
    expect(res!.analysis!.solidCount).toBe(1);
    const mesh = engine.meshOf(res!, { linearDeflection: 0.05, angularDeflection: 0.3 })!;
    // Toutes les faces portent une étiquette : celles de la charnière sont ignorées à la mesure.
    expect(mesh.faces.every((x) => x.tags.length > 0)).toBe(true);
    // Les bouts des charnons, confondus avec les flancs de la plaque, ne ramènent plus l'écart à 0
    // (l'application mesure de toute façon la pièce sans sa charnière).
    const again = hingeReach(mesh, hingeAxis({ axis, offset })!, [h.id])!;
    expect(again.gap).toBeGreaterThan(2.9);
  });

  it('aller-retour du format natif, conforme au schéma', () => {
    for (const doc of [boxWithLid(), boxWithLid({ pin: 'cones' }), boxWithLid({ offset: { x: 0, y: 1, z: -0.5 }, relief: 4 })]) {
    const text = serializeDocument(doc);
    const parsed = parseNativeFile(text);
    expect(parsed.ok && parsed.doc).toEqual(doc);
    const validate = new Ajv2020({ allErrors: true, strict: false }).compile(JSON.parse(readFileSync('docs/vibecad.schema.json', 'utf8')));
    expect(validate(JSON.parse(text)), JSON.stringify(validate.errors)).toBe(true);
    }
  });
});
