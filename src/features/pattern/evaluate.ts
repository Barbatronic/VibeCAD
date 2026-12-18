import { patternSources } from '../../domain/document';
import type { PatternAxis, PatternFeature } from '../../domain/model';
import { issue, okStatus, type FeatureStatus } from '../../domain/status';
import type { GeometryKernel, KernelShape } from '../../geometry/kernel';
import { frameFromAxis, frameMatrix4, invertRigid4, multiply4, rotationZ4, translation4, type Mat4 } from '../../math/mat4';
import { extractPath, PATH_MESSAGES } from '../../sketch/path';
import type { Frame3D } from '../../math/frame';
import { dot3, normalize3, scale3, sub3, type Vec3 } from '../../math/vec';
import { formatLength } from '../../domain/units';
import type { FeatureEvaluator } from '../evaluation';
import { patternDefinition } from './definition';
import { pathMatrices, pathStations } from './path';

/**
 * Numéro de copie des exemplaires de la n-ième étape répétée : n × ce pas + numéro de l'exemplaire
 * (les faces des copies restent désignables de façon stable).
 */
export const PATTERN_INDEX_STRIDE = 1000;

const WORLD: Record<'X' | 'Y' | 'Z', Vec3> = { X: { x: 1, y: 0, z: 0 }, Y: { x: 0, y: 1, z: 0 }, Z: { x: 0, y: 0, z: 1 } };

/** Droite d'une direction de répétition : point de passage et direction unitaire (null : arête inutilisable). */
export type AxisLine = { point: Vec3; dir: Vec3 } | { error: 'EDGE_LOST' | 'PATTERN_AXIS_INVALID' | 'AXIS_LOST' };

/**
 * Direction orientée de façon stable (le sens d'une arête dépend du calcul) : sa plus grande
 * composante est rendue positive, pour que « +X, +Y, +Z » reste le sens par défaut.
 */
function canonical(d: Vec3): Vec3 {
  const n = normalize3(d);
  const big = [n.x, n.y, n.z].reduce((a, b) => (Math.abs(b) > Math.abs(a) + 1e-9 ? b : a));
  return big < 0 ? scale3(n, -1) : n;
}

export function resolvePatternAxis(kernel: GeometryKernel, shape: KernelShape | null, axis: PatternAxis, axes: ReadonlyMap<string, { point: Vec3; dir: Vec3 }> = new Map()): AxisLine {
  if (axis.kind === 'axis') return { point: { x: 0, y: 0, z: 0 }, dir: WORLD[axis.axis] };
  if (axis.kind === 'datum') return axes.get(axis.featureId) ?? { error: 'AXIS_LOST' };
  if (!shape) return { error: 'EDGE_LOST' };
  const curves = kernel.edgeCurves(shape, axis.edge);
  const c = curves[0];
  if (!c) return { error: 'EDGE_LOST' };
  if (c.kind === 'line') {
    const d = sub3(c.end, c.start);
    if (Math.hypot(d.x, d.y, d.z) < 1e-9) return { error: 'PATTERN_AXIS_INVALID' };
    return { point: c.start, dir: canonical(d) };
  }
  if (c.kind === 'circle') return { point: c.center, dir: canonical(c.axis) };
  return { error: 'PATTERN_AXIS_INVALID' };
}

/**
 * Placements des copies (l'original, à l'identité, n'est pas compris), dans l'ordre des numéros
 * de copie : en grille, la copie (i, j) porte le numéro i + j × count.
 */
export function patternMatrices(
  p: Pick<PatternFeature['params'], 'kind' | 'count' | 'spacing' | 'angle' | 'reversed'> & { second?: { count: number; spacing: number; reversed: boolean } },
  first: { point: Vec3; dir: Vec3 },
  second?: { point: Vec3; dir: Vec3 },
): { index: number; matrix: Mat4 }[] {
  const out: { index: number; matrix: Mat4 }[] = [];
  if (p.kind === 'circular') {
    const step = ((p.angle >= 360 ? 360 / p.count : p.angle / (p.count - 1)) * Math.PI) / 180;
    const frame = frameMatrix4(frameFromAxis(first.point, first.dir));
    const back = invertRigid4(frame);
    for (let k = 1; k < p.count; k++) {
      const a = (p.reversed ? -1 : 1) * step * k;
      out.push({ index: k, matrix: multiply4(frame, multiply4(rotationZ4(a), back)) });
    }
    return out;
  }
  const d1 = scale3(first.dir, (p.reversed ? -1 : 1) * p.spacing);
  const n2 = p.second && second ? p.second.count : 1;
  const d2 = p.second && second ? scale3(second.dir, (p.second.reversed ? -1 : 1) * p.second.spacing) : { x: 0, y: 0, z: 0 };
  for (let j = 0; j < n2; j++) {
    for (let i = 0; i < p.count; i++) {
      if (i === 0 && j === 0) continue;
      out.push({ index: i + j * p.count, matrix: translation4({ x: d1.x * i + d2.x * j, y: d1.y * i + d2.y * j, z: d1.z * i + d2.z * j }) });
    }
  }
  return out;
}

/** Coordonnées dans le plan d'une esquisse d'un point de l'espace (projeté sur ce plan). */
function toSketch(frame: Frame3D, p: Vec3): { x: number; y: number } {
  const d = sub3(p, frame.origin);
  return { x: dot3(d, frame.xAxis), y: dot3(d, frame.yAxis) };
}

type Placements = { placements: { index: number; matrix: Mat4 }[] } | { status: FeatureStatus };
type Ctx = Parameters<FeatureEvaluator<PatternFeature>>[1];

function axisPlacements(feature: PatternFeature, ctx: Ctx): Placements {
  const p = feature.params;
  const first = resolvePatternAxis(ctx.kernel, ctx.shape, p.axis, ctx.axes);
  if ('error' in first) return { status: issue(feature.id, 'error', first.error) };
  let second: { point: Vec3; dir: Vec3 } | undefined;
  if (p.kind === 'linear' && p.second) {
    const s = resolvePatternAxis(ctx.kernel, ctx.shape, p.second.axis, ctx.axes);
    if ('error' in s) return { status: issue(feature.id, 'error', s.error) };
    second = s;
  }
  return { placements: patternMatrices(p, first, second) };
}

/** Placements le long du chemin : lignes, arcs et courbes de l'esquisse `pathId` mis bout à bout. */
function pathPlacements(feature: PatternFeature, ctx: Ctx, original: KernelShape): Placements {
  const p = feature.params;
  const pathId = p.pathId ?? '';
  const sketch = ctx.sketches.get(pathId);
  if (!sketch) return { status: issue(feature.id, 'error', 'SKETCH_MISSING', { relatedFeatureId: pathId }) };
  const frame = sketch.evaluation.frame;
  if (!frame || sketch.status.state === 'error' || sketch.status.state === 'blocked') {
    return { status: issue(feature.id, 'blocked', 'SKETCH_FAILED', { blockedBy: sketch.status.blockedBy ?? pathId, relatedFeatureId: pathId }) };
  }
  const path = extractPath(sketch.evaluation.solved);
  if (!path.ok) return { status: issue(feature.id, 'error', 'INVALID_PARAMETER', { message: PATH_MESSAGES[path.reason], relatedFeatureId: pathId }) };
  const fit = p.pathFit !== false;
  // La répétition part du point du chemin le plus proche du centre de la première étape répétée.
  const box = ctx.kernel.analyze(original).bbox;
  const anchor = box ? toSketch(frame, { x: (box.min.x + box.max.x) / 2, y: (box.min.y + box.max.y) / 2, z: (box.min.z + box.max.z) / 2 }) : undefined;
  const stations = pathStations(path.segments, path.closed, { count: p.count, fit, spacing: p.spacing, reversed: p.reversed, ...(anchor ? { anchor } : {}) });
  if (!stations.ok) {
    const message =
      stations.reason === 'empty'
        ? PATH_MESSAGES.empty
        : stations.reason === 'at-end'
          ? 'L’étape répétée est au bout du chemin : cochez « Suivre le chemin dans l’autre sens ».'
          : `Il reste ${formatLength(stations.length)} de chemin depuis l’étape répétée : trop court pour ${p.count} exemplaires espacés de ${formatLength(p.spacing)}. Réduisez l’espacement ou le nombre, répartissez-les sur toute la longueur, ou partez dans l’autre sens.`;
    return { status: issue(feature.id, 'error', 'INVALID_PARAMETER', { message, relatedFeatureId: pathId }) };
  }
  return { placements: pathMatrices(frame, stations.stations, p.pathAligned !== false) };
}

export const evaluatePattern: FeatureEvaluator<PatternFeature> = (feature, ctx) => {
  const paramIssues = patternDefinition.validate(feature);
  if (paramIssues.length > 0) return { status: issue(feature.id, 'error', 'INVALID_PARAMETER', { message: paramIssues[0]!.message }) };
  if (!ctx.shape || !ctx.shapeAnalysis) return { status: issue(feature.id, 'error', 'PATTERN_SOURCE_MISSING') };
  const sources: { id: string; shape: KernelShape; mode: 'add' | 'cut' }[] = [];
  for (const id of patternSources(feature.params)) {
    const tool = ctx.tools.get(id);
    if (!tool) return { status: issue(feature.id, 'error', 'PATTERN_SOURCE_MISSING', { relatedFeatureId: id }) };
    sources.push({ id, ...tool });
  }
  const p = feature.params;
  const resolved = p.kind === 'path' ? pathPlacements(feature, ctx, sources[0]!.shape) : axisPlacements(feature, ctx);
  if ('status' in resolved) return resolved;
  const placements = resolved.placements;
  const kernel = ctx.kernel;
  const box = ctx.shapeAnalysis.bbox;
  let outside = 0;
  let shape: KernelShape = ctx.shape;
  // Chaque étape répétée, dans l'ordre : ses exemplaires en une seule opération booléenne (une
  // suite d'opérations, chacune contre une pièce de plus en plus chargée, coûtait plusieurs
  // centaines de ms pour une grille). Une étape suivante voit les exemplaires des précédentes.
  sources.forEach((source, n) => {
    const copies = placements.map(({ index, matrix }) => kernel.transformed(source.shape, matrix, { featureId: feature.id, index: index + n * PATTERN_INDEX_STRIDE }));
    // Exemplaire hors de la pièce : sa boîte englobante ne touche pas celle de la pièce.
    if (source.mode === 'cut' && box) {
      outside += copies.filter((c) => {
        const b = kernel.analyze(c).bbox;
        return !b || b.max.x < box.min.x || b.min.x > box.max.x || b.max.y < box.min.y || b.min.y > box.max.y || b.max.z < box.min.z || b.min.z > box.max.z;
      }).length;
    }
    try {
      const next = source.mode === 'add' ? kernel.fuseMany(shape, copies) : kernel.cutMany(shape, copies);
      if (shape !== ctx.shape && next !== shape) kernel.dispose(shape);
      shape = next;
    } finally {
      copies.forEach((c) => kernel.dispose(c));
    }
  });
  const analysis = kernel.analyze(shape);
  if (!analysis.valid || analysis.solidCount === 0) {
    if (shape !== ctx.shape) kernel.dispose(shape);
    return { status: issue(feature.id, 'error', 'INVALID_SOLID') };
  }
  let status: FeatureStatus = okStatus(feature.id);
  if (outside > 0) status = issue(feature.id, 'warning', 'PATTERN_COPIES_OUTSIDE');
  else if (sources.some((s) => s.mode === 'add') && analysis.solidCount > ctx.shapeAnalysis.solidCount) status = issue(feature.id, 'warning', 'DISJOINT_SOLID');
  return { status, shape, analysis };
};
