/**
 * Décalage d'un contour lisse fait d'une seule courbe, spline fermée ou ellipse (calcul pur).
 *
 * La courbe décalée d'une ellipse ou d'une spline n'est ni une ellipse ni une spline : elle est
 * approchée par une spline fermée qui passe par des points du vrai contour décalé, répartis
 * régulièrement le long de celui-ci. On ajoute des points jusqu'à ce que l'écart entre la spline
 * et le contour décalé reste sous la tolérance. Le résultat n'est pas lié à l'original.
 */
import type { SketchParams } from '../domain/model';
import { distance2, type Vec2 } from '../math/vec';
import { polylineArea, sampleBeziers, sampleEllipse, splineBeziers } from './curves';
import { extractProfiles, type ProfileSegment } from './profiles';

export type SmoothOffset = { points: Vec2[]; deviation: number } | { error: string };

/** Nombre de points du contour décalé de référence. */
const SAMPLES = 720;

/** Le contour fermé qui contient la courbe, s'il est fait de cette seule spline ou ellipse. */
export function smoothLoopOfCurve(sketch: SketchParams, curveId: string): ProfileSegment | null {
  const profiles = extractProfiles(sketch);
  if (!profiles.ok) return null;
  for (const region of profiles.regions) {
    for (const loop of [region.outer, ...region.holes]) {
      if (loop.segments.length !== 1) continue;
      const seg = loop.segments[0]!;
      if (seg.entityId === curveId && (seg.kind === 'spline' || seg.kind === 'ellipse')) return seg;
    }
  }
  return null;
}

/** Points réguliers de la courbe, dans son sens de parcours (sans répéter le premier). */
function samplesOf(seg: ProfileSegment): Vec2[] {
  if (seg.kind === 'ellipse') return sampleEllipse({ center: seg.center, a: seg.a, b: seg.b, angle: seg.angle }, SAMPLES);
  if (seg.kind !== 'spline') return [];
  const per = Math.max(8, Math.ceil(SAMPLES / seg.beziers.length));
  const pts = sampleBeziers(seg.beziers, per, true);
  if (distance2(pts[0]!, pts[pts.length - 1]!) < 1e-9) pts.pop();
  return pts;
}

/** Distance d'un point à une polyligne fermée. */
function distanceToPolyline(p: Vec2, poly: readonly Vec2[]): number {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
    best = Math.min(best, Math.hypot(p.x - a.x - dx * t, p.y - a.y - dy * t));
  }
  return best;
}

/** Vrai si deux côtés non voisins de la polyligne fermée se croisent. */
function selfIntersects(poly: readonly Vec2[]): boolean {
  const n = poly.length;
  const cross = (o: Vec2, a: Vec2, b: Vec2) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  for (let i = 0; i < n; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % n]!;
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const c = poly[j]!;
      const d = poly[(j + 1) % n]!;
      if (Math.max(a.x, b.x) < Math.min(c.x, d.x) || Math.max(c.x, d.x) < Math.min(a.x, b.x) || Math.max(a.y, b.y) < Math.min(c.y, d.y) || Math.max(c.y, d.y) < Math.min(a.y, b.y)) continue;
      if (cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0) return true;
    }
  }
  return false;
}

/** `count` points répartis régulièrement le long de la polyligne fermée. */
function evenlySpaced(poly: readonly Vec2[], count: number): Vec2[] {
  const n = poly.length;
  const cumul = [0];
  for (let i = 0; i < n; i++) cumul.push(cumul[i]! + distance2(poly[i]!, poly[(i + 1) % n]!));
  const total = cumul[n]!;
  const out: Vec2[] = [];
  let k = 0;
  for (let j = 0; j < count; j++) {
    const s = (total * j) / count;
    while (cumul[k + 1]! < s) k++;
    const a = poly[k]!;
    const b = poly[(k + 1) % n]!;
    const t = (s - cumul[k]!) / Math.max(cumul[k + 1]! - cumul[k]!, 1e-12);
    out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  }
  return out;
}

/**
 * Décale la courbe lisse de `distance` (positive vers l'extérieur du contour, négative vers
 * l'intérieur) et renvoie les points de passage d'une spline fermée qui l'approche à `tolerance` près.
 */
export function offsetSmoothCurve(seg: ProfileSegment, distance: number, tolerance = 0.02): SmoothOffset {
  const tooFar = { error: 'Distance trop grande pour ce contour : le contour décalé se retournerait ou se croiserait. Essayez une distance plus petite.' };
  const pts = samplesOf(seg);
  const n = pts.length;
  if (n < 8) return { error: 'Courbe à décaler introuvable.' };
  // Normale extérieure : à droite du parcours si le contour tourne dans le sens trigonométrique.
  const turn = Math.sign(polylineArea(pts)) || 1;
  const off = pts.map((p, i) => {
    const prev = pts[(i - 1 + n) % n]!;
    const next = pts[(i + 1) % n]!;
    const dx = next.x - prev.x;
    const dy = next.y - prev.y;
    const l = Math.hypot(dx, dy) || 1;
    return { x: p.x + ((dy / l) * turn) * distance, y: p.y + ((-dx / l) * turn) * distance };
  });
  if (Math.sign(polylineArea(off)) !== turn || selfIntersects(off)) return tooFar;
  let count = seg.kind === 'spline' ? Math.max(12, 2 * seg.beziers.length) : 16;
  for (;;) {
    const through = evenlySpaced(off, count);
    const spline = sampleBeziers(splineBeziers(through, true), 16, false);
    let deviation = 0;
    for (const p of spline) deviation = Math.max(deviation, distanceToPolyline(p, off));
    for (let i = 0; i < n; i += 4) deviation = Math.max(deviation, distanceToPolyline(off[i]!, spline));
    if (deviation <= tolerance || count >= 256) return { points: through, deviation };
    count = Math.min(256, Math.ceil(count * 1.5));
  }
}
