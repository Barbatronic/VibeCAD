import type { GearFeature } from '../../domain/model';
import { issue } from '../../domain/status';
import type { GeometryKernel, KernelShape } from '../../geometry/kernel';
import type { Frame3D } from '../../math/frame';
import { frameMatrix4 } from '../../math/mat4';
import { add3, cross3, type Vec3 } from '../../math/vec';
import type { ProfileRegion } from '../../sketch/profiles';
import type { FeatureEvaluator } from '../evaluation';
import { combineVolume } from '../volume-tool';
import { BEVEL_SECTOR_CUTS, SPIRAL_SECTION_TRIES, bevelBlankRegion, bevelGeometry, bevelInputs, bevelSections, type BevelInput } from './bevel';
import { beltSetup, gearDefinition } from './definition';
import { beltProfile, pulleyOutsideDiameter, pulleyProfile, rackProfile, spurGearProfile } from './profiles';

/** Joue de poulie : disque percé, 1,5 mm plus large que la poulie de chaque côté. */
function flangeRegion(radius: number, bore: number): ProfileRegion {
  const outer = { segments: [{ kind: 'circle' as const, entityId: 'flange', center: { x: 0, y: 0 }, radius, clockwise: false }], signedArea: Math.PI * radius * radius };
  const holes = bore > 0 ? [{ segments: [{ kind: 'circle' as const, entityId: 'bore', center: { x: 0, y: 0 }, radius: bore / 2, clockwise: true }], signedArea: -Math.PI * (bore / 2) ** 2 }] : [];
  return { outer, holes, area: outer.signedArea + holes.reduce((s, h) => s + h.signedArea, 0) };
}

/** Repère d'une roue conique : centre de la face d'appui, axe X local (dent n° 0), axe de la roue. */
export interface GearFrame {
  origin: Vec3;
  x: Vec3;
  axis: Vec3;
}

/**
 * Roue conique seule. Calcul dans le repère local (axe Z, face d'appui en z = 0) : le secteur
 * d'une dent (lissage de ses sections, du centre au milieu des creux voisins) rogné par l'ébauche
 * de révolution, puis ses copies tournées autour de l'axe, recousues bord à bord ; enfin placement
 * dans `frame`. Rogner un seul secteur évite de couper toutes les surfaces de flancs par les cônes,
 * et la couture évite les unions des secteurs entre eux (les deux calculs les plus longs).
 * `hand` : sens de la spirale (+1, −1) dans ce repère ; `phase` : rotation de la denture (rad).
 */
export function bevelGearShape(kernel: GeometryKernel, featureId: string, input: BevelInput, frame: GearFrame, spiral: number, hand: number, phase: number): KernelShape {
  const geo = bevelGeometry(input);
  // Demi-plan méridien (r, z) : X et Z locaux ; la normale du plan est X × Z = −Y.
  const meridian: Frame3D = { origin: { x: 0, y: 0, z: 0 }, xAxis: { x: 1, y: 0, z: 0 }, yAxis: { x: 0, y: 0, z: 1 }, normal: { x: 0, y: -1, z: 0 } };
  const owned: KernelShape[] = [];
  const keep = <T extends KernelShape>(s: T): T => {
    owned.push(s);
    return s;
  };
  const spiralled = Math.abs(spiral) > 1e-9;
  try {
    const blank = keep(kernel.makeRevolution({ featureId, regions: [bevelBlankRegion(input, geo)], frame: meridian, axisOrigin: { x: 0, y: 0 }, axisDirection: { x: 0, y: 1 }, angle: Math.PI * 2 }));
    // Le secteur est dans sa part de l'ébauche : un volume plus grand trahit une partie commune ratée.
    const share = kernel.volumeOf(blank).volume / input.teeth;
    let failure: unknown = null;
    for (const count of spiralled ? SPIRAL_SECTION_TRIES : [2]) {
      // Secteur d'une dent (du milieu d'un creux au suivant, de l'axe à la tête), rogné par
      // l'ébauche : une seule opération booléenne, sur une petite pièce. La couronne en est
      // recousue, sans union. Droite : faces réglées exactes ; spirale : surfaces lisses.
      const sections = bevelSections(input, geo, spiral, hand, phase, count).map((s) => ({
        frame: { origin: { x: 0, y: 0, z: s.z }, xAxis: { x: 1, y: 0, z: 0 }, yAxis: { x: 0, y: 1, z: 0 }, normal: { x: 0, y: 0, z: 1 } },
        loop: s.loop,
      }));
      try {
        const loft = keep(kernel.makeLoft({ featureId, sections, ruled: !spiralled }));
        const sector = keep(kernel.common(loft, blank));
        const a = kernel.volumeOf(sector);
        if (a.solidCount !== 1 || !(a.volume > 0) || a.volume > share * 1.001) throw new Error('Le secteur d’une dent n’a pas pu être découpé dans l’ébauche.');
        const local = keep(kernel.sewRing(sector, input.teeth, BEVEL_SECTOR_CUTS));
        const y = cross3(frame.axis, frame.x);
        return kernel.transformed(local, frameMatrix4({ origin: frame.origin, xAxis: frame.x, yAxis: y, normal: frame.axis }), { keep: true });
      } catch (err) {
        // Spirale : un autre nombre de sections fait en général aboutir le calcul.
        failure = err;
      }
    }
    throw failure;
  } finally {
    for (const s of owned) kernel.dispose(s);
  }
}

/**
 * Placement de la roue en prise avec le pignon (pignon : axe Z, face d'appui au centre `origin`).
 * L'axe de la roue passe par le sommet commun des cônes, selon X ; la roue est du côté −X, dents
 * vers +X (vers le sommet). Sa dent n° 0 regarde vers −Z, vers la ligne de contact (côté −X du
 * pignon) : si le pignon y présente une dent (nombre de dents pair), la roue est décalée d'un
 * demi-pas pour lui opposer un creux.
 */
export function bevelWheelPlacement(p: GearFeature['params'], origin: Vec3): { frame: GearFrame; phase: number } {
  const { pinion, wheel } = bevelInputs(p);
  const apex = add3(origin, { x: 0, y: 0, z: bevelGeometry(pinion).apexHeight });
  return {
    frame: { origin: add3(apex, { x: -bevelGeometry(wheel).apexHeight, y: 0, z: 0 }), x: { x: 0, y: 0, z: -1 }, axis: { x: 1, y: 0, z: 0 } },
    phase: pinion.teeth % 2 === 0 ? Math.PI / wheel.teeth : 0,
  };
}

/** Engrenage conique : pignon, roue, ou les deux en prise (deux solides à part). */
export function bevelShape(kernel: GeometryKernel, feature: GearFeature): KernelShape {
  const p = feature.params;
  const { pinion, wheel } = bevelInputs(p);
  const member = p.bevelMember ?? 'pinion';
  const spiral = p.spiralAngle ?? 0;
  const hand = (p.spiralHand ?? 'left') === 'left' ? 1 : -1;
  const here: GearFrame = { origin: p.position, x: { x: 1, y: 0, z: 0 }, axis: { x: 0, y: 0, z: 1 } };
  if (member === 'pinion') return bevelGearShape(kernel, feature.id, pinion, here, spiral, hand, 0);
  if (member === 'wheel') return bevelGearShape(kernel, feature.id, wheel, here, spiral, -hand, 0);
  const placed = bevelWheelPlacement(p, p.position);
  const a = bevelGearShape(kernel, feature.id, pinion, here, spiral, hand, 0);
  let b: KernelShape | null = null;
  try {
    b = bevelGearShape(kernel, feature.id, wheel, placed.frame, spiral, -hand, placed.phase);
    // Deux solides à part : réunis, ils se souderaient le long des lignes de contact.
    return kernel.group([a, b]);
  } finally {
    kernel.dispose(a);
    if (b) kernel.dispose(b);
  }
}

/** Volume généré (roue, crémaillère, poulie avec ses joues, courroie fermée ou engrenage conique). */
export function gearShape(kernel: GeometryKernel, feature: GearFeature): KernelShape {
  const p = feature.params;
  if (p.kind === 'bevel') return bevelShape(kernel, feature);
  const frame: Frame3D = { origin: p.position, xAxis: { x: 1, y: 0, z: 0 }, yAxis: { x: 0, y: 1, z: 0 }, normal: { x: 0, y: 0, z: 1 } };
  const belt = p.kind === 'belt' ? beltSetup(p) : null;
  const region =
    p.kind === 'spur'
      ? spurGearProfile(p.module, p.teeth, p.pressureAngle, p.bore)
      : p.kind === 'rack'
        ? rackProfile(p.module, p.teeth, p.pressureAngle, p.rackHeight)
        : belt
          ? beltProfile(p.belt, p.teeth, belt.teeth2, belt.centerDistance)
          : pulleyProfile(p.belt, p.teeth, p.bore);
  const body = kernel.makePrism({ featureId: feature.id, regions: [region], frame, from: 0, to: p.thickness });
  if (p.kind !== 'pulley' || !p.flanges) return body;
  const radius = pulleyOutsideDiameter(p.belt, p.teeth) / 2 + 1.5;
  const flanges = [kernel.makePrism({ featureId: feature.id, regions: [flangeRegion(radius, p.bore)], frame, from: -1, to: 0 }), kernel.makePrism({ featureId: feature.id, regions: [flangeRegion(radius, p.bore)], frame, from: p.thickness, to: p.thickness + 1 })];
  try {
    return kernel.fuseMany(body, flanges);
  } finally {
    kernel.dispose(body);
    for (const f of flanges) kernel.dispose(f);
  }
}

export const evaluateGear: FeatureEvaluator<GearFeature> = (feature, ctx) => {
  const paramIssues = gearDefinition.validate(feature);
  if (paramIssues.length > 0) return { status: issue(feature.id, 'error', 'INVALID_PARAMETER', { message: paramIssues[0]!.message }) };
  return combineVolume(feature.id, feature.params.operation, ctx, () => gearShape(ctx.kernel, feature));
};
