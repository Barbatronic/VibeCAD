import { describe, expect, it } from 'vitest';
import { createDocument, makeGearFeature } from '../../src/domain/document';
import type { GearFeature } from '../../src/domain/model';
import { bevelGeometry, bevelInputs, bevelSections, bevelTipLand, bevelToothLoop, coneDistance, pitchConeAngle } from '../../src/features/gear/bevel';
import { gearIssues, gearSummary } from '../../src/features/gear/definition';
import { parseNativeFile, serializeDocument } from '../../src/io/native-format';

function bevel(params: Partial<GearFeature['params']>): GearFeature['params'] {
  const doc = createDocument('g');
  return { ...makeGearFeature(doc, doc.parts[0]!).params, kind: 'bevel', ...params };
}

describe('engrenage conique : calculs', () => {
  it('cônes primitifs complémentaires (axes à 90°) et génératrice m·√(z1² + z2²) / 2', () => {
    const d1 = pitchConeAngle(15, 45);
    const d2 = pitchConeAngle(45, 15);
    expect(d1 + d2).toBeCloseTo(Math.PI / 2, 12);
    expect((d1 * 180) / Math.PI).toBeCloseTo(18.435, 3);
    expect(coneDistance(2, 15, 45)).toBeCloseTo(Math.sqrt(15 ** 2 + 45 ** 2), 12);
  });

  it('pignon et roue : même génératrice, sommets à leur hauteur de montage, cercle primitif du grand bout = m·z', () => {
    const { pinion, wheel } = bevelInputs(bevel({ module: 1.5, teeth: 15, teeth2: 45, thickness: 10, bore: 5 }));
    const gp = bevelGeometry(pinion);
    const gw = bevelGeometry(wheel);
    expect(gp.coneDistance).toBeCloseTo(gw.coneDistance, 12);
    expect(gp.pitchDiameter).toBeCloseTo(22.5, 9);
    expect(gw.pitchDiameter).toBeCloseTo(67.5, 9);
    // Cercle primitif : à la distance R du sommet ; R² = (d/2)² + (hauteur sous le sommet)².
    for (const g of [gp, gw]) {
      const below = g.apexHeight - g.points.pitchOuter.y;
      expect(Math.hypot(g.pitchDiameter / 2, below)).toBeCloseTo(g.coneDistance, 9);
    }
    // Le cercle primitif du pignon est à la distance du sommet où se trouve l'axe de la roue.
    expect(gp.apexHeight - gp.points.pitchOuter.y).toBeCloseTo(gw.pitchDiameter / 2, 9);
  });

  it('profil d’une dent : symétrique, tête et pied sur leurs cônes, dent n° 0 sur l’axe X', () => {
    const input = bevelInputs(bevel({ module: 2, teeth: 20, teeth2: 20, thickness: 8, bore: 6 })).pinion;
    const geo = bevelGeometry(input);
    const loop = bevelToothLoop(input, geo, 0);
    const tip = loop.segments.find((s) => s.entityId === 'tip')!;
    expect(tip.kind).toBe('arc');
    if (tip.kind !== 'arc') return;
    // Symétrie par rapport à X.
    expect(tip.start.y).toBeCloseTo(-tip.end.y, 9);
    // Rayon de tête dans le plan du cercle primitif : projection de l'arête de tête depuis le sommet.
    const tipOuter = geo.points.tipOuter;
    const projected = (tipOuter.x * (geo.apexHeight - geo.points.pitchOuter.y)) / (geo.apexHeight - tipOuter.y);
    expect(tip.radius).toBeCloseTo(projected, 9);
    expect(loop.signedArea).toBeGreaterThan(0);
    expect(bevelTipLand(input, geo)).toBeGreaterThan(0);
  });

  it('spirale : chaque section tourne de tan β / sin δ · ln(s / s_m), sens opposés pour le pignon et la roue', () => {
    const input = bevelInputs(bevel({ module: 1.5, teeth: 15, teeth2: 45, thickness: 10, bore: 5 })).pinion;
    const geo = bevelGeometry(input);
    const straight = bevelSections(input, geo, 0, 1, 0);
    expect(straight).toHaveLength(2);
    const left = bevelSections(input, geo, 35, 1, 0);
    const right = bevelSections(input, geo, 35, -1, 0);
    expect(left.length).toBeGreaterThan(2);
    const angle = (s: (typeof left)[number]) => {
      const tip = s.loop.segments.find((x) => x.entityId === 'tip')!;
      if (tip.kind !== 'arc') throw new Error('tête : un arc');
      return Math.atan2(tip.start.y + tip.end.y, tip.start.x + tip.end.x);
    };
    for (let i = 0; i < left.length; i++) expect(angle(left[i]!)).toBeCloseTo(-angle(right[i]!), 9);
    // Petit bout (sections hautes) et grand bout tournent en sens contraires autour du milieu.
    expect(Math.sign(angle(left[1]!))).toBe(-Math.sign(angle(left[left.length - 1]!)));
  });

  it('contrôles : largeur de denture, alésage, angle de spirale', () => {
    expect(gearIssues(bevel({ module: 1.5, teeth: 15, teeth2: 45, thickness: 10, bore: 5 }))).toEqual([]);
    expect(gearIssues(bevel({ module: 1.5, teeth: 15, teeth2: 45, thickness: 30, bore: 5 }))[0]?.field).toBe('thickness');
    expect(gearIssues(bevel({ module: 1.5, teeth: 15, teeth2: 45, thickness: 10, bore: 15 }))[0]?.field).toBe('bore');
    expect(gearIssues(bevel({ module: 1.5, teeth: 15, teeth2: 45, thickness: 10, bore: 5, spiralAngle: 60 }))[0]?.field).toBe('spiralAngle');
    expect(gearIssues(bevel({ module: 1.5, teeth: 15, teeth2: 4, thickness: 5, bore: 5 }))[0]?.field).toBe('teeth2');
    expect(gearSummary(bevel({ module: 1.5, teeth: 15, teeth2: 45, thickness: 10, spiralAngle: 35 }))).toBe('m 1,5, pignon 15 dents (roue 45), spirale 35°, largeur 10 mm');
  });

  it('format natif : un engrenage conique spirale relu à l’identique', () => {
    const doc = createDocument('g');
    const f = makeGearFeature(doc, doc.parts[0]!, 'bevel');
    const params = { ...f.params, teeth2: 45, bevelMember: 'pair' as const, spiralAngle: 35, spiralHand: 'right' as const, backlash: 0.1, hubLength: 6, hubDiameter: 14 };
    const withGear = { ...doc, parts: [{ ...doc.parts[0]!, features: [{ ...f, params }] }] };
    const outcome = parseNativeFile(serializeDocument(withGear));
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.doc.parts[0]!.features[0]!.params).toEqual(params);
  });
});
