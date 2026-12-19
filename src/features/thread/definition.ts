import { makeThreadFeature } from '../../domain/document';
import type { ThreadFeature } from '../../domain/model';
import { formatLength, formatNumber } from '../../domain/units';
import type { FeatureDefinition, ParamIssue } from '../definition';

/** Pas ISO à gros filet (M3 : 0,5 … M24 : 3), celui de la taille juste inférieure au diamètre. */
const ISO_COARSE: readonly (readonly [number, number])[] = [[1, 0.25], [2, 0.4], [3, 0.5], [4, 0.7], [5, 0.8], [6, 1], [8, 1.25], [10, 1.5], [12, 1.75], [16, 2], [20, 2.5], [24, 3], [30, 3.5], [36, 4], [42, 4.5], [48, 5]];
export function isoCoarsePitch(diameter: number): number {
  let pitch = ISO_COARSE[0]![1];
  for (const [d, p] of ISO_COARSE) if (diameter >= d - 1e-9) pitch = p;
  return pitch;
}

/** Pas du filetage : celui saisi, sinon le pas ISO gros du diamètre (il suit alors le diamètre). */
export function threadPitch(p: Pick<ThreadFeature['params'], 'pitch' | 'diameter'>): number {
  return p.pitch ?? isoCoarsePitch(p.diameter);
}

/** Hauteur du filet ISO (0,613 × pas) : le fond de filet est au diamètre moins deux fois cette hauteur. */
export const THREAD_DEPTH = 0.6134;

export function threadIssues(p: ThreadFeature['params']): ParamIssue[] {
  const issues: ParamIssue[] = [];
  if (!(p.diameter > 0) || p.diameter > 500) issues.push({ field: 'diameter', message: 'Le diamètre doit être compris entre 0 et 500 mm.' });
  if (!(p.length > 0) || p.length > 2000) issues.push({ field: 'length', message: 'La longueur doit être comprise entre 0 et 2 000 mm.' });
  if (p.pitch !== undefined && !(p.pitch > 0)) issues.push({ field: 'pitch', message: 'Le pas doit être supérieur à 0 mm.' });
  if (issues.length > 0) return issues;
  const pitch = threadPitch(p);
  if (pitch > p.diameter / 3) issues.push({ field: 'pitch', message: 'Le pas doit être au plus le tiers du diamètre (sinon le filet mange tout le noyau).' });
  else if (p.length < 2 * pitch) issues.push({ field: 'length', message: 'La longueur doit faire au moins deux pas.' });
  return issues;
}

export const threadDefinition: FeatureDefinition<ThreadFeature> = {
  type: 'thread',
  label: 'Filetage',
  namePrefix: 'Filetage',
  explanation: 'Vis ou tige filetée (ajoutée), taraudage (creusé) : filet ISO à 60° réglé par son diamètre, son pas et sa longueur, bouts chanfreinés.',
  icon: 'thread',
  affectsSolid: true,
  dependencies: () => [],
  validate: (feature) => threadIssues(feature.params),
  summary(feature) {
    const p = feature.params;
    const n = (v: number) => formatNumber(v, 2);
    return `Ø ${n(p.diameter)} au pas de ${n(threadPitch(p))} × ${formatLength(p.length)}${p.axis !== 'Z' ? ` selon ${p.axis}` : ''}${p.operation === 'cut' ? ' (taraudage)' : ''}`;
  },
  tool: {
    input: 'part',
    requiresSolid: false,
    previewKind: 'modify',
    create: (doc, part) => makeThreadFeature(doc, part),
    initialFields: (feature) => {
      const t = (v: number) => String(v).replace('.', ',');
      const p = feature.params;
      // Pas absent : le pas ISO du diamètre, que le panneau met à jour avec le diamètre.
      return { diameter: t(p.diameter), pitch: t(threadPitch(p)), length: t(p.length), x: t(p.position.x), y: t(p.position.y), z: t(p.position.z) };
    },
  },
};
