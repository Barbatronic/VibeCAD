/**
 * Choix et description des supports d'esquisse. Une face est toujours désignée par une
 * référence sémantique (fonction + rôle + élément d'esquisse), jamais par un numéro transitoire.
 */
import type { FaceRef, Part } from '../../domain/model';
import { sameFaceRef } from '../../domain/paint';
import type { FaceMeshInfo, FaceTag } from '../../geometry/kernel';

const ROLE_RANK: Record<FaceRef['role'], number> = { end: 0, start: 1, imported: 2, side: 3, blend: 4 };

/** Étiquettes d'une face, de la plus stable (fonction la plus ancienne de l'historique) à la moins stable. */
function rankedTags(tags: readonly FaceTag[], part: Part): FaceTag[] {
  const order = new Map(part.features.map((f, i) => [f.id, i]));
  return [...tags].sort(
    (a, b) => (order.get(a.featureId) ?? 1e9) - (order.get(b.featureId) ?? 1e9) || ROLE_RANK[a.role] - ROLE_RANK[b.role],
  );
}

function refOf(t: FaceTag): FaceRef {
  const ref: FaceRef = { featureId: t.featureId, role: t.role };
  if (t.entityId !== undefined) ref.entityId = t.entityId;
  if (t.index !== undefined) ref.index = t.index;
  return ref;
}

/**
 * Référence la plus stable d'une face : celle de la fonction la plus ancienne de l'historique
 * (une face fusionnée porte plusieurs étiquettes).
 */
export function pickFaceReference(tags: readonly FaceTag[], part: Part): FaceRef | null {
  const t = rankedTags(tags, part)[0];
  return t ? refOf(t) : null;
}

/**
 * Référence d'une face plane qui retrouve son sens : la plus stable dont toutes les faces planes
 * qui la portent ont la même normale. Deux rebords de tôlerie, une symétrie ou un pliage peuvent
 * donner la même étiquette à des faces opposées : la première trouvée serait alors la mauvaise.
 * À défaut, la plus stable.
 */
export function pickPlanarFaceReference(faces: readonly FaceMeshInfo[], index: number, part: Part): FaceRef | null {
  const face = faces[index];
  if (!face) return null;
  const n = face.plane?.normal;
  if (!n) return pickFaceReference(face.tags, part);
  const ranked = rankedTags(face.tags, part);
  const parallel = (t: FaceTag) =>
    faces.every((f) => !f.plane || !f.tags.some((x) => sameFaceRef(x, t)) || f.plane.normal.x * n.x + f.plane.normal.y * n.y + f.plane.normal.z * n.z > 0.999);
  const t = ranked.find(parallel) ?? ranked[0];
  return t ? refOf(t) : null;
}

/** Description lisible d'une face, ex. « face d'arrivée de « Extrusion 1 » ». */
export function describeFaceRef(ref: FaceRef, part: Part | undefined): string {
  const feature = part?.features.find((f) => f.id === ref.featureId);
  const name = feature ? `« ${feature.name} »` : 'une étape supprimée';
  if (feature?.type === 'pattern') return `face de l’exemplaire n° ${(ref.index ?? 0) + 1} de ${name}`;
  if (feature?.type === 'mirror') return `face du reflet de ${name}`;
  if (feature?.type === 'split') return `face de coupe de ${name}`;
  if (ref.role === 'imported') return `face n° ${(ref.index ?? 0) + 1} de ${name}`;
  if (ref.role === 'blend') return feature?.type === 'chamfer' ? `face de chanfrein de ${name}` : `face arrondie de ${name}`;
  if (feature?.type === 'hole') return `paroi de ${name}`;
  if (feature?.type === 'pocket') return ref.role === 'side' ? `paroi de ${name}` : `fond de ${name}`;
  if (ref.role === 'end') return `face d’arrivée de ${name}`;
  if (ref.role === 'start') return `face de départ de ${name}`;
  return `face latérale de ${name}`;
}
