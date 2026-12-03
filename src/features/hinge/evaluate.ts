import type { HingeFeature } from '../../domain/model';
import { issue, okStatus } from '../../domain/status';
import type { GeometryKernel, KernelShape } from '../../geometry/kernel';
import { canonicalFrame, type Frame3D } from '../../math/frame';
import { cross3, dot3, normalize3, sub3, type Vec3 } from '../../math/vec';
import type { ProfileRegion } from '../../sketch/profiles';
import type { FeatureEvaluator } from '../evaluation';
import { frameMatrix4, multiply4, translation4 } from '../../math/mat4';
import { hingeAxis, hingeConeSize, hingeCones, hingeDefinition, hingeLayout, hingeLength, hingeRelief } from './definition';

function circleRegion(radius: number, tag: string): ProfileRegion {
  const area = Math.PI * radius * radius;
  return { outer: { segments: [{ kind: 'circle', entityId: tag, center: { x: 0, y: 0 }, radius, clockwise: false }], signedArea: area }, holes: [], area };
}

/** Repère de l'axe : origine au début de l'arête, normale vers sa fin. */
export function hingeFrame(feature: HingeFeature): Frame3D {
  const a = hingeAxis(feature.params)!;
  // canonicalFrame ramène l'origine au pied de l'origine du modèle : on la remet au début de l'arête.
  return { ...canonicalFrame(a.start, normalize3(sub3(a.end, a.start))), origin: a.start };
}

/**
 * Formes de la charnière pour cette pièce : ses charnons (ajoutés), ce qu'elle retire (la place des
 * charnons de l'autre pièce, jeu compris, le trou de l'axe ou les creux coniques), et les pointes
 * coniques d'un axe imprimé, ajoutées en dernier (elles dépassent dans le jeu). L'appelant les libère.
 */
export function hingeShapes(kernel: GeometryKernel, feature: HingeFeature, bbox?: { min: Vec3; max: Vec3 } | null): { add: KernelShape[]; remove: KernelShape[]; last: KernelShape[] } {
  const p = feature.params;
  const frame = hingeFrame(feature);
  const { own, other } = hingeLayout(p);
  const r = p.diameter / 2;
  const cylinder = (radius: number, from: number, to: number, tag: string) => kernel.makePrism({ featureId: feature.id, regions: [circleRegion(radius, tag)], frame, from, to });
  // Cône le long de l'axe : base de rayon `radius` en `at`, pointe à `height` mm vers `towards`.
  const cone = (at: number, towards: 1 | -1, radius: number, height: number) => {
    const solid = kernel.makePrimitive({ featureId: feature.id, shape: 'cone', position: { x: 0, y: 0, z: 0 }, width: 0, depth: 0, height, diameter: 2 * radius, thickness: 0, topDiameter: 0 });
    // Retourné (rotation d'un demi-tour autour de X) quand la pointe va vers le début de l'axe.
    const turn = towards === 1 ? translation4({ x: 0, y: 0, z: 0 }) : [1, 0, 0, 0, 0, -1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1];
    try {
      // `keep` : les faces gardent l'étiquette de la charnière (sinon la mesure de l'écart les prend pour la pièce).
      return kernel.transformed(solid, multiply4(frameMatrix4(frame), multiply4(translation4({ x: 0, y: 0, z: at }), turn)), { keep: true });
    } finally {
      kernel.dispose(solid);
    }
  };
  // Patte : relie chaque charnon à la pièce quand l'axe en est écarté (plaques côte à côte), sur
  // l'épaisseur du charnon sans dépasser de la pièce ; elle entre d'1 mm dans la matière.
  const bridge = (() => {
    const reach = p.reach;
    if (!reach || !(reach.gap > 0.05)) return null;
    const u = normalize3(sub3(reach.direction, { x: 0, y: 0, z: 0 }));
    const v = cross3(frame.normal, u);
    let lo = -r;
    let hi = r;
    if (bbox) {
      const along = [bbox.min.x, bbox.max.x].flatMap((x) => [bbox.min.y, bbox.max.y].flatMap((y) => [bbox.min.z, bbox.max.z].map((z) => dot3(sub3({ x, y, z }, frame.origin), v))));
      const a = Math.max(lo, Math.min(...along));
      const b = Math.min(hi, Math.max(...along));
      if (b - a > 0.5) [lo, hi] = [a, b];
    }
    const length = reach.gap + 1;
    const corner = (a: number, b: number) => {
      const w = { x: a * u.x + b * v.x, y: a * u.y + b * v.y, z: a * u.z + b * v.z };
      return { x: dot3(w, frame.xAxis), y: dot3(w, frame.yAxis) };
    };
    let pts = [corner(0, lo), corner(length, lo), corner(length, hi), corner(0, hi)];
    const area = pts.reduce((acc, a, i) => acc + a.x * pts[(i + 1) % 4]!.y - pts[(i + 1) % 4]!.x * a.y, 0) / 2;
    if (area < 0) pts = pts.reverse();
    const region: ProfileRegion = { outer: { segments: pts.map((start, i) => ({ kind: 'line' as const, entityId: `bridge:${i}`, start, end: pts[(i + 1) % 4]! })), signedArea: Math.abs(area) }, holes: [], area: Math.abs(area) };
    return region;
  })();
  // Les pattes de l'autre pièce balaient un cercle plus grand que ses charnons : place à laisser
  // (réglable : le calcul suppose un tour complet).
  const relief = hingeRelief(p);
  const add: KernelShape[] = [];
  const remove: KernelShape[] = [];
  const last: KernelShape[] = [];
  try {
    own.forEach((s, i) => add.push(cylinder(r, s.from, s.to, `knuckle:${i}`)));
    if (bridge) own.forEach((s) => add.push(kernel.makePrism({ featureId: feature.id, regions: [bridge], frame, from: s.from, to: s.to })));
    other.forEach((s, i) => remove.push(cylinder(relief, s.from, s.to, `gap:${i}`)));
    if (p.pin === 'cones') {
      // Pointes à 45° ; creux décalés du jeu perpendiculairement à la pente (jeu × √2 le long de l'axe).
      const { radius, height } = hingeConeSize(p);
      const extra = p.clearance * Math.SQRT2;
      const { male, female } = hingeCones(p);
      for (const c of male) last.push(cone(c.at, c.towards, radius, height));
      for (const c of female) remove.push(cone(c.at, c.towards, height + extra, height + extra));
    } else if (p.pinDiameter > 0) {
      // Le trou dépasse d'1 mm à chaque bout : il débouche franchement.
      remove.push(cylinder(p.pinDiameter / 2, -1, hingeLength(p) + 1, 'pin'));
    }
  } catch (err) {
    for (const s of [...add, ...remove, ...last]) kernel.dispose(s);
    throw err;
  }
  return { add, remove, last };
}

export const evaluateHinge: FeatureEvaluator<HingeFeature> = (feature, ctx) => {
  const paramIssues = hingeDefinition.validate(feature);
  if (paramIssues.length > 0) return { status: issue(feature.id, 'error', 'INVALID_PARAMETER', { message: paramIssues[0]!.message }) };
  if (!ctx.shape || !ctx.shapeAnalysis) return { status: issue(feature.id, 'error', 'HINGE_WITHOUT_SOLID') };
  const kernel = ctx.kernel;
  const { add, remove, last } = hingeShapes(kernel, feature, ctx.shapeAnalysis.bbox ?? null);
  let joined: KernelShape | null = null;
  let tool: KernelShape | null = null;
  try {
    joined = kernel.fuseMany(ctx.shape, add);
    const cut = remove.length > 0 ? kernel.cutMany(joined, remove) : joined;
    if (cut !== joined) kernel.dispose(joined);
    joined = cut;
    const shape = last.length > 0 ? kernel.fuseMany(cut, last) : cut;
    if (shape !== cut) kernel.dispose(cut);
    joined = null;
    // Aperçu : les charnons de cette pièce.
    tool = add.length > 1 ? kernel.fuseMany(add[0]!, add.slice(1)) : kernel.transformed(add[0]!, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    const analysis = kernel.analyze(shape);
    if (!analysis.valid || analysis.solidCount === 0) {
      kernel.dispose(shape);
      return { status: issue(feature.id, 'error', 'INVALID_SOLID'), tool };
    }
    const status = analysis.solidCount > ctx.shapeAnalysis.solidCount ? issue(feature.id, 'warning', 'HINGE_DETACHED') : okStatus(feature.id);
    return { status, shape, analysis, tool, toolMode: 'add' };
  } catch (err) {
    if (joined) kernel.dispose(joined);
    if (tool) kernel.dispose(tool);
    throw err;
  } finally {
    for (const s of [...add, ...remove, ...last]) kernel.dispose(s);
  }
};
