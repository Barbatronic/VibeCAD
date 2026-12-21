import { beforeAll, describe, expect, it } from 'vitest';
import { addFeature, createDocument, makeGearFeature } from '../../src/domain/document';
import type { GearFeature } from '../../src/domain/model';
import { RecomputeEngine } from '../../src/features/engine';
import { bevelGeometry, bevelInputs } from '../../src/features/gear/bevel';
import { bevelGearShape, bevelWheelPlacement } from '../../src/features/gear/evaluate';
import type { GeometryKernel } from '../../src/geometry/kernel';
import { getKernel } from '../helpers/kernel';

let kernel: GeometryKernel;
beforeAll(async () => {
  kernel = await getKernel();
});

function params(p: Partial<GearFeature['params']>): GearFeature['params'] {
  const doc = createDocument('g');
  return { ...makeGearFeature(doc, doc.parts[0]!, 'bevel').params, ...p };
}

function evaluate(p: GearFeature['params']) {
  const doc0 = createDocument('g');
  const f = makeGearFeature(doc0, doc0.parts[0]!, 'bevel');
  const doc = addFeature(doc0, doc0.parts[0]!.id, { ...f, id: 'ge-1', params: p });
  return new RecomputeEngine(kernel, { get: () => undefined }).evaluateDocument(doc)[0]!;
}

/** Volume commun du pignon et de la roue en prise ; `extra` : rotation ajoutée à la roue (rad). */
function overlap(p: GearFeature['params'], extra: number): number {
  const { pinion, wheel } = bevelInputs(p);
  const spiral = p.spiralAngle ?? 0;
  const placed = bevelWheelPlacement(p, { x: 0, y: 0, z: 0 });
  const a = bevelGearShape(kernel, 'a', pinion, { origin: { x: 0, y: 0, z: 0 }, x: { x: 1, y: 0, z: 0 }, axis: { x: 0, y: 0, z: 1 } }, spiral, 1, 0);
  const b = bevelGearShape(kernel, 'b', wheel, placed.frame, spiral, -1, placed.phase + extra);
  const common = kernel.common(a, b);
  const v = kernel.analyze(common).volume;
  for (const s of [a, b, common]) kernel.dispose(s);
  return v;
}

describe('engrenage conique : solides', () => {
  it('pignon droit 12 dents (roue 18) : solide valide, dimensions du calcul', () => {
    const p = params({ module: 2, teeth: 12, teeth2: 18, thickness: 8, bore: 5, bevelMember: 'pinion' });
    const part = evaluate(p);
    expect(part.failedFeatureId).toBeNull();
    expect(part.analysis!.valid).toBe(true);
    expect(part.analysis!.solidCount).toBe(1);
    const geo = bevelGeometry(bevelInputs(p).pinion);
    const bb = part.analysis!.bbox!;
    expect(bb.min.z).toBeCloseTo(0, 5);
    // Le plus haut : l'arête de tête du petit bout (au-dessus de la face avant).
    expect(bb.max.z).toBeCloseTo(geo.points.tipInner.y, 1);
    expect(geo.points.tipInner.y).toBeGreaterThan(geo.height);
    // Arête de tête du grand bout : le plus grand diamètre (à une demi-dent près selon l'axe X).
    expect(bb.max.y - bb.min.y).toBeLessThanOrEqual(geo.tipDiameter + 1e-6);
    expect(bb.max.y - bb.min.y).toBeGreaterThan(geo.tipDiameter * 0.97);
  }, 120_000);

  it.each([
    ['droit', 0],
    ['spirale', 35],
  ] as const)('couronne recousue (%s) : chaque face garde son étiquette, la face d’appui est une seule face plane', (_name, spiral) => {
    const { pinion } = bevelInputs(params({ module: 2, teeth: 12, teeth2: 18, thickness: 8, bore: 5 }));
    const shape = bevelGearShape(kernel, 'ge-1', pinion, { origin: { x: 0, y: 0, z: 0 }, x: { x: 1, y: 0, z: 0 }, axis: { x: 0, y: 0, z: 1 } }, spiral, 1, 0);
    try {
      const mesh = kernel.mesh(shape, { linearDeflection: 0.1, angularDeflection: 0.5 });
      expect(mesh.faces.every((f) => f.tags.some((t) => t.featureId === 'ge-1'))).toBe(true);
      // Face d'appui (z = 0) : une seule face plane, pas un morceau par dent.
      const back = mesh.faces.filter((f) => f.surface === 'plane' && Math.abs(f.plane!.origin.z) < 1e-6 && Math.abs(Math.abs(f.plane!.normal.z) - 1) < 1e-9);
      expect(back).toHaveLength(1);
      // Flancs : leurs étiquettes de contour suivent chaque copie de la dent.
      expect(mesh.faces.filter((f) => f.tags.some((t) => t.entityId === 'tip')).length).toBe(12);
      expect(mesh.faces.some((f) => f.tags.some((t) => t.entityId === 'side-a' || t.entityId === 'side-b'))).toBe(false);
    } finally {
      kernel.dispose(shape);
    }
  }, 120_000);

  it('paire : deux solides séparés', () => {
    const part = evaluate(params({ module: 2, teeth: 12, teeth2: 18, thickness: 8, bore: 5, bevelMember: 'pair' }));
    expect(part.analysis!.valid).toBe(true);
    expect(part.analysis!.solidCount).toBe(2);
  }, 120_000);

  it.each([
    ['droites, 12 × 18', { module: 2, teeth: 12, teeth2: 18, thickness: 8, bore: 0 }],
    ['droites, 13 × 13', { module: 2, teeth: 13, teeth2: 13, thickness: 7, bore: 0 }],
    ['spirales 30°, 12 × 18', { module: 2, teeth: 12, teeth2: 18, thickness: 8, bore: 0, spiralAngle: 30 }],
  ] as const)('pignon et roue en prise (%s) ne se rentrent pas dedans ; décalée d’un demi-pas, la roue heurte le pignon', (_name, p) => {
    const gear = params(p);
    // Une dent fait de l'ordre de m² × largeur : le recouvrement en prise en reste une infime partie.
    const scale = p.module * p.module * p.thickness;
    expect(overlap(gear, 0)).toBeLessThan(0.01 * scale);
    expect(overlap(gear, Math.PI / p.teeth2)).toBeGreaterThan(0.2 * scale);
  }, 300_000);
});
