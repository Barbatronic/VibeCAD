/**
 * Session d'édition d'une esquisse : machine à états pure (sans DOM ni Three.js).
 * La vue transmet des événements en coordonnées d'esquisse (mm) ; chaque fonction renvoie une
 * nouvelle session. Toute modification passe par le solveur : si les contraintes ne peuvent
 * pas être satisfaites, l'action est refusée avec un message et l'esquisse reste inchangée.
 */
import { sameEdgeRef } from '../domain/document';
import type { AssemblyContext, EdgeRef, Id, SketchConstraint, SketchEntity, SketchParams, SketchStamp } from '../domain/model';
import { isConstructionCurve, isDriven, isSketchAxis, ORIGIN_POINT_ID, VIRTUAL_SKETCH_IDS } from '../domain/model';
import { TOLERANCES } from '../domain/tolerances';
import { expressionNames, formatAngle, formatLength, parseAngle, parseLength, readNumber, type ParseResult } from '../domain/units';
import type { Frame3D } from '../math/frame';
import { add2, cross2, distance2, distanceToSegment2, dot2, midpoint2, normalize2, scale2, sub2, type Vec2 } from '../math/vec';
import { trimAt, trimPiece } from './trim';
import { addOffsetLoop, loopOfCurve, offsetSegments, signedDistanceToLoop } from './offset';
import type { ProfileLoop } from './profiles';
import { ellipseGeometry, ellipsePoint, sampleBeziers, sampleEllipse, splineBeziers } from './curves';
import { hitTest, type SketchTarget } from './hit-test';
import { splineContact } from './spline-contact';
import { layoutStamp, outlineFrame, type StampShape } from './stamp';
import { contourPolyline, layoutText, unsupportedChars } from './text';
import {
  addArc,
  addCircle,
  addConstraint,
  addLine,
  addPoint,
  addRectangle,
  addEllipse,
  addSpline,
  addSplineHandle,
  addStamp,
  addText,
  updateStamp,
  updateText,
  type TextPatch,
  arcGeometry,
  arcPointAt,
  arePointsCoincident,
  findArc,
  findCircle,
  findRound,
  findLine,
  linePoints,
  ownedPoints,
  ellipseOf,
  splineOf,
  movePoints,
  ownerOfPoint,
  pointPosition,
  prepareSplineTangent,
  ghostSplineHandles,
  removeConstraints,
  removeEntities,
  setCircleRadius,
  updateConstraint,
  type NewConstraint,
} from './model';
import { gridStepFor, snapPoint, type SnapResult } from './snapping';
import { classifyNewConstraint, measureConstraint, solveSketch } from './solver';

/** Contraintes géométriques posées par clics successifs (ou sur la sélection). */
export type ConstraintTool =
  | 'coincident'
  | 'horizontal'
  | 'vertical'
  | 'parallel'
  | 'perpendicular'
  | 'equal'
  | 'collinear'
  | 'tangent'
  | 'pointOn'
  | 'midpoint'
  | 'symmetric'
  | 'concentric';

export type SketchTool = 'select' | 'point' | 'line' | 'rectangle' | 'centerRectangle' | 'polygon' | 'circle' | 'arc' | 'arc3' | 'slot' | 'ellipse' | 'spline' | 'text' | 'stamp' | 'trim' | 'offset' | 'project' | 'dimension' | ConstraintTool;

export const CONSTRAINT_TOOLS: readonly ConstraintTool[] = [
  'coincident',
  'horizontal',
  'vertical',
  'parallel',
  'perpendicular',
  'equal',
  'collinear',
  'tangent',
  'pointOn',
  'midpoint',
  'symmetric',
  'concentric',
];

export const TOOL_LABELS: Record<SketchTool, string> = {
  select: 'Sélection',
  point: 'Point',
  line: 'Segment',
  rectangle: 'Rectangle',
  centerRectangle: 'Rectangle centré',
  polygon: 'Polygone',
  circle: 'Cercle',
  arc: 'Arc',
  arc3: 'Arc 3 points',
  slot: 'Oblong',
  ellipse: 'Ellipse',
  spline: 'Spline',
  text: 'Texte',
  stamp: 'Tampon',
  trim: 'Couper',
  offset: 'Décalage',
  project: 'Projeter',
  dimension: 'Cote',
  coincident: 'Coïncidence',
  horizontal: 'Horizontal',
  vertical: 'Vertical',
  parallel: 'Parallèle',
  perpendicular: 'Perpendiculaire',
  equal: 'Égalité',
  collinear: 'Colinéaire',
  tangent: 'Tangence',
  pointOn: 'Point sur',
  midpoint: 'Milieu',
  symmetric: 'Symétrie',
  concentric: 'Concentrique',
};

export const TOOL_HELP: Record<SketchTool, string> = {
  select: 'Clic : sélectionner · glisser : déplacer ou cadre · double-clic sur une cote : la modifier',
  point: 'Point : cliquez pour le poser',
  line: 'Segment : point de départ, puis points suivants · longueur au clavier · premier point : fermer',
  rectangle: 'Rectangle : premier coin, puis coin opposé · dimensions au clavier',
  centerRectangle: 'Rectangle centré : centre, puis coin · dimensions au clavier',
  polygon: 'Polygone : centre, puis sommet · diamètre et nombre de côtés au clavier (Tab)',
  slot: 'Oblong : premier centre, second centre, puis largeur',
  circle: 'Cercle : centre, puis bord · diamètre au clavier',
  arc: 'Arc : centre, départ, puis arrivée · rayon et angle au clavier',
  arc3: 'Arc 3 points : départ, arrivée, puis point de passage',
  ellipse: 'Ellipse : centre, bout du grand axe, puis largeur · axes au clavier (Tab)',
  spline: 'Spline : points de passage · premier point : fermer · Entrée : terminer',
  text: 'Texte : cliquez où le poser (coin bas gauche)',
  stamp: 'Tampon : cliquez où le poser',
  trim: 'Couper : cliquez la partie à retirer',
  offset: 'Décalage : trait d’un contour fermé, puis distance (clic ou clavier)',
  project: 'Projeter : cliquez une arête de la pièce, ou une face pour tout son contour (Maj : contour extérieur seul)',
  dimension: 'Cote : un élément (longueur, diamètre) ou deux (distance, angle)',
  coincident: 'Coïncidence : deux points, ou un point et une courbe',
  horizontal: 'Horizontal : un segment',
  vertical: 'Vertical : un segment',
  parallel: 'Parallèle : deux segments',
  perpendicular: 'Perpendiculaire : deux segments',
  equal: 'Égalité : deux segments ou deux cercles',
  collinear: 'Colinéaire : deux segments',
  tangent: 'Tangence : segment, cercle, arc ou spline (au point de raccord)',
  pointOn: 'Point sur : un point, puis un segment ou un cercle',
  midpoint: 'Milieu : un point, puis un segment',
  symmetric: 'Symétrie : deux points (ou un segment), puis le centre (un point) ou l’axe (un segment, un axe)',
  concentric: 'Concentrique : deux cercles',
};

/** Arête de la pièce projetée sur le plan de l'esquisse, proposée par l'outil Projeter. */
/** Arête reprenable ; `partId` : arête d'une autre pièce du projet. */
/** Arête reprenable : de la pièce, d'une autre pièce (`partId`), ou d'une voisine dans l'assemblage (`context`). */
export type ProjectableCurve =
  | { kind: 'line'; a: Vec2; b: Vec2; ref: EdgeRef; partId?: Id; context?: AssemblyContext }
  | { kind: 'circle'; center: Vec2; radius: number; ref: EdgeRef; partId?: Id; context?: AssemblyContext }
  /** Arc : de `start` à `end` dans le sens trigonométrique (comme un arc d'esquisse). */
  | { kind: 'arc'; center: Vec2; radius: number; start: Vec2; end: Vec2; ref: EdgeRef; partId?: Id; context?: AssemblyContext }
  /** Cercle vu de biais : ellipse (`major` : bout du grand axe). */
  | { kind: 'ellipse'; center: Vec2; major: Vec2; minorRadius: number; ref: EdgeRef; partId?: Id; context?: AssemblyContext }
  /** Arc vu de biais, courbe libre : spline passant par des points de l'arête. */
  | { kind: 'spline'; points: Vec2[]; closed: boolean; ref: EdgeRef; partId?: Id; context?: AssemblyContext };

/**
 * Face de la pièce que Projeter peut reprendre d'un clic : ses triangles projetés (pour savoir
 * si elle est sous la souris), son éloignement du plan, ses arêtes (rangs dans `projectable`) et
 * celles de son contour extérieur (Maj+clic) ; `skipped` : arêtes vues par la tranche, non reprises.
 */
export interface ProjectableFace {
  triangles: number[];
  depth: number;
  curves: number[];
  outer: number[];
  skipped: number;
  /** Rang de la face dans le maillage de la pièce. */
  index?: number;
}

export interface SessionMessage {
  kind: 'info' | 'success' | 'error';
  text: string;
}

export interface DimensionCandidate {
  constraint: NewConstraint;
  label: string;
}

/** Unité affichée et saisie pour une cote. */
export function dimensionUnit(type: SketchConstraint['type']): 'mm' | '°' {
  return type === 'angle' ? '°' : 'mm';
}

export interface DimensionEditor {
  mode: 'create' | 'edit';
  constraintId?: string;
  candidates: DimensionCandidate[];
  choice: number;
  text: string;
  /** Vrai tant que la valeur proposée n'a pas été modifiée (la première frappe la remplace). */
  fresh: boolean;
  error: string | null;
  anchor: Vec2;
  /** Cote pilotée : elle affiche la mesure sans contraindre (la valeur n'est pas saisie). */
  driven?: boolean;
  /** La cote n'apporte rien de plus : on propose de la poser en pilotée. */
  canDrive?: boolean;
}

export interface TextOptions {
  text: string;
  height: number;
}

export const DEFAULT_TEXT_OPTIONS: TextOptions = { text: 'Texte', height: 10 };

/** Réglages du prochain tampon posé. */
export interface StampOptions {
  shape: StampShape | null;
  size: number;
  angle: number;
}

export const DEFAULT_STAMP_OPTIONS: StampOptions = { shape: null, size: 30, angle: 0 };

export interface DrawInput {
  labels: string[];
  values: string[];
  /** Champ qui reçoit les chiffres tapés au clavier. */
  active: number;
  error: string | null;
}

/** Poignée de tangence pas encore créée d'une spline choisie : la glisser la crée. */
type HandleTarget = { kind: 'handle'; id: string; point: string };

interface DragState {
  target: SketchTarget | HandleTarget;
  origin: Vec2;
  base: SketchParams;
  moved: boolean;
  /** L'élément était déjà choisi : un clic sans glisser le retire de la sélection. */
  toggleOff?: boolean;
}

export interface SketchSession {
  featureId: Id;
  partId: Id;
  isNew: boolean;
  frame: Frame3D;
  /** Esquisse au début de la session (pour « Annuler »). */
  initial: SketchParams;
  sketch: SketchParams;
  dof: number;
  freeEntities: string[];
  converged: boolean;
  tool: SketchTool;
  /** Premier point du tracé en cours (segment, rectangle, cercle ; centre d'un arc). */
  start: SnapResult | null;
  /** Arc en cours : point de départ et rotation cumulée du curseur (signe : sens de l'arc). */
  arc: { start: SnapResult; sweep: number; lastAngle: number } | null;
  /** Arc par 3 points : arrivée choisie (on choisit ensuite un point de passage). */
  arc3: { end: SnapResult } | null;
  /** Oblong : second centre choisi (on règle ensuite la largeur). */
  slot: { end: SnapResult; length: number | null } | null;
  /** Ellipse : bout du grand axe choisi (on règle ensuite le petit rayon). */
  ellipse: { major: SnapResult } | null;
  /** Spline : points de passage déjà cliqués. */
  spline: SnapResult[] | null;
  /** Outil Texte : texte et hauteur des majuscules (mm) du prochain texte posé. */
  textOptions: TextOptions;
  /** Outil Tampon : forme, taille et rotation du prochain tampon posé. */
  stampOptions: StampOptions;
  chainFirstPointId: string | null;
  chainLastPointId: string | null;
  /** Éléments choisis l'un après l'autre par l'outil Cote ou une contrainte. */
  picks: string[];
  /** Les nouveaux éléments dessinés sont de construction (pointillés, ignorés pour le volume). */
  construction: boolean;
  /** Arêtes de la pièce que l'outil Projeter peut reprendre, et celle survolée. */
  projectable: ProjectableCurve[];
  projectHover: number | null;
  /** Faces de la pièce reprenables d'un clic, et celle survolée (aucune arête sous la souris). */
  projectableFaces: ProjectableFace[];
  projectFaceHover: number | null;
  input: DrawInput | null;
  cursor: Vec2 | null;
  snap: SnapResult | null;
  hover: SketchTarget | null;
  selection: string[];
  drag: DragState | null;
  /** Sélection par cadre en cours (glisser dans le vide avec l'outil Sélection). */
  box: { origin: Vec2; current: Vec2 } | null;
  /** Cote en cours de déplacement à la souris (esquisse avant le geste, pour Annuler). */
  labelDrag: { constraintId: string; base: SketchParams } | null;
  editor: DimensionEditor | null;
  message: SessionMessage | null;
  undo: SketchParams[];
  redo: SketchParams[];
  pixelSize: number;
  gridStep: number;
  snapToGrid: boolean;
  /** Accrochage aux objets du dessin (points, milieux, courbes, axes). */
  snapToObjects: boolean;
  dirty: boolean;
}

const SNAP_PIXELS = 9;
const DRAG_PIXELS = 3;
const MAX_UNDO = 100;

export function createSession(args: {
  featureId: Id;
  partId: Id;
  isNew: boolean;
  frame: Frame3D;
  sketch: SketchParams;
  projectable?: ProjectableCurve[];
  projectableFaces?: ProjectableFace[];
}): SketchSession {
  const res = solveSketch(args.sketch);
  return {
    featureId: args.featureId,
    partId: args.partId,
    isNew: args.isNew,
    frame: args.frame,
    initial: args.sketch,
    sketch: res.converged ? res.sketch : args.sketch,
    dof: res.dof,
    freeEntities: Array.from(res.freeEntities),
    converged: res.converged,
    tool: args.sketch.entities.length === 0 ? 'rectangle' : 'select',
    start: null,
    arc: null,
    arc3: null,
    slot: null,
    chainFirstPointId: null,
    chainLastPointId: null,
    picks: [],
    construction: false,
    projectable: args.projectable ?? [],
    projectHover: null,
    projectableFaces: args.projectableFaces ?? [],
    projectFaceHover: null,
    input: null,
    cursor: null,
    snap: null,
    hover: null,
    selection: [],
    drag: null,
    box: null,
    ellipse: null,
    spline: null,
    textOptions: DEFAULT_TEXT_OPTIONS,
    stampOptions: DEFAULT_STAMP_OPTIONS,
    labelDrag: null,
    editor: null,
    message: res.converged ? null : { kind: 'error', text: 'Certaines contraintes de cette esquisse sont incompatibles : supprimez-en une.' },
    undo: [],
    redo: [],
    pixelSize: 0.1,
    gridStep: 1,
    snapToGrid: true,
    snapToObjects: true,
    dirty: false,
  };
}

const tolerance = (s: SketchSession) => SNAP_PIXELS * s.pixelSize;
const info = (text: string): SessionMessage => ({ kind: 'info', text });
const success = (text: string): SessionMessage => ({ kind: 'success', text });
const failure = (text: string): SessionMessage => ({ kind: 'error', text });

function resetDraw(s: SketchSession): SketchSession {
  return { ...s, start: null, arc: null, arc3: null, slot: null, ellipse: null, spline: null, chainFirstPointId: null, chainLastPointId: null, picks: [], input: null };
}

/** Applique une nouvelle esquisse après résolution ; refuse si les contraintes sont incompatibles. */
function commit(
  s: SketchSession,
  next: SketchParams,
  opts: { weights?: Map<string, number>; message?: SessionMessage | null; pushUndo?: boolean } = {},
): { session: SketchSession; ok: boolean } {
  const res = solveSketch(next, opts.weights ? { weights: opts.weights } : {});
  if (!res.converged) {
    return { session: { ...s, message: failure('Ces contraintes ne peuvent pas être satisfaites ensemble : l’action a été annulée.') }, ok: false };
  }
  const pushUndo = opts.pushUndo ?? true;
  return {
    session: {
      ...s,
      sketch: res.sketch,
      dof: res.dof,
      freeEntities: Array.from(res.freeEntities),
      converged: true,
      undo: pushUndo ? [...s.undo, s.sketch].slice(-MAX_UNDO) : s.undo,
      redo: pushUndo ? [] : s.redo,
      dirty: true,
      message: opts.message === undefined ? s.message : opts.message,
    },
    ok: true,
  };
}

export function isConstraintTool(tool: SketchTool): tool is ConstraintTool {
  return (CONSTRAINT_TOOLS as readonly string[]).includes(tool);
}

export function setTool(s: SketchSession, tool: SketchTool): SketchSession {
  let next = resetDraw({ ...s, tool, editor: null, drag: null, box: null, projectHover: null, projectFaceHover: null, message: info(TOOL_HELP[tool]) });
  if (isConstraintTool(tool)) {
    const applied = applyConstraintToSelection(next, tool);
    if (applied) next = applied.done ? { ...applied.session, tool: 'select' } : applied.session;
  }
  if (tool === 'project' && s.projectable.length === 0) {
    next = { ...next, message: info('Aucune arête de la pièce ne peut être projetée sur ce plan pour l’instant (il faut un volume déjà construit).') };
  }
  return next;
}

/** Bascule le mode construction, ou passe les courbes sélectionnées en construction (et inversement). */
export function toggleConstruction(s: SketchSession): SketchSession {
  const curves = s.selection.filter((id) => {
    const e = s.sketch.entities.find((x) => x.id === id);
    return e && e.type !== 'point';
  });
  if (curves.length > 0) {
    const allConstruction = curves.every((id) => {
      const e = s.sketch.entities.find((x) => x.id === id);
      return e && e.type !== 'point' && isConstructionCurve(e);
    });
    const next = setConstruction(s.sketch, curves, !allConstruction);
    const { session } = commit(s, next, {
      message: success(
        allConstruction
          ? 'Éléments remis en traits normaux : ils comptent à nouveau pour le volume.'
          : 'Éléments passés en construction (pointillés) : ils servent de repères et ne comptent pas pour le volume.',
      ),
    });
    return session;
  }
  const on = !s.construction;
  return {
    ...s,
    construction: on,
    message: info(
      on
        ? 'Mode construction : les prochains éléments seront des traits de construction (pointillés), utiles comme repères, ignorés pour le volume.'
        : 'Mode construction désactivé : les prochains éléments seront des traits normaux.',
    ),
  };
}

/** Arêtes reprises de la pièce parmi la sélection. */
export function selectedProjected(s: SketchSession): SketchEntity[] {
  return s.sketch.entities.filter((e) => s.selection.includes(e.id) && e.type !== 'point' && !!e.reference);
}

/**
 * Arêtes reprises sélectionnées : comptent pour le volume (`true`, elles suivent toujours la
 * pièce) ou redeviennent de construction (`false`).
 */
export function setProjectedInProfile(s: SketchSession, on: boolean): SketchSession {
  const ids = selectedProjected(s).map((e) => e.id);
  if (ids.length === 0) return { ...s, message: info('Sélectionnez une arête reprise de la pièce (en violet).') };
  const { session } = commit(s, setConstruction(s.sketch, ids, !on), {
    message: success(
      on
        ? `${ids.length > 1 ? 'Arêtes reprises' : 'Arête reprise'} utilisée${ids.length > 1 ? 's' : ''} pour le volume (trait plein) : ${ids.length > 1 ? 'elles suivent' : 'elle suit'} toujours la pièce.`
        : `${ids.length > 1 ? 'Arêtes reprises remises' : 'Arête reprise remise'} en construction (pointillés).`,
    ),
  });
  return session;
}

/**
 * Détache de la pièce les arêtes reprises sélectionnées : elles deviennent des traits ordinaires
 * de l'esquisse (libres, à contraindre), qui ne suivent plus la pièce et comptent pour le volume.
 */
export function detachProjected(s: SketchSession): SketchSession {
  const ids = new Set(selectedProjected(s).map((e) => e.id));
  if (ids.size === 0) return { ...s, message: info('Sélectionnez une arête reprise de la pièce (en violet).') };
  const sketch = {
    ...s.sketch,
    entities: s.sketch.entities.map((e): SketchEntity => {
      if (!ids.has(e.id) || e.type === 'point') return e;
      const { reference: _r, construction: _c, ...rest } = e as SketchEntity & { reference?: unknown; construction?: boolean };
      return rest as SketchEntity;
    }),
  };
  const { session } = commit(s, sketch, {
    message: success(`${ids.size > 1 ? `${ids.size} arêtes détachées` : 'Arête détachée'} de la pièce : traits ordinaires, libres, à contraindre ; ${ids.size > 1 ? 'elles ne suivent' : 'elle ne suit'} plus la pièce.`),
  });
  return session;
}

function setConstruction(sketch: SketchParams, ids: readonly string[], on: boolean): SketchParams {
  const set = new Set(ids);
  return {
    ...sketch,
    entities: sketch.entities.map((e): SketchEntity => {
      if (!set.has(e.id) || e.type === 'point') return e;
      const copy = { ...e };
      // Élément repris de la pièce : de construction par défaut, `false` pour compter dans le volume.
      if (e.reference) {
        if (on) delete copy.construction;
        else copy.construction = false;
      } else if (on) copy.construction = true;
      else delete copy.construction;
      return copy;
    }),
  };
}

export function setPixelSize(s: SketchSession, pixelSize: number): SketchSession {
  if (Math.abs(pixelSize - s.pixelSize) < 1e-12) return s;
  return { ...s, pixelSize, gridStep: gridStepFor(pixelSize) };
}

export function toggleSnapToGrid(s: SketchSession): SketchSession {
  return { ...s, snapToGrid: !s.snapToGrid, message: info(s.snapToGrid ? 'Aimantation à la grille désactivée.' : 'Aimantation à la grille activée.') };
}

export function toggleSnapToObjects(s: SketchSession): SketchSession {
  return { ...s, snapToObjects: !s.snapToObjects, message: info(s.snapToObjects ? 'Accrochage aux objets désactivé.' : 'Accrochage aux objets activé.') };
}

/** Relie le point `id` à ce que visait l'accrochage : point existant, axe, courbe ou milieu de segment. */
function attachToSnap(sketch: SketchParams, snap: SnapResult, id: string): SketchParams {
  if (snap.pointId) return addConstraint(sketch, { type: 'coincident', a: snap.pointId, b: id }).sketch;
  if (snap.axisId) return addConstraint(sketch, { type: 'pointOn', point: id, curve: snap.axisId }).sketch;
  if (snap.curveId) return addConstraint(sketch, { type: 'pointOn', point: id, curve: snap.curveId }).sketch;
  if (snap.midpointOf) return addConstraint(sketch, { type: 'midpoint', point: id, line: snap.midpointOf }).sketch;
  return sketch;
}

function computeSnap(s: SketchSession, p: Vec2, alt: boolean): SnapResult {
  return snapPoint(s.sketch, p, {
    tolerance: tolerance(s),
    gridStep: s.gridStep,
    snapToGrid: s.snapToGrid,
    objects: s.snapToObjects,
    ...(s.start && s.tool === 'line' ? { reference: s.start.point } : {}),
    disabled: alt,
  });
}

export function pointerMove(s: SketchSession, p: Vec2, opts: { alt?: boolean } = {}): SketchSession {
  if (s.drag) return dragTo(s, p, !!opts.alt);
  if (s.box) return { ...s, cursor: p, box: { ...s.box, current: p } };
  if (s.tool === 'project') {
    const h = projectHoverAt(s, p);
    return h.projectHover === s.projectHover && h.projectFaceHover === s.projectFaceHover && s.cursor === p ? s : { ...s, cursor: p, ...h, hover: null, snap: null };
  }
  const drawing = s.tool === 'point' || s.tool === 'line' || s.tool === 'rectangle' || s.tool === 'centerRectangle' || s.tool === 'polygon' || s.tool === 'circle' || s.tool === 'arc' || s.tool === 'arc3' || s.tool === 'slot' || s.tool === 'ellipse' || s.tool === 'spline' || s.tool === 'text' || s.tool === 'stamp';
  const snap = drawing ? computeSnap(s, p, !!opts.alt) : null;
  if (s.tool === 'arc' && s.start && s.arc) {
    // Rotation cumulée : le sens de l'arc suit le mouvement de la souris.
    const c = s.start.point;
    const angle = Math.atan2(p.y - c.y, p.x - c.x);
    let delta = angle - s.arc.lastAngle;
    while (delta > Math.PI) delta -= Math.PI * 2;
    while (delta <= -Math.PI) delta += Math.PI * 2;
    const sweep = Math.max(-Math.PI * 2, Math.min(Math.PI * 2, s.arc.sweep + delta));
    return { ...s, cursor: p, snap, hover: null, arc: { ...s.arc, sweep, lastAngle: angle } };
  }
  const hover = drawing ? null : hitTest(s.sketch, p, tolerance(s), true, s.tool === 'trim' || s.tool === 'offset');
  return { ...s, cursor: p, snap, hover };
}

export function pointerLeave(s: SketchSession): SketchSession {
  // Tracé en cours : l'aperçu reste affiché (la souris va souvent vers la saisie au clavier).
  if (s.start) return { ...s, hover: null };
  return { ...s, cursor: null, snap: null, hover: null };
}

export function pointerDown(s: SketchSession, p: Vec2, opts: { shift?: boolean; alt?: boolean; double?: boolean } = {}): SketchSession {
  if (s.editor) s = { ...s, editor: null };
  switch (s.tool) {
    case 'point':
      return pointClick(s, computeSnap(s, p, !!opts.alt));
    case 'line':
      return lineClick(s, computeSnap(s, p, !!opts.alt));
    case 'rectangle':
      return rectangleClick(s, computeSnap(s, p, !!opts.alt));
    case 'circle':
      return circleClick(s, computeSnap(s, p, !!opts.alt));
    case 'centerRectangle':
      return centerRectangleClick(s, computeSnap(s, p, !!opts.alt));
    case 'arc':
      return arcClick(s, computeSnap(s, p, !!opts.alt));
    case 'arc3':
      return arc3Click(s, computeSnap(s, p, !!opts.alt));
    case 'polygon':
      return polygonClick(s, computeSnap(s, p, !!opts.alt));
    case 'slot':
      return slotClick(s, computeSnap(s, p, !!opts.alt));
    case 'ellipse':
      return ellipseClick(s, computeSnap(s, p, !!opts.alt));
    case 'spline':
      return splineClick(s, computeSnap(s, p, !!opts.alt));
    case 'text':
      return textClick(s, computeSnap(s, p, !!opts.alt));
    case 'stamp':
      return stampClick(s, computeSnap(s, p, !!opts.alt));
    case 'project':
      return projectClick(s, p, !!opts.shift);
    case 'trim':
      return trimClick(s, p);
    case 'offset':
      return offsetClick(s, p);
    case 'dimension':
      return dimensionClick(s, p);
    case 'select':
      return selectClick(s, p, !!opts.double);
    default:
      return constraintToolClick(s, p, s.tool);
  }
}

export function pointerUp(s: SketchSession): SketchSession {
  if (s.box) return finishBox(s);
  if (!s.drag) return s;
  const { drag } = s;
  if (!drag.moved) return { ...s, drag: null, selection: drag.toggleOff ? s.selection.filter((x) => x !== drag.target.id) : s.selection };
  const changed = drag.base !== s.sketch;
  return {
    ...s,
    drag: null,
    undo: changed ? [...s.undo, drag.base].slice(-MAX_UNDO) : s.undo,
    redo: changed ? [] : s.redo,
    dirty: s.dirty || changed,
  };
}

// ---------------------------------------------------------------------------
// Outils de dessin

// ---------------------------------------------------------------------------
// Texte

/** Message d'erreur si le texte ou la hauteur ne conviennent pas, sinon null. */
function textProblem(text: string, height: number): string | null {
  if (text.trim() === '') return 'Le texte est vide : écrivez au moins une lettre.';
  if (!(height > 0)) return 'La hauteur du texte doit être supérieure à 0.';
  const missing = unsupportedChars(text);
  if (missing.length) return `Caractère${missing.length > 1 ? 's' : ''} non disponible${missing.length > 1 ? 's' : ''} : ${missing.join(' ')} (remplacé${missing.length > 1 ? 's' : ''} par « ? »).`;
  return null;
}

function textClick(s: SketchSession, snap: SnapResult): SketchSession {
  const { text, height } = s.textOptions;
  if (text.trim() === '' || !(height > 0)) return { ...s, message: failure(textProblem(text, height)!) };
  const r = addText(s.sketch, snap.point, text, height);
  let sk = s.construction ? setConstruction(r.sketch, [r.textId], true) : r.sketch;
  sk = attachToSnap(sk, snap, r.anchor);
  const warning = textProblem(text, height);
  const { session } = commit(s, sk, {
    message: warning
      ? failure(warning)
      : success('Texte ajouté. Sélectionnez-le pour changer ses lettres, sa hauteur ou son inclinaison ; cotez son point d’ancrage pour le placer.'),
  });
  return resetDraw({ ...session, tool: 'select', selection: [r.textId] });
}

/** Réglages du prochain texte posé (outil Texte). */
export function setTextOptions(s: SketchSession, patch: Partial<TextOptions>): SketchSession {
  return { ...s, textOptions: { ...s.textOptions, ...patch } };
}

/** Change le contenu, la hauteur, l'inclinaison (degrés), l'alignement, la longueur maximale ou le paramètre d'un texte. */
export function editText(s: SketchSession, id: string, patch: TextPatch): SketchSession {
  const e = s.sketch.entities.find((x) => x.id === id);
  if (!e || e.type !== 'text') return s;
  const text = patch.text ?? e.text;
  const height = patch.height ?? e.height;
  if (text.trim() === '' || !(height > 0)) return { ...s, message: failure(textProblem(text, height)!) };
  const next = updateText(s.sketch, id, patch);
  return commit(s, next, { message: textProblem(text, height) ? failure(textProblem(text, height)!) : null }).session;
}

/** Pose un tampon et garde l'outil : un tampon, ça se répète. */
function stampClick(s: SketchSession, snap: SnapResult): SketchSession {
  const { shape, size, angle } = s.stampOptions;
  if (!shape) return { ...s, message: failure('Choisissez d’abord une forme dans le panneau de droite.') };
  const r = addStamp(s.sketch, snap.point, shape, size, angle);
  const sk = s.construction ? setConstruction(r.sketch, [r.stampId], true) : r.sketch;
  return commit(s, attachToSnap(sk, snap, r.anchor), {
    message: success(`Tampon « ${shape.name} » posé. Cliquez encore pour en poser un autre, ou Échap pour terminer.`),
  }).session;
}

/** Réglages du prochain tampon posé (outil Tampon). */
export function setStampOptions(s: SketchSession, patch: Partial<StampOptions>): SketchSession {
  return { ...s, stampOptions: { ...s.stampOptions, ...patch } };
}

/** Tampon seul sélectionné, ou son centre (hors outil Tampon) : ses réglages sont modifiables. */
export function selectedStamp(s: SketchSession): SketchStamp | null {
  if (s.tool === 'stamp' || s.selection.length !== 1) return null;
  const id = s.selection[0];
  return s.sketch.entities.find((e): e is SketchStamp => e.type === 'stamp' && (e.id === id || e.anchor === id)) ?? null;
}

/** Choisit une forme : pour le tampon sélectionné, sinon pour le prochain posé. */
export function chooseStamp(s: SketchSession, shape: StampShape, note = ''): SketchSession {
  const target = selectedStamp(s);
  if (target) return editStamp(s, target.id, { name: shape.name, outline: shape.outline });
  const next = setStampOptions(s.tool === 'stamp' ? s : setTool(s, 'stamp'), { shape: { name: shape.name, outline: shape.outline } });
  return { ...next, message: info(`Forme « ${shape.name} » choisie : cliquez dans l’esquisse pour la poser. ${note}`.trim()) };
}

/** Change la forme, la taille ou la rotation (degrés) d'un tampon de l'esquisse. */
export function editStamp(s: SketchSession, id: string, patch: { name?: string; outline?: string; size?: number; angle?: number }): SketchSession {
  return commit(s, updateStamp(s.sketch, id, patch), { message: null }).session;
}

// ---------------------------------------------------------------------------
// Ellipse et spline

/** Petit rayon d'une ellipse : distance du curseur à la droite du grand axe. */
function ellipseMinor(center: Vec2, major: Vec2, p: Vec2): number {
  const d = sub2(major, center);
  const len = Math.hypot(d.x, d.y);
  return len < 1e-12 ? 0 : Math.abs(cross2(d, sub2(p, center))) / len;
}

function ellipseClick(s: SketchSession, snap: SnapResult): SketchSession {
  if (!s.start) {
    return {
      ...s,
      start: snap,
      input: { labels: ['Grand axe', 'Petit axe'], values: ['', ''], active: 0, error: null },
      message: info('Cliquez le bout du grand axe, ou tapez la longueur des deux axes (Tab pour passer de l’un à l’autre) puis Entrée.'),
    };
  }
  if (!s.ellipse) {
    if (distance2(s.start.point, snap.point) < tolerance(s) / 2) return { ...s, message: failure('Le grand axe est trop court : éloignez davantage le point.') };
    return { ...s, ellipse: { major: snap }, input: null, message: info('Éloignez la souris de l’axe pour régler la largeur de l’ellipse, puis cliquez.') };
  }
  const minor = ellipseMinor(s.start.point, s.ellipse.major.point, snap.point);
  if (minor < tolerance(s) / 2) return { ...s, message: failure('L’ellipse est trop plate : éloignez davantage la souris de l’axe.') };
  return createEllipse(s, s.start, s.ellipse.major, minor, null);
}

function createEllipse(s: SketchSession, center: SnapResult, major: SnapResult, minor: number, axes: { major: number; minor: number } | null): SketchSession {
  const r = addEllipse(s.sketch, center.point, major.point, minor);
  let sk = s.construction ? setConstruction(r.sketch, [r.ellipseId], true) : r.sketch;
  sk = attachToSnap(sk, center, r.center);
  if (!axes) sk = attachToSnap(sk, major, r.major);
  if (axes) {
    sk = addConstraint(sk, { type: 'distance', a: r.center, b: r.major, value: axes.major / 2 }).sketch;
    sk = addConstraint(sk, { type: 'diameter', circle: r.ellipseId, value: axes.minor }).sketch;
  }
  const { session } = commit(s, sk, {
    message: success(
      axes
        ? `Ellipse de ${formatLength(axes.major, 2, false)} × ${formatLength(axes.minor)} ajoutée.`
        : 'Ellipse ajoutée. Cotez la distance du centre au bout du grand axe, et la largeur avec l’outil Cote (cliquez l’ellipse).',
    ),
  });
  return resetDraw(session);
}

function splineClick(s: SketchSession, snap: SnapResult): SketchSession {
  const pts = s.spline ?? [];
  const tol = tolerance(s);
  if (pts.length >= 3 && distance2(snap.point, pts[0]!.point) <= tol) return createSpline(s, pts, true);
  if (pts.length >= 2 && distance2(snap.point, pts[pts.length - 1]!.point) <= tol) return createSpline(s, pts, false);
  if (pts.length > 0 && distance2(snap.point, pts[pts.length - 1]!.point) <= tol) return s;
  const next = [...pts, snap];
  return {
    ...s,
    start: next[0]!,
    spline: next,
    message: info(
      next.length < 2
        ? 'Cliquez le point suivant par lequel la courbe doit passer.'
        : 'Continuez à cliquer des points. Cliquez le premier point pour fermer la courbe ; Entrée ou un clic sur le dernier point pour la terminer.',
    ),
  };
}

/** Termine la spline en cours (ouverte), si elle a au moins deux points. */
export function finishSpline(s: SketchSession): SketchSession {
  if (s.tool !== 'spline' || !s.spline) return s;
  if (s.spline.length < 2) return { ...resetDraw(s), message: info(TOOL_HELP.spline) };
  return createSpline(s, s.spline, false);
}

function createSpline(s: SketchSession, pts: SnapResult[], closed: boolean): SketchSession {
  const r = addSpline(s.sketch, pts.map((p) => p.point), closed);
  let sk = s.construction ? setConstruction(r.sketch, [r.splineId], true) : r.sketch;
  pts.forEach((p, i) => {
    sk = attachToSnap(sk, p, r.points[i]!);
  });
  const { session } = commit(s, sk, {
    message: success(`Spline ${closed ? 'fermée' : 'ouverte'} de ${pts.length} points ajoutée. Faites glisser ses points pour la modeler.`),
  });
  return resetDraw(session);
}

/** Distance de décalage sous le curseur : arrondie au demi-millimètre (valeurs rondes), positive dehors. */
function offsetDistanceAt(s: SketchSession, at: Vec2): { loop: ProfileLoop; distance: number } | null {
  const curveId = s.picks[0];
  if (!curveId) return null;
  const found = loopOfCurve(s.sketch, curveId);
  if ('error' in found) return null;
  return { loop: found.loop, distance: Math.round(signedDistanceToLoop(found.loop, at) * 2) / 2 };
}

/** Outil Décalage : premier clic sur un trait du contour, second clic à la distance voulue. */
function offsetClick(s: SketchSession, p: Vec2): SketchSession {
  if (s.picks.length === 0) {
    const target = hitTest(s.sketch, p, tolerance(s), true, true);
    if (!target || target.kind === 'point') return { ...s, message: info('Cliquez un trait d’un contour fermé (segment, cercle ou arc).') };
    if (target.kind === 'text') return { ...s, message: info('Le décalage ne s’applique pas à un texte ou à un tampon : changez plutôt sa taille (sélectionnez-le).') };
    const found = loopOfCurve(s.sketch, target.id);
    if ('error' in found) return { ...s, message: failure(found.error) };
    return {
      ...s,
      picks: [target.id],
      start: { point: p, kind: 'free', label: '' },
      input: { labels: ['Distance'], values: [''], active: 0, error: null },
      message: info('Éloignez la souris vers l’extérieur ou l’intérieur du contour et cliquez, ou tapez la distance puis Entrée.'),
    };
  }
  const at = offsetDistanceAt(s, p);
  if (!at) return resetDraw(s);
  return createOffset(s, at.loop, at.distance);
}

function createOffset(s: SketchSession, loop: ProfileLoop, distance: number): SketchSession {
  if (Math.abs(distance) < TOLERANCES.minLength) return { ...s, message: failure('La distance est trop petite : éloignez davantage la souris du contour.') };
  const out = addOffsetLoop(s.sketch, loop, distance, s.construction);
  if ('error' in out) return { ...s, message: failure(out.error) };
  const side = distance > 0 ? 'à l’extérieur' : 'à l’intérieur';
  const { session } = commit(s, out.sketch, { message: success(`Contour recopié ${side}, à ${formatLength(Math.abs(distance))}. Double-cliquez une cote de distance pour la changer.`) });
  return { ...resetDraw(session), hover: null };
}

/** Outil Couper : retire le morceau de courbe sous le clic (voir `trim.ts`). */
function trimClick(s: SketchSession, p: Vec2): SketchSession {
  const target = hitTest(s.sketch, p, tolerance(s), true, true);
  if (!target || target.kind === 'point') return { ...s, message: info('Cliquez sur un trait (segment, cercle ou arc) pour en retirer un morceau.') };
  if (target.kind === 'text') return { ...s, message: info('Un texte ou un tampon ne se coupe pas : sélectionnez-le pour le modifier, ou supprimez-le.') };
  const entity = s.sketch.entities.find((e) => e.id === target.id);
  if (entity && entity.type !== 'point' && entity.reference) return { ...s, message: info('Une arête reprise de la pièce ne se coupe pas : elle suit la pièce.') };
  const out = trimAt(s.sketch, target.id, p);
  if (!out) return s;
  const dropped = out.droppedConstraints;
  const text = out.deleted
    ? 'Ce trait ne croisait rien : il a été supprimé en entier.'
    : `Morceau retiré.${dropped ? ` ${dropped} cote${dropped > 1 ? 's' : ''} ou contrainte${dropped > 1 ? 's' : ''} qui n’avai${dropped > 1 ? 'ent' : 't'} plus de sens ${dropped > 1 ? 'ont' : 'a'} été retirée${dropped > 1 ? 's' : ''}.` : ''}`;
  const { session } = commit(s, out.sketch, { message: success(text) });
  return { ...session, hover: null, selection: [] };
}

function lineClick(s: SketchSession, snap: SnapResult): SketchSession {
  if (!s.start) {
    return {
      ...s,
      start: snap,
      chainFirstPointId: null,
      chainLastPointId: null,
      input: { labels: ['Longueur'], values: [''], active: 0, error: null },
      message: info('Cliquez le point suivant, ou tapez une longueur puis Entrée.'),
    };
  }
  return createLine(s, s.start, snap, null);
}

function createLine(s: SketchSession, start: SnapResult, end: SnapResult, length: number | null): SketchSession {
  if (distance2(start.point, end.point) < tolerance(s) / 4 && length === null) return s;
  let sk = s.sketch;
  const r = addLine(sk, start.point, end.point);
  sk = s.construction ? setConstruction(r.sketch, [r.lineId], true) : r.sketch;
  sk = attachToSnap(sk, s.chainLastPointId ? { ...start, pointId: s.chainLastPointId } : start, r.a);
  sk = attachToSnap(sk, end, r.b);
  if (end.kind === 'horizontal') sk = addConstraint(sk, { type: 'horizontal', line: r.lineId }).sketch;
  if (end.kind === 'vertical') sk = addConstraint(sk, { type: 'vertical', line: r.lineId }).sketch;
  if (length !== null) sk = addConstraint(sk, { type: 'length', line: r.lineId, value: length }).sketch;
  const weights = new Map([
    [`${r.a}.x`, 1e3],
    [`${r.a}.y`, 1e3],
  ]);
  const { session, ok } = commit(s, sk, { weights });
  if (!ok) return session;
  const firstId = s.chainFirstPointId ?? r.a;
  const closes = end.pointId !== undefined && (end.pointId === firstId || arePointsCoincident(session.sketch, end.pointId, firstId));
  if (end.pointId) {
    return resetDraw({
      ...session,
      message: success(closes ? 'Contour fermé.' : 'Segment relié au point existant.'),
    });
  }
  const endPos = pointPosition(session.sketch, r.b) ?? end.point;
  return {
    ...session,
    start: { point: endPos, kind: 'point', pointId: r.b, label: 'Extrémité' },
    chainFirstPointId: firstId,
    chainLastPointId: r.b,
    input: { labels: ['Longueur'], values: [''], active: 0, error: null },
    message: info('Segment ajouté. Cliquez le point suivant, ou le premier point pour fermer. Échap pour arrêter.'),
  };
}

function rectangleClick(s: SketchSession, snap: SnapResult): SketchSession {
  if (!s.start) {
    return {
      ...s,
      start: snap,
      input: { labels: ['Largeur', 'Hauteur'], values: ['', ''], active: 0, error: null },
      message: info('Cliquez le coin opposé, ou tapez la largeur et la hauteur (Tab pour passer de l’une à l’autre) puis Entrée.'),
    };
  }
  const dx = snap.point.x - s.start.point.x;
  const dy = snap.point.y - s.start.point.y;
  if (Math.abs(dx) < tolerance(s) / 2 || Math.abs(dy) < tolerance(s) / 2) {
    return { ...s, message: failure('Le rectangle est trop étroit : éloignez davantage le second coin.') };
  }
  return createRectangle(s, s.start, snap, null);
}

function createRectangle(s: SketchSession, start: SnapResult, end: SnapResult, size: { w: number; h: number } | null): SketchSession {
  const r = addRectangle(s.sketch, start.point, end.point);
  let sk = s.construction ? setConstruction(r.sketch, r.lines, true) : r.sketch;
  sk = attachToSnap(sk, start, r.corners[0]);
  sk = attachToSnap(sk, end, r.corners[2]);
  if (size) {
    sk = addConstraint(sk, { type: 'length', line: r.lines[0], value: size.w }).sketch;
    sk = addConstraint(sk, { type: 'length', line: r.lines[3], value: size.h }).sketch;
  }
  const c0 = r.corners[0];
  const weights = new Map([
    [`${c0}.x`, 1e3],
    [`${c0}.y`, 1e3],
  ]);
  const message = size
    ? success(`Rectangle ${formatLength(size.w, 2, false)} × ${formatLength(size.h)} ajouté avec ses cotes.`)
    : success('Rectangle ajouté. Pour fixer ses dimensions, ajoutez des cotes avec l’outil Cote.');
  const { session } = commit(s, sk, { weights, message });
  return resetDraw(session);
}

/** Point seul : posé là où l'on clique (accroché à la grille, aligné…), pas sur un point existant. */
function pointClick(s: SketchSession, snap: SnapResult): SketchSession {
  if (snap.pointId) return { ...s, message: failure('Il y a déjà un point ici : cliquez ailleurs.') };
  const added = addPoint(s.sketch, snap.point);
  const { session } = commit(s, attachToSnap(added.sketch, snap, added.id), { message: success('Point ajouté. Placez-le avec des cotes depuis l’origine (outil Cote : le point puis l’origine).') });
  return resetDraw(session);
}

function circleClick(s: SketchSession, snap: SnapResult): SketchSession {
  if (!s.start) {
    return {
      ...s,
      start: snap,
      input: { labels: ['Diamètre'], values: [''], active: 0, error: null },
      message: info('Cliquez un point du bord, ou tapez le diamètre puis Entrée.'),
    };
  }
  const r = distance2(s.start.point, snap.point);
  if (r < tolerance(s) / 2) return { ...s, message: failure('Le cercle est trop petit : éloignez davantage le point du bord.') };
  return createCircle(s, s.start, r, null);
}

function createCircle(s: SketchSession, center: SnapResult, radius: number, diameter: number | null): SketchSession {
  const c = addCircle(s.sketch, center.point, radius);
  let sk = s.construction ? setConstruction(c.sketch, [c.circleId], true) : c.sketch;
  sk = attachToSnap(sk, center, c.center);
  if (diameter !== null) sk = addConstraint(sk, { type: 'diameter', circle: c.circleId, value: diameter }).sketch;
  const message =
    diameter !== null
      ? success(`Cercle de diamètre ${formatLength(diameter)} ajouté. Placez-le avec des cotes depuis l’origine.`)
      : success('Cercle ajouté. Ajoutez une cote de diamètre et des cotes de position avec l’outil Cote.');
  const { session } = commit(s, sk, { message });
  return resetDraw(session);
}

// ---------------------------------------------------------------------------
// Rectangle par le centre

function centerRectangleClick(s: SketchSession, snap: SnapResult): SketchSession {
  if (!s.start) {
    return {
      ...s,
      start: snap,
      input: { labels: ['Largeur', 'Hauteur'], values: ['', ''], active: 0, error: null },
      message: info('Cliquez un coin, ou tapez la largeur et la hauteur totales (Tab pour passer de l’une à l’autre) puis Entrée.'),
    };
  }
  const hw = Math.abs(snap.point.x - s.start.point.x);
  const hh = Math.abs(snap.point.y - s.start.point.y);
  if (hw < tolerance(s) / 2 || hh < tolerance(s) / 2) return { ...s, message: failure('Le rectangle est trop étroit : éloignez davantage le coin du centre.') };
  return createCenterRectangle(s, s.start, hw, hh, null);
}

/**
 * Rectangle autour d'un centre : quatre segments (horizontaux / verticaux) et deux diagonales de
 * construction dont le centre est le milieu. Le centre reste donc au milieu quand on cote.
 */
function createCenterRectangle(s: SketchSession, center: SnapResult, hw: number, hh: number, size: { w: number; h: number } | null): SketchSession {
  const c = center.point;
  const r = addRectangle(s.sketch, { x: c.x - hw, y: c.y - hh }, { x: c.x + hw, y: c.y + hh });
  let sk = s.construction ? setConstruction(r.sketch, r.lines, true) : r.sketch;
  const [c0, c1, c2, c3] = r.corners;
  const pos = (id: string) => pointPosition(sk, id)!;
  const d1 = addLine(sk, pos(c0), pos(c2));
  const d2 = addLine(d1.sketch, pos(c1), pos(c3));
  sk = setConstruction(d2.sketch, [d1.lineId, d2.lineId], true);
  const mid = addPoint(sk, c);
  sk = mid.sketch;
  for (const [a, b] of [
    [c0, d1.a],
    [c2, d1.b],
    [c1, d2.a],
    [c3, d2.b],
  ] as const) {
    sk = addConstraint(sk, { type: 'coincident', a, b }).sketch;
  }
  sk = addConstraint(sk, { type: 'midpoint', point: mid.id, line: d1.lineId }).sketch;
  sk = addConstraint(sk, { type: 'midpoint', point: mid.id, line: d2.lineId }).sketch;
  sk = attachToSnap(sk, center, mid.id);
  if (size) {
    sk = addConstraint(sk, { type: 'length', line: r.lines[0], value: size.w }).sketch;
    sk = addConstraint(sk, { type: 'length', line: r.lines[3], value: size.h }).sketch;
  }
  const weights = new Map([
    [`${mid.id}.x`, 1e3],
    [`${mid.id}.y`, 1e3],
  ]);
  const message = size
    ? success(`Rectangle centré ${formatLength(size.w, 2, false)} × ${formatLength(size.h)} ajouté avec ses cotes.`)
    : success('Rectangle centré ajouté : son centre reste au milieu. Ajoutez des cotes pour fixer ses dimensions.');
  const { session } = commit(s, sk, { weights, message });
  return resetDraw(session);
}

// ---------------------------------------------------------------------------
// Polygone régulier

const DEFAULT_SIDES = 6;

/** Nombre de côtés tapé (3 à 32). */
function parseSides(text: string): ParseResult {
  const v = readNumber(text);
  if (v === null || !Number.isInteger(v)) return { ok: false, error: 'Le nombre de côtés doit être un nombre entier (exemple : 6).' };
  if (v < 3 || v > 32) return { ok: false, error: 'Un polygone a entre 3 et 32 côtés.' };
  return { ok: true, value: v };
}

/** Nombre de côtés en cours (saisi s'il est valide, sinon 6). */
function currentSides(s: SketchSession): number {
  const r = s.input && s.tool === 'polygon' ? parseSides(s.input.values[1] ?? '') : null;
  return r?.ok ? r.value : DEFAULT_SIDES;
}

function polygonVertices(center: Vec2, vertex: Vec2, sides: number): Vec2[] {
  const r = distance2(center, vertex);
  const a0 = Math.atan2(vertex.y - center.y, vertex.x - center.x);
  return Array.from({ length: sides }, (_v, k) => {
    const a = a0 + (2 * Math.PI * k) / sides;
    return { x: center.x + r * Math.cos(a), y: center.y + r * Math.sin(a) };
  });
}

function polygonClick(s: SketchSession, snap: SnapResult): SketchSession {
  if (!s.start) {
    return {
      ...s,
      start: snap,
      input: { labels: ['Diamètre', 'Côtés'], values: ['', String(DEFAULT_SIDES)], active: 0, error: null },
      message: info('Cliquez un sommet, ou tapez le diamètre (cercle passant par les sommets) et le nombre de côtés, puis Entrée.'),
    };
  }
  if (distance2(s.start.point, snap.point) < tolerance(s) / 2) return { ...s, message: failure('Le polygone est trop petit : éloignez davantage le sommet du centre.') };
  return createPolygon(s, s.start, snap.point, currentSides(s), null);
}

/**
 * Polygone régulier : ses sommets sont posés sur un cercle de construction et ses côtés sont
 * égaux. Coter le diamètre de ce cercle fixe la taille ; le polygone peut encore tourner.
 */
function createPolygon(s: SketchSession, center: SnapResult, vertex: Vec2, sides: number, diameter: number | null): SketchSession {
  const pts = polygonVertices(center.point, vertex, sides);
  const circle = addCircle(s.sketch, center.point, distance2(center.point, vertex));
  let sk = setConstruction(circle.sketch, [circle.circleId], true);
  const lines: { id: string; a: string; b: string }[] = [];
  for (let k = 0; k < sides; k++) {
    const r = addLine(sk, pts[k]!, pts[(k + 1) % sides]!);
    sk = r.sketch;
    lines.push({ id: r.lineId, a: r.a, b: r.b });
  }
  if (s.construction) sk = setConstruction(sk, lines.map((l) => l.id), true);
  for (let k = 0; k < sides; k++) {
    const l = lines[k]!;
    const next = lines[(k + 1) % sides]!;
    sk = addConstraint(sk, { type: 'coincident', a: l.b, b: next.a }).sketch;
    sk = addConstraint(sk, { type: 'pointOn', point: l.a, curve: circle.circleId }).sketch;
    // Égalités en chaîne (chaque côté égal au suivant) : une marque « = » par côté, pas une pile sur le premier.
    if (k > 0) sk = addConstraint(sk, { type: 'equal', a: lines[k - 1]!.id, b: l.id }).sketch;
  }
  sk = attachToSnap(sk, center, circle.center);
  if (diameter !== null) sk = addConstraint(sk, { type: 'diameter', circle: circle.circleId, value: diameter }).sketch;
  const weights = new Map([
    [`${circle.center}.x`, 1e3],
    [`${circle.center}.y`, 1e3],
  ]);
  const message = diameter !== null
    ? success(`Polygone à ${sides} côtés ajouté, dans un cercle de ${formatLength(diameter)}.`)
    : success(`Polygone à ${sides} côtés ajouté. Cotez le diamètre du cercle en pointillés pour fixer sa taille.`);
  const { session } = commit(s, sk, { weights, message });
  return resetDraw(session);
}

// ---------------------------------------------------------------------------
// Oblong (rainure)

function slotClick(s: SketchSession, snap: SnapResult): SketchSession {
  if (!s.start) {
    return {
      ...s,
      start: snap,
      input: { labels: ['Longueur'], values: [''], active: 0, error: null },
      message: info('Cliquez le centre du second arrondi, ou tapez la longueur entre les deux centres puis Entrée.'),
    };
  }
  if (!s.slot) {
    if (distance2(s.start.point, snap.point) < tolerance(s) / 2) return { ...s, message: failure('Les deux centres sont confondus : éloignez davantage le second.') };
    return beginSlotWidth(s, snap);
  }
  const width = 2 * slotHalfWidth(s.start.point, s.slot.end.point, snap.point);
  if (width < tolerance(s) / 2) return { ...s, message: failure('L’oblong est trop étroit : éloignez davantage la souris de l’axe.') };
  return createSlot(s, s.start, s.slot.end, width, { length: s.slot.length, width: null });
}

function beginSlotWidth(s: SketchSession, end: SnapResult, length: number | null = null): SketchSession {
  return {
    ...s,
    slot: { end, length },
    input: { labels: ['Largeur'], values: [''], active: 0, error: null },
    message: info('Éloignez la souris de l’axe pour régler la largeur puis cliquez, ou tapez la largeur puis Entrée.'),
  };
}

/** Distance du point `p` à la droite qui passe par les deux centres. */
function slotHalfWidth(c1: Vec2, c2: Vec2, p: Vec2): number {
  const d = normalize2(sub2(c2, c1));
  return Math.abs((p.x - c1.x) * -d.y + (p.y - c1.y) * d.x);
}

/** Contour d'un oblong : deux demi-cercles et deux segments tangents. */
function slotOutline(c1: Vec2, c2: Vec2, r: number) {
  const d = normalize2(sub2(c2, c1));
  const n = { x: -d.y, y: d.x };
  const off = (c: Vec2, k: number) => ({ x: c.x + n.x * r * k, y: c.y + n.y * r * k });
  return { a1: off(c1, 1), b1: off(c2, 1), b2: off(c2, -1), a2: off(c1, -1), angle: Math.atan2(d.y, d.x) };
}

/**
 * Oblong : segments haut et bas tangents aux deux arcs, extrémités reliées, arcs de même rayon.
 * Il reste les deux centres et la largeur à coter.
 */
function createSlot(s: SketchSession, c1: SnapResult, c2: SnapResult, width: number, size: { length: number | null; width: number | null }): SketchSession {
  const r = width / 2;
  const o = slotOutline(c1.point, c2.point, r);
  const top = addLine(s.sketch, o.a1, o.b1);
  const bottom = addLine(top.sketch, o.b2, o.a2);
  const arcEnd = addArc(bottom.sketch, c2.point, o.b2, o.b1);
  const arcStart = addArc(arcEnd.sketch, c1.point, o.a1, o.a2);
  let sk = arcStart.sketch;
  if (s.construction) sk = setConstruction(sk, [top.lineId, bottom.lineId, arcEnd.arcId, arcStart.arcId], true);
  for (const [a, b] of [
    [top.b, arcEnd.end],
    [arcEnd.start, bottom.a],
    [bottom.b, arcStart.end],
    [arcStart.start, top.a],
  ] as const) {
    sk = addConstraint(sk, { type: 'coincident', a, b }).sketch;
  }
  for (const line of [top.lineId, bottom.lineId]) {
    for (const arc of [arcStart.arcId, arcEnd.arcId]) sk = addConstraint(sk, { type: 'tangent', a: line, b: arc }).sketch;
  }
  sk = addConstraint(sk, { type: 'equal', a: arcStart.arcId, b: arcEnd.arcId }).sketch;
  sk = attachToSnap(sk, c1, arcStart.center);
  sk = attachToSnap(sk, c2, arcEnd.center);
  if (size.length !== null) sk = addConstraint(sk, { type: 'distance', a: arcStart.center, b: arcEnd.center, value: size.length }).sketch;
  if (size.width !== null) sk = addConstraint(sk, { type: 'diameter', circle: arcStart.arcId, value: size.width }).sketch;
  const weights = new Map([
    [`${arcStart.center}.x`, 1e3],
    [`${arcStart.center}.y`, 1e3],
    [`${arcEnd.center}.x`, 1e3],
    [`${arcEnd.center}.y`, 1e3],
  ]);
  const message =
    size.length !== null && size.width !== null
      ? success(`Oblong ajouté : ${formatLength(size.length)} entre centres, largeur ${formatLength(size.width)}.`)
      : success('Oblong ajouté. Cotez la distance entre les centres et le diamètre d’un arrondi pour fixer sa taille.');
  const { session } = commit(s, sk, { weights, message });
  return resetDraw(session);
}

// ---------------------------------------------------------------------------
// Arc de cercle

function arcClick(s: SketchSession, snap: SnapResult): SketchSession {
  if (!s.start) {
    return {
      ...s,
      start: snap,
      input: { labels: ['Rayon'], values: [''], active: 0, error: null },
      message: info('Cliquez le point de départ de l’arc, ou tapez le rayon puis Entrée.'),
    };
  }
  if (!s.arc) {
    const r = distance2(s.start.point, snap.point);
    if (r < tolerance(s) / 2) return { ...s, message: failure('L’arc est trop petit : éloignez davantage le point de départ du centre.') };
    return beginArc(s, snap);
  }
  return finishArc(s, snap, null);
}

function beginArc(s: SketchSession, startSnap: SnapResult): SketchSession {
  const c = s.start!.point;
  const angle = Math.atan2(startSnap.point.y - c.y, startSnap.point.x - c.x);
  return {
    ...s,
    arc: { start: startSnap, sweep: 0, lastAngle: angle },
    input: { labels: ['Angle'], values: [''], active: 0, error: null },
    message: info('Tournez dans le sens voulu puis cliquez l’arrivée, ou tapez l’angle (en degrés) puis Entrée.'),
  };
}

/** Termine l'arc : arrivée cliquée (accrochée ou ramenée sur le cercle) ou angle tapé. */
function finishArc(s: SketchSession, endSnap: SnapResult | null, angleDeg: number | null): SketchSession {
  const center = s.start!;
  const arcState = s.arc!;
  const c = center.point;
  const startPt = arcState.start.point;
  const r = distance2(c, startPt);
  const a0 = Math.atan2(startPt.y - c.y, startPt.x - c.x);
  let ccw = arcState.sweep >= 0;
  let endPt: Vec2;
  let endRef: SnapResult | null = null;
  if (angleDeg !== null) {
    const a = a0 + ((ccw ? 1 : -1) * angleDeg * Math.PI) / 180;
    endPt = { x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a) };
  } else {
    const p = endSnap!.point;
    const d = Math.max(distance2(c, p), 1e-9);
    endPt = endSnap!.pointId ? p : { x: c.x + ((p.x - c.x) * r) / d, y: c.y + ((p.y - c.y) * r) / d };
    // L'arrivée reste sur le cercle : le lien à un axe ou une courbe n'a de sens que si le cercle passe par là.
    endRef = (endSnap!.axisId || endSnap!.curveId || endSnap!.midpointOf) && distance2(endPt, p) > tolerance(s) ? null : endSnap!;
    if (Math.abs(arcState.sweep) < 1e-6) ccw = true;
  }
  if (distance2(endPt, startPt) < tolerance(s) / 4 && Math.abs(arcState.sweep) < Math.PI) {
    return { ...s, message: failure('L’arrivée est confondue avec le départ : tournez davantage avant de cliquer.') };
  }
  // Un arc est toujours enregistré dans le sens trigonométrique : on échange départ et arrivée si besoin.
  const [from, to, fromRef, toRef] = ccw ? [startPt, endPt, arcState.start, endRef] : [endPt, startPt, endRef, arcState.start];
  const a = addArc(s.sketch, c, from, to);
  let sk = s.construction ? setConstruction(a.sketch, [a.arcId], true) : a.sketch;
  sk = attachToSnap(sk, center, a.center);
  if (fromRef) sk = attachToSnap(sk, fromRef, a.start);
  if (toRef) sk = attachToSnap(sk, toRef, a.end);
  const weights = new Map([
    [`${a.center}.x`, 1e3],
    [`${a.center}.y`, 1e3],
  ]);
  const { session } = commit(s, sk, {
    weights,
    message: success('Arc ajouté. Cotez son rayon, ou reliez-le aux segments voisins (coïncidence, tangence).'),
  });
  return resetDraw(session);
}

// ---------------------------------------------------------------------------
// Arc par 3 points

/** Centre du cercle passant par trois points (null s'ils sont alignés). */
export function circleThrough(a: Vec2, b: Vec2, c: Vec2): { center: Vec2; radius: number } | null {
  const d = 2 * cross2(sub2(b, a), sub2(c, a));
  const scale = Math.max(distance2(a, b), distance2(a, c), distance2(b, c));
  if (Math.abs(d) < 1e-9 * scale * scale) return null;
  const ab = sub2(b, a);
  const ac = sub2(c, a);
  const ab2 = dot2(ab, ab);
  const ac2 = dot2(ac, ac);
  const center = { x: a.x + (ac.y * ab2 - ab.y * ac2) / d, y: a.y + (ab.x * ac2 - ac.x * ab2) / d };
  return { center, radius: distance2(center, a) };
}

/** Arc de `start` à `end` passant par `through` : centre, angle de départ, ouverture signée. */
function arc3Geometry(start: Vec2, end: Vec2, through: Vec2): { center: Vec2; radius: number; startAngle: number; sweep: number } | null {
  const c = circleThrough(start, through, end);
  if (!c) return null;
  const ang = (p: Vec2) => Math.atan2(p.y - c.center.y, p.x - c.center.x);
  const a0 = ang(start);
  // Sens trigonométrique si départ, passage, arrivée tournent dans ce sens.
  const ccw = cross2(sub2(through, start), sub2(end, start)) > 0;
  let sweep = ang(end) - a0;
  if (ccw) while (sweep <= 0) sweep += Math.PI * 2;
  else while (sweep >= 0) sweep -= Math.PI * 2;
  return { center: c.center, radius: c.radius, startAngle: a0, sweep };
}

/** Point de passage d'un arc de rayon `r` entre `start` et `end`, bombé du côté de `side`. */
function arc3ThroughForRadius(start: Vec2, end: Vec2, r: number, side: Vec2 | null): Vec2 {
  const m = midpoint2(start, end);
  const u = normalize2(sub2(end, start));
  let n = { x: -u.y, y: u.x };
  if (side && dot2(sub2(side, m), n) < 0) n = scale2(n, -1);
  const h = distance2(start, end) / 2;
  const d = Math.sqrt(Math.max(r * r - h * h, 0));
  return add2(m, scale2(n, r - d));
}

function arc3Click(s: SketchSession, snap: SnapResult): SketchSession {
  if (!s.start) return { ...s, start: snap, message: info('Cliquez l’arrivée de l’arc.') };
  if (!s.arc3) {
    if (distance2(s.start.point, snap.point) < tolerance(s) / 2) return { ...s, message: failure('L’arrivée est confondue avec le départ : cliquez plus loin.') };
    return {
      ...s,
      arc3: { end: snap },
      input: { labels: ['Rayon'], values: [''], active: 0, error: null },
      message: info('Cliquez un point par lequel l’arc doit passer, ou tapez le rayon puis Entrée.'),
    };
  }
  return finishArc3(s, snap, null);
}

/** Termine l'arc par 3 points : point de passage cliqué, ou rayon tapé (bombé du côté du curseur). */
function finishArc3(s: SketchSession, throughSnap: SnapResult | null, radius: number | null): SketchSession {
  const start = s.start!;
  const end = s.arc3!.end;
  if (radius !== null && radius < distance2(start.point, end.point) / 2 - 1e-9) {
    return { ...s, input: s.input && { ...s.input, error: `Le rayon doit valoir au moins la moitié de l’écart entre les extrémités (${formatLength(distance2(start.point, end.point) / 2)}).` } };
  }
  const through = radius !== null ? arc3ThroughForRadius(start.point, end.point, radius, s.snap?.point ?? s.cursor) : throughSnap!.point;
  const g = arc3Geometry(start.point, end.point, through);
  if (!g) return { ...s, message: failure('Les trois points sont alignés : cliquez le point de passage à côté du trait.') };
  // Un arc est toujours enregistré dans le sens trigonométrique : on échange départ et arrivée si besoin.
  const ccw = g.sweep > 0;
  const [from, to] = ccw ? [start, end] : [end, start];
  const a = addArc(s.sketch, g.center, from.point, to.point);
  let sk = s.construction ? setConstruction(a.sketch, [a.arcId], true) : a.sketch;
  sk = attachToSnap(sk, from, a.start);
  sk = attachToSnap(sk, to, a.end);
  if (throughSnap?.pointId) sk = addConstraint(sk, { type: 'pointOn', point: throughSnap.pointId, curve: a.arcId }).sketch;
  if (radius !== null) sk = addConstraint(sk, { type: 'radius', circle: a.arcId, value: radius }).sketch;
  const weights = new Map([
    [`${a.start}.x`, 1e3],
    [`${a.start}.y`, 1e3],
    [`${a.end}.x`, 1e3],
    [`${a.end}.y`, 1e3],
  ]);
  const { session } = commit(s, sk, {
    weights,
    message: success(
      radius !== null
        ? `Arc ajouté, de rayon ${formatLength(radius)}.`
        : 'Arc ajouté. Cotez son rayon, ou reliez-le aux segments voisins (coïncidence, tangence).',
    ),
  });
  return resetDraw(session);
}

export function setInputValue(s: SketchSession, index: number, text: string): SketchSession {
  if (!s.input) return s;
  const values = s.input.values.map((v, i) => (i === index ? text : v));
  return { ...s, input: { ...s.input, values, active: index, error: null } };
}

export function setInputActive(s: SketchSession, index: number): SketchSession {
  if (!s.input || index < 0 || index >= s.input.values.length || index === s.input.active) return s;
  return { ...s, input: { ...s.input, active: index } };
}

/** Frappe au clavier hors d'un champ : le caractère s'ajoute au champ actif (aucune frappe perdue). */
export function typeIntoInput(s: SketchSession, key: string): SketchSession {
  if (!s.input) return s;
  const i = s.input.active;
  const current = s.input.values[i] ?? '';
  if (key === 'Backspace') return setInputValue(s, i, current.slice(0, -1));
  if (key === 'Tab') return setInputActive(s, (i + 1) % s.input.values.length);
  return setInputValue(s, i, current + key);
}

/** Frappe au clavier pendant la saisie d'une cote, avant que le champ ait le focus. */
export function typeIntoEditor(s: SketchSession, key: string): SketchSession {
  const ed = s.editor;
  if (!ed) return s;
  const base = ed.fresh ? '' : ed.text;
  const text = key === 'Backspace' ? base.slice(0, -1) : base + key;
  return { ...s, editor: { ...ed, text, fresh: false, error: null } };
}

/** Angle d'arc tapé (0 < angle < 360°). */
function parseAngleUpTo360(text: string): ParseResult {
  if (text.trim() === '') return { ok: false, error: 'L’angle est vide : tapez un nombre de degrés, par exemple 90.' };
  const v = readNumber(text);
  if (v === null) return { ok: false, error: 'L’angle doit être un nombre de degrés (exemple : 90).' };
  if (v <= 0 || v >= 360) return { ok: false, error: 'L’angle doit être compris entre 0° et 360° (exclus).' };
  return { ok: true, value: v };
}

/** Valide les valeurs tapées au clavier pendant un tracé (Entrée). */
export function confirmInput(s: SketchSession): SketchSession {
  if (!s.input || !s.start) return s;
  const parsed = s.input.values.map((v, i) => {
    const label = s.input!.labels[i]!;
    if (label === 'Angle') return parseAngleUpTo360(v);
    if (label === 'Côtés') return parseSides(v);
    return parseLength(v, { label: `${label === 'Rayon' || label === 'Diamètre' ? 'Le' : 'La'} ${label.toLowerCase()}` });
  });
  const firstError = parsed.find((r) => !r.ok);
  if (firstError && !firstError.ok) return { ...s, input: { ...s.input, error: firstError.error } };
  const values = parsed.map((r) => (r.ok ? r.value : 0));
  const cursor = s.snap?.point ?? s.cursor;
  if (s.tool === 'rectangle') {
    const sx = cursor && cursor.x < s.start.point.x ? -1 : 1;
    const sy = cursor && cursor.y < s.start.point.y ? -1 : 1;
    const end: SnapResult = { point: { x: s.start.point.x + sx * values[0]!, y: s.start.point.y + sy * values[1]! }, kind: 'free', label: '' };
    return createRectangle(s, s.start, end, { w: values[0]!, h: values[1]! });
  }
  if (s.tool === 'circle') return createCircle(s, s.start, values[0]! / 2, values[0]!);
  if (s.tool === 'ellipse') {
    // Grand axe dans la direction du curseur (horizontal par défaut).
    const c = s.start.point;
    let dir = cursor ? normalize2(sub2(cursor, c)) : { x: 1, y: 0 };
    if (!Number.isFinite(dir.x) || (dir.x === 0 && dir.y === 0)) dir = { x: 1, y: 0 };
    const major: SnapResult = { point: add2(c, scale2(dir, values[0]! / 2)), kind: 'free', label: '' };
    return createEllipse(s, s.start, major, values[1]! / 2, { major: values[0]!, minor: values[1]! });
  }
  if (s.tool === 'offset') {
    // Le côté (extérieur ou intérieur) suit la souris.
    const at = offsetDistanceAt(s, cursor ?? s.start.point);
    if (!at) return resetDraw(s);
    return createOffset(s, at.loop, at.distance < 0 ? -values[0]! : values[0]!);
  }
  if (s.tool === 'centerRectangle') return createCenterRectangle(s, s.start, values[0]! / 2, values[1]! / 2, { w: values[0]!, h: values[1]! });
  if (s.tool === 'polygon') {
    const c = s.start.point;
    let dir = cursor ? normalize2(sub2(cursor, c)) : { x: 0, y: 1 };
    if (dir.x === 0 && dir.y === 0) dir = { x: 0, y: 1 };
    return createPolygon(s, s.start, add2(c, scale2(dir, values[0]! / 2)), values[1]!, values[0]!);
  }
  if (s.tool === 'slot') {
    const c1 = s.start.point;
    if (!s.slot) {
      let dir = cursor ? normalize2(sub2(cursor, c1)) : { x: 1, y: 0 };
      if (dir.x === 0 && dir.y === 0) dir = { x: 1, y: 0 };
      return beginSlotWidth(s, { point: add2(c1, scale2(dir, values[0]!)), kind: 'free', label: '' }, values[0]!);
    }
    return createSlot(s, s.start, s.slot.end, values[0]!, { length: s.slot.length, width: values[0]! });
  }
  if (s.tool === 'arc') {
    if (!s.arc) {
      const c = s.start.point;
      let dir = cursor ? normalize2(sub2(cursor, c)) : { x: 1, y: 0 };
      if (dir.x === 0 && dir.y === 0) dir = { x: 1, y: 0 };
      return beginArc(s, { point: add2(c, scale2(dir, values[0]!)), kind: 'free', label: '' });
    }
    return finishArc(s, null, values[0]!);
  }
  if (s.tool === 'arc3' && s.arc3) return finishArc3(s, null, values[0]!);
  if (s.tool === 'line') {
    let dir = cursor ? normalize2(sub2(cursor, s.start.point)) : { x: 1, y: 0 };
    if (dir.x === 0 && dir.y === 0) dir = { x: 1, y: 0 };
    const kind = s.snap?.kind === 'horizontal' || s.snap?.kind === 'vertical' ? s.snap.kind : 'free';
    if (kind === 'horizontal') dir = { x: Math.sign(dir.x) || 1, y: 0 };
    if (kind === 'vertical') dir = { x: 0, y: Math.sign(dir.y) || 1 };
    const end: SnapResult = { point: add2(s.start.point, scale2(dir, values[0]!)), kind, label: '' };
    return createLine(s, s.start, end, values[0]!);
  }
  return s;
}

// ---------------------------------------------------------------------------
// Cotes

function anchorWeights(c: NewConstraint | SketchConstraint, sketch: SketchParams): Map<string, number> {
  const w = new Map<string, number>();
  const hold = (pointId: string | undefined) => {
    if (!pointId || VIRTUAL_SKETCH_IDS.has(pointId)) return;
    w.set(`${pointId}.x`, 1e3);
    w.set(`${pointId}.y`, 1e3);
  };
  const holdLine = (lineId: string, both: boolean) => {
    const l = findLine(sketch, lineId);
    hold(l?.a);
    if (both) hold(l?.b);
  };
  switch (c.type) {
    case 'distance':
    case 'distanceX':
    case 'distanceY':
      hold(c.a);
      break;
    case 'length':
      holdLine(c.line, false);
      break;
    case 'diameter':
    case 'radius':
      hold(findRound(sketch, c.circle)?.center);
      break;
    case 'angle':
      // Le premier segment reste en place, le second tourne.
      holdLine(c.a, true);
      break;
    case 'pointLineDistance':
      holdLine(c.line, true);
      break;
    default:
      break;
  }
  return w;
}

type PickKind = 'point' | 'line' | 'circle' | 'arc' | 'ellipse' | 'spline';

/** Cercle ou arc : élément « rond » (centre et rayon). */
const isRound = (k: PickKind) => k === 'circle' || k === 'arc';

/** Centre et rayon d'un cercle ou d'un arc. */
function roundInfo(sketch: SketchParams, id: string): { id: string; centerId: string; center: Vec2; radius: number } | null {
  const e = findRound(sketch, id);
  const center = e && pointPosition(sketch, e.center);
  if (!e || !center) return null;
  if (e.type === 'circle') return { id, centerId: e.center, center, radius: e.radius };
  const start = pointPosition(sketch, e.start);
  return start ? { id, centerId: e.center, center, radius: distance2(center, start) } : null;
}
interface PickTarget {
  kind: PickKind;
  id: string;
}

function targetOf(sketch: SketchParams, id: string): PickTarget | null {
  if (id === ORIGIN_POINT_ID) return { kind: 'point', id };
  if (isSketchAxis(id)) return { kind: 'line', id };
  const e = sketch.entities.find((x) => x.id === id);
  if (e?.type === 'text' || e?.type === 'stamp') return { kind: 'point', id: e.anchor };
  return e ? { kind: e.type, id } : null;
}

/** Élément visé pour une cote ou une contrainte : un texte se cote par son point d'ancrage. */
function pickAt(s: SketchSession, p: Vec2): PickTarget | null {
  const hit = hitTest(s.sketch, p, tolerance(s));
  if (!hit) return null;
  return hit.kind === 'text' ? targetOf(s.sketch, hit.id) : { kind: hit.kind, id: hit.id };
}

function dimensionCandidatesForPoints(s: SketchSession, a: string, b: string): DimensionCandidate[] | null {
  const pa = pointPosition(s.sketch, a);
  const pb = pointPosition(s.sketch, b);
  if (!pa || !pb) return null;
  const [lx, rx] = pb.x >= pa.x ? [a, b] : [b, a];
  const [ly, ry] = pb.y >= pa.y ? [a, b] : [b, a];
  const dx = Math.abs(pb.x - pa.x);
  const dy = Math.abs(pb.y - pa.y);
  const horizontal: DimensionCandidate = { label: 'Horizontale', constraint: { type: 'distanceX', a: lx, b: rx, value: dx } };
  const vertical: DimensionCandidate = { label: 'Verticale', constraint: { type: 'distanceY', a: ly, b: ry, value: dy } };
  const aligned: DimensionCandidate = { label: 'Alignée', constraint: { type: 'distance', a, b, value: Math.hypot(dx, dy) } };
  return dx >= dy ? [horizontal, vertical, aligned] : [vertical, horizontal, aligned];
}

function lineGeometry(sketch: SketchParams, lineId: string): { a: Vec2; b: Vec2; d: Vec2; len: number } | null {
  const line = findLine(sketch, lineId);
  const a = line && pointPosition(sketch, line.a);
  const b = line && pointPosition(sketch, line.b);
  if (!a || !b) return null;
  const d = sub2(b, a);
  return { a, b, d, len: Math.hypot(d.x, d.y) };
}

/** Distance d'un point à la droite qui porte un segment. */
function distanceToLine(p: Vec2, l: { a: Vec2; d: Vec2; len: number }): number {
  return Math.abs(cross2(l.d, sub2(p, l.a))) / Math.max(l.len, 1e-12);
}

/** Point d'un élément utilisé pour une distance (le centre pour un cercle). */
function measurePointOf(sketch: SketchParams, t: PickTarget): string | null {
  if (t.kind === 'point') return t.id;
  if (isRound(t.kind)) return findRound(sketch, t.id)?.center ?? null;
  return null;
}

/** Cotes possibles entre deux éléments cliqués l'un après l'autre. */
function pairDimensionCandidates(s: SketchSession, first: PickTarget, second: PickTarget): { candidates: DimensionCandidate[]; anchor: Vec2 } | null {
  const sk = s.sketch;
  // Un axe sert toujours de référence : la cote se mesure depuis lui.
  if (isSketchAxis(first.id) && isSketchAxis(second.id)) return null;
  if (isSketchAxis(second.id)) [first, second] = [second, first];
  // Deux segments : angle, ou distance s'ils sont parallèles.
  if (first.kind === 'line' && second.kind === 'line') {
    const la = lineGeometry(sk, first.id);
    const lb = lineGeometry(sk, second.id);
    if (!la || !lb || la.len < 1e-9 || lb.len < 1e-9) return null;
    const anchor = midpoint2(midpoint2(la.a, la.b), midpoint2(lb.a, lb.b));
    const sin = cross2(la.d, lb.d) / (la.len * lb.len);
    if (Math.abs(sin) < 1e-6) {
      const lineB = findLine(sk, second.id)!;
      const value = distanceToLine(lb.a, la);
      if (value < 1e-6) return null;
      return { candidates: [{ label: 'Distance', constraint: { type: 'pointLineDistance', point: lineB.a, line: first.id, value } }], anchor };
    }
    const theta = (Math.abs(Math.atan2(cross2(la.d, lb.d), dot2(la.d, lb.d))) * 180) / Math.PI;
    const direct: DimensionCandidate = { label: formatAngle(theta), constraint: { type: 'angle', a: first.id, b: second.id, value: theta } };
    const other: DimensionCandidate = {
      label: formatAngle(180 - theta),
      constraint: { type: 'angle', a: first.id, b: second.id, value: 180 - theta, supplementary: true },
    };
    if (Math.abs(theta - 90) < 1e-6) return { candidates: [direct], anchor };
    return { candidates: theta <= 90 ? [direct, other] : [other, direct], anchor };
  }
  // Un segment et un point (ou le centre d'un cercle) : distance à la droite.
  if (first.kind === 'line' || second.kind === 'line') {
    const lineT = first.kind === 'line' ? first : second;
    const other = first.kind === 'line' ? second : first;
    const pointId = measurePointOf(sk, other);
    const l = lineGeometry(sk, lineT.id);
    const p = pointId && pointPosition(sk, pointId);
    if (!pointId || !p || !l || l.len < 1e-9) return null;
    const value = distanceToLine(p, l);
    if (value < 1e-6) return null;
    const t = scale2(l.d, 1 / l.len);
    const foot = add2(l.a, scale2(t, dot2(sub2(p, l.a), t)));
    const label = isRound(other.kind) ? 'Distance du centre au segment' : 'Distance au segment';
    return { candidates: [{ label, constraint: { type: 'pointLineDistance', point: pointId, line: lineT.id, value } }], anchor: midpoint2(p, foot) };
  }
  // Points et centres de cercles : distances horizontale, verticale, alignée.
  const a = measurePointOf(sk, first);
  const b = measurePointOf(sk, second);
  if (!a || !b || a === b || arePointsCoincident(sk, a, b)) return null;
  const candidates = dimensionCandidatesForPoints(s, a, b);
  const pa = pointPosition(sk, a);
  const pb = pointPosition(sk, b);
  if (!candidates || !pa || !pb) return null;
  return { candidates, anchor: midpoint2(pa, pb) };
}

/** Cotes d'un seul élément : longueur d'un segment, diamètre ou rayon d'un cercle. */
function singleDimensionCandidates(s: SketchSession, t: PickTarget): { candidates: DimensionCandidate[]; anchor: Vec2 } | null {
  if (t.kind === 'line') {
    const l = lineGeometry(s.sketch, t.id);
    if (!l) return null;
    return { candidates: [{ label: 'Longueur', constraint: { type: 'length', line: t.id, value: l.len } }], anchor: midpoint2(l.a, l.b) };
  }
  if (isRound(t.kind)) {
    const r = roundInfo(s.sketch, t.id);
    if (!r) return null;
    const diameter: DimensionCandidate = { label: 'Diamètre', constraint: { type: 'diameter', circle: t.id, value: r.radius * 2 } };
    const radius: DimensionCandidate = { label: 'Rayon', constraint: { type: 'radius', circle: t.id, value: r.radius } };
    // Un arc se cote d'habitude par son rayon, un cercle par son diamètre.
    return {
      candidates: t.kind === 'arc' ? [radius, diameter] : [diameter, radius],
      anchor: { x: r.center.x + r.radius * 0.7, y: r.center.y + r.radius * 0.7 },
    };
  }
  if (t.kind === 'ellipse') {
    // Ellipse : sa largeur (petit axe) ; le grand axe se cote entre le centre et son bout.
    const e = s.sketch.entities.find((x) => x.id === t.id);
    const g = e?.type === 'ellipse' ? ellipseOf(s.sketch, e) : undefined;
    if (!e || e.type !== 'ellipse' || !g) return null;
    const width: DimensionCandidate = { label: 'Petit axe', constraint: { type: 'diameter', circle: t.id, value: 2 * g.b } };
    const half: DimensionCandidate = { label: 'Petit rayon', constraint: { type: 'radius', circle: t.id, value: g.b } };
    return { candidates: [width, half], anchor: ellipsePoint(g, Math.PI / 2) };
  }
  return null;
}

function openCreateEditor(s: SketchSession, candidates: DimensionCandidate[], anchor: Vec2, message?: string): SketchSession {
  const first = candidates[0]!;
  const value = 'value' in first.constraint ? first.constraint.value : 0;
  return {
    ...s,
    editor: { mode: 'create', candidates, choice: 0, text: formatLength(value, 3, false), fresh: true, error: null, anchor, driven: false },
    message: info(message ?? 'Tapez la valeur de la cote puis Entrée.'),
  };
}

function dimensionClick(s: SketchSession, p: Vec2): SketchSession {
  const hit = pickAt(s, p);
  if (!hit) {
    return { ...s, picks: [], message: info('Cliquez sur un segment, un cercle ou un point (l’origine compte comme un point).') };
  }
  const target: PickTarget = hit;
  const first = s.picks.length === 1 ? targetOf(s.sketch, s.picks[0]!) : null;
  if (!first || first.id === target.id) {
    if (target.kind === 'point') {
      return { ...s, picks: [target.id], message: info('Cliquez maintenant le second élément : un point (par exemple l’origine), un segment ou un cercle.') };
    }
    if (isSketchAxis(target.id)) {
      return { ...s, picks: [target.id], message: info('Axe choisi : cliquez maintenant un point, un cercle (distance à l’axe) ou un segment (angle avec l’axe).') };
    }
    const single = singleDimensionCandidates(s, target);
    if (!single) return { ...s, picks: [] };
    return {
      ...openCreateEditor(
        s,
        single.candidates,
        single.anchor,
        'Tapez la valeur puis Entrée — ou cliquez un second élément pour une distance ou un angle.',
      ),
      picks: [target.id],
    };
  }
  const pair = pairDimensionCandidates(s, first, target);
  if (!pair) {
    return {
      ...s,
      picks: [],
      message: info('Ces deux éléments ne peuvent pas être cotés ensemble (points confondus ou segments alignés). Recommencez par le premier élément.'),
    };
  }
  return { ...openCreateEditor(s, pair.candidates, pair.anchor), picks: [first.id, target.id] };
}

/** Ouvre la saisie de la valeur d'une cote existante (double-clic sur la cote). */
export function editDimension(s: SketchSession, constraintId: string): SketchSession {
  const c = s.sketch.constraints.find((k) => k.id === constraintId);
  if (!c || !('value' in c)) return s;
  const anchor = dimensionAnchor(s.sketch, c) ?? { x: 0, y: 0 };
  return {
    ...resetDraw(s),
    selection: [constraintId],
    editor: {
      mode: 'edit',
      constraintId,
      candidates: [],
      choice: 0,
      // Cote liée à un paramètre : on rouvre son équation.
      text: 'expression' in c && c.expression ? c.expression : formatLength(c.value, 3, false),
      fresh: true,
      error: null,
      anchor,
      driven: isDriven(c),
    },
    message: info(isDriven(c) ? 'Cote pilotée : décochez « Pilotée » pour qu’elle impose sa valeur.' : 'Tapez la nouvelle valeur puis Entrée. Échap pour annuler.'),
  };
}

export function setEditorText(s: SketchSession, text: string): SketchSession {
  return s.editor ? { ...s, editor: { ...s.editor, text, fresh: false, error: null, canDrive: false } } : s;
}

export function setEditorChoice(s: SketchSession, choice: number): SketchSession {
  if (!s.editor || s.editor.mode !== 'create') return s;
  const cand = s.editor.candidates[choice];
  if (!cand) return s;
  const value = 'value' in cand.constraint ? cand.constraint.value : 0;
  return { ...s, editor: { ...s.editor, choice, text: s.editor.fresh ? formatLength(value, 3, false) : s.editor.text, error: null, canDrive: false } };
}

/** Cote pilotée (mesure seule) ou pilotante (impose sa valeur). */
export function setEditorDriven(s: SketchSession, driven: boolean): SketchSession {
  const ed = s.editor;
  if (!ed) return s;
  const measured = editedMeasure(s);
  // Passée en pilotée, la cote montre la mesure ; repassée en pilotante, on repart de cette mesure.
  const text = measured !== undefined ? formatLength(measured, 3, false) : ed.text;
  return { ...s, editor: { ...ed, driven, text: driven || ed.fresh ? text : ed.text, error: null } };
}

/** Mesure actuelle de la cote en cours de saisie, sur le dessin tel qu'il est. */
function editedMeasure(s: SketchSession): number | undefined {
  const ed = s.editor;
  if (!ed) return undefined;
  const c = ed.mode === 'edit' ? s.sketch.constraints.find((k) => k.id === ed.constraintId) : ed.candidates[ed.choice] && ({ ...ed.candidates[ed.choice]!.constraint, id: '__candidate__' } as SketchConstraint);
  if (!c || !('value' in c)) return undefined;
  const m = measureConstraint(s.sketch, c);
  return m === undefined || !Number.isFinite(m) ? undefined : Math.abs(m);
}

/**
 * Cote en cours de saisie, telle qu'elle sera posée : élément coté, type choisi, valeur tapée (ou
 * mesure si la saisie n'est pas encore un nombre). Sert à la montrer dans la vue avant de valider.
 */
export function pendingDimension(s: SketchSession): SketchConstraint | null {
  const ed = s.editor;
  if (!ed) return null;
  const base = ed.mode === 'edit' ? s.sketch.constraints.find((k) => k.id === ed.constraintId) : ed.candidates[ed.choice] && ({ ...ed.candidates[ed.choice]!.constraint, id: '__pending__' } as SketchConstraint);
  if (!base || !('value' in base)) return null;
  const measured = editedMeasure(s);
  const parsed = ed.driven ? null : parseDimension(base.type, ed.text);
  const value = parsed?.ok ? parsed.value : (measured ?? base.value);
  const { driven: _d, ...rest } = base as SketchConstraint & { driven?: boolean };
  return { ...rest, value, ...(ed.driven ? { driven: true } : {}) } as SketchConstraint;
}

export function cancelEditor(s: SketchSession): SketchSession {
  return { ...s, editor: null, picks: [], message: null };
}

function allowsZero(type: SketchConstraint['type'] | NewConstraint['type']) {
  return type === 'distanceX' || type === 'distanceY';
}

function parseDimension(type: SketchConstraint['type'], text: string) {
  return type === 'angle' ? parseAngle(text, 'L’angle') : parseLength(text, { label: 'La cote', allowZero: allowsZero(type) });
}

export function formatDimension(type: SketchConstraint['type'], value: number): string {
  return type === 'angle' ? formatAngle(value) : formatLength(value);
}

/** Unité de la cote en cours de saisie (pour l'affichage du champ). */
export function editorUnit(s: SketchSession): 'mm' | '°' {
  const ed = s.editor;
  if (!ed) return 'mm';
  if (ed.mode === 'edit') {
    const c = s.sketch.constraints.find((k) => k.id === ed.constraintId);
    return c ? dimensionUnit(c.type) : 'mm';
  }
  const cand = ed.candidates[ed.choice];
  return cand ? dimensionUnit(cand.constraint.type) : 'mm';
}

/** Cote qui retient l'équation tapée si elle utilise des paramètres du projet (sinon : valeur seule). */
function withExpression<C extends { expression?: string }>(c: C, text: string): C {
  const { expression: _old, ...bare } = c;
  return (expressionNames(text).length > 0 ? { ...bare, expression: text.trim() } : bare) as C;
}

export function confirmEditor(s: SketchSession): SketchSession {
  const ed = s.editor;
  if (!ed) return s;
  if (ed.mode === 'edit') {
    const c = s.sketch.constraints.find((k) => k.id === ed.constraintId);
    if (!c || !('value' in c)) return { ...s, editor: null };
    if (ed.driven) {
      // Pilotée : plus d'équation ni de valeur imposée, seulement la mesure.
      const { expression: _x, ...bare } = c as SketchConstraint & { expression?: string };
      const measured = editedMeasure(s) ?? c.value;
      const next = { ...s.sketch, constraints: s.sketch.constraints.map((k) => (k.id === c.id ? ({ ...bare, value: measured, driven: true } as SketchConstraint) : k)) };
      const { session } = commit(s, next, { message: isDriven(c) ? s.message : success('Cote passée en pilotée.') });
      return { ...session, editor: null, selection: [] };
    }
    const parsed = parseDimension(c.type, ed.text);
    if (!parsed.ok) return { ...s, editor: { ...ed, error: parsed.error } };
    const { driven: wasDriven, ...driving } = c;
    const linked = withExpression(driving as typeof c, ed.text);
    if (wasDriven) {
      // Une cote pilotée qui redevient pilotante doit apporter une contrainte nouvelle.
      const others = { ...s.sketch, constraints: s.sketch.constraints.filter((k) => k.id !== c.id) };
      const kind = classifyNewConstraint(others, { ...linked, value: parsed.value } as SketchConstraint);
      if (kind !== 'independent') return { ...s, editor: { ...ed, error: kind === 'redundant' ? 'Cette cote est déjà déterminée par les autres contraintes : elle reste pilotée.' : 'Cette valeur contredit d’autres cotes ou contraintes de l’esquisse.' } };
    }
    const next = { ...s.sketch, constraints: s.sketch.constraints.map((k) => (k.id === c.id ? ({ ...linked, value: parsed.value } as SketchConstraint) : k)) };
    const { session, ok } = commit(s, next, {
      weights: anchorWeights(c, s.sketch),
      message: success(`Cote modifiée : ${formatDimension(c.type, parsed.value)}.`),
    });
    if (!ok) return { ...s, editor: { ...ed, error: 'Cette valeur est impossible avec les autres contraintes. Essayez une autre valeur.' } };
    return { ...session, editor: null, selection: [] };
  }
  const cand = ed.candidates[ed.choice];
  if (!cand) return { ...s, editor: null };
  if (ed.driven) return addDrivenDimension(s);
  const parsed = parseDimension(cand.constraint.type, ed.text);
  if (!parsed.ok) return { ...s, editor: { ...ed, error: parsed.error } };
  const constraint = withExpression({ ...cand.constraint, value: parsed.value } as NewConstraint & { expression?: string }, ed.text) as NewConstraint;
  const kind = classifyNewConstraint(s.sketch, { ...constraint, id: '__candidate__' } as SketchConstraint);
  if (kind === 'redundant') {
    return { ...s, editor: { ...ed, error: 'Cette cote est déjà déterminée par les autres contraintes.', canDrive: true } };
  }
  if (kind === 'conflicting') {
    return { ...s, editor: { ...ed, error: 'Cette valeur contredit d’autres cotes ou contraintes de l’esquisse.' } };
  }
  const added = addConstraint(s.sketch, constraint);
  const { session, ok } = commit(s, added.sketch, {
    weights: anchorWeights(constraint, s.sketch),
    message: success(`Cote ajoutée : ${formatDimension(constraint.type, parsed.value)}.`),
  });
  if (!ok) return { ...s, editor: { ...ed, error: 'Cette valeur est impossible avec les autres contraintes. Essayez une autre valeur.' } };
  // Cote posée : rien ne reste sélectionné.
  return { ...session, editor: null, picks: [], selection: [] };
}

/** Pose la cote en cours de saisie comme cote pilotée (mesure seule). */
export function addDrivenDimension(s: SketchSession): SketchSession {
  const ed = s.editor;
  const cand = ed?.mode === 'create' ? ed.candidates[ed.choice] : undefined;
  if (!ed || !cand || !('value' in cand.constraint)) return s;
  const { expression: _x, ...bare } = cand.constraint as NewConstraint & { expression?: string };
  const value = editedMeasure({ ...s, editor: { ...ed, driven: true } }) ?? cand.constraint.value;
  const added = addConstraint(s.sketch, { ...bare, value, driven: true } as NewConstraint);
  const { session } = commit(s, added.sketch, { message: success(`Cote pilotée ajoutée : ${formatDimension(cand.constraint.type, value)}.`) });
  return { ...session, editor: null, picks: [], selection: [] };
}

/**
 * Placement d'affichage d'une cote quand on fait glisser son libellé jusqu'au point `p` (voir
 * `DimensionPlacement`). Ne change ni la valeur ni la géométrie.
 */
export function placementFor(sketch: SketchParams, c: SketchConstraint, p: Vec2): { offset?: number; labelAngle?: number } | null {
  const round = (v: number) => Math.round(v * 100) / 100;
  switch (c.type) {
    case 'length':
    case 'distance': {
      const l = c.type === 'length' ? lineGeometry(sketch, c.line) : null;
      const a = l ? l.a : c.type === 'distance' ? pointPosition(sketch, c.a) : undefined;
      const b = l ? l.b : c.type === 'distance' ? pointPosition(sketch, c.b) : undefined;
      if (!a || !b || distance2(a, b) < 1e-9) return null;
      const d = sub2(b, a);
      const n = normalize2({ x: -d.y, y: d.x });
      return { offset: round(dot2(sub2(p, a), n)) };
    }
    case 'distanceX':
    case 'distanceY': {
      const a = pointPosition(sketch, c.a);
      const b = pointPosition(sketch, c.b);
      if (!a || !b) return null;
      return { offset: round(c.type === 'distanceX' ? p.y - (a.y + b.y) / 2 : p.x - (a.x + b.x) / 2) };
    }
    case 'diameter':
    case 'radius': {
      const r = roundInfo(sketch, c.circle);
      if (!r) return null;
      const angle = (Math.atan2(p.y - r.center.y, p.x - r.center.x) * 180) / Math.PI;
      return { labelAngle: Math.round(angle), offset: round(Math.max(0, distance2(p, r.center) - r.radius)) };
    }
    case 'angle': {
      const la = lineGeometry(sketch, c.a);
      const lb = lineGeometry(sketch, c.b);
      if (!la || !lb) return null;
      const denom = cross2(la.d, lb.d);
      const o =
        Math.abs(denom) < 1e-9
          ? midpoint2(midpoint2(la.a, la.b), midpoint2(lb.a, lb.b))
          : add2(la.a, scale2(la.d, cross2(sub2(lb.a, la.a), lb.d) / denom));
      return { offset: round(Math.max(1, distance2(p, o))) };
    }
    case 'pointLineDistance': {
      const pt = pointPosition(sketch, c.point);
      const l = lineGeometry(sketch, c.line);
      if (!pt || !l || l.len < 1e-9) return null;
      return { offset: round(dot2(sub2(p, pt), scale2(l.d, 1 / l.len))) };
    }
    default:
      return null;
  }
}

/** Déplace le libellé d'une cote ; `end` termine le geste (une seule action à annuler). */
export function moveDimensionLabel(s: SketchSession, constraintId: string, p: Vec2 | null, phase: 'move' | 'end'): SketchSession {
  if (phase === 'end') {
    const drag = s.labelDrag;
    if (!drag) return s;
    const changed = drag.base !== s.sketch;
    return {
      ...s,
      labelDrag: null,
      undo: changed ? [...s.undo, drag.base].slice(-MAX_UNDO) : s.undo,
      redo: changed ? [] : s.redo,
      dirty: s.dirty || changed,
      message: changed ? success('Cote déplacée (sa valeur ne change pas).') : s.message,
    };
  }
  const c = s.sketch.constraints.find((k) => k.id === constraintId);
  if (!c || !p) return s;
  const placement = placementFor(s.sketch, c, p);
  if (!placement) return s;
  const base = s.labelDrag?.base ?? s.sketch;
  const sketch = updateConstraint(s.sketch, constraintId, placement as Partial<SketchConstraint>);
  return { ...s, sketch, labelDrag: { constraintId, base }, editor: null };
}

/** Point d'ancrage d'une cote (milieu de l'élément coté), pour placer libellé et saisie. */
export function dimensionAnchor(sketch: SketchParams, c: SketchConstraint): Vec2 | null {
  switch (c.type) {
    case 'distance':
    case 'distanceX':
    case 'distanceY':
    case 'coincident': {
      const a = pointPosition(sketch, c.a);
      const b = pointPosition(sketch, c.b);
      return a && b ? midpoint2(a, b) : null;
    }
    case 'length': {
      const l = lineGeometry(sketch, c.line);
      return l ? midpoint2(l.a, l.b) : null;
    }
    case 'diameter':
    case 'radius': {
      const r = roundInfo(sketch, c.circle);
      if (r) return { x: r.center.x + r.radius * 0.7, y: r.center.y + r.radius * 0.7 };
      const e = sketch.entities.find((x) => x.id === c.circle);
      const g = e?.type === 'ellipse' ? ellipseOf(sketch, e) : undefined;
      return g ? ellipsePoint(g, Math.PI / 2) : null;
    }
    case 'pointLineDistance': {
      const p = pointPosition(sketch, c.point);
      const l = lineGeometry(sketch, c.line);
      if (!p || !l || l.len < 1e-12) return null;
      const t = scale2(l.d, 1 / l.len);
      return midpoint2(p, add2(l.a, scale2(t, dot2(sub2(p, l.a), t))));
    }
    case 'angle': {
      const la = lineGeometry(sketch, c.a);
      const lb = lineGeometry(sketch, c.b);
      return la && lb ? midpoint2(midpoint2(la.a, la.b), midpoint2(lb.a, lb.b)) : null;
    }
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Contraintes géométriques

interface ConstraintLabels {
  redundant: string;
  conflicting: string;
  done: string;
}

function tryAddConstraint(s: SketchSession, constraint: NewConstraint, labels: ConstraintLabels) {
  // Tangence avec une spline : elle porte sur la poignée du point de contact, créée au besoin.
  const base = constraint.type === 'tangent' ? prepareSplineTangent(s.sketch, constraint) : s.sketch;
  const kind = classifyNewConstraint(base, { ...constraint, id: '__candidate__' } as SketchConstraint);
  if (kind === 'redundant') return { session: { ...s, message: info(labels.redundant) }, added: false };
  if (kind === 'conflicting') return { session: { ...s, message: failure(labels.conflicting) }, added: false };
  const { session, ok } = commit(s, addConstraint(base, constraint).sketch, { message: success(labels.done) });
  return { session, added: ok };
}

function labelsFor(tool: ConstraintTool, constraint: NewConstraint): ConstraintLabels {
  if (tool === 'horizontal' || tool === 'vertical') {
    const word = tool === 'horizontal' ? 'horizontal' : 'vertical';
    return {
      redundant: `Ce segment est déjà ${word}.`,
      conflicting: `Ce segment ne peut pas être ${word} avec les autres contraintes.`,
      done: `Segment rendu ${word}.`,
    };
  }
  if (constraint.type === 'coincident' && tool === 'coincident') {
    return {
      redundant: 'Ces points sont déjà réunis.',
      conflicting: 'Ces deux points ne peuvent pas être réunis avec les autres contraintes.',
      done: 'Points réunis (coïncidence).',
    };
  }
  const name = constraint.type === 'pointOn' ? 'point sur la courbe' : TOOL_LABELS[tool].toLowerCase();
  return {
    redundant: `Cette contrainte (${name}) est déjà respectée par le dessin et ses autres contraintes.`,
    conflicting: `Contrainte « ${name} » impossible : elle contredit d’autres cotes ou contraintes de l’esquisse.`,
    done: `Contrainte ajoutée : ${name}.`,
  };
}

type ConstraintBuild = { kind: 'done'; constraint: NewConstraint } | { kind: 'next'; hint: string } | { kind: 'invalid'; hint: string };

const done = (constraint: NewConstraint): ConstraintBuild => ({ kind: 'done', constraint });
const nextPick = (hint: string): ConstraintBuild => ({ kind: 'next', hint });
const invalid = (hint: string): ConstraintBuild => ({ kind: 'invalid', hint });

/** Contrainte formée par les éléments choisis, ou indication de l'élément suivant à cliquer. */
function buildConstraint(s: SketchSession, tool: ConstraintTool, picks: readonly PickTarget[]): ConstraintBuild {
  const [a, b] = picks;
  if (!a) return nextPick(TOOL_HELP[tool]);
  const sk = s.sketch;
  const axis = picks.find((t) => isSketchAxis(t.id));
  if (axis && (tool === 'horizontal' || tool === 'vertical')) return invalid('Les axes sont fixes : cliquez sur un segment de votre dessin.');
  if (axis && (tool === 'equal' || tool === 'midpoint')) return invalid('Un axe est infini : il n’a ni longueur ni milieu. Choisissez un segment de votre dessin.');
  if (picks.length === 2 && picks.every((t) => isSketchAxis(t.id))) return invalid('Les deux axes sont fixes : choisissez au moins un élément de votre dessin.');
  switch (tool) {
    case 'horizontal':
    case 'vertical':
      return a.kind === 'line' ? done({ type: tool, line: a.id }) : invalid('Cliquez sur un segment.');
    case 'coincident': {
      if (!b) {
        if (a.kind === 'point') return nextPick('Cliquez le second point (ou un segment, un cercle pour y poser le point).');
        if (a.kind === 'line') return nextPick('Cliquez le point à poser sur ce segment.');
        return nextPick('Cliquez un point à poser sur ce cercle, ou un autre cercle pour leur donner le même centre.');
      }
      if (a.kind === 'point' && b.kind === 'point') return done({ type: 'coincident', a: a.id, b: b.id });
      if (a.kind === 'point') return done({ type: 'pointOn', point: a.id, curve: b.id });
      if (b.kind === 'point') return done({ type: 'pointOn', point: b.id, curve: a.id });
      if (isRound(a.kind) && isRound(b.kind)) return buildConstraint(s, 'concentric', picks);
      return invalid('Pour aligner deux segments, utilisez plutôt « Colinéaire ».');
    }
    case 'parallel':
    case 'perpendicular':
    case 'collinear':
      if (a.kind !== 'line') return invalid('Cliquez sur un segment.');
      if (!b) return nextPick('Cliquez le second segment.');
      if (b.kind !== 'line') return invalid('Cliquez sur un second segment.');
      return done({ type: tool, a: a.id, b: b.id });
    case 'equal':
      if (a.kind === 'point') return invalid('Cliquez sur un segment ou un cercle.');
      if (!b) return nextPick(a.kind === 'line' ? 'Cliquez le second segment (même longueur).' : 'Cliquez le second cercle (même diamètre).');
      if (isRound(b.kind) !== isRound(a.kind) || b.kind === 'point') return invalid('Choisissez deux éléments du même type : deux segments, ou deux cercles / arcs.');
      return done({ type: 'equal', a: a.id, b: b.id });
    case 'tangent': {
      if (a.kind === 'spline' || b?.kind === 'spline') {
        if (!b) return nextPick('Cliquez la courbe à laquelle raccorder la spline.');
        if (a.kind === 'point' || b.kind === 'point' || a.kind === 'ellipse' || b.kind === 'ellipse') return invalid('Cliquez sur un segment, un cercle, un arc ou une spline.');
        const [sid, oid] = a.kind === 'spline' ? [a.id, b.id] : [b.id, a.id];
        if (!splineContact(sk, sk.constraints, sid, oid)) return invalid('La spline doit d’abord toucher cette courbe : extrémité commune ou point sur la courbe.');
        return done({ type: 'tangent', a: a.id, b: b.id });
      }
      if (a.kind === 'point') return invalid('Cliquez sur un segment ou un cercle.');
      if (!b) return nextPick(a.kind === 'line' ? 'Cliquez le cercle qui doit toucher ce segment.' : 'Cliquez un segment ou un second cercle.');
      if (b.kind === 'point') return invalid('Cliquez sur un segment ou un cercle.');
      if (a.kind === 'line' && b.kind === 'line') return invalid('Deux segments ne peuvent pas être tangents : choisissez un cercle.');
      if (a.kind === 'line') return done({ type: 'tangent', a: a.id, b: b.id });
      if (b.kind === 'line') return done({ type: 'tangent', a: b.id, b: a.id });
      const ca = roundInfo(sk, a.id);
      const cb = roundInfo(sk, b.id);
      if (!ca || !cb) return invalid('Cliquez sur un cercle ou un arc.');
      // L'un dans l'autre si le centre de l'un est à l'intérieur de l'autre.
      const internal = distance2(ca.center, cb.center) < Math.max(ca.radius, cb.radius);
      return done(internal ? { type: 'tangent', a: a.id, b: b.id, internal: true } : { type: 'tangent', a: a.id, b: b.id });
    }
    case 'pointOn':
      if (!b) return nextPick(a.kind === 'point' ? 'Cliquez le segment ou le cercle sur lequel poser ce point.' : 'Cliquez le point à poser sur cette courbe.');
      if (a.kind === 'point' && b.kind !== 'point') return done({ type: 'pointOn', point: a.id, curve: b.id });
      if (b.kind === 'point' && a.kind !== 'point') return done({ type: 'pointOn', point: b.id, curve: a.id });
      return invalid('Choisissez un point et une courbe (segment ou cercle).');
    case 'midpoint':
      if (isRound(a.kind)) return invalid('Cliquez sur un point ou un segment.');
      if (!b) return nextPick(a.kind === 'point' ? 'Cliquez le segment dont ce point sera le milieu.' : 'Cliquez le point à placer au milieu du segment.');
      if (a.kind === 'point' && b.kind === 'line') return done({ type: 'midpoint', point: a.id, line: b.id });
      if (a.kind === 'line' && b.kind === 'point') return done({ type: 'midpoint', point: b.id, line: a.id });
      return invalid('Choisissez un point et un segment.');
    case 'symmetric':
      return buildSymmetric(sk, picks);
    case 'concentric': {
      if (!isRound(a.kind)) return invalid('Cliquez sur un cercle ou un arc.');
      if (!b) return nextPick('Cliquez le second cercle ou arc.');
      if (!isRound(b.kind)) return invalid('Cliquez sur un second cercle ou arc.');
      const ca = findRound(sk, a.id);
      const cb = findRound(sk, b.id);
      if (!ca || !cb) return invalid('Cliquez sur un cercle ou un arc.');
      return done({ type: 'coincident', a: ca.center, b: cb.center });
    }
  }
}

/**
 * Symétrie : deux points (ou un segment, pour ses deux extrémités), puis le centre de symétrie (un
 * point) ou l'axe (un segment ou un axe de l'esquisse).
 */
function buildSymmetric(sk: SketchParams, picks: readonly PickTarget[]): ConstraintBuild {
  const [first, ...rest] = picks;
  if (!first) return nextPick(TOOL_HELP.symmetric);
  let pair: [string, string] | null = null;
  let others: readonly PickTarget[] = rest;
  if (first.kind === 'line' && !isSketchAxis(first.id)) {
    const l = findLine(sk, first.id);
    if (l) pair = [l.a, l.b];
  } else if (first.kind === 'point') {
    const second = rest[0];
    if (!second) return nextPick('Cliquez le second point (son symétrique).');
    if (second.kind !== 'point') return invalid('Cliquez un second point : la symétrie relie deux points.');
    pair = [first.id, second.id];
    others = rest.slice(1);
  }
  if (!pair) return invalid('Cliquez un point (ou un segment pour ses deux extrémités).');
  const about = others[0];
  if (!about) return nextPick('Cliquez le centre de symétrie (un point) ou l’axe de symétrie (un segment ou un axe).');
  if (about.kind === 'point') {
    if (pair.includes(about.id)) return invalid('Le centre doit être un autre point que les deux points symétriques.');
    return done({ type: 'symmetric', a: pair[0], b: pair[1], about: about.id });
  }
  if (about.kind === 'line') {
    if (about.id === first.id) return invalid('Un segment ne peut pas être son propre axe : cliquez un autre segment ou un axe.');
    return done({ type: 'symmetric', a: pair[0], b: pair[1], about: about.id });
  }
  return invalid('Le centre de symétrie est un point, l’axe un segment ou un axe : pas un cercle.');
}

/**
 * Groupes d'éléments auxquels appliquer l'outil, d'après la sélection : plusieurs points réunis
 * au premier, plusieurs points posés sur une même courbe, plusieurs segments ou cercles égaux ou
 * parallèles au premier. Sinon la sélection entière forme un seul groupe.
 */
function selectionGroups(tool: ConstraintTool, targets: readonly PickTarget[]): PickTarget[][] {
  const points = targets.filter((t) => t.kind === 'point');
  const curves = targets.filter((t) => t.kind !== 'point');
  if (targets.length <= 2) return [[...targets]];
  if ((tool === 'coincident' || tool === 'pointOn') && curves.length === 1) return points.map((p) => [p, curves[0]!]);
  if (tool === 'coincident' && curves.length === 0) return points.slice(1).map((p) => [points[0]!, p]);
  if ((tool === 'equal' || tool === 'parallel') && points.length === 0) return targets.slice(1).map((t) => [targets[0]!, t]);
  if (tool === 'symmetric' && targets.length === 3) {
    // Sélection faite au cadre : l'axe (un segment parmi des points) se reconnaît de lui-même.
    const lines = targets.filter((t) => t.kind === 'line');
    return [lines.length === 1 ? [...targets.filter((t) => t.kind !== 'line'), ...lines] : [...targets]];
  }
  return [[...targets]];
}

/**
 * Applique un outil de contrainte à la sélection courante (sélection puis outil). Renvoie null
 * sans sélection. `done` : la contrainte est traitée (posée, ou refusée avec une explication) ;
 * sinon l'outil reste actif, la sélection servant de premiers éléments choisis.
 */
function applyConstraintToSelection(s: SketchSession, tool: ConstraintTool): { session: SketchSession; done: boolean } | null {
  const targets = s.selection.map((id) => targetOf(s.sketch, id)).filter((t): t is PickTarget => t !== null);
  if (targets.length === 0) return null;
  if (tool === 'horizontal' || tool === 'vertical') {
    const lines = targets.filter((t) => t.kind === 'line');
    if (lines.length === 0) return { session: { ...s, selection: [], message: info('Choisissez un segment.') }, done: false };
    let cur = s;
    let any = false;
    for (const line of lines) {
      const r = tryAddConstraint(cur, { type: tool, line: line.id }, labelsFor(tool, { type: tool, line: line.id }));
      cur = r.session;
      any = any || r.added;
    }
    // Contrainte posée : la sélection a servi, elle est vidée.
    return { session: any ? { ...cur, selection: [] } : cur, done: true };
  }
  const groups = selectionGroups(tool, targets);
  const builds = groups.map((g) => buildConstraint(s, tool, g));
  const first = builds[0]!;
  // Sélection incomplète (un seul élément pour une contrainte qui en demande deux) : elle devient
  // le premier choix de l'outil, il reste à cliquer la suite.
  if (builds.length === 1 && first.kind === 'next') return { session: { ...s, selection: [], picks: groups[0]!.map((t) => t.id), message: info(first.hint) }, done: false };
  const refused = builds.find((b) => b.kind !== 'done');
  if (refused) {
    // L'outil reste actif, sans la sélection : son indication dit quoi choisir.
    return { session: { ...s, selection: [], picks: [], message: info(refused.kind === 'invalid' ? refused.hint : TOOL_HELP[tool]) }, done: false };
  }
  let cur = s;
  let added = 0;
  for (const b of builds) {
    if (b.kind !== 'done') continue;
    const r = tryAddConstraint(cur, b.constraint, labelsFor(tool, b.constraint));
    cur = r.session;
    if (r.added) added++;
  }
  if (added > 1) cur = { ...cur, message: success(`${added} contraintes ajoutées : ${TOOL_LABELS[tool].toLowerCase()}.`) };
  return { session: added ? { ...cur, selection: [] } : cur, done: true };
}

function constraintToolClick(s: SketchSession, p: Vec2, tool: ConstraintTool): SketchSession {
  const hit = pickAt(s, p);
  if (!hit) return { ...s, picks: [], message: info(TOOL_HELP[tool]) };
  const previous = s.picks.map((id) => targetOf(s.sketch, id)).filter((t): t is PickTarget => t !== null);
  if (previous.some((t) => t.id === hit.id)) return s;
  const picks = [...previous, hit];
  const built = buildConstraint(s, tool, picks);
  if (built.kind === 'invalid') return { ...s, message: info(built.hint) };
  if (built.kind === 'next') return { ...s, picks: picks.map((t) => t.id), message: info(built.hint) };
  return { ...tryAddConstraint(s, built.constraint, labelsFor(tool, built.constraint)).session, picks: [] };
}

// ---------------------------------------------------------------------------
// Projection d'arêtes de la pièce

/** Distance d'un point à un arc (au cercle s'il est dans l'arc, sinon à l'extrémité la plus proche). */
function distanceToArc(p: Vec2, c: { center: Vec2; radius: number; start: Vec2; end: Vec2 }): number {
  const ang = (q: Vec2) => Math.atan2(q.y - c.center.y, q.x - c.center.x);
  const turn = (a: number) => ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const a0 = ang(c.start);
  const inside = turn(ang(p) - a0) <= turn(ang(c.end) - a0);
  return inside ? Math.abs(distance2(p, c.center) - c.radius) : Math.min(distance2(p, c.start), distance2(p, c.end));
}

/** Points d'une ellipse (pour l'affichage et la distance). */
export function ellipsePoints(c: { center: Vec2; major: Vec2; minorRadius: number }, n = 64): Vec2[] {
  const ux = c.major.x - c.center.x;
  const uy = c.major.y - c.center.y;
  const a = Math.hypot(ux, uy) || 1;
  const [cx, cy] = [ux / a, uy / a];
  return Array.from({ length: n + 1 }, (_v, i) => {
    const t = (2 * Math.PI * i) / n;
    const x = a * Math.cos(t);
    const y = c.minorRadius * Math.sin(t);
    return { x: c.center.x + x * cx - y * cy, y: c.center.y + x * cy + y * cx };
  });
}

/** Distance d'un point à une polyligne. */
function distanceToPolyline(p: Vec2, pts: readonly Vec2[], closed: boolean): number {
  let d = Infinity;
  const n = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < n; i++) d = Math.min(d, distanceToSegment2(p, pts[i]!, pts[(i + 1) % pts.length]!));
  return d;
}

function distanceToProjectable(p: Vec2, c: ProjectableCurve): number {
  switch (c.kind) {
    case 'line':
      return distanceToSegment2(p, c.a, c.b);
    case 'circle':
      return Math.abs(distance2(p, c.center) - c.radius);
    case 'arc':
      return distanceToArc(p, c);
    case 'ellipse':
      return distanceToPolyline(p, ellipsePoints(c), false);
    case 'spline':
      return distanceToPolyline(p, c.points, c.closed);
  }
}

function nearestProjectable(s: SketchSession, p: Vec2): number | null {
  let best: number | null = null;
  let bestD = tolerance(s);
  s.projectable.forEach((c, i) => {
    const d = distanceToProjectable(p, c);
    if (d <= bestD) {
      best = i;
      bestD = d;
    }
  });
  return best;
}

/** Face sous le point (la plus proche du plan de l'esquisse si plusieurs se superposent), ou null. */
function faceAt(s: SketchSession, p: Vec2): number | null {
  let best: number | null = null;
  let bestDepth = Infinity;
  s.projectableFaces.forEach((f, i) => {
    if (f.depth >= bestDepth) return;
    const t = f.triangles;
    for (let k = 0; k + 5 < t.length; k += 6) {
      const [ax, ay, bx, by, cx, cy] = [t[k]!, t[k + 1]!, t[k + 2]!, t[k + 3]!, t[k + 4]!, t[k + 5]!];
      const d = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
      if (Math.abs(d) < 1e-12) continue;
      const w0 = ((by - cy) * (p.x - cx) + (cx - bx) * (p.y - cy)) / d;
      const w1 = ((cy - ay) * (p.x - cx) + (ax - cx) * (p.y - cy)) / d;
      if (w0 >= 0 && w1 >= 0 && w0 + w1 <= 1) {
        best = i;
        bestDepth = f.depth;
        return;
      }
    }
  });
  return best;
}

/** Survol avec l'outil Projeter : une arête (prioritaire), sinon une face. */
function projectHoverAt(s: SketchSession, p: Vec2): { projectHover: number | null; projectFaceHover: number | null } {
  const projectHover = nearestProjectable(s, p);
  return { projectHover, projectFaceHover: projectHover === null ? faceAt(s, p) : null };
}

/** Remplace les arêtes et faces projetables (la pièce a été recalculée). */
export function setProjectable(s: SketchSession, projectable: ProjectableCurve[], faces: ProjectableFace[] = []): SketchSession {
  if (JSON.stringify(projectable) === JSON.stringify(s.projectable) && JSON.stringify(faces) === JSON.stringify(s.projectableFaces)) return s;
  const next = { ...s, projectable, projectableFaces: faces };
  // L'élément survolé est recalculé à la position du curseur (pas d'effacement intempestif).
  return { ...next, ...(s.tool === 'project' && s.cursor ? projectHoverAt(next, s.cursor) : { projectHover: null, projectFaceHover: null }) };
}

/** Courbe de l'esquisse déjà reprise depuis cette arête, s'il y en a une. */
function alreadyProjected(sketch: SketchParams, curve: ProjectableCurve): SketchEntity | undefined {
  return sketch.entities.find((e) => e.type !== 'point' && e.type !== 'text' && e.type !== 'stamp' && e.reference && (e.reference.partId ?? null) === (curve.partId ?? null) && sameEdgeRef(e.reference.edge, curve.ref));
}

/** Ajoute à l'esquisse la courbe reprise de la pièce (avec sa référence). */
export function addProjected(sketch: SketchParams, curve: ProjectableCurve): SketchParams {
  let next: SketchParams;
  let id: string;
  if (curve.kind === 'line') {
    const r = addLine(sketch, curve.a, curve.b);
    [next, id] = [r.sketch, r.lineId];
  } else if (curve.kind === 'arc') {
    const r = addArc(sketch, curve.center, curve.start, curve.end);
    [next, id] = [r.sketch, r.arcId];
  } else if (curve.kind === 'ellipse') {
    const r = addEllipse(sketch, curve.center, curve.major, curve.minorRadius);
    [next, id] = [r.sketch, r.ellipseId];
  } else if (curve.kind === 'spline') {
    const r = addSpline(sketch, curve.points, curve.closed);
    [next, id] = [r.sketch, r.splineId];
  } else {
    const r = addCircle(sketch, curve.center, curve.radius);
    [next, id] = [r.sketch, r.circleId];
  }
  const reference = { edge: curve.ref, ...(curve.partId ? { partId: curve.partId, ...(curve.context ? { context: curve.context } : {}) } : {}) };
  return { ...next, entities: next.entities.map((e): SketchEntity => (e.id === id && e.type !== 'point' ? ({ ...e, reference } as SketchEntity) : e)) };
}

function projectClick(s: SketchSession, p: Vec2, outerOnly = false): SketchSession {
  const index = nearestProjectable(s, p);
  if (index === null) {
    // Clic sur une face : toutes ses arêtes (Maj : seulement son contour extérieur).
    const fi = faceAt(s, p);
    if (fi === null) return { ...s, message: info('Cliquez une arête violette, ou une face pour reprendre tout son contour (Maj : contour extérieur seul).') };
    const face = s.projectableFaces[fi]!;
    const wanted = (outerOnly ? face.outer : face.curves).map((i) => s.projectable[i]!).filter(Boolean);
    const fresh = wanted.filter((c) => !alreadyProjected(s.sketch, c));
    if (fresh.length === 0) return { ...s, message: info('Ces arêtes sont déjà reprises dans l’esquisse.') };
    const sketch = fresh.reduce(addProjected, s.sketch);
    const skipped = outerOnly ? 0 : face.skipped;
    const { session } = commit(s, sketch, {
      message: success(
        `${outerOnly ? 'Contour extérieur repris' : 'Face reprise'} : ${fresh.length} arête${fresh.length > 1 ? 's' : ''} (en violet), qui suivent la pièce.${skipped ? ` ${skipped} arête${skipped > 1 ? 's' : ''} vue${skipped > 1 ? 's' : ''} par la tranche non reprise${skipped > 1 ? 's' : ''}.` : ''}`,
      ),
    });
    return { ...session, projectHover: null, projectFaceHover: null };
  }
  const curve = s.projectable[index]!;
  const existing = alreadyProjected(s.sketch, curve);
  if (existing) return { ...s, selection: [existing.id], message: info('Cette arête est déjà reprise dans l’esquisse.') };
  const what = curve.kind === 'line' ? 'ses extrémités' : curve.kind === 'arc' ? 'son centre et ses extrémités' : curve.kind === 'spline' ? 'ses points' : 'son centre';
  const { session } = commit(s, addProjected(s.sketch, curve), {
    message: success(`Arête reprise (en violet) : elle suit la pièce. Utilisez ${what} pour coter ou contraindre votre dessin.`),
  });
  return { ...session, projectHover: null, projectFaceHover: null };
}

// ---------------------------------------------------------------------------
// Sélection et déplacement

/** L'origine et la géométrie reprise de la pièce ne se déplacent pas à la souris. */
function isFixedTarget(sketch: SketchParams, target: SketchTarget): boolean {
  if (target.kind === 'point') {
    if (target.id === ORIGIN_POINT_ID) return true;
    return !!ownerOfPoint(sketch, target.id)?.reference;
  }
  if (isSketchAxis(target.id)) return true;
  const e = sketch.entities.find((x) => x.id === target.id);
  return !!e && (e.type === 'line' || e.type === 'circle' || e.type === 'arc') && !!e.reference;
}

/**
 * Outil Sélection : chaque clic ajoute l'élément à la sélection (sans touche à maintenir) ; un
 * clic sur un élément déjà choisi le retire (s'il n'est pas glissé). Glisser dans le vide trace
 * un cadre ; double-clic dans le vide (ou Espace) : tout désélectionner.
 */
function selectClick(s: SketchSession, p: Vec2, double: boolean): SketchSession {
  const target = hitTest(s.sketch, p, tolerance(s));
  const ghost = ghostHandleAt(s, p);
  const pointDistance = target?.kind === 'point' ? distance2(p, pointPosition(s.sketch, target.id) ?? p) : Infinity;
  if (ghost && ghost.d < pointDistance) return { ...s, drag: { target: ghost.target, origin: p, base: s.sketch, moved: false } };
  if (!target) {
    if (double) return { ...s, selection: [], drag: null, box: null, message: s.selection.length ? info('Sélection vidée.') : s.message };
    return { ...s, drag: null, box: { origin: p, current: p } };
  }
  const id = target.id;
  const already = s.selection.includes(id);
  const selection = already ? s.selection : [...s.selection, id];
  const fixed = isFixedTarget(s.sketch, target);
  const message = isSketchAxis(target.id)
    ? info('Axe de l’esquisse (fixe) : choisissez aussi un élément de votre dessin, puis une contrainte (parallèle, perpendiculaire, colinéaire, point sur…).')
    : fixed && target.id !== ORIGIN_POINT_ID ? info('Élément repris de la pièce : il est fixe et suit la pièce. Cotez ou contraignez votre dessin par rapport à lui.') : s.message;
  if (fixed) return { ...s, selection: already ? s.selection.filter((x) => x !== id) : selection, message, drag: null };
  return { ...s, selection, message, drag: { target, origin: p, base: s.sketch, moved: false, toggleOff: already } };
}

function ghostHandleAt(s: SketchSession, p: Vec2): { target: HandleTarget; d: number } | null {
  let best: { target: HandleTarget; d: number } | null = null;
  for (const g of ghostSplineHandles(s.sketch, s.selection)) {
    const d = distance2(p, g.at);
    if (d <= tolerance(s) && (!best || d < best.d)) best = { target: { kind: 'handle', id: g.spline, point: g.point }, d };
  }
  return best;
}

/** Vide la sélection (double-clic dans le vide, touche Espace). */
export function clearSelection(s: SketchSession): SketchSession {
  return s.selection.length ? { ...s, selection: [], message: info('Sélection vidée.') } : s;
}

/** Fin du cadre : les éléments entièrement dedans s'ajoutent à la sélection. */
function finishBox(s: SketchSession): SketchSession {
  const { origin, current } = s.box!;
  const lo = { x: Math.min(origin.x, current.x), y: Math.min(origin.y, current.y) };
  const hi = { x: Math.max(origin.x, current.x), y: Math.max(origin.y, current.y) };
  // Un simple clic dans le vide (sans cadre) ne change rien.
  if ((hi.x - lo.x) / s.pixelSize < DRAG_PIXELS && (hi.y - lo.y) / s.pixelSize < DRAG_PIXELS) return { ...s, box: null };
  const ids = entitiesInBox(s.sketch, lo, hi).filter((id) => !s.selection.includes(id));
  const selection = [...s.selection, ...ids];
  const message = ids.length ? info(`${ids.length} élément${ids.length > 1 ? 's' : ''} ajouté${ids.length > 1 ? 's' : ''} à la sélection.`) : s.message;
  return { ...s, box: null, selection, message };
}

/** Points et courbes entièrement contenus dans le rectangle [lo, hi]. */
export function entitiesInBox(sketch: SketchParams, lo: Vec2, hi: Vec2): string[] {
  const inside = (q: Vec2 | undefined) => !!q && q.x >= lo.x && q.x <= hi.x && q.y >= lo.y && q.y <= hi.y;
  const out: string[] = [];
  for (const e of sketch.entities) {
    if (e.type === 'point') {
      if (inside(e)) out.push(e.id);
    } else if (e.type === 'line') {
      const pts = linePoints(sketch, e);
      if (pts && inside(pts[0]) && inside(pts[1])) out.push(e.id);
    } else if (e.type === 'circle') {
      const c = pointPosition(sketch, e.center);
      if (c && inside({ x: c.x - e.radius, y: c.y - e.radius }) && inside({ x: c.x + e.radius, y: c.y + e.radius })) out.push(e.id);
    } else if (e.type === 'arc') {
      const g = arcGeometry(sketch, e);
      if (g && [0, 0.25, 0.5, 0.75, 1].every((t) => inside(arcPointAt(g, t)))) out.push(e.id);
    } else if (e.type === 'ellipse') {
      const g = ellipseOf(sketch, e);
      if (g && sampleEllipse(g, 32).every(inside)) out.push(e.id);
    } else if (e.type === 'text' || e.type === 'stamp') {
      const frame = outlineFrame(sketch, e);
      if (frame && frame.every(inside)) out.push(e.id);
    } else {
      const bz = splineOf(sketch, e);
      if (bz.length > 0 && sampleBeziers(bz, 8).every(inside)) out.push(e.id);
    }
  }
  return out;
}

export function selectConstraint(s: SketchSession, id: string, additive = false): SketchSession {
  const selection = additive ? (s.selection.includes(id) ? s.selection.filter((x) => x !== id) : [...s.selection, id]) : [id];
  return { ...s, selection };
}

function dragTo(s: SketchSession, p: Vec2, alt: boolean): SketchSession {
  const drag = s.drag!;
  if (!drag.moved && distance2(p, drag.origin) < DRAG_PIXELS * s.pixelSize) return { ...s, cursor: p };
  const base = drag.base;
  const weights = new Map<string, number>();
  let moved: SketchParams = base;
  const t = drag.target;
  if (t.kind === 'handle') {
    // Première prise d'une poignée proposée : elle est créée là où se trouve la souris.
    const r = addSplineHandle(base, t.id, t.point, p);
    if (!r) return s;
    moved = r.sketch;
    weights.set(`${r.handleId}.x`, 1e4);
    weights.set(`${r.handleId}.y`, 1e4);
  } else if (t.kind === 'point') {
    const exclude = new Set([t.id]);
    const snap = snapPoint(base, p, { tolerance: tolerance(s), gridStep: s.gridStep, snapToGrid: s.snapToGrid, objects: s.snapToObjects, exclude, disabled: alt });
    moved = movePoints(base, new Map([[t.id, snap.point]]));
    weights.set(`${t.id}.x`, 1e4);
    weights.set(`${t.id}.y`, 1e4);
  } else if (t.kind === 'line') {
    const line = findLine(base, t.id);
    if (!line) return s;
    const delta = sub2(p, drag.origin);
    const a = pointPosition(base, line.a)!;
    const b = pointPosition(base, line.b)!;
    moved = movePoints(base, new Map([
      [line.a, add2(a, delta)],
      [line.b, add2(b, delta)],
    ]));
    for (const id of [line.a, line.b]) {
      weights.set(`${id}.x`, 1e4);
      weights.set(`${id}.y`, 1e4);
    }
  } else if (t.kind === 'arc') {
    const arc = findArc(base, t.id);
    if (!arc) return s;
    const delta = sub2(p, drag.origin);
    const moves = new Map<string, Vec2>();
    for (const id of [arc.center, arc.start, arc.end]) {
      moves.set(id, add2(pointPosition(base, id)!, delta));
      weights.set(`${id}.x`, 1e4);
      weights.set(`${id}.y`, 1e4);
    }
    moved = movePoints(base, moves);
  } else if (t.kind === 'ellipse' || t.kind === 'spline' || t.kind === 'text') {
    // Ellipse, spline ou texte glissé : tous ses points suivent la souris.
    const e = base.entities.find((x) => x.id === t.id);
    if (!e || e.type === 'point') return s;
    const delta = sub2(p, drag.origin);
    const moves = new Map<string, Vec2>();
    for (const id of ownedPoints(e)) {
      const q = pointPosition(base, id);
      if (!q) continue;
      moves.set(id, add2(q, delta));
      weights.set(`${id}.x`, 1e4);
      weights.set(`${id}.y`, 1e4);
    }
    moved = movePoints(base, moves);
  } else {
    const circle = findCircle(base, t.id);
    const c = circle ? pointPosition(base, circle.center) : undefined;
    if (!circle || !c) return s;
    moved = setCircleRadius(base, circle.id, Math.max(distance2(c, p), s.pixelSize));
    weights.set(`${circle.id}.r`, 1e4);
  }
  const res = solveSketch(moved, { weights });
  if (!res.converged) return { ...s, cursor: p, drag: { ...drag, moved: true } };
  const unchanged = sameGeometry(res.sketch, s.sketch);
  return {
    ...s,
    cursor: p,
    sketch: unchanged ? s.sketch : res.sketch,
    dof: res.dof,
    freeEntities: Array.from(res.freeEntities),
    drag: { ...drag, moved: true },
    message: sameGeometry(res.sketch, base)
      ? info('Cet élément est entièrement contraint : modifiez ses cotes pour le changer.')
      : s.message?.kind === 'info' && s.message.text.startsWith('Cet élément')
        ? null
        : s.message,
  };
}

function sameGeometry(a: SketchParams, b: SketchParams): boolean {
  if (a.entities.length !== b.entities.length) return false;
  return a.entities.every((e, i) => {
    const f = b.entities[i]!;
    if (e.type === 'point' && f.type === 'point') return Math.abs(e.x - f.x) < 1e-9 && Math.abs(e.y - f.y) < 1e-9;
    if (e.type === 'circle' && f.type === 'circle') return Math.abs(e.radius - f.radius) < 1e-9;
    return true;
  });
}

export function deleteSelection(s: SketchSession): SketchSession {
  if (s.selection.length === 0) return { ...s, message: info('Sélectionnez d’abord un élément ou une cote à supprimer.') };
  const constraintIds = s.selection.filter((id) => s.sketch.constraints.some((c) => c.id === id));
  const entityIds = s.selection.filter((id) => s.sketch.entities.some((e) => e.id === id));
  let next = removeConstraints(s.sketch, constraintIds);
  next = removeEntities(next, entityIds);
  const { session } = commit(s, next, { message: success('Suppression effectuée.') });
  return { ...session, selection: [], hover: null };
}

export function escape(s: SketchSession): SketchSession {
  if (s.editor) return cancelEditor(s);
  if (s.tool === 'spline' && s.spline && s.spline.length >= 2) return finishSpline(s);
  if (s.start || s.picks.length > 0 || s.input) return { ...resetDraw(s), message: info(TOOL_HELP[s.tool]) };
  if (s.tool !== 'select') return { ...s, tool: 'select', message: info(TOOL_HELP.select) };
  if (s.selection.length > 0) return { ...s, selection: [] };
  return s;
}

export function undo(s: SketchSession): SketchSession {
  const prev = s.undo[s.undo.length - 1];
  if (!prev) return { ...s, message: info('Rien à annuler dans cette esquisse.') };
  const res = solveSketch(prev);
  return {
    ...resetDraw(s),
    sketch: prev,
    dof: res.dof,
    freeEntities: Array.from(res.freeEntities),
    converged: res.converged,
    undo: s.undo.slice(0, -1),
    redo: [...s.redo, s.sketch],
    selection: [],
    editor: null,
    message: info('Action annulée.'),
  };
}

export function redo(s: SketchSession): SketchSession {
  const next = s.redo[s.redo.length - 1];
  if (!next) return { ...s, message: info('Rien à rétablir.') };
  const res = solveSketch(next);
  return {
    ...resetDraw(s),
    sketch: next,
    dof: res.dof,
    freeEntities: Array.from(res.freeEntities),
    converged: res.converged,
    undo: [...s.undo, s.sketch],
    redo: s.redo.slice(0, -1),
    selection: [],
    editor: null,
    message: info('Action rétablie.'),
  };
}

// ---------------------------------------------------------------------------
// Aperçu du tracé en cours (dessiné en pointillés par la vue)

export interface SessionPreview {
  lines: [Vec2, Vec2][];
  circles: { center: Vec2; radius: number }[];
  /** Arcs en cours (ouverture signée : négative dans le sens horaire), avec flèche de sens. */
  arcs: { center: Vec2; radius: number; startAngle: number; sweep: number; arrow?: false }[];
  /**
   * Valeurs affichées pendant le tracé. `along` : le trait mesuré ; l'étiquette se place alors à
   * côté de lui (perpendiculairement) pour ne pas cacher le dessin en cours.
   */
  labels: { at: Vec2; text: string; along?: [Vec2, Vec2] }[];
  guides: [Vec2, Vec2][];
  /** Outil Couper : morceau qui sera retiré au clic (en rouge). */
  removed: Vec2[][];
}

export function sessionPreview(s: SketchSession): SessionPreview {
  const out: SessionPreview = { lines: [], circles: [], arcs: [], labels: [], guides: [], removed: [] };
  if (s.box) {
    const { origin: a, current: c } = s.box;
    const b = { x: c.x, y: a.y };
    const d = { x: a.x, y: c.y };
    out.lines.push([a, b], [b, c], [c, d], [d, a]);
    return out;
  }
  if (s.tool === 'trim' && s.cursor && s.hover && s.hover.kind !== 'point') {
    const piece = trimPiece(s.sketch, s.hover.id, s.cursor);
    if (piece) out.removed.push(piece.path);
    return out;
  }
  if (s.tool === 'offset' && s.cursor) {
    const at = offsetDistanceAt(s, s.cursor);
    const segs = at && Math.abs(at.distance) >= TOLERANCES.minLength ? offsetSegments(at.loop, at.distance) : null;
    if (at && segs && !('error' in segs)) {
      for (const seg of segs) {
        if (seg.kind === 'line') out.lines.push([seg.start, seg.end]);
        else if (seg.kind === 'circle') out.circles.push({ center: seg.center, radius: seg.radius });
        else {
          const a0 = Math.atan2(seg.start.y - seg.center.y, seg.start.x - seg.center.x);
          let sweep = Math.atan2(seg.end.y - seg.center.y, seg.end.x - seg.center.x) - a0;
          if (seg.clockwise) while (sweep >= 0) sweep -= Math.PI * 2;
          else while (sweep <= 0) sweep += Math.PI * 2;
          out.arcs.push({ center: seg.center, radius: seg.radius, startAngle: a0, sweep, arrow: false });
        }
      }
      out.labels.push({ at: s.cursor, text: `${at.distance > 0 ? 'extérieur' : 'intérieur'} ${formatLength(Math.abs(at.distance))}` });
    }
    return out;
  }
  if (s.tool === 'text') {
    const at = s.snap?.point ?? s.cursor;
    if (!at || s.textOptions.text.trim() === '' || !(s.textOptions.height > 0)) return out;
    for (const c of layoutText(s.textOptions.text, at, s.textOptions.height)) {
      const pts = contourPolyline(c, 4);
      pts.forEach((q, k) => out.lines.push([q, pts[(k + 1) % pts.length]!]));
    }
    return out;
  }
  if (s.tool === 'stamp') {
    const at = s.snap?.point ?? s.cursor;
    const { shape, size, angle } = s.stampOptions;
    if (!at || !shape) return out;
    for (const c of layoutStamp(shape.outline, at, size, angle)) {
      const pts = contourPolyline(c, 12);
      pts.forEach((q, k) => out.lines.push([q, pts[(k + 1) % pts.length]!]));
    }
    return out;
  }
  const end = s.snap?.point ?? s.cursor;
  if (!s.start || !end) return out;
  const a = s.start.point;
  if (s.tool === 'line') {
    out.lines.push([a, end]);
    out.labels.push({ at: midpoint2(a, end), text: formatLength(distance2(a, end)), along: [a, end] });
    if (s.snap?.kind === 'horizontal' || s.snap?.kind === 'vertical') out.guides.push([a, end]);
  } else if (s.tool === 'rectangle') {
    const b = { x: end.x, y: a.y };
    const d = { x: a.x, y: end.y };
    out.lines.push([a, b], [b, end], [end, d], [d, a]);
    out.labels.push({
      at: { x: (a.x + end.x) / 2, y: (a.y + end.y) / 2 },
      text: `${formatLength(Math.abs(end.x - a.x), 2, false)} × ${formatLength(Math.abs(end.y - a.y))}`,
    });
  } else if (s.tool === 'circle') {
    const r = distance2(a, end);
    out.circles.push({ center: a, radius: r });
    out.lines.push([a, end]);
    out.labels.push({ at: midpoint2(a, end), text: `Ø ${formatLength(2 * r)}`, along: [a, end] });
  } else if (s.tool === 'centerRectangle') {
    const hw = Math.abs(end.x - a.x);
    const hh = Math.abs(end.y - a.y);
    const p0 = { x: a.x - hw, y: a.y - hh };
    const p1 = { x: a.x + hw, y: a.y - hh };
    const p2 = { x: a.x + hw, y: a.y + hh };
    const p3 = { x: a.x - hw, y: a.y + hh };
    out.lines.push([p0, p1], [p1, p2], [p2, p3], [p3, p0]);
    out.guides.push([p0, p2], [p1, p3]);
    out.labels.push({ at: { x: a.x, y: a.y + hh }, text: `${formatLength(2 * hw, 2, false)} × ${formatLength(2 * hh)}` });
  } else if (s.tool === 'polygon') {
    const pts = polygonVertices(a, end, currentSides(s));
    pts.forEach((q, k) => out.lines.push([q, pts[(k + 1) % pts.length]!]));
    out.circles.push({ center: a, radius: distance2(a, end) });
    out.labels.push({ at: midpoint2(a, end), text: `${pts.length} côtés · Ø ${formatLength(2 * distance2(a, end))}`, along: [a, end] });
  } else if (s.tool === 'slot') {
    if (!s.slot) {
      out.lines.push([a, end]);
      out.labels.push({ at: midpoint2(a, end), text: formatLength(distance2(a, end)), along: [a, end] });
    } else {
      const c2 = s.slot.end.point;
      const r = slotHalfWidth(a, c2, end);
      const o = slotOutline(a, c2, r);
      out.guides.push([a, c2]);
      out.lines.push([o.a1, o.b1], [o.b2, o.a2]);
      out.arcs.push({ center: c2, radius: r, startAngle: o.angle - Math.PI / 2, sweep: Math.PI, arrow: false }, { center: a, radius: r, startAngle: o.angle + Math.PI / 2, sweep: Math.PI, arrow: false });
      out.labels.push({ at: o.b1, text: `largeur ${formatLength(2 * r)}` });
    }
  } else if (s.tool === 'ellipse') {
    if (!s.ellipse) {
      out.lines.push([a, end]);
      out.labels.push({ at: midpoint2(a, end), text: `grand axe ${formatLength(2 * distance2(a, end))}`, along: [a, end] });
    } else {
      const m = s.ellipse.major.point;
      const minor = ellipseMinor(a, m, end);
      const g = ellipseGeometry(a, m, minor);
      const pts = sampleEllipse(g, 96);
      pts.forEach((q, i) => out.lines.push([q, pts[(i + 1) % pts.length]!]));
      out.guides.push([sub2(scale2(a, 2), m), m]);
      out.labels.push({ at: end, text: `${formatLength(2 * g.a, 2, false)} × ${formatLength(2 * minor)}` });
    }
  } else if (s.tool === 'spline' && s.spline) {
    const pts = [...s.spline.map((q) => q.point), end];
    const closing = s.spline.length >= 3 && distance2(end, s.spline[0]!.point) <= tolerance(s);
    const bz = splineBeziers(closing ? pts.slice(0, -1) : pts, closing);
    const samples = sampleBeziers(bz, 16);
    for (let i = 0; i + 1 < samples.length; i++) out.lines.push([samples[i]!, samples[i + 1]!]);
    if (closing) out.labels.push({ at: end, text: 'fermer la courbe' });
  } else if (s.tool === 'arc') {
    if (!s.arc) {
      const r = distance2(a, end);
      out.lines.push([a, end]);
      out.guides.push(...[]);
      out.labels.push({ at: midpoint2(a, end), text: `R ${formatLength(r)}`, along: [a, end] });
    } else {
      const st = s.arc.start.point;
      const r = distance2(a, st);
      const a0 = Math.atan2(st.y - a.y, st.x - a.x);
      const sweep = s.arc.sweep;
      out.lines.push([a, st]);
      out.arcs.push({ center: a, radius: r, startAngle: a0, sweep });
      const mid = a0 + sweep / 2;
      out.labels.push({
        at: { x: a.x + (r + 0) * Math.cos(mid), y: a.y + r * Math.sin(mid) },
        text: `${formatAngle(Math.abs((sweep * 180) / Math.PI))} · R ${formatLength(r)}`,
      });
    }
  } else if (s.tool === 'arc3') {
    if (!s.arc3) {
      out.lines.push([a, end]);
      out.labels.push({ at: midpoint2(a, end), text: formatLength(distance2(a, end)), along: [a, end] });
    } else {
      const e = s.arc3.end.point;
      const g = arc3Geometry(a, e, end);
      if (!g) out.lines.push([a, e]);
      else {
        out.arcs.push({ center: g.center, radius: g.radius, startAngle: g.startAngle, sweep: g.sweep, arrow: false });
        out.labels.push({ at: end, text: `R ${formatLength(g.radius)}` });
      }
    }
  }
  return out;
}

/** Dimensions actuelles du tracé sous le curseur, dans l'ordre des champs de saisie. */
export function drawInputCurrentValues(s: SketchSession): number[] {
  const end = s.snap?.point ?? s.cursor;
  if (!s.start || !end) return [];
  const a = s.start.point;
  const round = (v: number) => Math.round(v * 100) / 100;
  if (s.tool === 'line') return [round(distance2(a, end))];
  if (s.tool === 'rectangle') return [round(Math.abs(end.x - a.x)), round(Math.abs(end.y - a.y))];
  if (s.tool === 'circle') return [round(2 * distance2(a, end))];
  if (s.tool === 'centerRectangle') return [round(2 * Math.abs(end.x - a.x)), round(2 * Math.abs(end.y - a.y))];
  if (s.tool === 'polygon') return [round(2 * distance2(a, end)), currentSides(s)];
  if (s.tool === 'offset') return [Math.abs(offsetDistanceAt(s, end)?.distance ?? 0)];
  if (s.tool === 'ellipse') return s.ellipse ? [round(2 * distance2(a, s.ellipse.major.point)), round(2 * ellipseMinor(a, s.ellipse.major.point, end))] : [round(2 * distance2(a, end)), 0];
  if (s.tool === 'slot') return s.slot ? [round(2 * slotHalfWidth(a, s.slot.end.point, end))] : [round(distance2(a, end))];
  if (s.tool === 'arc3') return s.arc3 ? [round(arc3Geometry(a, s.arc3.end.point, end)?.radius ?? 0)] : [];
  if (s.tool === 'arc') return s.arc ? [round(Math.abs((s.arc.sweep * 180) / Math.PI))] : [round(distance2(a, end))];
  return [];
}

/** Valeur mesurée actuelle d'une cote (utile à l'affichage des cotes non à jour). */
export function currentDimensionValue(sketch: SketchParams, c: SketchConstraint): number | undefined {
  return measureConstraint(sketch, c);
}
