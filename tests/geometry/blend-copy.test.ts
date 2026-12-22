import { beforeAll, describe, expect, it } from 'vitest';
import { addFeature, createDocument, findPart, makeChamferFeature, makeExtrudeFeature, makeFilletFeature, makeMirrorFeature, makePatternFeature, makePocketFeature, makeSketchFeature } from '../../src/domain/document';
import type { CadDocument, EdgeRef, Id, MirrorParams } from '../../src/domain/model';
import { RecomputeEngine } from '../../src/features/engine';
import type { GeometryKernel } from '../../src/geometry/kernel';
import { parseNativeFile, serializeDocument } from '../../src/io/native-format';
import { addCircle, addRectangle } from '../../src/sketch/model';
import { solveSketch } from '../../src/sketch/solver';
import { getKernel } from '../helpers/kernel';

let kernel: GeometryKernel;
beforeAll(async () => {
  kernel = await getKernel();
});

const LOSS = (r: number) => r * r * (1 - Math.PI / 4);

function evaluate(doc: CadDocument) {
  return new RecomputeEngine(kernel, { get: () => undefined }).evaluateDocument(doc)[0]!;
}

/** Bloc 60 × 30 × 5 centré sur l'origine ; `lines` : segments bas (y = −15), droite, haut, gauche. */
function block(): { doc: CadDocument; partId: Id; extrudeId: Id; lines: string[] } {
  let doc = createDocument('Bloc');
  const partId = doc.parts[0]!.id;
  const sk = makeSketchFeature(doc, findPart(doc, partId)!, { kind: 'plane', plane: 'XY', offset: 0 });
  const rect = addRectangle(sk.params, { x: -30, y: -15 }, { x: 30, y: 15 });
  doc = addFeature(doc, partId, { ...sk, params: solveSketch(rect.sketch).sketch });
  const ex = makeExtrudeFeature(doc, findPart(doc, partId)!, sk.id, 5);
  doc = addFeature(doc, partId, ex);
  return { doc, partId, extrudeId: ex.id, lines: rect.lines };
}

/** Arête du dessus le long du segment `line` du bloc. */
const topEdge = (extrudeId: Id, line: string): EdgeRef => ({ faces: [{ featureId: extrudeId, role: 'end' }, { featureId: extrudeId, role: 'side', entityId: line }] });

function withMirror(doc: CadDocument, partId: Id, params: MirrorParams): CadDocument {
  return addFeature(doc, partId, { ...makeMirrorFeature(doc, findPart(doc, partId)!), params });
}

describe('congés et chanfreins répétés ou reflétés', () => {
  it('symétrie d’un congé : l’arête reflétée est arrondie', () => {
    const b = block();
    const fillet = makeFilletFeature(b.doc, findPart(b.doc, b.partId)!, [topEdge(b.extrudeId, b.lines[0]!)], 2);
    let doc = addFeature(b.doc, b.partId, fillet);
    const one = evaluate(doc);
    expect(one.analysis!.volume).toBeCloseTo(9000 - 60 * LOSS(2), 3);
    doc = withMirror(doc, b.partId, { source: { kind: 'feature', featureId: fillet.id }, plane: { kind: 'plane', plane: 'XZ' } });
    const res = evaluate(doc);
    expect(res.statuses.at(-1)!.state).toBe('ok');
    expect(res.analysis!.valid).toBe(true);
    expect(res.analysis!.volume).toBeCloseTo(9000 - 2 * 60 * LOSS(2), 3);
  }, 60_000);

  it('symétrie d’un chanfrein dissymétrique : longueurs reflétées du bon côté', () => {
    const b = block();
    const base = makeChamferFeature(b.doc, findPart(b.doc, b.partId)!, [topEdge(b.extrudeId, b.lines[0]!)], 1);
    // 1 mm sur le dessus, 3 mm sur le flanc.
    const chamfer = { ...base, params: { ...base.params, mode: 'twoDistances' as const, distance2: 3 } };
    let doc = addFeature(b.doc, b.partId, chamfer);
    doc = withMirror(doc, b.partId, { source: { kind: 'feature', featureId: chamfer.id }, plane: { kind: 'plane', plane: 'XZ' } });
    const res = evaluate(doc);
    expect(res.statuses.at(-1)!.state).toBe('ok');
    expect(res.analysis!.volume).toBeCloseTo(9000 - 2 * 60 * 1.5, 3);
    // Le dessus garde 30 − 2 × 1 mm de large ; un chanfrein à l'envers lui en ôterait 2 × 3.
    const cut = kernel.common(
      res.shape!,
      kernel.makePrimitive({ featureId: 'probe', shape: 'box', position: { x: -1, y: -20, z: 4.99 }, width: 2, depth: 40, height: 1, diameter: 1, thickness: 1 }),
    );
    const bb = kernel.analyze(cut).bbox!;
    expect(bb.min.y).toBeCloseTo(-14, 2);
    expect(bb.max.y).toBeCloseTo(14, 2);
    kernel.dispose(cut);
  }, 60_000);

  it('répétition d’un trou et de son congé : chaque exemplaire est arrondi', () => {
    const b = block();
    let doc = b.doc;
    const sk = makeSketchFeature(doc, findPart(doc, b.partId)!, { kind: 'plane', plane: 'XY', offset: 0 });
    const circle = addCircle(sk.params, { x: -15, y: 0 }, 3);
    doc = addFeature(doc, b.partId, { ...sk, params: solveSketch(circle.sketch).sketch });
    const pocket = makePocketFeature(doc, findPart(doc, b.partId)!, sk.id, { kind: 'throughAll' }, 'symmetric');
    doc = addFeature(doc, b.partId, pocket);
    const fillet = makeFilletFeature(doc, findPart(doc, b.partId)!, [{ faces: [{ featureId: b.extrudeId, role: 'end' }, { featureId: pocket.id, role: 'side', entityId: circle.circleId }] }], 1);
    doc = addFeature(doc, b.partId, fillet);
    const single = evaluate(doc).analysis!.volume;
    const hole = 9000 - Math.PI * 9 * 5;
    const loss = hole - single;
    expect(loss).toBeGreaterThan(0.5);
    const base = makePatternFeature(doc, findPart(doc, b.partId)!, pocket.id);
    doc = addFeature(doc, b.partId, { ...base, params: { ...base.params, extraSourceIds: [fillet.id], count: 3, spacing: 15 } });
    const res = evaluate(doc);
    expect(res.statuses.at(-1)!.state).toBe('ok');
    expect(res.analysis!.valid).toBe(true);
    expect(res.analysis!.volume).toBeCloseTo(9000 - 3 * Math.PI * 9 * 5 - 3 * loss, 2);
  }, 60_000);

  it('répétition d’un congé dont l’arête manque sur des exemplaires : avertissement', () => {
    const b = block();
    const fillet = makeFilletFeature(b.doc, findPart(b.doc, b.partId)!, [topEdge(b.extrudeId, b.lines[0]!)], 2);
    let doc = addFeature(b.doc, b.partId, fillet);
    const base = makePatternFeature(doc, findPart(doc, b.partId)!, fillet.id);
    doc = addFeature(doc, b.partId, { ...base, params: { ...base.params, axis: { kind: 'axis', axis: 'Y' }, count: 2, spacing: 10 } });
    const res = evaluate(doc);
    expect(res.statuses.at(-1)!.code).toBe('PATTERN_COPIES_OUTSIDE');
    expect(res.analysis!.volume).toBeCloseTo(9000 - 60 * LOSS(2), 3);
  }, 60_000);
});

describe('symétrie d’une moitié de la pièce', () => {
  /** Bloc centré percé d'un trou Ø 6 en (15, 5). */
  function holed() {
    const b = block();
    let doc = b.doc;
    const sk = makeSketchFeature(doc, findPart(doc, b.partId)!, { kind: 'plane', plane: 'XY', offset: 0 });
    doc = addFeature(doc, b.partId, { ...sk, params: solveSketch(addCircle(sk.params, { x: 15, y: 5 }, 3).sketch).sketch });
    doc = addFeature(doc, b.partId, makePocketFeature(doc, findPart(doc, b.partId)!, sk.id, { kind: 'throughAll' }, 'symmetric'));
    return { doc, partId: b.partId };
  }
  const HOLE = Math.PI * 9 * 5;

  it.each([
    ['normal', 9000 - 2 * HOLE],
    ['opposite', 9000],
  ] as const)('moitié gardée côté %s du plan YZ (X+ / X−)', (keep, volume) => {
    const { doc, partId } = holed();
    const res = evaluate(withMirror(doc, partId, { source: { kind: 'part' }, plane: { kind: 'plane', plane: 'YZ' }, keep }));
    expect(res.statuses.at(-1)!.state).toBe('ok');
    expect(res.analysis!.solidCount).toBe(1);
    expect(res.analysis!.volume).toBeCloseTo(volume, 3);
    expect(res.analysis!.bbox!.min.x).toBeCloseTo(-30, 6);
    expect(res.analysis!.bbox!.max.x).toBeCloseTo(30, 6);
  }, 60_000);

  it('rien du côté gardé : erreur expliquée', () => {
    const b = block();
    // Plan XY : la pièce est entièrement au-dessus (Z+) ; garder Z− ne laisse rien.
    const res = evaluate(withMirror(b.doc, b.partId, { source: { kind: 'part' }, plane: { kind: 'plane', plane: 'XY' }, keep: 'opposite' }));
    expect(res.statuses.at(-1)!.code).toBe('MIRROR_HALF_EMPTY');
  }, 60_000);

  it('format natif : le côté gardé est relu', () => {
    const { doc, partId } = holed();
    const withKeep = withMirror(doc, partId, { source: { kind: 'part' }, plane: { kind: 'plane', plane: 'YZ' }, keep: 'opposite' });
    const parsed = parseNativeFile(serializeDocument(withKeep));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const mirror = parsed.doc.parts[0]!.features.at(-1)!;
    expect(mirror.type === 'mirror' && mirror.params.keep).toBe('opposite');
  });
});
