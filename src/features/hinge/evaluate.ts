import type { HingeFeature } from '../../domain/model';
import { issue, okStatus } from '../../domain/status';
import type { GeometryKernel, KernelShape } from '../../geometry/kernel';
import { canonicalFrame, type Frame3D } from '../../math/frame';
import { normalize3, sub3 } from '../../math/vec';
import type { ProfileRegion } from '../../sketch/profiles';
import type { FeatureEvaluator } from '../evaluation';
import { hingeDefinition, hingeLayout, hingeLength } from './definition';

function circleRegion(radius: number, tag: string): ProfileRegion {
  const area = Math.PI * radius * radius;
  return { outer: { segments: [{ kind: 'circle', entityId: tag, center: { x: 0, y: 0 }, radius, clockwise: false }], signedArea: area }, holes: [], area };
}

/** Repère de l'axe : origine au début de l'arête, normale vers sa fin. */
export function hingeFrame(feature: HingeFeature): Frame3D {
  const a = feature.params.axis!;
  // canonicalFrame ramène l'origine au pied de l'origine du modèle : on la remet au début de l'arête.
  return { ...canonicalFrame(a.start, normalize3(sub3(a.end, a.start))), origin: a.start };
}

/**
 * Formes de la charnière pour cette pièce : ses charnons (ajoutés), et ce qu'elle retire (la place
 * des charnons de l'autre pièce, jeu compris, et le trou de l'axe). L'appelant les libère.
 */
export function hingeShapes(kernel: GeometryKernel, feature: HingeFeature): { add: KernelShape[]; remove: KernelShape[] } {
  const p = feature.params;
  const frame = hingeFrame(feature);
  const { own, other } = hingeLayout(p);
  const r = p.diameter / 2;
  const cylinder = (radius: number, from: number, to: number, tag: string) => kernel.makePrism({ featureId: feature.id, regions: [circleRegion(radius, tag)], frame, from, to });
  const add: KernelShape[] = [];
  const remove: KernelShape[] = [];
  try {
    own.forEach((s, i) => add.push(cylinder(r, s.from, s.to, `knuckle:${i}`)));
    other.forEach((s, i) => remove.push(cylinder(r + p.clearance, s.from, s.to, `gap:${i}`)));
    // Le trou dépasse d'1 mm à chaque bout : il débouche franchement.
    if (p.pinDiameter > 0) remove.push(cylinder(p.pinDiameter / 2, -1, hingeLength(p) + 1, 'pin'));
  } catch (err) {
    for (const s of [...add, ...remove]) kernel.dispose(s);
    throw err;
  }
  return { add, remove };
}

export const evaluateHinge: FeatureEvaluator<HingeFeature> = (feature, ctx) => {
  const paramIssues = hingeDefinition.validate(feature);
  if (paramIssues.length > 0) return { status: issue(feature.id, 'error', 'INVALID_PARAMETER', { message: paramIssues[0]!.message }) };
  if (!ctx.shape || !ctx.shapeAnalysis) return { status: issue(feature.id, 'error', 'HINGE_WITHOUT_SOLID') };
  const kernel = ctx.kernel;
  const { add, remove } = hingeShapes(kernel, feature);
  let joined: KernelShape | null = null;
  let tool: KernelShape | null = null;
  try {
    joined = kernel.fuseMany(ctx.shape, add);
    const shape = remove.length > 0 ? kernel.cutMany(joined, remove) : joined;
    if (shape !== joined) kernel.dispose(joined);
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
    for (const s of [...add, ...remove]) kernel.dispose(s);
  }
};
