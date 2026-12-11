/**
 * Disponibilité des commandes. Une commande indisponible reste visible et explique ce qu'il
 * faut faire ou sélectionner pour pouvoir l'utiliser.
 */
import { standalonePoints } from '../sketch/model';
import { findPart, PATTERN_SOURCE_TYPES } from '../domain/document';
import type { FeatureType, Id, Part, SketchFeature } from '../domain/model';
import type { FeatureDefinition } from '../features/definition';
import { FEATURE_DEFINITIONS } from '../features/registry';
import type { AppState } from './state';

export type Availability = { ok: true } | { ok: false; reason: string };

const yes: Availability = { ok: true };
const no = (reason: string): Availability => ({ ok: false, reason });

export function activePart(state: AppState): Part | undefined {
  return findPart(state.doc, state.activePartId) ?? state.doc.parts[0];
}

/** Composant de bibliothèque dont l'historique est verrouillé. */
export function partLocked(part: Part | undefined): boolean {
  return !!part?.component && !part.component.editable;
}

/** Explication pour une modification refusée sur un composant verrouillé. */
export function lockedReason(part: Part): string {
  return `« ${part.name} » est un composant de bibliothèque : rendez-le modifiable (panneau Historique) pour changer sa forme.`;
}

export function sketchProfileOk(state: AppState, partId: Id, sketchId: Id): boolean | null {
  const result = state.display[partId]?.result;
  const sk = result?.sketches.find((s) => s.featureId === sketchId);
  if (!sk) return null;
  return sk.profile.ok;
}

function usedSketchIds(part: Part): Set<Id> {
  const used = new Set<Id>();
  for (const f of part.features) if (f.type === 'extrude' || f.type === 'pocket' || f.type === 'engrave' || f.type === 'hole') used.add(f.params.sketchId);
  return used;
}

/** Vrai si l'esquisse donne au moins un centre de perçage : un point seul ou un cercle dessiné. */
function hasHoleCenters(sketch: SketchFeature): boolean {
  return standalonePoints(sketch.params).length > 0 || sketch.params.entities.some((e) => e.type === 'circle' && !e.reference);
}

/**
 * Esquisse proposée pour une extrusion, une poche ou un perçage : la sélection, sinon la dernière
 * non utilisée. Il lui faut un contour fermé, ou pour un perçage un point seul ou un cercle.
 */
export function suggestedSketch(state: AppState, part: Part, type?: FeatureType): SketchFeature | null {
  const sketches = part.features.filter((f): f is SketchFeature => f.type === 'sketch');
  const usable = (s: SketchFeature) =>
    type === 'hole' ? hasHoleCenters(s) : type === 'fold' ? s.params.entities.some((e) => e.type === 'line' && !e.reference) : sketchProfileOk(state, part.id, s.id) !== false;
  const sel = state.selection;
  if (sel?.kind === 'feature' && sel.partId === part.id) {
    const s = sketches.find((f) => f.id === sel.featureId);
    if (s && usable(s)) return s;
  }
  const used = usedSketchIds(part);
  const candidates = sketches.filter(usable);
  return [...candidates].reverse().find((s) => !used.has(s.id)) ?? candidates[candidates.length - 1] ?? null;
}

/** Vrai si la sélection est une face plane d'une pièce à jour. */
export function planarFaceSelected(state: AppState): boolean {
  const sel = state.selection;
  if (sel?.kind !== 'face') return false;
  const display = state.display[sel.partId];
  return !!display && !display.stale && display.mesh?.faces[sel.index]?.surface === 'plane';
}

export function partHasSolid(state: AppState, partId: Id): boolean {
  return !!state.display[partId]?.result.analysis && (state.display[partId]?.result.analysis?.solidCount ?? 0) > 0;
}

function baseAvailability(state: AppState): Availability | null {
  if (state.kernel.status === 'loading') return no('Le moteur de calcul se prépare, patientez quelques secondes.');
  if (state.kernel.status === 'error') return no('Le moteur de calcul n’a pas pu démarrer.');
  if (state.mode.kind !== 'model') return no('Terminez ou annulez d’abord l’opération en cours (boutons Valider / Annuler à droite).');
  return null;
}

export function sketchAvailability(state: AppState): Availability {
  const part = activePart(state);
  return baseAvailability(state) ?? (part && partLocked(part) ? no(lockedReason(part)) : yes);
}

/** Disponibilité d'une opération de la barre d'outils (extrusion, poche…), avec explication. */
export function toolAvailability(state: AppState, type: FeatureType): Availability {
  const base = baseAvailability(state);
  if (base) return base;
  const def = FEATURE_DEFINITIONS[type] as unknown as FeatureDefinition;
  if (!def.tool) return no('Cette opération ne se crée pas depuis la barre d’outils.');
  const part = activePart(state);
  if (!part) return no('Créez d’abord une pièce.');
  if (partLocked(part)) return no(lockedReason(part));
  const label = def.label.toLowerCase();
  if (def.tool.requiresSolid && !partHasSolid(state, part.id)) {
    return no(def.tool.requiresSolidReason ?? `Il faut d’abord un volume pour créer une ${label}.`);
  }
  if (def.tool.input === 'edges' || def.tool.input === 'faces') return yes;
  if (def.tool.input === 'part') {
    if (type === 'pattern' && !part.features.some((f) => PATTERN_SOURCE_TYPES.includes(f.type))) {
      return no('Il n’y a encore rien à répéter : faites d’abord une extrusion, une poche ou une révolution.');
    }
    return yes;
  }
  // Face plane choisie dans la vue : l'extrusion ou la poche part de son contour.
  if ((type === 'extrude' || type === 'pocket') && planarFaceSelected(state)) return yes;
  const sketches = part.features.filter((f) => f.type === 'sketch');
  if (sketches.length === 0) return no(`Pour créer une ${label}, dessinez d’abord une esquisse fermée (bouton « Esquisse »).`);
  if (!suggestedSketch(state, part, type)) {
    return no(
      type === 'hole'
        ? 'Aucune esquisse n’a de point ni de cercle : posez un point (outil Point) là où percer.'
        : type === 'fold'
          ? 'Dessinez d’abord, sur la tôle, une esquisse avec un trait : c’est la ligne de pli.'
          : 'Aucune esquisse n’a de contour fermé : terminez le contour avant de continuer.',
    );
  }
  return yes;
}

/** Types de fonctions proposés dans la barre d'outils, dans l'ordre du registre. */
export function toolFeatureTypes(): FeatureType[] {
  return (Object.keys(FEATURE_DEFINITIONS) as FeatureType[]).filter((t) => (FEATURE_DEFINITIONS[t] as unknown as FeatureDefinition).tool);
}

export function measureAvailability(state: AppState): Availability {
  const base = baseAvailability(state);
  if (base) return base;
  if (!state.doc.parts.some((p) => partHasSolid(state, p.id))) return no('Il faut au moins un volume à mesurer.');
  return yes;
}

export function exportAvailability(state: AppState): Availability {
  if (state.kernel.status !== 'ready') return no('Le moteur de calcul n’est pas prêt.');
  if (!state.doc.parts.some((p) => partHasSolid(state, p.id))) return no('Aucune pièce n’a encore de volume à exporter.');
  return yes;
}
