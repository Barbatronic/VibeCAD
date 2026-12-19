import type { ThreadFeature } from '../../domain/model';
import { issue } from '../../domain/status';
import type { GeometryKernel, KernelShape } from '../../geometry/kernel';
import type { FeatureEvaluator } from '../evaluation';
import { combineVolume } from '../volume-tool';
import { threadDefinition, threadPitch } from './definition';

/** Filetage seul, au pas saisi ou au pas ISO du diamètre. */
export function threadShape(kernel: GeometryKernel, feature: ThreadFeature): KernelShape {
  const p = feature.params;
  return kernel.makeThread({ featureId: feature.id, diameter: p.diameter, pitch: threadPitch(p), length: p.length, axis: p.axis, position: p.position });
}

export const evaluateThread: FeatureEvaluator<ThreadFeature> = (feature, ctx) => {
  const paramIssues = threadDefinition.validate(feature);
  if (paramIssues.length > 0) return { status: issue(feature.id, 'error', 'INVALID_PARAMETER', { message: paramIssues[0]!.message }) };
  return combineVolume(feature.id, feature.params.operation, ctx, () => threadShape(ctx.kernel, feature));
};
