/**
 * Répétition le long d'un chemin : postes des exemplaires sur les lignes, arcs et courbes d'une
 * esquisse mises bout à bout, puis placements 3D (translation, et rotation autour de la normale
 * de l'esquisse quand les exemplaires suivent la direction du chemin).
 */
import type { Frame3D } from '../../math/frame';
import { frameMatrix4, invertRigid4, multiply4, rotationZ4, translation4, type Mat4 } from '../../math/mat4';
import type { Vec2, Vec3 } from '../../math/vec';
import { ellipsePoint, sampleBeziers } from '../../sketch/curves';
import type { ProfileSegment } from '../../sketch/profiles';

/** Morceau élémentaire du chemin : droite, ou arc de cercle (`sweep` signé, en radians). */
type Piece =
  | { kind: 'line'; start: Vec2; end: Vec2; length: number }
  | { kind: 'arc'; center: Vec2; radius: number; from: number; sweep: number; length: number };

/** Morceaux de courbe libre (spline, ellipse) remplacés par des cordes. */
const CURVE_SAMPLES = 96;

function line(start: Vec2, end: Vec2): Piece {
  return { kind: 'line', start, end, length: Math.hypot(end.x - start.x, end.y - start.y) };
}

function polyline(points: Vec2[]): Piece[] {
  return points.slice(1).map((p, i) => line(points[i]!, p));
}

function pieces(segment: ProfileSegment): Piece[] {
  switch (segment.kind) {
    case 'line':
      return [line(segment.start, segment.end)];
    case 'circle': {
      const sweep = (segment.clockwise ? -1 : 1) * 2 * Math.PI;
      return [{ kind: 'arc', center: segment.center, radius: segment.radius, from: 0, sweep, length: 2 * Math.PI * segment.radius }];
    }
    case 'arc': {
      const from = Math.atan2(segment.start.y - segment.center.y, segment.start.x - segment.center.x);
      const to = Math.atan2(segment.end.y - segment.center.y, segment.end.x - segment.center.x);
      const turn = 2 * Math.PI;
      let sweep = (((to - from) % turn) + turn) % turn;
      if (sweep < 1e-12) sweep = turn;
      if (segment.clockwise) sweep -= turn;
      return [{ kind: 'arc', center: segment.center, radius: segment.radius, from, sweep, length: Math.abs(sweep) * segment.radius }];
    }
    case 'spline':
      return polyline(sampleBeziers(segment.beziers, CURVE_SAMPLES));
    case 'ellipse': {
      const dir = segment.clockwise ? -1 : 1;
      const pts = Array.from({ length: CURVE_SAMPLES * 2 + 1 }, (_, i) => ellipsePoint(segment, (dir * 2 * Math.PI * i) / (CURVE_SAMPLES * 2)));
      return polyline(pts);
    }
  }
}

/** Point et direction (angle de la tangente, radians) à la distance `s` du début d'un morceau. */
function at(piece: Piece, s: number): { point: Vec2; angle: number } {
  if (piece.kind === 'line') {
    const t = piece.length > 0 ? s / piece.length : 0;
    return {
      point: { x: piece.start.x + (piece.end.x - piece.start.x) * t, y: piece.start.y + (piece.end.y - piece.start.y) * t },
      angle: Math.atan2(piece.end.y - piece.start.y, piece.end.x - piece.start.x),
    };
  }
  const sign = Math.sign(piece.sweep);
  const a = piece.from + (sign * s) / piece.radius;
  return { point: { x: piece.center.x + piece.radius * Math.cos(a), y: piece.center.y + piece.radius * Math.sin(a) }, angle: a + (sign * Math.PI) / 2 };
}

export interface PathStation {
  /** Position dans le plan de l'esquisse du chemin. */
  point: Vec2;
  /** Direction du chemin à cet endroit (radians, dans le plan de l'esquisse). */
  angle: number;
}

/** Distance le long d'un morceau du point le plus proche de `p`, et l'écart à ce point. */
function nearest(piece: Piece, p: Vec2): { s: number; gap: number } {
  let s: number;
  if (piece.kind === 'line') {
    const dx = piece.end.x - piece.start.x;
    const dy = piece.end.y - piece.start.y;
    const t = piece.length > 0 ? ((p.x - piece.start.x) * dx + (p.y - piece.start.y) * dy) / (piece.length * piece.length) : 0;
    s = Math.min(1, Math.max(0, t)) * piece.length;
  } else {
    // Angle de `p` compté depuis le départ de l'arc, dans son sens de parcours.
    const turn = 2 * Math.PI;
    const sign = Math.sign(piece.sweep);
    const a = Math.atan2(p.y - piece.center.y, p.x - piece.center.x);
    const along = (((sign * (a - piece.from)) % turn) + turn) % turn;
    const span = Math.abs(piece.sweep);
    // Hors de l'arc : l'extrémité la plus proche.
    s = (along <= span ? along : along - span < turn - along ? span : 0) * piece.radius;
  }
  const q = at(piece, s).point;
  return { s, gap: Math.hypot(q.x - p.x, q.y - p.y) };
}

/** Distance depuis le début du chemin de son point le plus proche de `p`. */
function project(all: readonly Piece[], p: Vec2): number {
  let best = { s: 0, gap: Infinity };
  let before = 0;
  for (const piece of all) {
    const n = nearest(piece, p);
    if (n.gap < best.gap - 1e-9) best = { s: before + n.s, gap: n.gap };
    before += piece.length;
  }
  return best.s;
}

export interface PathLayout {
  count: number;
  /** Vrai : exemplaires répartis sur toute la longueur ; faux : espacés de `spacing`. */
  fit: boolean;
  spacing: number;
  /** Vrai : parcours dans l'autre sens. */
  reversed: boolean;
  /**
   * Position de l'original (dans le plan de l'esquisse) : la répétition part du point du chemin
   * le plus proche. Sans elle, elle part du début du chemin (de son bout si `reversed`).
   */
  anchor?: Vec2;
}

export type PathStations = { ok: true; length: number; stations: PathStation[] } | { ok: false; length: number; reason: 'empty' | 'too-short' | 'at-end' };

/** Longueur totale d'un chemin (mm). */
export function pathLength(segments: readonly ProfileSegment[]): number {
  return segments.flatMap(pieces).reduce((sum, p) => sum + p.length, 0);
}

/**
 * Postes des exemplaires, l'original compris (en premier, au point de départ). Réparti sur un
 * chemin ouvert, le dernier exemplaire tombe au bout ; sur un chemin fermé, les exemplaires font
 * le tour sans que le dernier retombe sur l'original.
 */
export function pathStations(segments: readonly ProfileSegment[], closed: boolean, layout: PathLayout): PathStations {
  const all = segments.flatMap(pieces).filter((p) => p.length > 1e-9);
  const length = all.reduce((sum, p) => sum + p.length, 0);
  if (all.length === 0 || length < 1e-6) return { ok: false, length, reason: 'empty' };
  const n = layout.count;
  const dir = layout.reversed ? -1 : 1;
  const start = layout.anchor ? project(all, layout.anchor) : layout.reversed ? length : 0;
  // Longueur disponible : tout le tour d'un chemin fermé, sinon jusqu'au bout dans le sens choisi.
  const room = closed ? length : layout.reversed ? start : length - start;
  const step = layout.fit ? room / (closed ? n : n - 1) : layout.spacing;
  if (room < 1e-6 || (n - 1) * step > room + 1e-6) return { ok: false, length: room, reason: room < 1e-6 ? 'at-end' : 'too-short' };
  const stations: PathStation[] = [];
  for (let k = 0; k < n; k++) {
    const raw = start + dir * k * step;
    const target = closed ? ((raw % length) + length) % length : Math.min(length, Math.max(0, raw));
    let rest = target;
    let i = 0;
    while (i < all.length - 1 && rest > all[i]!.length) rest -= all[i++]!.length;
    const piece = all[i]!;
    const where = at(piece, Math.min(rest, piece.length));
    stations.push(layout.reversed ? { point: where.point, angle: where.angle + Math.PI } : where);
  }
  return { ok: true, length, stations };
}

const place = (frame: Frame3D, p: Vec2): Vec3 => ({
  x: frame.origin.x + frame.xAxis.x * p.x + frame.yAxis.x * p.y,
  y: frame.origin.y + frame.xAxis.y * p.x + frame.yAxis.y * p.y,
  z: frame.origin.z + frame.xAxis.z * p.x + frame.yAxis.z * p.y,
});

/**
 * Placements des copies (l'original, au premier poste, n'est pas compris) : chaque copie est
 * déplacée du premier poste au sien et, si `aligned`, tournée autour de la normale de l'esquisse
 * d'autant que la direction du chemin a tourné.
 */
export function pathMatrices(frame: Frame3D, stations: readonly PathStation[], aligned: boolean): { index: number; matrix: Mat4 }[] {
  const first = stations[0];
  if (!first) return [];
  const origin = place(frame, first.point);
  const axes = frameMatrix4({ ...frame, origin: { x: 0, y: 0, z: 0 } });
  const back = invertRigid4(axes);
  return stations.slice(1).map((s, i) => {
    const to = place(frame, s.point);
    const matrix = aligned
      ? multiply4(translation4(to), multiply4(axes, multiply4(rotationZ4(s.angle - first.angle), multiply4(back, translation4({ x: -origin.x, y: -origin.y, z: -origin.z })))))
      : translation4({ x: to.x - origin.x, y: to.y - origin.y, z: to.z - origin.z });
    return { index: i + 1, matrix };
  });
}
