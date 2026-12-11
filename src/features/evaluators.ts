/** Registre des évaluateurs géométriques (exécutés dans le worker de calcul ou dans les tests). */
import type { Feature, FeatureType } from '../domain/model';
import type { FeatureEvaluator } from './evaluation';
import { evaluateSweep } from './sweep/evaluate';
import { evaluateSheet } from './sheet/evaluate';
import { evaluateImage } from './image/evaluate';
import { evaluateFlange } from './flange/evaluate';
import { evaluateFold } from './fold/evaluate';
import { evaluateSplit } from './split/evaluate';
import { evaluateDraft } from './draft/evaluate';
import { evaluateThicken } from './thicken/evaluate';
import { evaluateLoft } from './loft/evaluate';
import { evaluateShell } from './shell/evaluate';
import { evaluatePrimitive } from './primitive/evaluate';
import { evaluateGear } from './gear/evaluate';
import { evaluateServo } from './servo/evaluate';
import { evaluateBeam } from './beam/evaluate';
import { evaluateThread } from './thread/evaluate';
import { evaluateMove } from './move/evaluate';
import { evaluateHole } from './hole/evaluate';
import { evaluatePlane } from './plane/evaluate';
import { evaluateAxis } from './axis/evaluate';
import { evaluateMirror } from './mirror/evaluate';
import { evaluateChamfer } from './chamfer/evaluate';
import { evaluateExtrude } from './extrude/evaluate';
import { evaluateFillet } from './fillet/evaluate';
import { evaluateImportedSolid } from './imported/evaluate';
import { evaluatePocket } from './pocket/evaluate';
import { evaluateEngrave } from './engrave/evaluate';
import { evaluateRevolve } from './revolve/evaluate';
import { evaluatePattern } from './pattern/evaluate';
import { evaluateSketch } from './sketch/evaluate';

type Evaluators = { [T in FeatureType]: FeatureEvaluator<Extract<Feature, { type: T }>> };

export const FEATURE_EVALUATORS: Evaluators = {
  sketch: evaluateSketch,
  sheet: evaluateSheet,
  flange: evaluateFlange,
  fold: evaluateFold,
  image: evaluateImage,
  extrude: evaluateExtrude,
  primitive: evaluatePrimitive,
  gear: evaluateGear,
  servo: evaluateServo,
  beam: evaluateBeam,
  thread: evaluateThread,
  move: evaluateMove,
  hole: evaluateHole,
  plane: evaluatePlane,
  axis: evaluateAxis,
  pocket: evaluatePocket,
  engrave: evaluateEngrave,
  revolve: evaluateRevolve,
  loft: evaluateLoft,
  sweep: evaluateSweep,
  split: evaluateSplit,
  draft: evaluateDraft,
  thicken: evaluateThicken,
  pattern: evaluatePattern,
  mirror: evaluateMirror,
  shell: evaluateShell,
  fillet: evaluateFillet,
  chamfer: evaluateChamfer,
  'imported-solid': evaluateImportedSolid,
};

export function evaluatorOf<F extends Feature>(feature: F): FeatureEvaluator<F> {
  return FEATURE_EVALUATORS[feature.type] as unknown as FeatureEvaluator<F>;
}
