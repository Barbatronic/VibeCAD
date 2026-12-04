import { makeHingeFeature } from '../../domain/document';
import type { HingeFeature, HingeParams } from '../../domain/model';
import { formatLength, formatNumber } from '../../domain/units';
import type { MeshData } from '../../geometry/kernel';
import type { FeatureDefinition, ParamIssue } from '../definition';

/** Axe de la charnière : l'arête cliquée, décalée de `offset`. */
export function hingeAxis(p: Pick<HingeParams, 'axis' | 'offset'>): HingeParams['axis'] {
  const a = p.axis;
  const o = p.offset;
  if (!a || !o) return a;
  const move = (q: { x: number; y: number; z: number }) => ({ x: q.x + o.x, y: q.y + o.y, z: q.z + o.z });
  return { start: move(a.start), end: move(a.end) };
}

/** Longueur de l'axe (mm). */
export function hingeLength(p: Pick<HingeParams, 'axis'>): number {
  const a = p.axis;
  return a ? Math.hypot(a.end.x - a.start.x, a.end.y - a.start.y, a.end.z - a.start.z) : 0;
}

type P3 = { x: number; y: number; z: number };

/** Point du triangle (a, b, c) le plus proche de p (Ericson, « Real-Time Collision Detection »). */
function closestOnTriangle(p: P3, a: P3, b: P3, c: P3): P3 {
  const sub = (u: P3, v: P3) => ({ x: u.x - v.x, y: u.y - v.y, z: u.z - v.z });
  const dot = (u: P3, v: P3) => u.x * v.x + u.y * v.y + u.z * v.z;
  const at = (o: P3, u: P3, t: number) => ({ x: o.x + u.x * t, y: o.y + u.y * t, z: o.z + u.z * t });
  const ab = sub(b, a);
  const ac = sub(c, a);
  const ap = sub(p, a);
  const d1 = dot(ab, ap);
  const d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return a;
  const bp = sub(p, b);
  const d3 = dot(ab, bp);
  const d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return b;
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return at(a, ab, d1 / (d1 - d3));
  const cp = sub(p, c);
  const d5 = dot(ab, cp);
  const d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return c;
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return at(a, ac, d2 / (d2 - d6));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) return at(b, sub(c, b), (d4 - d3) / (d4 - d3 + (d5 - d6)));
  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  return { x: a.x + ab.x * v + ac.x * w, y: a.y + ab.y * v + ac.y * w, z: a.z + ab.z * v + ac.z * w };
}

/**
 * Distance de l'axe à la matière d'une pièce (son maillage, dans son repère) et direction vers le
 * point le plus proche, perpendiculairement à l'axe : mesurée sur les faces, en quelques points le
 * long de l'axe. Les faces créées par les étapes `ignore` (charnières déjà posées) ne comptent pas.
 * Null si la pièce est vide.
 */
export function hingeReach(mesh: MeshData, axis: { start: P3; end: P3 }, ignore: readonly string[] = []): { gap: number; direction: P3 } | null {
  const d = { x: axis.end.x - axis.start.x, y: axis.end.y - axis.start.y, z: axis.end.z - axis.start.z };
  const length = Math.hypot(d.x, d.y, d.z);
  if (length < 1e-9) return null;
  const k = { x: d.x / length, y: d.y / length, z: d.z / length };
  const samples = [0.02, 0.25, 0.5, 0.75, 0.98].map((t) => ({ x: axis.start.x + d.x * t, y: axis.start.y + d.y * t, z: axis.start.z + d.z * t }));
  const vertex = (i: number): P3 => ({ x: mesh.positions[i * 3]!, y: mesh.positions[i * 3 + 1]!, z: mesh.positions[i * 3 + 2]! });
  let best: { gap: number; direction: P3 } | null = null;
  for (const f of mesh.faces) {
    if (f.tags.length > 0 && f.tags.every((t) => ignore.includes(t.featureId))) continue;
    for (let i = f.start; i + 2 < f.start + f.count; i += 3) {
      const a = vertex(mesh.indices[i]!);
      const b = vertex(mesh.indices[i + 1]!);
      const c = vertex(mesh.indices[i + 2]!);
      for (const s of samples) {
        const q = closestOnTriangle(s, a, b, c);
        const v = { x: q.x - s.x, y: q.y - s.y, z: q.z - s.z };
        // Seulement la composante perpendiculaire à l'axe : la patte part droit vers la pièce.
        const t = v.x * k.x + v.y * k.y + v.z * k.z;
        const r = { x: v.x - t * k.x, y: v.y - t * k.y, z: v.z - t * k.z };
        const gap = Math.hypot(r.x, r.y, r.z);
        // Un point devant ou derrière (face au bout de l'axe, même confondue avec un flanc de la pièce) ne compte pas.
        if (Math.abs(t) > 1e-6) continue;
        if (!best || gap < best.gap - 1e-9) best = { gap, direction: gap > 1e-9 ? { x: r.x / gap, y: r.y / gap, z: r.z / gap } : { x: 0, y: 0, z: 0 } };
      }
    }
  }
  return best;
}

/**
 * Rayon que balaient les pattes de l'autre pièce sur un tour complet, plus le jeu : la place à
 * laisser pour un repli à 180° (suggestion ; à mi-épaisseur il peut traverser la pièce).
 */
export function hingeSweptRelief(p: Pick<HingeParams, 'diameter' | 'clearance' | 'partnerGap'>): number {
  const r = p.diameter / 2;
  return (p.partnerGap !== undefined && p.partnerGap > 0.05 ? Math.hypot(p.partnerGap + 1, r) : r) + p.clearance;
}

/** Rayon creusé en face des charnons de l'autre pièce : le réglage, sinon le minimum (le charnon plus le jeu). */
export function hingeRelief(p: Pick<HingeParams, 'diameter' | 'clearance' | 'relief'>): number {
  return Math.max(p.relief ?? 0, p.diameter / 2 + p.clearance);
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
      return { knuckles: String(p.knuckles), diameter: t(p.diameter), clearance: t(p.clearance), pinDiameter: t(p.pinDiameter), relief: p.relief !== undefined ? t(p.relief) : '', offsetX: t(p.offset?.x ?? 0), offsetY: t(p.offset?.y ?? 0), offsetZ: t(p.offset?.z ?? 0) };
    },
  },
};
