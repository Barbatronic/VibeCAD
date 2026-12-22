/** Libellés du calcul en cours ou arrêté : pièce, étape et rang dans l'historique. */
import type { Id } from '../domain/model';
import type { AppState } from './state';

/** Durée (ms) à partir de laquelle l'arrêt du calcul est proposé. */
export const STOP_CALC_AFTER_MS = 2000;

export interface StepNames {
  part: string;
  /** Null : les étapes sont calculées, le maillage d'affichage est en cours. */
  feature: string | null;
}

/** Noms de la pièce et de l'étape (étape en cours de création comprise). */
export function stepNames(s: AppState, step: { partId: Id; featureId: Id | null }): StepNames {
  const part = s.doc.parts.find((p) => p.id === step.partId);
  const draft = s.mode.kind === 'feature' && s.mode.draft.feature.id === step.featureId ? s.mode.draft.feature : undefined;
  const feature = step.featureId ? (draft ?? part?.features.find((f) => f.id === step.featureId)) : undefined;
  return { part: part?.name ?? '', feature: feature?.name ?? null };
}

/** « Head · Congé 3 (12/48) », ou null si aucune étape n'est annoncée. */
export function calcStepLabel(s: AppState): string | null {
  const step = s.calcStep;
  if (!step) return null;
  const n = stepNames(s, step);
  return n.feature ? `${n.part} · ${n.feature} (${step.index}/${step.count})` : `${n.part} · affichage`;
}
