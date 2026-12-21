/**
 * Engrenage conique à axes perpendiculaires (90°), dents droites ou spirales : calculs purs.
 *
 * Notations (au grand bout, sans déport) : module m, dents z (cette roue) et z′ (la roue d'en
 * face). Demi-angle du cône primitif δ = atan(z / z′) ; génératrice R = m·√(z² + z′²) / 2 ;
 * diamètre primitif d = m·z ; saillie m, creux 1,25m, mesurés sur le cône complémentaire (le cône
 * perpendiculaire au cône primitif, au grand bout). Cônes de tête et de pied ont leur sommet au
 * sommet commun des cônes primitifs.
 *
 * Profil des dents : méthode de Tredgold. Sur le cône complémentaire déroulé, la dent est celle
 * d'une roue droite « virtuelle » de rayon primitif d / (2 cos δ) et de z / cos δ dents ; ce profil,
 * enroulé sur le cône complémentaire, est projeté depuis le sommet sur un plan perpendiculaire à
 * l'axe. Toutes les sections de la dent sont ensuite ce même contour, mis à l'échelle autour du
 * sommet : les flancs sont des surfaces coniques qui passent par le sommet, comme il se doit.
 *
 * Denture spirale : chaque point de la dent droite tourne en plus de θ(s) = ± tan β / sin δ ·
 * ln(s / s_m) autour de l'axe (s : sa distance au sommet, s_m : au milieu de la denture). La trace
 * de la dent sur le cône primitif est une spirale logarithmique : elle coupe chaque génératrice
 * sous l'angle β, constant tout le long de la dent. Sur chaque sphère centrée au sommet, pignon et
 * roue sont tournés de θ1 et θ2 = −θ1·z1/z2 : une rotation d'engrènement, ils restent en prise.
 *
 * Repère local : axe de la roue selon +Z, face d'appui (le dos) en z = 0, sommet des cônes en
 * z = `apexHeight`. Les coordonnées (r, z) décrivent un demi-plan méridien.
 */
import type { Bezier } from '../../sketch/curves';
import type { ProfileLoop, ProfileRegion, ProfileSegment } from '../../sketch/profiles';
import type { Vec2 } from '../../math/vec';
import { involute, inv, loopArea, mirror } from './profiles';

export interface BevelInput {
  module: number;
  /** Dents de cette roue. */
  teeth: number;
  /** Dents de la roue d'en face. */
  mateTeeth: number;
  /** Largeur de denture, le long de la génératrice (mm). */
  faceWidth: number;
  pressureAngle: number;
  bore: number;
  /** Jeu entre dents (mm, au grand bout, sur le cercle primitif) : la moitié est prise sur cette roue. */
  backlash?: number;
  hubLength?: number;
  hubDiameter?: number;
}

export interface BevelGeometry {
  /** Demi-angle du cône primitif (rad). */
  delta: number;
  /** Demi-angles des cônes de tête et de pied (rad). */
  deltaTip: number;
  deltaRoot: number;
  /** Génératrice : distance du sommet au cercle primitif du grand bout (mm). */
  coneDistance: number;
  pitchDiameter: number;
  /** Diamètre extérieur (arête de tête du grand bout). */
  tipDiameter: number;
  /** Diamètre de pied au petit bout (la face avant, autour de l'alésage). */
  innerRootDiameter: number;
  /** Diamètre de pied au grand bout. */
  outerRootDiameter: number;
  /** Hauteur du sommet des cônes au-dessus de la face d'appui (mm). */
  apexHeight: number;
  /** Hauteur totale, de la face d'appui à la face avant (sans le moyeu). */
  height: number;
  /** Rayon de la face d'appui plane (là où elle rencontre le cône complémentaire). */
  backRadius: number;
  hubDiameter: number;
  /** Dents de la roue virtuelle (Tredgold). */
  virtualTeeth: number;
  /** Points du demi-plan méridien (r, z), repère local. */
  points: {
    apex: Vec2;
    pitchOuter: Vec2;
    pitchInner: Vec2;
    tipOuter: Vec2;
    tipInner: Vec2;
    rootOuter: Vec2;
    rootInner: Vec2;
  };
}

/** Demi-angle du cône primitif d'une roue de z dents face à une roue de z′ dents (axes à 90°). */
export const pitchConeAngle = (teeth: number, mateTeeth: number) => Math.atan2(teeth, mateTeeth);

/** Génératrice d'un couple conique à 90° : m·√(z² + z′²) / 2. */
export const coneDistance = (module: number, teeth: number, mateTeeth: number) => (module * Math.hypot(teeth, mateTeeth)) / 2;

/** Hub par défaut : un peu plus large que l'alésage, sans dépasser la face d'appui. */
function defaultHubDiameter(bore: number, module: number, backRadius: number): number {
  return Math.min(2 * backRadius, bore + 2 * Math.max(4, 2 * module));
}

export function bevelGeometry(input: BevelInput): BevelGeometry {
  const m = input.module;
  const delta = pitchConeAngle(input.teeth, input.mateTeeth);
  const R = coneDistance(m, input.teeth, input.mateTeeth);
  const b = input.faceWidth;
  const add = m;
  const ded = 1.25 * m;
  const sin = Math.sin(delta);
  const cos = Math.cos(delta);
  const tan = Math.tan(delta);
  // Sommet en (0, 0) le temps du calcul : génératrice vers le bas (g), cône complémentaire (n).
  const g = { x: sin, y: -cos };
  const n = { x: cos, y: sin };
  const at = (s: number, off: number): Vec2 => ({ x: s * g.x + off * n.x, y: s * g.y + off * n.y });
  const k = (R - b) / R;
  const pitchOuter = at(R, 0);
  const tipOuter = at(R, add);
  const rootOuter = at(R, -ded);
  const scale = (p: Vec2): Vec2 => ({ x: p.x * k, y: p.y * k });
  // Face d'appui : un plan, 2 m sous le pied du grand bout le long du cône complémentaire, sans
  // descendre sous l'alésage (petit pignon : le cône complémentaire est presque plat).
  const rb = input.bore / 2;
  const minBack = Math.min(rootOuter.x - 0.3 * m, Math.max(rb + Math.max(2, 1.5 * m), (input.hubDiameter ?? 0) / 2));
  const backRadius = Math.max(rootOuter.x - (2 * m) / tan, minBack);
  const zBack = rootOuter.y - (rootOuter.x - backRadius) * tan;
  const shift = (p: Vec2): Vec2 => ({ x: p.x, y: p.y - zBack });
  const rootInner = scale(rootOuter);
  return {
    delta,
    deltaTip: delta + Math.atan(add / R),
    deltaRoot: delta - Math.atan(ded / R),
    coneDistance: R,
    pitchDiameter: 2 * pitchOuter.x,
    tipDiameter: 2 * tipOuter.x,
    innerRootDiameter: 2 * rootInner.x,
    outerRootDiameter: 2 * rootOuter.x,
    apexHeight: -zBack,
    height: rootInner.y - zBack,
    backRadius,
    hubDiameter: input.hubDiameter && input.hubDiameter > 0 ? input.hubDiameter : defaultHubDiameter(input.bore, m, backRadius),
    virtualTeeth: input.teeth / cos,
    points: {
      apex: shift({ x: 0, y: 0 }),
      pitchOuter: shift(pitchOuter),
      pitchInner: shift(scale(pitchOuter)),
      tipOuter: shift(tipOuter),
      tipInner: shift(scale(tipOuter)),
      rootOuter: shift(rootOuter),
      rootInner: shift(rootInner),
    },
  };
}

/** Région d'un polygone du demi-plan méridien (x = rayon, y = hauteur), dans le sens trigonométrique. */
function meridianRegion(points: Vec2[], id: string): ProfileRegion {
  const clean = points.filter((q, i) => {
    const prev = points[(i + points.length - 1) % points.length]!;
    return Math.hypot(q.x - prev.x, q.y - prev.y) > 1e-9;
  });
  let area = 0;
  for (let i = 0; i < clean.length; i++) {
    const p = clean[i]!;
    const q = clean[(i + 1) % clean.length]!;
    area += p.x * q.y - q.x * p.y;
  }
  const ordered = area >= 0 ? clean : [...clean].reverse();
  const segments: ProfileSegment[] = ordered.map((q, i) => ({ kind: 'line', entityId: `${id}${i}`, start: q, end: ordered[(i + 1) % ordered.length]! }));
  return { outer: { segments, signedArea: Math.abs(area) / 2 }, holes: [], area: Math.abs(area) / 2 };
}

/**
 * Contour méridien de l'ébauche, de l'alésage (au dos ou au bout du moyeu) jusqu'au cône
 * complémentaire : alésage, moyeu éventuel, face d'appui. Le point suivant est sur le cône
 * complémentaire.
 */
function backPoints(input: BevelInput, geo: BevelGeometry): Vec2[] {
  const rb = input.bore / 2;
  const hubLength = input.hubLength ?? 0;
  const tanD = Math.tan(geo.delta);
  if (hubLength <= 0) return [{ x: rb, y: 0 }, { x: geo.backRadius, y: 0 }];
  const rh = geo.hubDiameter / 2;
  const pts: Vec2[] = [{ x: rb, y: -hubLength }, { x: rh, y: -hubLength }];
  // Moyeu plus large que la face d'appui : il rejoint directement le cône complémentaire.
  if (rh > geo.backRadius + 1e-9) pts.push({ x: rh, y: (rh - geo.backRadius) * tanD });
  else pts.push({ x: rh, y: 0 }, { x: geo.backRadius, y: 0 });
  return pts;
}

/**
 * Ébauche (demi-plan méridien, à faire tourner autour de l'axe) : face d'appui, moyeu, cône
 * complémentaire jusqu'au-delà de la tête, cône avant, face avant, alésage. Elle rogne les dents.
 */
export function bevelBlankRegion(input: BevelInput, geo: BevelGeometry = bevelGeometry(input)): ProfileRegion {
  const m = input.module;
  const p = geo.points;
  const n = { x: Math.cos(geo.delta), y: Math.sin(geo.delta) };
  const beyond = (q: Vec2, extra: number): Vec2 => ({ x: q.x + extra * n.x, y: q.y + extra * n.y });
  const margin = 0.5 * m;
  // Même distance au-delà de la tête aux deux bouts (cône avant, parallèle au cône complémentaire).
  return meridianRegion([...backPoints(input, geo), beyond(p.tipOuter, margin), beyond(p.pitchInner, m + margin), p.rootInner, { x: input.bore / 2, y: p.rootInner.y }], 'blank');
}

const rotate2 = (p: Vec2, a: number, s = 1): Vec2 => {
  const c = Math.cos(a);
  const sn = Math.sin(a);
  return { x: s * (p.x * c - p.y * sn), y: s * (p.x * sn + p.y * c) };
};

/** Contour mis à l'échelle `s` autour du centre puis tourné de `a` (rad). */
export function transformLoop(loop: ProfileLoop, s: number, a: number): ProfileLoop {
  const t = (p: Vec2) => rotate2(p, a, s);
  const segments = loop.segments.map((seg): ProfileSegment => {
    switch (seg.kind) {
      case 'line':
        return { ...seg, start: t(seg.start), end: t(seg.end) };
      case 'arc':
        return { ...seg, start: t(seg.start), end: t(seg.end), center: t(seg.center), radius: seg.radius * s };
      case 'circle':
        return { ...seg, center: t(seg.center), radius: seg.radius * s };
      case 'spline':
        return { ...seg, start: t(seg.start), end: t(seg.end), beziers: seg.beziers.map((b) => b.map(t) as Bezier) };
      case 'ellipse':
        return { ...seg, start: t(seg.start), end: t(seg.end), center: t(seg.center), a: seg.a * s, b: seg.b * s, angle: seg.angle + a };
    }
  });
  return { segments, signedArea: loop.signedArea * s * s };
}

/**
 * Contour mis à l'échelle `s` puis tourné, chaque point de l'angle `angleAt(d)` où d est sa
 * distance au sommet des cônes (le plan de référence est à `depth` sous le sommet). Les arcs
 * centrés sur l'axe tournent d'un bloc ; segments et splines sont repris en splines qui suivent
 * la déformation.
 */
export function twistLoop(loop: ProfileLoop, s: number, depth: number, angleAt: (distance: number) => number): ProfileLoop {
  const map = (p: Vec2): Vec2 => rotate2(p, angleAt(s * Math.hypot(p.x, p.y, depth)), s);
  const along = (f: (t: number) => Vec2, pieces: number): Bezier[] => {
    const out: Bezier[] = [];
    const e = 1e-5;
    const d = (t: number) => {
      const lo = Math.max(0, t - e);
      const hi = Math.min(1, t + e);
      const a = map(f(lo));
      const b = map(f(hi));
      return { x: (b.x - a.x) / (hi - lo), y: (b.y - a.y) / (hi - lo) };
    };
    for (let i = 0; i < pieces; i++) {
      const ta = i / pieces;
      const tb = (i + 1) / pieces;
      const A = map(f(ta));
      const B = map(f(tb));
      const dA = d(ta);
      const dB = d(tb);
      const h = (tb - ta) / 3;
      out.push([A, { x: A.x + h * dA.x, y: A.y + h * dA.y }, { x: B.x - h * dB.x, y: B.y - h * dB.y }, B]);
    }
    return out;
  };
  const segments = loop.segments.map((seg): ProfileSegment => {
    if (seg.kind === 'arc' && Math.hypot(seg.center.x, seg.center.y) < 1e-12) {
      const a = angleAt(s * Math.hypot(seg.radius, depth));
      const t = (p: Vec2) => rotate2(p, a, s);
      return { ...seg, start: t(seg.start), end: t(seg.end), center: { x: 0, y: 0 }, radius: seg.radius * s };
    }
    if (seg.kind === 'line') {
      const f = (t: number): Vec2 => ({ x: seg.start.x + (seg.end.x - seg.start.x) * t, y: seg.start.y + (seg.end.y - seg.start.y) * t });
      // Segment droit (pied, côté du secteur) : un seul morceau suit la torsion à quelques µm près.
      const beziers = along(f, 1);
      return { kind: 'spline', entityId: seg.entityId, start: beziers[0]![0], end: beziers[beziers.length - 1]![3], beziers };
    }
    if (seg.kind === 'spline') {
      // Flanc : deux morceaux par Bézier (un seul s'écarte jusqu'à 0,2 mm sur une grande roue à 45°).
      const beziers = seg.beziers.flatMap((b) => along((t) => bezierPoint(b, t), 2));
      return { ...seg, start: beziers[0]![0], end: beziers[beziers.length - 1]![3], beziers };
    }
    throw new Error('Contour de dent inattendu.');
  });
  return { segments, signedArea: loopArea(segments) };
}

function bezierPoint(b: Bezier, t: number): Vec2 {
  const u = 1 - t;
  const w = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
  return { x: w[0]! * b[0].x + w[1]! * b[1].x + w[2]! * b[2].x + w[3]! * b[3].x, y: w[0]! * b[0].y + w[1]! * b[1].y + w[2]! * b[2].y + w[3]! * b[3].y };
}

/**
 * Contour fermé d'une dent dans le plan horizontal du cercle primitif du grand bout
 * (z = `points.pitchOuter.y`), centrée sur l'axe X : flancs (profil de Tredgold projeté depuis le
 * sommet, voir l'en-tête) et tête. `sink` = 'sector' : tout le secteur de la dent, du centre au
 * milieu des creux voisins (les secteurs mis bout à bout forment la roue) ; un nombre : la dent
 * seule, pied prolongé radialement de `sink` sous le cercle de pied (0 : jusqu'au pied).
 */
export function bevelToothLoop(input: BevelInput, geo: BevelGeometry = bevelGeometry(input), sink: number | 'sector' = 'sector'): ProfileLoop {
  const m = input.module;
  const delta = geo.delta;
  const cos = Math.cos(delta);
  const sin = Math.sin(delta);
  const R = geo.coneDistance;
  const alpha = (input.pressureAngle * Math.PI) / 180;
  // Roue virtuelle (cône complémentaire déroulé).
  const rv = geo.pitchDiameter / 2 / cos;
  const ra = rv + m;
  const rf = rv - 1.25 * m;
  const rbase = rv * Math.cos(alpha);
  // Demi-épaisseur angulaire de la dent virtuelle au primitif, moins la moitié du jeu de cette roue.
  const psi = Math.PI / (2 * geo.virtualTeeth) - (input.backlash ?? 0) / 4 / rv;
  // Point de la roue virtuelle (rayon ρ, angle φ) → point du plan du cercle primitif.
  const zRef = R * cos;
  const map = (p: Vec2): Vec2 => {
    const rho = Math.hypot(p.x, p.y);
    const phi = Math.atan2(p.y, p.x);
    const t = zRef / (R / cos - rho * sin);
    const r = t * rho * cos;
    const a = phi / cos;
    return { x: r * Math.cos(a), y: r * Math.sin(a) };
  };
  const radiusOf = (rho: number) => Math.hypot(map({ x: rho, y: 0 }).x, map({ x: rho, y: 0 }).y);
  const startR = Math.max(rbase, rf);
  const tStart = Math.sqrt(Math.max(0, (startR / rbase) ** 2 - 1));
  const tTip = Math.sqrt((ra / rbase) ** 2 - 1);
  const beta0 = -psi - inv(alpha);
  const flank = (t: number) => map(involute(rbase, beta0, t).p);
  // Flanc montant (Hermite, dérivées par différences finies).
  const pieces = 2;
  const rising: Bezier[] = [];
  const e = (tTip - tStart) * 1e-5;
  const d = (t: number) => {
    const lo = Math.max(tStart, t - e);
    const hi = Math.min(tTip, t + e);
    const a = flank(lo);
    const b = flank(hi);
    return { x: (b.x - a.x) / (hi - lo), y: (b.y - a.y) / (hi - lo) };
  };
  for (let i = 0; i < pieces; i++) {
    const ta = tStart + ((tTip - tStart) * i) / pieces;
    const tb = tStart + ((tTip - tStart) * (i + 1)) / pieces;
    const A = flank(ta);
    const B = flank(tb);
    const dA = d(ta);
    const dB = d(tb);
    const h = (tb - ta) / 3;
    rising.push([A, { x: A.x + h * dA.x, y: A.y + h * dA.y }, { x: B.x - h * dB.x, y: B.y - h * dB.y }, B]);
  }
  const tipR = radiusOf(ra);
  const start = rising[0]![0];
  const footAngle = Math.atan2(start.y, start.x);
  const tipStart = rising[pieces - 1]![3];
  const falling = rising.map((b) => b.map((p) => mirror(p, 0)).reverse() as Bezier).reverse();
  const tipEnd = falling[0]![0];
  const fallingEnd = falling[pieces - 1]![3];
  const rootR = radiusOf(rf);
  const half = Math.PI / input.teeth;
  const polar = (r: number, a: number): Vec2 => ({ x: r * Math.cos(a), y: r * Math.sin(a) });
  const rootA = polar(rootR, footAngle);
  const rootB = mirror(rootA, 0);
  const keep = (list: ProfileSegment[]) => list.filter((seg) => seg.kind !== 'line' || Math.hypot(seg.end.x - seg.start.x, seg.end.y - seg.start.y) > 1e-9);
  const flanks: ProfileSegment[] = [
    { kind: 'spline', entityId: 'flank-a', start, end: tipStart, beziers: rising },
    { kind: 'arc', entityId: 'tip', start: tipStart, end: tipEnd, center: { x: 0, y: 0 }, radius: tipR, clockwise: false },
    { kind: 'spline', entityId: 'flank-b', start: tipEnd, end: fallingEnd, beziers: falling },
  ];
  let segments: ProfileSegment[];
  if (sink === 'sector') {
    // Secteur : du centre au milieu du creux, fond de denture, dent, fond, retour au centre.
    const g0 = polar(rootR, -half);
    const g1 = polar(rootR, half);
    const O = { x: 0, y: 0 };
    segments = keep([
      { kind: 'line', entityId: 'side-a', start: O, end: g0 },
      { kind: 'arc', entityId: 'root-a', start: g0, end: rootA, center: O, radius: rootR, clockwise: false },
      { kind: 'line', entityId: 'foot-a', start: rootA, end: start },
      ...flanks,
      { kind: 'line', entityId: 'foot-b', start: fallingEnd, end: rootB },
      { kind: 'arc', entityId: 'root-b', start: rootB, end: g1, center: O, radius: rootR, clockwise: false },
      { kind: 'line', entityId: 'side-b', start: g1, end: O },
    ]);
  } else {
    const lowR = rootR - sink;
    const lowA = polar(lowR, footAngle);
    const lowB = mirror(lowA, 0);
    segments = keep([
      { kind: 'line', entityId: 'foot-a', start: lowA, end: start },
      ...flanks,
      { kind: 'line', entityId: 'foot-b', start: fallingEnd, end: lowB },
      { kind: 'arc', entityId: 'root', start: lowB, end: lowA, center: { x: 0, y: 0 }, radius: lowR, clockwise: true },
    ]);
  }
  return { segments, signedArea: loopArea(segments) };
}

/** Épaisseur angulaire de la tête de dent (rad, au grand bout) : négative, la dent est pointue. */
export function bevelTipLand(input: BevelInput, geo: BevelGeometry = bevelGeometry(input)): number {
  const loop = bevelToothLoop(input, geo, 0);
  const tip = loop.segments.find((s) => s.kind === 'arc' && s.entityId === 'tip');
  if (!tip || tip.kind !== 'arc') return 0;
  return Math.atan2(tip.end.y, tip.end.x) - Math.atan2(tip.start.y, tip.start.x);
}

/** Faces de coupe du secteur d'une dent (côtés du contour), retirées quand la couronne est recousue. */
export const BEVEL_SECTOR_CUTS: readonly string[] = ['side-a', 'side-b'];

export interface BevelSection {
  /** Hauteur du plan de la section (repère local). */
  z: number;
  loop: ProfileLoop;
}

/**
 * Nombre de sections du lissage spiral sur la denture, dans l'ordre des essais : pour certains
 * réglages, la partie commune du lissage et de l'ébauche échoue (secteur vide) avec un nombre
 * donné et réussit avec un autre. Essayé sur 379 réglages (modules 1 à 3, 6 × 40 à 20 × 60, 20° à
 * 45°, avec ou sans moyeu) : aucun échec avec cette suite, 7 seul échoue 11 fois. Au-delà de
 * 8 sections, la partie commune peut durer plusieurs minutes. Avec 7, la denture suit la spirale
 * à quelques centièmes de millimètre (jusqu'à 0,5 mm pour une roue très vrillée, 6 × 40 à 45°).
 */
export const SPIRAL_SECTION_TRIES: readonly number[] = [7, 6, 8, 5];

/**
 * Sections du lissage du secteur d'une dent (la n° 0) : du bout du moyeu jusqu'au-delà du petit bout.
 * `spiral` : angle de spirale β (°) ; `hand` : +1 ou −1 (sens, dans le repère de la roue) ;
 * `phase` : rotation ajoutée (rad), pour caler une roue face au pignon ; `count` : nombre de
 * sections sur la denture en spirale (en denture droite, deux sections en tout).
 */
export function bevelSections(input: BevelInput, geo: BevelGeometry, spiral: number, hand: number, phase: number, count = SPIRAL_SECTION_TRIES[0]!): BevelSection[] {
  const m = input.module;
  const ref = bevelToothLoop(input, geo);
  const zRef = geo.points.pitchOuter.y;
  const apex = geo.apexHeight;
  // Le secteur couvre toute l'ébauche : du bout du moyeu jusqu'au-delà du petit bout.
  const zMin = -(input.hubLength ?? 0) - 1;
  const tipInnerBeyond = geo.points.pitchInner.y + 1.5 * m * Math.sin(geo.delta);
  const zHigh = Math.min(tipInnerBeyond + 0.5 * m, (tipInnerBeyond + apex) / 2);
  const beta = (spiral * Math.PI) / 180;
  const spiralled = Math.abs(beta) > 1e-9;
  if (!spiralled) return [zMin, zHigh].map((z) => ({ z, loop: transformLoop(ref, (apex - z) / (apex - zRef), phase) }));
  // Spirale : chaque point tourne selon sa distance d au sommet (sphère par sphère, le profil droit
  // tourné de θ(d)) ; ainsi pignon et roue engrènent exactement comme en denture droite.
  const sMean = geo.coneDistance - input.faceWidth / 2;
  const k = (hand * Math.tan(beta)) / Math.sin(geo.delta);
  const angleAt = (d: number) => k * Math.log(d / sMean) + phase;
  // `count` sections régulières sur la denture (sous le pied du grand bout jusqu'au-delà du petit
  // bout), puis au même pas jusqu'au bout du moyeu. Sous la denture (corps, moyeu, rognés par
  // l'ébauche), la torsion est figée à partir d'un pas plus bas : le secteur y est seulement mis à
  // l'échelle (vrillé, il rendait la partie commune avec l'ébauche très lente, voire sans fin), et
  // l'ondulation du lissage due à la cassure s'amortit avant la denture. Pas de grand écart entre
  // deux sections : il fait onduler le lissage et rend la partie commune incertaine.
  const zLow = Math.max(zMin, geo.points.rootOuter.y - 0.5 * m);
  const step = (zHigh - zLow) / (count - 1);
  const zKink = Math.max(zMin, zLow - step);
  const sKink = (apex - zKink) / (apex - zRef);
  const below = Math.ceil((zLow - zMin) / step - 1e-9);
  const heights = Array.from({ length: count + below }, (_v, i) => (i < below ? zLow - (zLow - zMin) * ((below - i) / below) : zLow + step * (i - below)));
  return heights.map((z) => {
    const s = (apex - z) / (apex - zRef);
    // Torsion figée : l'angle du même point du profil à la hauteur zKink.
    const at = z < zKink - 1e-9 ? (d: number) => angleAt((d * sKink) / s) : angleAt;
    return { z, loop: twistLoop(ref, s, apex - zRef, at) };
  });
}

/** Les deux roues d'un couple : entrées de calcul du pignon (`teeth`) et de la roue (`teeth2`). */
export function bevelInputs(p: {
  module: number;
  teeth: number;
  teeth2?: number;
  thickness: number;
  pressureAngle: number;
  bore: number;
  backlash?: number;
  hubLength?: number;
  hubDiameter?: number;
}): { pinion: BevelInput; wheel: BevelInput } {
  const z2 = p.teeth2 ?? p.teeth;
  const common = {
    module: p.module,
    faceWidth: p.thickness,
    pressureAngle: p.pressureAngle,
    bore: p.bore,
    ...(p.backlash !== undefined ? { backlash: p.backlash } : {}),
    ...(p.hubLength !== undefined ? { hubLength: p.hubLength } : {}),
    ...(p.hubDiameter !== undefined ? { hubDiameter: p.hubDiameter } : {}),
  };
  return { pinion: { ...common, teeth: p.teeth, mateTeeth: z2 }, wheel: { ...common, teeth: z2, mateTeeth: p.teeth } };
}
