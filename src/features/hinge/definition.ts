import { makeHingeFeature } from '../../domain/document';
import type { HingeFeature, HingeParams } from '../../domain/model';
import { formatLength, formatNumber } from '../../domain/units';
import type { MeshData } from '../../geometry/kernel';
import type { FeatureDefinition, ParamIssue } from '../definition';

/** Longueur de l'axe (mm). */
export function hingeLength(p: Pick<HingeParams, 'axis'>): number {
  const a = p.axis;
  return a ? Math.hypot(a.end.x - a.start.x, a.end.y - a.start.y, a.end.z - a.start.z) : 0;
}

type P3 = { x: number; y: number; z: number };

/**
 * Distance de l'axe à la matière d'une pièce (son maillage, dans son repère) et direction vers le
 * point le plus proche, perpendiculairement à l'axe, entre ses deux bouts. Les faces créées par
 * les étapes `ignore` (charnières déjà posées) ne comptent pas. Null si la pièce est vide.
 */
export function hingeReach(mesh: MeshData, axis: { start: P3; end: P3 }, ignore: readonly string[] = []): { gap: number; direction: P3 } | null {
  const d = { x: axis.end.x - axis.start.x, y: axis.end.y - axis.start.y, z: axis.end.z - axis.start.z };
  const length = Math.hypot(d.x, d.y, d.z);
  if (length < 1e-9) return null;
  const k = { x: d.x / length, y: d.y / length, z: d.z / length };
  const used = new Set<number>();
  for (const f of mesh.faces) {
    if (f.tags.length > 0 && f.tags.every((t) => ignore.includes(t.featureId))) continue;
    for (let i = f.start; i < f.start + f.count; i++) used.add(mesh.indices[i]!);
  }
  let best: { gap: number; direction: P3 } | null = null;
  // Sommets entre les deux bouts de l'axe d'abord ; sinon tous (pièce plus courte que l'axe).
  for (const strict of [true, false]) {
    for (const i of used) {
      const p = { x: mesh.positions[i * 3]! - axis.start.x, y: mesh.positions[i * 3 + 1]! - axis.start.y, z: mesh.positions[i * 3 + 2]! - axis.start.z };
      const t = p.x * k.x + p.y * k.y + p.z * k.z;
      if (strict && (t < -1e-6 || t > length + 1e-6)) continue;
      const r = { x: p.x - t * k.x, y: p.y - t * k.y, z: p.z - t * k.z };
      const gap = Math.hypot(r.x, r.y, r.z);
      if (!best || gap < best.gap - 1e-9) best = { gap, direction: gap > 1e-9 ? { x: r.x / gap, y: r.y / gap, z: r.z / gap } : { x: 0, y: 0, z: 0 } };
    }
    if (best) break;
  }
  return best;
}

/** Rayon creusé en face des charnons de l'autre pièce, calculé : leur cercle, ou celui que balaient ses pattes, plus le jeu. */
export function hingeAutoRelief(p: Pick<HingeParams, 'diameter' | 'clearance' | 'partnerGap'>): number {
  const r = p.diameter / 2;
  return (p.partnerGap !== undefined && p.partnerGap > 0.05 ? Math.hypot(p.partnerGap + 1, r) : r) + p.clearance;
}

/** Rayon creusé en face des charnons de l'autre pièce : le réglage, sinon le calcul ; au moins le charnon plus le jeu. */
export function hingeRelief(p: Pick<HingeParams, 'diameter' | 'clearance' | 'partnerGap' | 'relief'>): number {
  return Math.max(p.relief ?? hingeAutoRelief(p), p.diameter / 2 + p.clearance);
}

/** Un charnon : de `from` à `to` mm le long de l'axe, depuis son début. */
export type HingeSpan = { from: number; to: number };

/**
 * Répartition le long de l'axe : la longueur est partagée en `knuckles` parts égales, attribuées en
 * alternance aux deux pièces. Chaque charnon laisse la moitié du jeu à ses deux bouts (pas aux bouts
 * de l'axe) ; la place réservée aux charnons de l'autre pièce s'élargit d'autant.
 */
export function hingeLayout(p: HingeParams): { own: HingeSpan[]; other: HingeSpan[] } {
  const length = hingeLength(p);
  const n = p.knuckles;
  const step = length / n;
  const half = p.clearance / 2;
  const own: HingeSpan[] = [];
  const other: HingeSpan[] = [];
  for (let i = 0; i < n; i++) {
    const first = i === 0;
    const last = i === n - 1;
    const mine = (i % 2 === 0) === (p.side === 'odd');
    if (mine) own.push({ from: i * step + (first ? 0 : half), to: (i + 1) * step - (last ? 0 : half) });
    else other.push({ from: i * step - (first ? 0 : half), to: (i + 1) * step + (last ? 0 : half) });
  }
  return { own, other };
}

/** Cône d'axe imprimé : rayon de la base (sur la face du charnon) et hauteur (pente à 45°). */
export function hingeConeSize(p: Pick<HingeParams, 'diameter'>): { radius: number; height: number } {
  const radius = p.diameter / 3;
  return { radius, height: radius };
}

/**
 * Cônes d'un axe imprimé en place, pour cette pièce : à chaque jonction entre deux charnons, le
 * charnon impair (1er, 3e…) porte une pointe et le charnon pair un creux. `at` : position (mm le
 * long de l'axe) de la face du charnon à pointe, `towards` : +1 ou −1, vers le charnon à creux.
 */
export function hingeCones(p: HingeParams): { male: { at: number; towards: 1 | -1 }[]; female: { at: number; towards: 1 | -1 }[] } {
  const step = hingeLength(p) / p.knuckles;
  const half = p.clearance / 2;
  const male: { at: number; towards: 1 | -1 }[] = [];
  const female: { at: number; towards: 1 | -1 }[] = [];
  for (let i = 0; i + 1 < p.knuckles; i++) {
    const b = (i + 1) * step;
    // Le charnon d'indice pair (1er, 3e…) porte la pointe.
    const cone = i % 2 === 0 ? { at: b - half, towards: 1 as const } : { at: b + half, towards: -1 as const };
    (p.side === 'odd' ? male : female).push(cone);
  }
  return { male, female };
}

export function hingeIssues(p: HingeParams): ParamIssue[] {
  const issues: ParamIssue[] = [];
  if (!Number.isInteger(p.knuckles) || p.knuckles < 2 || p.knuckles > 25) issues.push({ field: 'knuckles', message: 'Le nombre de charnons doit être un entier entre 2 et 25.' });
  if (!(p.diameter >= 2) || p.diameter > 100) issues.push({ field: 'diameter', message: 'Le diamètre des charnons doit être compris entre 2 et 100 mm.' });
  if (!(p.clearance >= 0) || p.clearance > 3) issues.push({ field: 'clearance', message: 'Le jeu doit être compris entre 0 et 3 mm (0,3 à 0,5 mm en impression 3D).' });
  if (p.relief !== undefined && !(p.relief >= p.diameter / 2 + p.clearance - 1e-9))
    issues.push({ field: 'relief', message: `Le dégagement doit laisser passer les charnons de l’autre pièce : au moins ${formatNumber(p.diameter / 2 + p.clearance, 2)} mm (rayon du charnon plus le jeu).` });
  const cones = p.pin === 'cones';
  if (!cones && (!(p.pinDiameter >= 0) || (p.pinDiameter > 0 && !(p.pinDiameter <= p.diameter - 1.5))))
    issues.push({ field: 'pinDiameter', message: `Le trou de l’axe doit laisser au moins 0,75 mm de paroi (moins de ${formatNumber(p.diameter - 1.5, 2)} mm) ; 0 : pas de trou.` });
  const length = hingeLength(p);
  if (p.axis && Number.isInteger(p.knuckles) && p.knuckles >= 2 && !(length / p.knuckles - p.clearance >= 1))
    issues.push({ field: 'knuckles', message: `Trop de charnons pour ${formatLength(length)} : chacun ferait moins d’1 mm. Réduisez leur nombre ou le jeu.` });
  else if (cones && p.axis && Number.isInteger(p.knuckles) && p.knuckles >= 2) {
    // Un charnon à creux en a un à chaque bout : il lui faut deux creux et 1 mm de matière entre eux.
    const { height } = hingeConeSize(p);
    const need = 2 * (height + p.clearance * (Math.SQRT2 - 1)) + 1 + p.clearance;
    if (!(length / p.knuckles >= need))
      issues.push({ field: 'knuckles', message: `Axe imprimé : chaque charnon doit mesurer au moins ${formatNumber(need, 1)} mm pour loger ses cônes. Réduisez le nombre de charnons ou leur diamètre.` });
  }
  return issues;
}

export const hingeDefinition: FeatureDefinition<HingeFeature> = {
  type: 'hinge',
  label: 'Charnière',
  namePrefix: 'Charnière',
  explanation:
    'Générateur : charnière entre deux pièces (une boîte et son couvercle…), posée sur une arête droite cliquée dans la vue 3D. Les charnons se partagent en alternance entre les deux pièces, avec du jeu et un trou pour l’axe (filament, vis ou clou). Les deux pièces restent réglées ensemble.',
  icon: 'hinge',
  affectsSolid: true,
  dependencies: () => [],
  validate(feature) {
    const issues = hingeIssues(feature.params);
    if (!feature.params.axis) issues.push({ field: 'axis', message: 'Cliquez dans la vue 3D l’arête droite où poser la charnière (là où les deux pièces se rejoignent).' });
    return issues;
  },
  summary(feature) {
    const p = feature.params;
    const pin = p.pin === 'cones' ? ', axe imprimé' : p.pinDiameter > 0 ? `, axe Ø ${formatNumber(p.pinDiameter, 2)}` : '';
    return `${p.knuckles} charnons Ø ${formatNumber(p.diameter, 2)} sur ${formatLength(hingeLength(p))}, jeu ${formatNumber(p.clearance, 2)}${pin} (charnons ${p.side === 'odd' ? 'impairs' : 'pairs'})`;
  },
  tool: {
    input: 'part',
    requiresSolid: true,
    requiresSolidReason: 'La charnière s’accroche à la pièce : créez d’abord son volume (une extrusion).',
    previewKind: 'modify',
    create: (doc, part) => makeHingeFeature(doc, part),
    initialFields: (feature) => {
      const t = (v: number) => String(v).replace('.', ',');
      const p = feature.params;
      return { knuckles: String(p.knuckles), diameter: t(p.diameter), clearance: t(p.clearance), pinDiameter: t(p.pinDiameter), relief: p.relief !== undefined ? t(p.relief) : '' };
    },
  },
};
