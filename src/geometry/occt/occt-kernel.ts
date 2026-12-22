/**
 * Adaptateur Open CASCADE (WebAssembly) de l'interface `GeometryKernel`.
 *
 * Références persistantes : chaque face construite reçoit des étiquettes sémantiques
 * (`start`, `end`, `side` + élément d'esquisse, `imported` + rang). Elles sont propagées à
 * travers les opérations booléennes grâce à l'historique OCCT (`Modified`, `IsDeleted`), y
 * compris après la simplification des faces coplanaires (`SimplifyResult`).
 */
import type {
  Bnd_Box,
  GProp_GProps,
  BRepAlgoAPI_BooleanOperation,
  BRepFilletAPI_MakeChamfer,
  NCollection_List_TopoDS_Shape,
  OpenCascadeInstance,
  TopoDS_Edge,
  TopoDS_Face,
  TopoDS_Shape,
  TopoDS_Wire,
  TDF_Label,
  XCAFDoc_ColorTool,
  XCAFDoc_ShapeTool,
} from 'replicad-opencascadejs';
import type { EdgeRef, FaceRef, Id } from '../../domain/model';
import { frameToWorld, type Frame3D } from '../../math/frame';
import { add3, dot3, length3, normalize3, scale3, sub3, type Vec3 } from '../../math/vec';
import { mergeAlignedSegments } from '../../sketch/merge-segments';
import type { ProfileLoop, ProfileRegion } from '../../sketch/profiles';
import {
  KernelError,
  type EdgeCurve,
  type BlendRequest,
  type BlendResult,
  type EdgeProbe,
  type CurveKind,
  type DistanceResult, type DistanceTarget,
  type EdgeMeshInfo,
  type CopyTag,
  type FaceMeshInfo,
  type FacePlaneLookup,
  type FaceTag,
  type GeometryKernel,
  type KernelShape,
  type MeshData,
  type MeshOptions,
  type StepBlock,
  type StepComponent,
  type LoftRequest,
  type SweepRequest,
  type PrimitiveRequest,
  type ThreadRequest,
  THREAD_FACE,
  type PrismRequest,
  type RevolveRequest,
  type ShapeAnalysis,
  type DraftRequest,
  type ThickenRequest,
  type DraftResult,
  type ShellRequest,
  type SerializedShape,
  type ShellResult,
  type StepExportItem,
  type StepReadResult,
  type SurfaceKind,
} from '../kernel';
import { Scope, withScope } from './scope';

/** Tolérances successives de la couture d'une couronne (mm). */
/** Erreur relative visée par l'intégration adaptative des volumes et des aires (`volumeProps`). */
const GPROP_EPS = 1e-6;
/** Coût d'une face B-spline en intégration adaptative, en morceaux de surface (voir `adaptiveIsCheaper`). */
const ADAPTIVE_FACE_COST = 3;

const SEW_TOLERANCES = [1e-4, 1e-3, 1e-2, 3e-2];

const HASH_UPPER = 2147483647;
const PLANE_TOL = 1e-6;

interface TaggedFace {
  face: TopoDS_Face;
  hash: number;
  tags: FaceTag[];
}

class OcctShape implements KernelShape {
  readonly __kernelShape = true as const;
  disposed = false;
  constructor(
    readonly shape: TopoDS_Shape,
    readonly faces: TaggedFace[],
  ) {}
}

function asOcct(shape: KernelShape): OcctShape {
  if (!(shape instanceof OcctShape)) throw new KernelError('Forme inconnue du noyau Open CASCADE.');
  if (shape.disposed) throw new KernelError('Forme déjà libérée.');
  return shape;
}

export function sameFaceTag(a: FaceTag, b: FaceTag): boolean {
  return (
    a.featureId === b.featureId &&
    a.role === b.role &&
    (a.entityId ?? null) === (b.entityId ?? null) &&
    (a.index ?? null) === (b.index ?? null)
  );
}

/** Étiquette d'une face copiée (voir `CopyTag`). */
function copyTag(t: FaceTag, retag: CopyTag): FaceTag {
  if ('keep' in retag) return { ...t };
  if ('index' in retag) return { featureId: retag.featureId, role: t.role, ...(t.entityId !== undefined ? { entityId: t.entityId } : {}), index: retag.index };
  return { featureId: retag.featureId, role: t.role, entityId: `${t.featureId}/${t.entityId ?? ''}`, ...(t.index !== undefined ? { index: t.index } : {}) };
}

function addTags(target: FaceTag[], tags: readonly FaceTag[]): void {
  for (const t of tags) if (!target.some((x) => sameFaceTag(x, t))) target.push({ ...t });
}

function hexToRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  const v = m ? parseInt(m[1]!, 16) : 0x8899aa;
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
}

interface WasmExceptionApi {
  getExceptionMessage?: (ex: unknown) => [string, string];
  decrementExceptionRefcount?: (ex: unknown) => void;
}

function isWasmException(err: unknown): boolean {
  const ctor = (globalThis as { WebAssembly?: { Exception?: new (...args: never[]) => unknown } }).WebAssembly?.Exception;
  return !!ctor && err instanceof ctor;
}

/** Nombre d'intervalles le long d'une arête courbe lue pour être reprise en spline. */
const EDGE_SAMPLES = 64;

/** Triangles de faces tels que les rend l'extracteur de maillage. */
interface FaceMesh {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  /** Par face : début (en indices), nombre d'indices, empreinte. */
  groups: Int32Array;
}

/** Sommets du bord libre d'un maillage ouvert (arêtes de triangle qui n'appartiennent qu'à un triangle). */
function openBoundary(mesh: FaceMesh): { vertices: number[]; segments: [number, number][] } {
  // Sommets confondus (une arête partagée par deux faces y a ses points en double) fusionnés.
  const ids = new Map<string, number>();
  const first: number[] = [];
  const weld = new Uint32Array(mesh.positions.length / 3);
  for (let v = 0; v < weld.length; v++) {
    const key = `${Math.round(mesh.positions[v * 3]! * 1e5)},${Math.round(mesh.positions[v * 3 + 1]! * 1e5)},${Math.round(mesh.positions[v * 3 + 2]! * 1e5)}`;
    let id = ids.get(key);
    if (id === undefined) {
      id = first.length;
      ids.set(key, id);
      first.push(v);
    }
    weld[v] = id;
  }
  const uses = new Map<number, number>();
  const n = first.length;
  for (let t = 0; t < mesh.indices.length; t += 3) {
    for (let e = 0; e < 3; e++) {
      const a = weld[mesh.indices[t + e]!]!;
      const b = weld[mesh.indices[t + ((e + 1) % 3)]!]!;
      const key = Math.min(a, b) * n + Math.max(a, b);
      uses.set(key, (uses.get(key) ?? 0) + 1);
    }
  }
  const segments: [number, number][] = [];
  const onBoundary = new Set<number>();
  for (const [key, count] of uses) {
    if (count !== 1) continue;
    const a = Math.floor(key / n);
    const b = key % n;
    segments.push([first[a]!, first[b]!]);
    onBoundary.add(a).add(b);
  }
  // Tous les doublons d'un sommet du bord (chaque face qui le touche a le sien).
  const vertices: number[] = [];
  for (let v = 0; v < weld.length; v++) if (onBoundary.has(weld[v]!)) vertices.push(v);
  return { vertices, segments };
}

/** Grille de recherche : cases cubiques de côté `size`, chacune listant ses éléments. */
class Grid<T> {
  private readonly cells = new Map<string, T[]>();
  constructor(private readonly size: number) {}
  private cell(x: number, y: number, z: number): string {
    return `${Math.floor(x / this.size)},${Math.floor(y / this.size)},${Math.floor(z / this.size)}`;
  }
  /** Range l'élément dans toutes les cases que touche la boîte [min, max]. */
  add(item: T, min: Vec3, max: Vec3): void {
    const s = this.size;
    for (let x = Math.floor(min.x / s); x <= Math.floor(max.x / s); x++)
      for (let y = Math.floor(min.y / s); y <= Math.floor(max.y / s); y++)
        for (let z = Math.floor(min.z / s); z <= Math.floor(max.z / s); z++) {
          const key = `${x},${y},${z}`;
          const list = this.cells.get(key);
          if (list) list.push(item);
          else this.cells.set(key, [item]);
        }
  }
  /** Éléments des cases voisines d'un point (à moins d'une case de distance). */
  near(p: Vec3): T[] {
    const out: T[] = [];
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dz = -1; dz <= 1; dz++) {
          const list = this.cells.get(this.cell(p.x + dx * this.size, p.y + dy * this.size, p.z + dz * this.size));
          if (list) out.push(...list);
        }
    return out;
  }
}

/**
 * Referme la couture entre un maillage fin et un maillage grossier de faces voisines : leurs
 * arêtes communes, découpées différemment, laisseraient une fente. Chaque sommet grossier du bord
 * reprend le sommet fin le plus proche, puis les autres sommets fins du bord se posent sur le bord
 * grossier. `reach` : écart maximal entre les deux découpages.
 */
function closeSeam(fine: FaceMesh, coarse: FaceMesh, reach: number): void {
  const f = openBoundary(fine);
  const c = openBoundary(coarse);
  if (f.vertices.length === 0 || c.segments.length === 0) return;
  const fp = fine.positions;
  const cp = coarse.positions;
  const at = (p: Float32Array, v: number): Vec3 => ({ x: p[v * 3]!, y: p[v * 3 + 1]!, z: p[v * 3 + 2]! });
  const key = (q: Vec3) => `${Math.round(q.x * 1e5)},${Math.round(q.y * 1e5)},${Math.round(q.z * 1e5)}`;
  // Sommets fins du bord regroupés par position (chaque face qui touche un point a son doublon).
  const fineAt = new Map<string, { p: Vec3; copies: number[] }>();
  for (const v of f.vertices) {
    const p = at(fp, v);
    const k = key(p);
    const entry = fineAt.get(k);
    if (entry) entry.copies.push(v);
    else fineAt.set(k, { p, copies: [v] });
  }
  const move = (entry: { p: Vec3; copies: number[] }, q: Vec3) => {
    entry.p = q;
    for (const v of entry.copies) {
      fp[v * 3] = q.x;
      fp[v * 3 + 1] = q.y;
      fp[v * 3 + 2] = q.z;
    }
  };
  const fineGrid = new Grid<{ p: Vec3; copies: number[] }>(reach);
  for (const entry of fineAt.values()) fineGrid.add(entry, entry.p, entry.p);
  // Coins : chaque sommet grossier du bord attire le sommet fin le plus proche.
  const pinned = new Set<{ p: Vec3; copies: number[] }>();
  const corners = new Map<string, Vec3>();
  for (const v of c.vertices) corners.set(key(at(cp, v)), at(cp, v));
  for (const q of corners.values()) {
    let best: { p: Vec3; copies: number[] } | null = null;
    let bestD = reach;
    for (const entry of fineGrid.near(q)) {
      const d = length3(sub3(entry.p, q));
      if (!pinned.has(entry) && d < bestD) {
        bestD = d;
        best = entry;
      }
    }
    if (best) {
      move(best, q);
      pinned.add(best);
    }
  }
  // Les autres sommets fins du bord : sur le segment grossier le plus proche.
  const segments = new Grid<[Vec3, Vec3]>(reach);
  for (const [a, b] of c.segments) {
    const pa = at(cp, a);
    const pb = at(cp, b);
    segments.add([pa, pb], { x: Math.min(pa.x, pb.x), y: Math.min(pa.y, pb.y), z: Math.min(pa.z, pb.z) }, { x: Math.max(pa.x, pb.x), y: Math.max(pa.y, pb.y), z: Math.max(pa.z, pb.z) });
  }
  for (const entry of fineAt.values()) {
    if (pinned.has(entry)) continue;
    let best: Vec3 | null = null;
    let bestD = reach;
    for (const [pa, pb] of segments.near(entry.p)) {
      const ab = sub3(pb, pa);
      const len2 = dot3(ab, ab);
      const t = len2 > 0 ? Math.min(1, Math.max(0, dot3(sub3(entry.p, pa), ab) / len2)) : 0;
      const q = add3(pa, scale3(ab, t));
      const d = length3(sub3(entry.p, q));
      if (d < bestD) {
        bestD = d;
        best = q;
      }
    }
    if (best) move(entry, best);
  }
}

export class OcctKernel implements GeometryKernel {
  private fileCounter = 0;
  /**
   * Vérificateur de validité réutilisé : un BRepCheck_Analyzer neuf par analyse ne rend pas toute
   * sa mémoire à la destruction dans cette build ; une instance réinitialisée reste stable.
   */
  private checker: { analyzer: { Init(s: TopoDS_Shape, geom?: boolean): void; IsValid(): boolean }; idle: TopoDS_Shape } | null = null;

  constructor(private readonly oc: OpenCascadeInstance) {}

  /**
   * Volume, centre de gravité et inertie. L'intégration habituelle (nombre de points fixe) coûte
   * en proportion des morceaux (intervalles entre nœuds) de chaque surface B-spline : plus d'une
   * seconde sur une roue conique spirale (dents à neuf morceaux), où elle se trompe en plus d'un
   * dixième de mm³. Au-delà de quelques morceaux par face en moyenne, l'intégration adaptative,
   * à coût à peu près fixe par face, est plus rapide et plus juste (`adaptiveIsCheaper`).
   */
  private volumeProps(shape: TopoDS_Shape, props: GProp_GProps): void {
    if (this.adaptiveIsCheaper(shape)) this.oc.BRepGProp.VolumeProperties(shape, props, GPROP_EPS, false, false);
    else this.oc.BRepGProp.VolumeProperties(shape, props, false, false, false);
  }

  /** Aire (et centre) d'une face ou d'une forme, même choix d'intégration que `volumeProps`. */
  private surfaceProps(shape: TopoDS_Shape, props: GProp_GProps): void {
    if (this.adaptiveIsCheaper(shape)) this.oc.BRepGProp.SurfaceProperties(shape, props, GPROP_EPS, false);
    else this.oc.BRepGProp.SurfaceProperties(shape, props, false, false);
  }

  /**
   * Intégration adaptative moins chère que l'habituelle ? Celle-ci coûte environ un morceau de
   * surface B-spline (produit des intervalles entre nœuds en u et en v) par unité, l'adaptative
   * environ `ADAPTIVE_FACE_COST` unités par face B-spline ; les autres faces coûtent pareil.
   */
  private adaptiveIsCheaper(shape: TopoDS_Shape): boolean {
    const oc = this.oc;
    let pieces = 0;
    let faces = 0;
    withScope((scope) => {
      for (const face of this.explore(shape, 'face')) {
        scope.track(face);
        const adaptor = scope.track(new oc.BRepAdaptor_Surface(scope.track(oc.TopoDS.Face(face)), true));
        if (adaptor.GetType() !== oc.GeomAbs_SurfaceType.GeomAbs_BSplineSurface) continue;
        const surface = scope.track(adaptor.BSpline());
        pieces += Math.max(1, surface.NbUKnots() - 1) * Math.max(1, surface.NbVKnots() - 1);
        faces++;
      }
    });
    return faces > 0 && pieces > ADAPTIVE_FACE_COST * faces;
  }

  private isValid(shape: TopoDS_Shape): boolean {
    if (!this.checker) {
      const box = new this.oc.BRepPrimAPI_MakeBox(1, 1, 1);
      const idle = box.Shape();
      box.delete();
      this.checker = { analyzer: new this.oc.BRepCheck_Analyzer(idle, false, false, false), idle };
    }
    const { analyzer, idle } = this.checker;
    try {
      analyzer.Init(shape, true);
      return analyzer.IsValid();
    } finally {
      // Libère les références vers la forme analysée.
      analyzer.Init(idle, false);
    }
  }

  // -------------------------------------------------------------------------
  // Outils internes

  private guard<T>(label: string, fn: () => T): T {
    try {
      return fn();
    } catch (err) {
      throw this.toKernelError(label, err);
    }
  }

  private toKernelError(label: string, err: unknown): KernelError {
    if (err instanceof KernelError) return err;
    let detail = err instanceof Error ? err.message : String(err);
    if (isWasmException(err)) {
      const api = this.oc as unknown as WasmExceptionApi;
      try {
        const [type, message] = api.getExceptionMessage?.(err) ?? ['Exception', ''];
        detail = `${type}${message ? ` : ${message}` : ''}`;
      } catch {
        detail = 'Exception Open CASCADE';
      }
      try {
        api.decrementExceptionRefcount?.(err);
      } catch {
        // ignoré
      }
    }
    return new KernelError(`Échec du calcul géométrique (${label}).`, detail);
  }

  private pnt(scope: Scope, v: Vec3) {
    return scope.track(new this.oc.gp_Pnt(v.x, v.y, v.z));
  }

  private dir(scope: Scope, v: Vec3) {
    return scope.track(new this.oc.gp_Dir(v.x, v.y, v.z));
  }

  private vec(scope: Scope, v: Vec3) {
    return scope.track(new this.oc.gp_Vec(v.x, v.y, v.z));
  }

  private hash(shape: TopoDS_Shape): number {
    return this.oc.ReplicadShapeHasher.HashCode(shape, HASH_UPPER);
  }

  private explore(shape: TopoDS_Shape, kind: 'face' | 'edge' | 'solid' | 'shell'): TopoDS_Shape[] {
    const types = this.oc.TopAbs_ShapeEnum;
    const type = kind === 'face' ? types.TopAbs_FACE : kind === 'edge' ? types.TopAbs_EDGE : kind === 'shell' ? types.TopAbs_SHELL : types.TopAbs_SOLID;
    const ex = new this.oc.TopExp_Explorer(shape, type, types.TopAbs_SHAPE);
    const out: TopoDS_Shape[] = [];
    try {
      for (; ex.More(); ex.Next()) out.push(ex.Current());
    } finally {
      ex.delete();
    }
    return out;
  }

  private taggedFaces(shape: TopoDS_Shape): TaggedFace[] {
    return this.explore(shape, 'face').map((s) => {
      const face = this.oc.TopoDS.Face(s);
      s.delete();
      return { face, hash: this.hash(face), tags: [] };
    });
  }

  /** Arêtes uniques dans l'ordre de première rencontre (même ordre que l'extracteur de maillage). */
  private uniqueEdges(shape: TopoDS_Shape): TopoDS_Edge[] {
    const buckets = new Map<number, TopoDS_Edge[]>();
    const out: TopoDS_Edge[] = [];
    for (const s of this.explore(shape, 'edge')) {
      const h = this.hash(s);
      const bucket = buckets.get(h) ?? [];
      if (bucket.some((e) => e.IsSame(s))) {
        s.delete();
        continue;
      }
      const edge = this.oc.TopoDS.Edge(s);
      s.delete();
      bucket.push(edge);
      buckets.set(h, bucket);
      out.push(edge);
    }
    return out;
  }

  private indexOfFace(faces: TaggedFace[], shape: TopoDS_Shape): number {
    const h = this.hash(shape);
    for (let i = 0; i < faces.length; i++) {
      const f = faces[i]!;
      if (f.hash === h && f.face.IsSame(shape)) return i;
    }
    return -1;
  }

  private listToArray(list: NCollection_List_TopoDS_Shape): TopoDS_Shape[] {
    const out: TopoDS_Shape[] = [];
    const copy = new this.oc.NCollection_List_TopoDS_Shape(list);
    try {
      while (!copy.IsEmpty()) {
        out.push(copy.First());
        copy.RemoveFirst();
      }
    } finally {
      copy.delete();
    }
    return out;
  }

  private buildWire(scope: Scope, loop: ProfileLoop, frame: Frame3D, level: number, allowOpen = false) {
    const oc = this.oc;
    const mw = scope.track(new oc.BRepBuilderAPI_MakeWire());
    const edges: { edge: TopoDS_Edge; entityId: string; entityIds: string[] }[] = [];
    // Segments alignés et arcs d'un même cercle qui se suivent : un seul morceau, une seule face.
    for (const { segment: seg, entityIds } of mergeAlignedSegments(loop.segments, !allowOpen)) {
      let edge: TopoDS_Edge;
      if (seg.kind === 'line') {
        const me = scope.track(
          new oc.BRepBuilderAPI_MakeEdge(
            this.pnt(scope, frameToWorld(frame, seg.start, level)),
            this.pnt(scope, frameToWorld(frame, seg.end, level)),
          ),
        );
        if (!me.IsDone()) throw new KernelError('Un segment du contour est dégénéré.');
        edge = scope.track(me.Edge());
      } else if (seg.kind === 'arc') {
        // Arc : portion du cercle (axe selon le sens de parcours) entre les deux extrémités.
        const axis = seg.clockwise ? scale3(frame.normal, -1) : frame.normal;
        const ax2 = scope.track(
          new oc.gp_Ax2(this.pnt(scope, frameToWorld(frame, seg.center, level)), this.dir(scope, axis), this.dir(scope, frame.xAxis)),
        );
        const circ = scope.track(new oc.gp_Circ(ax2, seg.radius));
        const me = scope.track(
          new oc.BRepBuilderAPI_MakeEdge(circ, this.pnt(scope, frameToWorld(frame, seg.start, level)), this.pnt(scope, frameToWorld(frame, seg.end, level))),
        );
        if (!me.IsDone()) throw new KernelError('Un arc du contour est dégénéré.');
        edge = scope.track(me.Edge());
      } else if (seg.kind === 'spline') {
        // Spline : un morceau de Bézier cubique par arête, exactement la courbe de l'esquisse.
        const pieces = seg.beziers.map((bz) => {
          const poles = scope.track(new oc.NCollection_Array1_gp_Pnt(1, 4));
          bz.forEach((p, i) => poles.SetValue(i + 1, this.pnt(scope, frameToWorld(frame, p, level))));
          const me = scope.track(new oc.BRepBuilderAPI_MakeEdge(scope.track(new oc.Geom_BezierCurve(poles))));
          if (!me.IsDone()) throw new KernelError('Une spline du contour est dégénérée.');
          return scope.track(me.Edge());
        });
        for (const piece of pieces.slice(0, -1)) {
          mw.Add(piece);
          if (!mw.IsDone()) throw new KernelError('Le contour ne forme pas une boucle continue.');
          edges.push({ edge: scope.track(mw.Edge()), entityId: seg.entityId, entityIds });
        }
        edge = pieces[pieces.length - 1]!;
      } else if (seg.kind === 'ellipse') {
        // Le grand rayon d'OCCT doit être le plus long : sinon on tourne les axes d'un quart de tour.
        const axis = seg.clockwise ? scale3(frame.normal, -1) : frame.normal;
        const swap = seg.b > seg.a;
        const ang = seg.angle + (swap ? Math.PI / 2 : 0);
        const xdir = add3(scale3(frame.xAxis, Math.cos(ang)), scale3(frame.yAxis, Math.sin(ang)));
        const ax2 = scope.track(new oc.gp_Ax2(this.pnt(scope, frameToWorld(frame, seg.center, level)), this.dir(scope, axis), this.dir(scope, xdir)));
        const elips = scope.track(new oc.gp_Elips(ax2, Math.max(seg.a, seg.b), Math.min(seg.a, seg.b)));
        const me = scope.track(new oc.BRepBuilderAPI_MakeEdge(elips));
        if (!me.IsDone()) throw new KernelError('Une ellipse du contour est dégénérée.');
        edge = scope.track(me.Edge());
      } else {
        const axis = seg.clockwise ? scale3(frame.normal, -1) : frame.normal;
        const ax2 = scope.track(
          new oc.gp_Ax2(this.pnt(scope, frameToWorld(frame, seg.center, level)), this.dir(scope, axis), this.dir(scope, frame.xAxis)),
        );
        const circ = scope.track(new oc.gp_Circ(ax2, seg.radius));
        const me = scope.track(new oc.BRepBuilderAPI_MakeEdge(circ));
        if (!me.IsDone()) throw new KernelError('Un cercle du contour est dégénéré.');
        edge = scope.track(me.Edge());
      }
      mw.Add(edge);
      if (!mw.IsDone()) throw new KernelError('Le contour ne forme pas une boucle continue.');
      edges.push({ edge: scope.track(mw.Edge()), entityId: seg.entityId, entityIds });
    }
    const wire: TopoDS_Wire = scope.track(mw.Wire());
    if (!wire.Closed() && !allowOpen) {
      // Les cercles sont fermés par construction ; un polygone doit l'être aussi.
      const closed = loop.segments.length === 1 && (loop.segments[0]!.kind === 'circle' || loop.segments[0]!.kind === 'ellipse');
      if (!closed) throw new KernelError("Le contour n’est pas fermé.");
    }
    return { wire, edges };
  }

  private buildFace(scope: Scope, region: ProfileRegion, frame: Frame3D, level: number) {
    const oc = this.oc;
    const origin = add3(frame.origin, scale3(frame.normal, level));
    const ax3 = scope.track(new oc.gp_Ax3(this.pnt(scope, origin), this.dir(scope, frame.normal), this.dir(scope, frame.xAxis)));
    const pln = scope.track(new oc.gp_Pln(ax3));
    const outer = this.buildWire(scope, region.outer, frame, level);
    const mf = scope.track(new oc.BRepBuilderAPI_MakeFace(pln, outer.wire, true));
    const edges = [...outer.edges];
    for (const hole of region.holes) {
      const h = this.buildWire(scope, hole, frame, level);
      mf.Add(h.wire);
      edges.push(...h.edges);
    }
    if (!mf.IsDone()) throw new KernelError('La face du profil ne peut pas être construite.');
    return { face: scope.track(mf.Face()), edges };
  }

  // -------------------------------------------------------------------------
  // Opérations

  makePrism(request: PrismRequest): KernelShape {
    if (!(request.to > request.from)) throw new KernelError("La longueur d’extrusion doit être positive.");
    if (request.regions.length === 0) throw new KernelError('Aucun profil à extruder.');
    const parts: OcctShape[] = [];
    try {
      for (const [i, region] of request.regions.entries()) {
        parts.push(this.guard('extrusion', () => withScope((scope) => this.prismOfRegion(scope, request, region, i))));
      }
      let result = parts[0]!;
      for (let i = 1; i < parts.length; i++) {
        const next = this.fuse(result, parts[i]!) as OcctShape;
        if (i > 1) this.dispose(result);
        result = next;
      }
      if (parts.length > 1) for (const p of parts) this.dispose(p);
      return result;
    } catch (err) {
      for (const p of parts) if (!p.disposed) this.dispose(p);
      throw err;
    }
  }

  makePrimitive(request: PrimitiveRequest): KernelShape {
    const oc = this.oc;
    const r = request;
    const top = r.topDiameter ?? 0;
    const sides = Math.round(r.sides ?? (r.shape === 'prism' ? 6 : 4));
    const positive =
      r.shape === 'box' || r.shape === 'wedge'
        ? [r.width, r.depth, r.height]
        : r.shape === 'cylinder' || r.shape === 'cone' || r.shape === 'pyramid' || r.shape === 'prism'
          ? [r.diameter, r.height]
          : r.shape === 'sphere'
            ? [r.diameter]
            : [r.diameter, r.thickness];
    if (positive.some((v) => !(v > 0))) throw new KernelError('Les dimensions de la forme doivent être positives.');
    if (r.shape === 'torus' && r.thickness >= r.diameter) throw new KernelError('L’épaisseur de l’anneau doit être plus petite que son diamètre.');
    if ((r.shape === 'cone' || r.shape === 'pyramid') && !(top >= 0)) throw new KernelError('Le diamètre du haut ne peut pas être négatif.');
    if ((r.shape === 'pyramid' || r.shape === 'prism') && !(sides >= 3 && sides <= 24)) throw new KernelError('Le nombre de côtés doit être compris entre 3 et 24.');
    return this.guard('forme', () =>
      withScope((scope) => {
        // Polygone fermé (contour) passant par ces points.
        const polygon = (pts: Vec3[]) => {
          const mw = scope.track(new oc.BRepBuilderAPI_MakeWire());
          pts.forEach((a, k) => {
            const me = scope.track(new oc.BRepBuilderAPI_MakeEdge(this.pnt(scope, a), this.pnt(scope, pts[(k + 1) % pts.length]!)));
            mw.Add(scope.track(me.Edge()));
          });
          return scope.track(mw.Wire());
        };
        // Polygone régulier inscrit dans un cercle de diamètre d, à la hauteur z (un côté face à −Y).
        const regular = (d: number, z: number) =>
          polygon(Array.from({ length: sides }, (_, k) => {
            const a = -Math.PI / 2 + Math.PI / sides + (2 * Math.PI * k) / sides;
            return { x: (d / 2) * Math.cos(a), y: (d / 2) * Math.sin(a), z };
          }));
        const circle = (d: number, z: number) => {
          const ax2 = scope.track(new oc.gp_Ax2(this.pnt(scope, { x: 0, y: 0, z }), this.dir(scope, { x: 0, y: 0, z: 1 }), this.dir(scope, { x: 1, y: 0, z: 0 })));
          const edge = scope.track(new oc.BRepBuilderAPI_MakeEdge(scope.track(new oc.gp_Circ(ax2, d / 2))));
          const mw = scope.track(new oc.BRepBuilderAPI_MakeWire());
          mw.Add(scope.track(edge.Edge()));
          return scope.track(mw.Wire());
        };
        // Solide réglé entre une section du bas et une du haut (ou une pointe).
        const loft = (bottom: TopoDS_Wire, topWire: TopoDS_Wire | null, apex: Vec3) => {
          const ts = scope.track(new oc.BRepOffsetAPI_ThruSections(true, true, 1e-6));
          ts.AddWire(bottom);
          if (topWire) ts.AddWire(topWire);
          else ts.AddVertex(scope.track(scope.track(new oc.BRepBuilderAPI_MakeVertex(this.pnt(scope, apex))).Vertex()));
          ts.Build(scope.track(new oc.Message_ProgressRange()));
          if (!ts.IsDone()) throw new KernelError('La forme n’a pas pu être construite avec ces dimensions.');
          return ts.Shape();
        };
        // Construction à l'origine, puis déplacement.
        let built: TopoDS_Shape;
        if (r.shape === 'box') built = scope.track(new oc.BRepPrimAPI_MakeBox(r.width, r.depth, r.height)).Shape();
        else if (r.shape === 'cylinder') built = scope.track(new oc.BRepPrimAPI_MakeCylinder(r.diameter / 2, r.height)).Shape();
        else if (r.shape === 'sphere') built = scope.track(new oc.BRepPrimAPI_MakeSphere(r.diameter / 2)).Shape();
        else if (r.shape === 'torus') built = scope.track(new oc.BRepPrimAPI_MakeTorus(r.diameter / 2, r.thickness / 2)).Shape();
        else if (r.shape === 'cone') built = loft(circle(r.diameter, 0), top > 0 ? circle(top, r.height) : null, { x: 0, y: 0, z: r.height });
        else if (r.shape === 'pyramid') built = loft(regular(r.diameter, 0), top > 0 ? regular(top, r.height) : null, { x: 0, y: 0, z: r.height });
        else if (r.shape === 'prism') built = loft(regular(r.diameter, 0), regular(r.diameter, r.height), { x: 0, y: 0, z: 0 });
        else {
          // Rampe : triangle rectangle dans le plan XZ (haut en X = 0), poussé le long de Y.
          const tri = polygon([{ x: 0, y: 0, z: 0 }, { x: r.width, y: 0, z: 0 }, { x: 0, y: 0, z: r.height }]);
          const face = scope.track(new oc.BRepBuilderAPI_MakeFace(tri, true));
          if (!face.IsDone()) throw new KernelError('La rampe n’a pas pu être construite.');
          const prism = scope.track(new oc.BRepPrimAPI_MakePrism(scope.track(face.Face()), this.vec(scope, { x: 0, y: r.depth, z: 0 }), false, true));
          if (!prism.IsDone()) throw new KernelError('La rampe n’a pas pu être construite.');
          built = prism.Shape();
        }
        const trsf = scope.track(new oc.gp_Trsf());
        trsf.SetTranslation(this.vec(scope, r.position));
        const moved = scope.track(new oc.BRepBuilderAPI_Transform(built, trsf, true, false));
        const shape = moved.Shape();
        const faces = this.taggedFaces(shape);
        for (const f of faces) {
          const info = this.surfaceInfo(scope, f.face);
          let tag: FaceTag;
          if (info.plane && Math.abs(info.plane.normal.z) > 0.99) tag = { featureId: r.featureId, role: info.plane.normal.z < 0 ? 'start' : 'end' };
          else if (info.plane && (r.shape === 'pyramid' || r.shape === 'prism')) {
            // Pan d'un polygone : numéroté d'après sa direction (le premier face à −Y).
            const n = info.plane.normal;
            const step = (2 * Math.PI) / sides;
            const k = (((Math.round((Math.atan2(n.y, n.x) + Math.PI / 2) / step) % sides) + sides) % sides);
            tag = { featureId: r.featureId, role: 'side', entityId: `side-${k}` };
          } else if (info.plane) {
            const n = info.plane.normal;
            tag = { featureId: r.featureId, role: 'side', entityId: Math.abs(n.x) > Math.abs(n.y) ? (n.x < 0 ? 'x-' : 'x+') : n.y < 0 ? 'y-' : 'y+' };
          } else tag = { featureId: r.featureId, role: 'side', entityId: r.shape === 'cylinder' || r.shape === 'cone' ? 'wall' : 'surface' };
          addTags(f.tags, [tag]);
        }
        return new OcctShape(shape, faces);
      }),
    );
  }

  makeThread(r: ThreadRequest): KernelShape {
    const oc = this.oc;
    if (!(r.diameter > 0) || !(r.length > 0) || !(r.pitch > 0)) throw new KernelError('Les dimensions du filetage doivent être positives.');
    if (!(r.pitch <= r.diameter / 3)) throw new KernelError('Le pas du filetage doit être au plus le tiers du diamètre.');
    return this.guard('filetage', () =>
      withScope((scope) => {
        const built = this.buildThread(scope, r.diameter, r.pitch, r.length);
        const trsf = scope.track(new oc.gp_Trsf());
        trsf.SetTranslation(this.vec(scope, r.position));
        // Selon X ou Y : l'axe Z tourné vers X (autour de Y) ou vers Y (autour de X), puis déplacé.
        if (r.axis === 'X' || r.axis === 'Y') {
          const rot = scope.track(new oc.gp_Trsf());
          const o = this.pnt(scope, { x: 0, y: 0, z: 0 });
          if (r.axis === 'X') rot.SetRotation(scope.track(new oc.gp_Ax1(o, this.dir(scope, { x: 0, y: 1, z: 0 }))), Math.PI / 2);
          else rot.SetRotation(scope.track(new oc.gp_Ax1(o, this.dir(scope, { x: 1, y: 0, z: 0 }))), -Math.PI / 2);
          trsf.Multiply(rot);
        }
        const moved = scope.track(new oc.BRepBuilderAPI_Transform(built, trsf, true, false));
        const shape = moved.Shape();
        const faces = this.taggedFaces(shape);
        const ax = r.axis === 'X' ? 'x' : r.axis === 'Y' ? 'y' : 'z';
        for (const f of faces) {
          const info = this.surfaceInfo(scope, f.face);
          const tag: FaceTag = info.plane && Math.abs(info.plane.normal[ax]) > 0.99 ? { featureId: r.featureId, role: info.plane.normal[ax] < 0 ? 'start' : 'end' } : { featureId: r.featureId, role: 'side', entityId: THREAD_FACE };
          addTags(f.tags, [tag]);
        }
        return new OcctShape(shape, faces);
      }),
    );
  }

  /**
   * Tige filetée le long de Z, de z = 0 à `length` : filet ISO à 60° (hauteur 0,613 × pas, sommet
   * plat de pas/8), balayé le long d'une hélice autour d'un noyau au diamètre du fond de filet, les
   * deux bouts chanfreinés à 45° (le filet s'y amorce progressivement).
   */
  private buildThread(scope: Scope, diameter: number, pitch: number, length: number): TopoDS_Shape {
    const oc = this.oc;
    const r1 = diameter / 2;
    const h = 0.6134 * pitch;
    const r0 = r1 - h;
    const inset = 0.1 * pitch;
    const crest = pitch / 8;
    const base = crest + 2 * (h + inset) * Math.tan(Math.PI / 6);
    // Profil du filet dans le plan XZ, au départ de l'hélice (un tour avant z = 0).
    const z0 = -pitch;
    const pts = [
      { x: r0 - inset, y: 0, z: z0 - base / 2 },
      { x: r1, y: 0, z: z0 - crest / 2 },
      { x: r1, y: 0, z: z0 + crest / 2 },
      { x: r0 - inset, y: 0, z: z0 + base / 2 },
    ];
    const mw = scope.track(new oc.BRepBuilderAPI_MakeWire());
    pts.forEach((a, k) => mw.Add(scope.track(scope.track(new oc.BRepBuilderAPI_MakeEdge(this.pnt(scope, a), this.pnt(scope, pts[(k + 1) % pts.length]!))).Edge())));
    const profile = scope.track(mw.Wire());
    // Hélice : droite (angle, hauteur) déroulée sur un cylindre de rayon r0 − inset/2.
    const turns = length / pitch + 2;
    const ax3 = scope.track(new oc.gp_Ax3(scope.track(new oc.gp_Ax2(this.pnt(scope, { x: 0, y: 0, z: 0 }), this.dir(scope, { x: 0, y: 0, z: 1 }), this.dir(scope, { x: 1, y: 0, z: 0 })))));
    const surface = scope.track(new oc.Geom_CylindricalSurface(ax3, r0 - inset / 2));
    const line = scope.track(new oc.Geom2d_Line(scope.track(new oc.gp_Pnt2d(0, z0)), scope.track(new oc.gp_Dir2d(2 * Math.PI, pitch))));
    // Un arc d'hélice par 4 tours environ : une seule arête sur des dizaines de tours est mal
    // approchée, des arcs plus courts multiplient les faces et ralentissent l'union avec le noyau.
    const count = Math.ceil(turns / 4);
    const step = (turns * Math.hypot(2 * Math.PI, pitch)) / count;
    const sw = scope.track(new oc.BRepBuilderAPI_MakeWire());
    for (let k = 0; k < count; k++) {
      const edge = scope.track(scope.track(new oc.BRepBuilderAPI_MakeEdge(line, surface, k * step, (k + 1) * step)).Edge());
      oc.BRepLib.BuildCurves3d(edge);
      sw.Add(edge);
    }
    const pipe = scope.track(new oc.BRepOffsetAPI_MakePipeShell(scope.track(sw.Wire())));
    pipe.SetMode(this.dir(scope, { x: 0, y: 0, z: 1 }));
    pipe.Add(profile, false, false);
    pipe.Build(scope.track(new oc.Message_ProgressRange()));
    if (!pipe.IsDone() || !pipe.MakeSolid()) throw new KernelError('Le filet n’a pas pu être construit avec ce pas et ce diamètre.');
    const tooth = scope.track(pipe.Shape());
    // Enveloppe : cylindre aux bouts chanfreinés à 45° du fond de filet au diamètre extérieur.
    const circle = (r: number, z: number) => {
      const ax2 = scope.track(new oc.gp_Ax2(this.pnt(scope, { x: 0, y: 0, z }), this.dir(scope, { x: 0, y: 0, z: 1 }), this.dir(scope, { x: 1, y: 0, z: 0 })));
      const w = scope.track(new oc.BRepBuilderAPI_MakeWire());
      w.Add(scope.track(scope.track(new oc.BRepBuilderAPI_MakeEdge(scope.track(new oc.gp_Circ(ax2, r)))).Edge()));
      return scope.track(w.Wire());
    };
    const c = Math.min(h + 0.5, length / 4);
    const ts = scope.track(new oc.BRepOffsetAPI_ThruSections(true, true, 1e-6));
    for (const [r, z] of [[r1 + 0.5 - c, 0], [r1 + 0.5, c], [r1 + 0.5, length - c], [r1 + 0.5 - c, length]] as const) ts.AddWire(circle(r, z));
    ts.Build(scope.track(new oc.Message_ProgressRange()));
    if (!ts.IsDone()) throw new KernelError('Le filetage n’a pas pu être construit.');
    const envelope = scope.track(ts.Shape());
    const run = (kind: 'fuse' | 'common', a: TopoDS_Shape, b: TopoDS_Shape) => {
      const op = scope.track(kind === 'fuse' ? new oc.BRepAlgoAPI_Fuse() : new oc.BRepAlgoAPI_Common());
      const args = scope.track(new oc.NCollection_List_TopoDS_Shape());
      args.Append(a);
      const tools = scope.track(new oc.NCollection_List_TopoDS_Shape());
      tools.Append(b);
      op.SetArguments(args);
      op.SetTools(tools);
      op.Build(scope.track(new oc.Message_ProgressRange()));
      try {
        if (op.HasErrors() || !op.IsDone()) throw new KernelError('Le filetage n’a pas pu être construit.');
        if (kind === 'fuse') op.SimplifyResult(true, true, 1e-9);
        return scope.track(op.Shape());
      } finally {
        op.Clear();
      }
    };
    const core = scope.track(scope.track(new oc.BRepPrimAPI_MakeCylinder(r0, length)).Shape());
    // Filet rogné par l'enveloppe d'abord, puis le noyau (dans l'autre ordre, l'union échoue).
    return run('fuse', core, run('common', tooth, envelope));
  }

  makeSweep(request: SweepRequest): KernelShape {
    const oc = this.oc;
    if (request.path.segments.length === 0) throw new KernelError('Le chemin du balayage est vide.');
    return this.guard('balayage', () =>
      withScope((scope) => {
        const spine = this.buildWire(scope, { segments: request.path.segments, signedArea: 0 }, request.path.frame, 0, true).wire;
        const { face, edges } = this.buildFace(scope, request.profile.region, request.profile.frame, 0);
        const pipe = scope.track(new oc.BRepOffsetAPI_MakePipe(spine, face));
        pipe.Build(scope.track(new oc.Message_ProgressRange()));
        if (!pipe.IsDone()) throw new KernelError('Le balayage n’a pas pu être construit : le profil est peut-être trop grand pour les virages du chemin.');
        const shape = pipe.Shape();
        const faces = this.taggedFaces(shape);
        const tagShape = (sh: TopoDS_Shape, tag: FaceTag) => {
          for (const f of this.explore(sh, 'face')) {
            const i = this.indexOfFace(faces, f);
            if (i >= 0) addTags(faces[i]!.tags, [tag]);
            f.delete();
          }
        };
        tagShape(scope.track(pipe.FirstShape()), { featureId: request.featureId, role: 'start' });
        tagShape(scope.track(pipe.LastShape()), { featureId: request.featureId, role: 'end' });
        // Faces latérales : engendrées par les arêtes du profil (élément d'esquisse du profil).
        for (const { edge, entityIds } of edges) {
          for (const g of this.listToArray(scope.track(pipe.Generated(edge)))) {
            scope.track(g);
            for (const id of entityIds) tagShape(g, { featureId: request.featureId, role: 'side', entityId: id });
          }
        }
        faces.forEach((f, k) => {
          if (f.tags.length === 0) addTags(f.tags, [{ featureId: request.featureId, role: 'side', index: k }]);
        });
        return new OcctShape(shape, faces);
      }),
    );
  }

  makeLoft(request: LoftRequest): KernelShape {
    if (request.sections.length < 2) throw new KernelError('Un lissage demande au moins deux contours.');
    const oc = this.oc;
    return this.guard('lissage', () =>
      withScope((scope) => {
        const ts = scope.track(new oc.BRepOffsetAPI_ThruSections(true, request.ruled, 1e-6));
        let firstEdges: { edge: TopoDS_Edge; entityId: string; entityIds: string[] }[] = [];
        request.sections.forEach((section, i) => {
          const { wire, edges } = this.buildWire(scope, section.loop, section.frame, 0);
          if (i === 0) firstEdges = edges;
          ts.AddWire(wire);
        });
        ts.Build(scope.track(new oc.Message_ProgressRange()));
        if (!ts.IsDone()) throw new KernelError('Le lissage n’a pas pu être construit avec ces contours.');
        const shape = ts.Shape();
        const faces = this.taggedFaces(shape);
        const tagShape = (s: TopoDS_Shape, tag: FaceTag) => {
          for (const f of this.explore(s, 'face')) {
            const i = this.indexOfFace(faces, f);
            if (i >= 0) addTags(faces[i]!.tags, [tag]);
            f.delete();
          }
        };
        tagShape(scope.track(ts.FirstShape()), { featureId: request.featureId, role: 'start' });
        tagShape(scope.track(ts.LastShape()), { featureId: request.featureId, role: 'end' });
        for (const { edge, entityIds } of firstEdges) {
          const g = scope.track(ts.GeneratedFace(edge));
          if (!g.IsNull()) for (const id of entityIds) tagShape(g, { featureId: request.featureId, role: 'side', entityId: id });
        }
        faces.forEach((f, k) => {
          if (f.tags.length === 0) addTags(f.tags, [{ featureId: request.featureId, role: 'side', index: k }]);
        });
        return new OcctShape(shape, faces);
      }),
    );
  }

  makeRevolution(request: RevolveRequest): KernelShape {
    if (!(Math.abs(request.angle) > 1e-9)) throw new KernelError('L’angle de révolution doit être positif.');
    if (request.regions.length === 0) throw new KernelError('Aucun profil à faire tourner.');
    const parts: OcctShape[] = [];
    try {
      for (const region of request.regions) {
        parts.push(this.guard('révolution', () => withScope((scope) => this.revolveRegion(scope, request, region))));
      }
      let result = parts[0]!;
      for (let i = 1; i < parts.length; i++) {
        const next = this.fuse(result, parts[i]!) as OcctShape;
        if (i > 1) this.dispose(result);
        result = next;
      }
      if (parts.length > 1) for (const p of parts) this.dispose(p);
      return result;
    } catch (err) {
      for (const p of parts) if (!p.disposed) this.dispose(p);
      throw err;
    }
  }

  revolveSection(shapeIn: KernelShape, plane: { origin: Vec3; normal: Vec3 }, axis: { origin: Vec3; direction: Vec3 }, angle: number, featureId: Id): KernelShape | null {
    const src = asOcct(shapeIn);
    const oc = this.oc;
    const n = normalize3(plane.normal);
    const parts: OcctShape[] = [];
    try {
      this.guard('pli', () =>
        withScope((scope) => {
          for (const f of src.faces) {
            const info = this.surfaceInfo(scope, f.face);
            if (info.surface !== 'plane' || !info.plane) continue;
            if (Math.abs(Math.abs(dot3(info.plane.normal, n)) - 1) > 1e-6) continue;
            if (Math.abs(dot3(sub3(info.plane.origin, plane.origin), n)) > 1e-5) continue;
            const ax1 = scope.track(new oc.gp_Ax1(this.pnt(scope, axis.origin), this.dir(scope, axis.direction)));
            const revol = scope.track(new oc.BRepPrimAPI_MakeRevol(f.face, ax1, angle, true));
            if (!revol.IsDone()) throw new KernelError('Le pli n’a pas pu être construit.');
            const solid = revol.Shape();
            const faces = this.taggedFaces(solid);
            faces.forEach((face) => addTags(face.tags, [{ featureId, role: 'side', entityId: 'bend' }]));
            parts.push(new OcctShape(solid, faces));
          }
        }),
      );
      if (parts.length === 0) return null;
      if (parts.length === 1) return parts[0]!;
      const result = this.fuseMany(parts[0]!, parts.slice(1));
      for (const p of parts) this.dispose(p);
      return result;
    } catch (err) {
      for (const p of parts) if (!p.disposed) this.dispose(p);
      throw err;
    }
  }

  private revolveRegion(scope: Scope, request: RevolveRequest, region: ProfileRegion): OcctShape {
    const oc = this.oc;
    const { face, edges } = this.buildFace(scope, region, request.frame, 0);
    const h = request.axisHeight ?? 0;
    const origin = frameToWorld(request.frame, request.axisOrigin, h);
    const tip = frameToWorld(request.frame, { x: request.axisOrigin.x + request.axisDirection.x, y: request.axisOrigin.y + request.axisDirection.y }, h);
    const ax1 = scope.track(new oc.gp_Ax1(this.pnt(scope, origin), this.dir(scope, sub3(tip, origin))));
    const full = Math.abs(request.angle) >= Math.PI * 2 - 1e-9;
    const revol = scope.track(full ? new oc.BRepPrimAPI_MakeRevol(face, ax1, true) : new oc.BRepPrimAPI_MakeRevol(face, ax1, request.angle, true));
    if (!revol.IsDone()) throw new KernelError('La révolution n’a pas pu être construite.');
    const solid = revol.Shape();
    const faces = this.taggedFaces(solid);
    const tagFace = (s: TopoDS_Shape, tag: FaceTag) => {
      const i = this.indexOfFace(faces, s);
      if (i >= 0) addTags(faces[i]!.tags, [tag]);
    };
    if (!full) {
      tagFace(scope.track(revol.FirstShape()), { featureId: request.featureId, role: 'start' });
      tagFace(scope.track(revol.LastShape()), { featureId: request.featureId, role: 'end' });
    }
    for (const { edge, entityIds } of edges) {
      for (const g of this.listToArray(scope.track(revol.Generated(edge)))) {
        scope.track(g);
        for (const id of entityIds) tagFace(g, { featureId: request.featureId, role: 'side', entityId: id });
      }
    }
    return new OcctShape(solid, faces);
  }

  private prismOfRegion(scope: Scope, request: PrismRequest, region: ProfileRegion, index: number): OcctShape {
    const oc = this.oc;
    const { face, edges } = this.buildFace(scope, region, request.frame, request.from);
    const v = scale3(request.frame.normal, request.to - request.from);
    const prism = scope.track(new oc.BRepPrimAPI_MakePrism(face, this.vec(scope, v), false, true));
    if (!prism.IsDone()) throw new KernelError("L’extrusion n’a pas pu être construite.");
    const solid = prism.Shape();
    const faces = this.taggedFaces(solid);
    const tagFace = (s: TopoDS_Shape, tag: FaceTag) => {
      const i = this.indexOfFace(faces, s);
      if (i >= 0) addTags(faces[i]!.tags, [tag]);
    };
    tagFace(scope.track(prism.FirstShape()), { featureId: request.featureId, role: 'start' });
    tagFace(scope.track(prism.LastShape()), { featureId: request.featureId, role: 'end', ...(request.numberEnds ? { index } : {}) });
    for (const { edge, entityIds } of edges) {
      const generated = this.listToArray(scope.track(prism.Generated(edge)));
      for (const g of generated) {
        scope.track(g);
        for (const id of entityIds) tagFace(g, { featureId: request.featureId, role: 'side', entityId: id });
      }
    }
    return new OcctShape(solid, faces);
  }

  fuse(base: KernelShape, tool: KernelShape): KernelShape {
    return this.boolean('fuse', base, tool);
  }

  common(a: KernelShape, b: KernelShape): KernelShape {
    return this.boolean('common', a, b);
  }

  cut(base: KernelShape, tool: KernelShape): KernelShape {
    return this.boolean('cut', base, tool);
  }

  imprint(baseIn: KernelShape, toolIn: KernelShape): KernelShape {
    const a = asOcct(baseIn);
    const b = asOcct(toolIn);
    const oc = this.oc;
    return this.guard('marquage', () =>
      withScope((scope) => {
        const marks = b.faces.filter((f) => f.tags.some((t) => t.role === 'end'));
        if (marks.length === 0) throw new KernelError('Rien à marquer.');
        // Découpeur seul : contrairement aux opérations booléennes, les faces coplanaires ne sont
        // pas refusionnées, la zone du dessin reste une face à part.
        const op = scope.track(new oc.BRepAlgoAPI_Splitter());
        const args = scope.track(new oc.NCollection_List_TopoDS_Shape());
        args.Append(a.shape);
        const tools = scope.track(new oc.NCollection_List_TopoDS_Shape());
        for (const m of marks) tools.Append(m.face);
        op.SetArguments(args);
        op.SetTools(tools);
        op.SetNonDestructive(true);
        op.Build(scope.track(new oc.Message_ProgressRange()));
        try {
          if (op.HasErrors() || !op.IsDone()) throw new KernelError('Le marquage a échoué.');
          const raw = scope.track(op.Shape());
          const solids = this.explore(raw, 'solid').map((s) => scope.track(s));
          if (solids.length !== 1) throw new KernelError('Le marquage a coupé la pièce en morceaux.');
          const solid = solids[0]!.Oriented(solids[0]!.Orientation());
          const faces = this.taggedFaces(solid);
          // Étiquettes reprises de la pièce, morceau par morceau.
          for (const tf of a.faces) {
            if (tf.tags.length === 0 || op.IsDeleted(tf.face)) continue;
            const modified = this.listToArray(scope.track(op.Modified(tf.face)));
            for (const m of modified.length ? modified : [tf.face]) {
              if (modified.length) scope.track(m);
              const i = this.indexOfFace(faces, m);
              if (i >= 0) addTags(faces[i]!.tags, tf.tags);
            }
          }
          // Morceaux du dessin : l'historique du découpeur les donne, même rognés par un vide de la
          // pièce (poche) ; à défaut, la face de même aire et même centre qu'une face d'arrivée.
          for (const m of marks) {
            const pieces = this.listToArray(scope.track(op.Modified(m.face)));
            for (const piece of pieces.length ? pieces : [m.face]) {
              if (pieces.length) scope.track(piece);
              const i = this.indexOfFace(faces, piece);
              if (i >= 0) addTags(faces[i]!.tags, m.tags);
            }
          }
          const props = (f: TopoDS_Shape) => {
            const p = scope.track(new oc.GProp_GProps());
            this.surfaceProps(f, p);
            const c = scope.track(p.CentreOfMass());
            return { area: p.Mass(), x: c.X(), y: c.Y(), z: c.Z() };
          };
          for (const m of marks) {
            const pm = props(m.face);
            const tol = Math.max(1e-6, Math.sqrt(pm.area) * 1e-6);
            for (const f of faces) {
              const pf = props(f.face);
              if (Math.abs(pf.area - pm.area) <= tol * Math.sqrt(pm.area) && Math.hypot(pf.x - pm.x, pf.y - pm.y, pf.z - pm.z) <= tol) addTags(f.tags, m.tags);
            }
          }
          return new OcctShape(solid, faces);
        } finally {
          op.Clear();
        }
      }),
    );
  }

  fuseMany(base: KernelShape, tools: readonly KernelShape[]): KernelShape {
    return this.boolean('fuse', base, tools);
  }

  sewRing(sectorIn: KernelShape, count: number, dropEntityIds: readonly string[]): KernelShape {
    const base = asOcct(sectorIn);
    const oc = this.oc;
    return this.guard('couronne', () =>
      withScope((scope) => {
        const kept = base.faces.filter((f) => !f.tags.some((t) => t.entityId !== undefined && dropEntityIds.includes(t.entityId)));
        // Point intérieur de chaque face gardée (milieu de son domaine) et type de sa surface : après
        // la réunion des faces d'une même surface, ils retrouvent les étiquettes des morceaux.
        const probes = kept.map((f) => {
          const b = oc.BRepTools.UVBounds(f.face);
          const surface = scope.track(new oc.BRepAdaptor_Surface(f.face, true));
          const p = scope.track(surface.Value((b.UMin + b.UMax) / 2, (b.VMin + b.VMax) / 2));
          return { x: p.X(), y: p.Y(), z: p.Z(), type: surface.GetType() };
        });
        const axis = scope.track(new oc.gp_Ax1(this.pnt(scope, { x: 0, y: 0, z: 0 }), this.dir(scope, { x: 0, y: 0, z: 1 })));
        // Tolérance de couture : serrée d'abord, élargie si des bords restent libres. Les arêtes de
        // coupe sur des surfaces gauches (dents spirales) ne se retrouvent parfois qu'à quelques
        // centièmes de millimètre d'une copie à la suivante.
        let sewing: InstanceType<OpenCascadeInstance['BRepBuilderAPI_Sewing']> | null = null;
        let placed: { shape: TopoDS_Shape; tags: FaceTag[] }[] = [];
        let shells: TopoDS_Shape[] = [];
        for (const tolerance of SEW_TOLERANCES) {
          const attempt = scope.track(new oc.BRepBuilderAPI_Sewing(tolerance, true, true, true, false));
          placed = [];
          for (let k = 0; k < count; k++) {
            const trsf = scope.track(new oc.gp_Trsf());
            trsf.SetRotation(axis, (2 * Math.PI * k) / count);
            const loc = scope.track(new oc.TopLoc_Location(trsf));
            for (const f of kept) {
              const moved = scope.track(f.face.Moved(loc, false));
              attempt.Add(moved);
              placed.push({ shape: moved, tags: f.tags });
            }
          }
          attempt.Perform(scope.track(new oc.Message_ProgressRange()));
          if (attempt.NbFreeEdges() > 0) continue;
          shells = this.explore(scope.track(attempt.SewedShape()), 'shell');
          for (const sh of shells) scope.track(sh);
          if (shells.length === 1) {
            sewing = attempt;
            break;
          }
        }
        if (!sewing) throw new KernelError('Les copies du secteur ne se raccordent pas.');
        const fix = scope.track(new oc.ShapeFix_Solid());
        const solid = scope.track(fix.SolidFromShell(oc.TopoDS.Shell(shells[0]!)));
        // Les morceaux d'une même surface (face d'appui, alésage, fond de creux…) redeviennent une face.
        // Faces seulement : en réunissant aussi les arêtes, presque toutes les faces seraient refaites.
        const unify = scope.track(new oc.ShapeUpgrade_UnifySameDomain(solid, false, true, false));
        unify.Build();
        const result = unify.Shape();
        const faces = this.taggedFaces(result);
        // Étiquettes : face recousue inchangée, sinon morceaux dont le point intérieur est sur elle.
        const sewn = new Map<number, { shape: TopoDS_Shape; tags: FaceTag[] }[]>();
        for (const p of placed) {
          const shape = scope.track(sewing.Modified(p.shape));
          const h = this.hash(shape);
          sewn.set(h, [...(sewn.get(h) ?? []), { shape, tags: p.tags }]);
        }
        for (const f of faces) {
          const same = sewn.get(f.hash)?.find((c) => c.shape.IsSame(f.face));
          if (same) {
            addTags(f.tags, same.tags);
            continue;
          }
          const type = scope.track(new oc.BRepAdaptor_Surface(f.face, true)).GetType();
          const box = scope.track(new oc.Bnd_Box());
          oc.BRepBndLib.Add(f.face, box, false);
          box.Enlarge(1e-3);
          // Surface porteuse (non bornée) : la projection y est directe pour un plan, un cône… ; la
          // boîte de la face écarte les morceaux posés ailleurs sur la même surface.
          const surface = scope.track(oc.BRep_Tool.Surface(f.face));
          kept.forEach((source, j) => {
            const probe = probes[j]!;
            if (probe.type !== type) return;
            for (let k = 0; k < count; k++) {
              const a = (2 * Math.PI * k) / count;
              const q = this.pnt(scope, { x: probe.x * Math.cos(a) - probe.y * Math.sin(a), y: probe.x * Math.sin(a) + probe.y * Math.cos(a), z: probe.z });
              if (box.IsOut(q)) continue;
              const projection = scope.track(new oc.GeomAPI_ProjectPointOnSurf(q, surface));
              if (projection.NbPoints() > 0 && projection.LowerDistance() < 1e-4) {
                addTags(f.tags, source.tags);
                return;
              }
            }
          });
        }
        return new OcctShape(result, faces);
      }),
    );
  }

  group(shapesIn: readonly KernelShape[]): KernelShape {
    const inputs = shapesIn.map(asOcct);
    const oc = this.oc;
    return this.guard('assemblage', () =>
      withScope((scope) => {
        const builder = scope.track(new oc.TopoDS_Builder());
        const compound = new oc.TopoDS_Compound();
        builder.MakeCompound(compound);
        for (const s of inputs) builder.Add(compound, s.shape);
        // Les faces du groupe sont celles des solides réunis : leurs étiquettes suivent.
        const faces = this.taggedFaces(compound);
        for (const f of faces) {
          for (const s of inputs) {
            const k = this.indexOfFace(s.faces, f.face);
            if (k >= 0) {
              addTags(f.tags, s.faces[k]!.tags);
              break;
            }
          }
        }
        return new OcctShape(compound, faces);
      }),
    );
  }

  cutMany(base: KernelShape, tools: readonly KernelShape[]): KernelShape {
    return this.boolean('cut', base, tools);
  }

  private boolean(kind: 'fuse' | 'cut' | 'common', baseIn: KernelShape, toolIn: KernelShape | readonly KernelShape[]): KernelShape {
    const a = asOcct(baseIn);
    const bs = (Array.isArray(toolIn) ? toolIn : [toolIn]).map(asOcct);
    const oc = this.oc;
    return this.guard(kind === 'fuse' ? 'ajout de matière' : kind === 'cut' ? 'enlèvement de matière' : 'partie commune', () =>
      withScope((scope) => {
        // Constructeur vide + arguments + Build() : le constructeur « raccourci » (S1, S2, progression)
        // de cette build WASM ne libère pas toute sa mémoire (fuite mesurée, voir docs/performance.md).
        const op = scope.track(kind === 'fuse' ? new oc.BRepAlgoAPI_Fuse() : kind === 'cut' ? new oc.BRepAlgoAPI_Cut() : new oc.BRepAlgoAPI_Common());
        const args = scope.track(new oc.NCollection_List_TopoDS_Shape());
        args.Append(a.shape);
        const tools = scope.track(new oc.NCollection_List_TopoDS_Shape());
        for (const b of bs) tools.Append(b.shape);
        op.SetArguments(args);
        op.SetTools(tools);
        // Les solides d'entrée peuvent être réutilisés (cache, aperçus) : ils ne doivent pas être modifiés.
        op.SetNonDestructive(true);
        op.Build(scope.track(new oc.Message_ProgressRange()));
        try {
          return this.booleanResult(scope, op, [a, ...bs]);
        } finally {
          // Le destructeur de cette build ne libère pas toutes les données internes : Clear() le fait
          // (sans cet appel, la mémoire WASM croît à chaque opération, voir docs/performance.md).
          op.Clear();
        }
      }),
    );
  }

  private booleanResult(scope: Scope, op: BRepAlgoAPI_BooleanOperation, inputs: OcctShape[]): OcctShape {
    if (op.HasErrors() || !op.IsDone()) throw new KernelError("L’opération booléenne a échoué.");
    // Fusionne les faces coplanaires adjacentes ; l'historique reste disponible.
    op.SimplifyResult(true, true, 1e-9);
    const result = op.Shape();
    const faces = this.taggedFaces(result);
    for (const input of inputs) {
      for (const tf of input.faces) {
        if (tf.tags.length === 0 || op.IsDeleted(tf.face)) continue;
        const modified = this.listToArray(scope.track(op.Modified(tf.face)));
        if (modified.length === 0) {
          const i = this.indexOfFace(faces, tf.face);
          if (i >= 0) addTags(faces[i]!.tags, tf.tags);
        } else {
          for (const m of modified) {
            scope.track(m);
            const i = this.indexOfFace(faces, m);
            if (i >= 0) addTags(faces[i]!.tags, tf.tags);
          }
        }
      }
    }
    return new OcctShape(result, faces);
  }

  readStl(data: Uint8Array): StepReadResult {
    const oc = this.oc;
    return this.guard('lecture STL', () =>
      withScope((scope) => {
        const fileName = `/import-${++this.fileCounter}.stl`;
        oc.FS.writeFile(fileName, data);
        try {
          const raw = scope.track(new oc.TopoDS_Shape());
          const okRead = scope.track(new oc.StlAPI_Reader()).Read(raw, fileName);
          if (!okRead || raw.IsNull()) throw new KernelError('Ce fichier n’est pas un fichier STL lisible.');
          // Triangles → coque cousue → solides fermés, triangles coplanaires réunis.
          const solids = this.solidsFromSurfaces(scope, raw, true, 'Le maillage STL');
          if (solids.length === 0) throw new KernelError('Le fichier STL ne forme pas de volume fermé (maillage troué ou seulement des surfaces).');
          return { solids, productNames: [] };
        } finally {
          try {
            oc.FS.unlink(fileName);
          } catch {
            // ignoré
          }
        }
      }),
    );
  }

  /**
   * Volumes fermés reconstitués à partir de surfaces (triangles d'un STL, coques d'un STEP
   * surfacique) : couture des faces, refus s'il reste des bords libres (trous), puis chaque coque
   * fermée devient un solide ; `unify` réunit les faces coplanaires (triangles d'un STL).
   */
  private solidsFromSurfaces(scope: Scope, raw: TopoDS_Shape, unify: boolean, what: string): OcctShape[] {
    const oc = this.oc;
    const sewing = scope.track(new oc.BRepBuilderAPI_Sewing(1e-4, true, true, true, false));
    sewing.Load(raw);
    sewing.Perform(scope.track(new oc.Message_ProgressRange()));
    // Arêtes libres (bordées d'une seule face) : la surface a des trous, pas de volume fermé.
    const free = sewing.NbFreeEdges();
    if (free > 0) throw new KernelError(`${what} est troué (${free} bord${free > 1 ? 's' : ''} ouvert${free > 1 ? 's' : ''}) : il ne forme pas un volume fermé. Réparez-le dans un autre logiciel avant de l’importer.`);
    const sewed = scope.track(sewing.SewedShape());
    const fix = scope.track(new oc.ShapeFix_Solid());
    const solids: OcctShape[] = [];
    for (const shell of this.explore(sewed, 'shell')) {
      scope.track(shell);
      let solid: TopoDS_Shape = scope.track(fix.SolidFromShell(oc.TopoDS.Shell(shell)));
      if (unify) {
        const u = scope.track(new oc.ShapeUpgrade_UnifySameDomain(solid, true, true, false));
        u.Build();
        solid = u.Shape();
      } else solid = solid.Oriented(solid.Orientation());
      const s = new OcctShape(solid, this.taggedFaces(solid));
      const a = this.analyze(s);
      if (a.solidCount > 0 && a.volume > 0 && a.valid) solids.push(s);
      else this.dispose(s);
    }
    return solids;
  }

  readStep(data: Uint8Array): StepReadResult {
    const oc = this.oc;
    return this.guard('lecture STEP', () =>
      withScope((scope) => {
        const fileName = `/import-${++this.fileCounter}.step`;
        oc.FS.writeFile(fileName, data);
        try {
          oc.Interface_Static.SetCVal('xstep.cascade.unit', 'MM');
          const reader = scope.track(new oc.STEPControl_Reader());
          const status = reader.ReadFile(fileName);
          if (status !== oc.IFSelect_ReturnStatus.IFSelect_RetDone) {
            throw new KernelError("Ce fichier n’est pas un fichier STEP lisible.");
          }
          reader.TransferRoots(scope.track(new oc.Message_ProgressRange()));
          const shape = scope.track(reader.OneShape());
          let solids = this.explore(shape, 'solid').map((s) => new OcctShape(s, this.taggedFaces(s)));
          // STEP surfacique (coques sans solide déclaré, exports de certains logiciels) : les
          // coques fermées sont réunies en volumes (le lecteur répare déjà les petits défauts).
          if (solids.length === 0) {
            const faces = this.explore(shape, 'face');
            faces.forEach((f) => f.delete());
            if (faces.length > 0) solids = this.solidsFromSurfaces(scope, shape, false, 'Le modèle surfacique');
          }
          if (solids.length === 0) {
            throw new KernelError('Le fichier STEP ne contient aucun solide fermé (seulement des surfaces ou des courbes).');
          }
          return { solids, productNames: [] };
        } finally {
          try {
            oc.FS.unlink(fileName);
          } catch {
            // ignoré
          }
        }
      }),
    );
  }

  tagImported(solid: KernelShape, featureId: Id): KernelShape {
    const src = asOcct(solid);
    return this.guard('solide importé', () => {
      const shape = src.shape.Oriented(src.shape.Orientation());
      const faces = this.taggedFaces(shape);
      faces.forEach((f, index) => addTags(f.tags, [{ featureId, role: 'imported', index }]));
      return new OcctShape(shape, faces);
    });
  }

  /**
   * Boîte englobante exacte (celle de `BRepBndLib.AddOptimal`), sans la calculer sur chaque face :
   * la boîte exacte d'une face en surface gauche (B-spline) coûte plusieurs millisecondes, celle
   * qui ne fait que contenir ses pôles presque rien. Sur chacun des six côtés, les faces sont
   * prises par boîte large décroissante ; on s'arrête dès qu'une boîte large ne dépasse plus le
   * meilleur bord exact trouvé : aucune face restante ne peut le repousser. Seules les faces
   * proches des bords de la pièce sont ainsi calculées exactement.
   */
  private exactBounds(scope: Scope, shape: TopoDS_Shape): { min: Vec3; max: Vec3 } | null {
    const oc = this.oc;
    const types = oc.TopAbs_ShapeEnum;
    const corners = (box: Bnd_Box): number[] | null =>
      box.IsVoid() ? null : [box.GetXMin(), box.GetYMin(), box.GetZMin(), box.GetXMax(), box.GetYMax(), box.GetZMax()];
    const faces = this.explore(shape, 'face').map((face) => scope.track(face));
    const exact = new Map<number, number[] | null>();
    const exactOf = (i: number): number[] | null => {
      if (!exact.has(i)) {
        const box = scope.track(new oc.Bnd_Box());
        oc.BRepBndLib.AddOptimal(faces[i]!, box, false, false);
        exact.set(i, corners(box));
      }
      return exact.get(i)!;
    };
    // Boîte large d'une face B-spline : pôles du morceau de surface que la face occupe (la surface
    // est contenue dans l'enveloppe de ses pôles). Les autres faces (plans, cônes…) : boîte exacte,
    // bon marché. `BRepBndLib.Add` ne convient pas : il prend la surface entière, pas la face.
    const loose = faces.map((face, i) => {
      const f = scope.track(oc.TopoDS.Face(face));
      const adaptor = scope.track(new oc.BRepAdaptor_Surface(f, true));
      if (adaptor.GetType() !== oc.GeomAbs_SurfaceType.GeomAbs_BSplineSurface) return exactOf(i);
      try {
        const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
        const u0 = adaptor.FirstUParameter(), u1 = adaptor.LastUParameter();
        const v0 = adaptor.FirstVParameter(), v1 = adaptor.LastVParameter();
        const uv = oc.BRepTools.UVBounds(f, 0, 0, 0, 0);
        const ua = clamp(uv.UMin, u0, u1), ub = clamp(uv.UMax, u0, u1);
        const va = clamp(uv.VMin, v0, v1), vb = clamp(uv.VMax, v0, v1);
        const whole = scope.track(adaptor.BSpline());
        const piece = ub - ua > 1e-9 && vb - va > 1e-9 ? scope.track(oc.GeomConvert.SplitBSplineSurface(whole, ua, ub, va, vb, 1e-9, true, true)) : whole;
        const c = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
        for (let a = 1; a <= piece.NbUPoles(); a++)
          for (let b = 1; b <= piece.NbVPoles(); b++) {
            const q = piece.Pole(a, b);
            const xyz = [q.X(), q.Y(), q.Z()];
            q.delete();
            for (let k = 0; k < 3; k++) {
              c[k] = Math.min(c[k]!, xyz[k]!);
              c[k + 3] = Math.max(c[k + 3]!, xyz[k]!);
            }
          }
        return c.every((v) => Number.isFinite(v)) ? c : exactOf(i);
      } catch {
        return exactOf(i);
      }
    });
    // Côté k : 0-2 minimums x, y, z, 3-5 maximums ; comparés en « plus loin = plus grand ».
    const far = (c: number[], k: number) => (k < 3 ? -c[k]! : c[k]!);
    const bound: number[] = [];
    const order = faces.map((_f, i) => i).filter((i) => loose[i]);
    for (let k = 0; k < 6; k++) {
      order.sort((a, b) => far(loose[b]!, k) - far(loose[a]!, k));
      let best = -Infinity;
      for (const i of order) {
        if (far(loose[i]!, k) + 1e-6 <= best) break;
        const c = exactOf(i);
        if (c) best = Math.max(best, far(c, k));
      }
      bound.push(k < 3 ? -best : best);
    }
    // Arêtes et sommets hors de toute face (filaires) : rares, ajoutés tels quels.
    const extra = scope.track(new oc.Bnd_Box());
    for (const [kind, avoid] of [
      [types.TopAbs_EDGE, types.TopAbs_FACE],
      [types.TopAbs_VERTEX, types.TopAbs_EDGE],
    ] as const) {
      const ex = scope.track(new oc.TopExp_Explorer(shape, kind, avoid));
      for (; ex.More(); ex.Next()) oc.BRepBndLib.AddOptimal(scope.track(ex.Current()), extra, false, false);
    }
    const free = corners(extra);
    const found = bound.every((v) => Number.isFinite(v));
    if (!found && !free) return null;
    const merged = found ? bound : free!;
    if (found && free) for (let k = 0; k < 6; k++) merged[k] = k < 3 ? Math.min(merged[k]!, free[k]!) : Math.max(merged[k]!, free[k]!);
    return { min: { x: merged[0]!, y: merged[1]!, z: merged[2]! }, max: { x: merged[3]!, y: merged[4]!, z: merged[5]! } };
  }

  analyze(shapeIn: KernelShape): ShapeAnalysis {
    const { shape } = asOcct(shapeIn);
    const oc = this.oc;
    return this.guard('analyse', () =>
      withScope((scope) => {
        const vp = scope.track(new oc.GProp_GProps());
        this.volumeProps(shape, vp);
        const bbox = this.exactBounds(scope, shape);
        const solids = this.explore(shape, 'solid');
        for (const s of solids) s.delete();
        const volume = vp.Mass();
        let centroid: Vec3 | null = null;
        let inertia: number[] | null = null;
        if (volume > 1e-12) {
          const c = scope.track(vp.CentreOfMass());
          centroid = { x: c.X(), y: c.Y(), z: c.Z() };
          // Moments autour de six axes passant par le centre de gravité : X, Y, Z et trois
          // diagonales ; nᵀ J n = moment autour de n donne les termes croisés de la matrice J.
          const about = (x: number, y: number, z: number) => {
            const ax = scope.track(new oc.gp_Ax1(this.pnt(scope, { x: c.X(), y: c.Y(), z: c.Z() }), this.dir(scope, { x, y, z })));
            return vp.MomentOfInertia(ax);
          };
          const xx = about(1, 0, 0);
          const yy = about(0, 1, 0);
          const zz = about(0, 0, 1);
          const xy = about(1, 1, 0) - (xx + yy) / 2;
          const xz = about(1, 0, 1) - (xx + zz) / 2;
          const yz = about(0, 1, 1) - (yy + zz) / 2;
          inertia = [xx, xy, xz, xy, yy, yz, xz, yz, zz];
        }
        return { volume, bbox, solidCount: solids.length, valid: this.isValid(shape), centroid, inertia };
      }),
    );
  }

  hiddenLineViews(shapeIn: KernelShape, views: readonly { u: Vec3; toViewer: Vec3 }[]): { a: { x: number; y: number }; b: { x: number; y: number }; hidden: boolean }[][] {
    const { shape } = asOcct(shapeIn);
    const oc = this.oc;
    return this.guard('mise en plan', () =>
      withScope((scope) =>
        views.map((view) => {
          const algo = scope.track(new oc.HLRBRep_Algo());
          algo.Add(shape, 0);
          const ax2 = scope.track(new oc.gp_Ax2(this.pnt(scope, { x: 0, y: 0, z: 0 }), this.dir(scope, view.toViewer), this.dir(scope, view.u)));
          algo.Projector(scope.track(new oc.HLRAlgo_Projector(ax2)));
          algo.Update();
          algo.Hide();
          const hlr = scope.track(new oc.HLRBRep_HLRToShape(algo));
          const lines: { a: { x: number; y: number }; b: { x: number; y: number }; hidden: boolean }[] = [];
          const add = (compound: TopoDS_Shape, hidden: boolean) => {
            scope.track(compound);
            if (compound.IsNull()) return;
            for (const e of this.explore(compound, 'edge')) {
              scope.track(e);
              const edge = oc.TopoDS.Edge(e);
              const curve = scope.track(new oc.BRepAdaptor_Curve(edge));
              const t0 = curve.FirstParameter();
              const t1 = curve.LastParameter();
              // Segments : leurs extrémités ; courbes : découpées en petits segments.
              let n = 1;
              if (curve.GetType() !== oc.GeomAbs_CurveType.GeomAbs_Line) {
                const props = scope.track(new oc.GProp_GProps());
                oc.BRepGProp.LinearProperties(edge, props, false, false);
                n = Math.min(200, Math.max(8, Math.ceil(props.Mass() / 0.5)));
              }
              let prev: { x: number; y: number } | null = null;
              for (let i = 0; i <= n; i++) {
                const p = scope.track(curve.Value(t0 + ((t1 - t0) * i) / n));
                const q = { x: p.X(), y: p.Y() };
                if (prev) lines.push({ a: prev, b: q, hidden });
                prev = q;
              }
            }
          };
          add(hlr.VCompound(), false);
          add(hlr.OutLineVCompound(), false);
          add(hlr.RgNLineVCompound(), false);
          add(hlr.HCompound(), true);
          add(hlr.OutLineHCompound(), true);
          return lines;
        }),
      ),
    );
  }

  volumeOf(shapeIn: KernelShape): { volume: number; solidCount: number } {
    const { shape } = asOcct(shapeIn);
    const oc = this.oc;
    return this.guard('analyse', () =>
      withScope((scope) => {
        const vp = scope.track(new oc.GProp_GProps());
        this.volumeProps(shape, vp);
        const solids = this.explore(shape, 'solid');
        for (const s of solids) s.delete();
        return { volume: vp.Mass(), solidCount: solids.length };
      }),
    );
  }

  findFacePlane(shapeIn: KernelShape, ref: FaceRef): FacePlaneLookup {
    const src = asOcct(shapeIn);
    const matches = src.faces.filter((f) => f.tags.some((t) => sameFaceTag(t, ref)));
    if (matches.length === 0) return { status: 'lost' };
    return this.guard('recherche de face', () =>
      withScope((scope) => {
        const planes: { origin: Vec3; normal: Vec3 }[] = [];
        for (const m of matches) {
          const info = this.surfaceInfo(scope, m.face);
          if (info.surface !== 'plane' || !info.plane) return { status: 'not-planar' as const };
          planes.push(info.plane);
        }
        const first = planes[0]!;
        for (const p of planes.slice(1)) {
          const sameNormal = length3(sub3(p.normal, first.normal)) < PLANE_TOL;
          const samePlane = Math.abs(dot3(sub3(p.origin, first.origin), first.normal)) < PLANE_TOL;
          if (!sameNormal || !samePlane) return { status: 'ambiguous' as const };
        }
        // Repère de référence : point du plan le plus proche de l'origine du modèle.
        const d = dot3(first.origin, first.normal);
        return { status: 'found' as const, origin: scale3(first.normal, d), normal: first.normal, faceCount: planes.length };
      }),
    );
  }

  /** Arêtes communes aux faces désignées par une référence d'arête (vide si introuvable). */
  /** Face portant l'étiquette `tag` et bordée par l'arête `edge`. */
  /** Tolérance (mm) pour retrouver une arête par sa position. */
  private static readonly PROBE_TOLERANCE = 1e-3;

  /** Position d'une arête : début, milieu, fin (paramètres), longueur, et un point de `face`. */
  private probeOf(scope: Scope, edge: TopoDS_Edge, face: TopoDS_Face | null): EdgeProbe {
    const oc = this.oc;
    const curve = scope.track(new oc.BRepAdaptor_Curve(edge));
    const a = curve.FirstParameter();
    const b = curve.LastParameter();
    const points = [a, (a + b) / 2, b].map((u) => {
      const q = scope.track(curve.Value(u));
      return { x: q.X(), y: q.Y(), z: q.Z() };
    });
    const props = scope.track(new oc.GProp_GProps());
    oc.BRepGProp.LinearProperties(edge, props, false, false);
    const probe: EdgeProbe = { points, length: props.Mass() };
    if (face) {
      const surface = scope.track(new oc.BRepAdaptor_Surface(face, true));
      const uv = oc.BRepTools.UVBounds(face, 0, 0, 0, 0);
      const q = scope.track(surface.Value((uv.UMin + uv.UMax) / 2, (uv.VMin + uv.VMax) / 2));
      probe.face = { x: q.X(), y: q.Y(), z: q.Z() };
    }
    return probe;
  }

  private distanceTo(scope: Scope, point: Vec3, shape: TopoDS_Shape): number {
    const vertex = scope.track(scope.track(new this.oc.BRepBuilderAPI_MakeVertex(this.pnt(scope, point))).Vertex());
    const d = scope.track(new this.oc.BRepExtrema_DistShapeShape(vertex, shape));
    return d.IsDone() && d.NbSolution() > 0 ? d.Value() : Infinity;
  }

  /** Arête de `shape` qui passe par tous les points de la sonde et a sa longueur (null : aucune). */
  private edgeAtProbe(scope: Scope, shape: OcctShape, probe: EdgeProbe): TopoDS_Edge | null {
    const oc = this.oc;
    const tol = OcctKernel.PROBE_TOLERANCE;
    for (const edge of this.uniqueEdges(shape.shape)) {
      scope.track(edge);
      const box = scope.track(new oc.Bnd_Box());
      oc.BRepBndLib.Add(edge, box, false);
      box.Enlarge(tol);
      if (probe.points.some((p) => box.IsOut(this.pnt(scope, p)))) continue;
      const props = scope.track(new oc.GProp_GProps());
      oc.BRepGProp.LinearProperties(edge, props, false, false);
      if (Math.abs(props.Mass() - probe.length) > Math.max(tol, probe.length * 1e-4)) continue;
      if (probe.points.every((p) => this.distanceTo(scope, p, edge) < tol)) return edge;
    }
    return null;
  }

  /** Face de `shape` bordée par `edge` la plus proche de `point`. */
  private nearestFaceAlong(scope: Scope, shape: OcctShape, edge: TopoDS_Edge, point: Vec3): TopoDS_Face | null {
    let best: { face: TopoDS_Face; d: number } | null = null;
    for (const f of shape.faces) {
      const borders = this.explore(f.face, 'edge').map((e) => scope.track(e));
      if (!borders.some((e) => e.IsSame(edge))) continue;
      const d = this.distanceTo(scope, point, f.face);
      if (!best || d < best.d) best = { face: scope.track(this.oc.TopoDS.Face(f.face)), d };
    }
    return best?.face ?? null;
  }

  private faceAlong(scope: Scope, shape: OcctShape, tag: FaceRef, edge: TopoDS_Edge): TopoDS_Face | null {
    for (const f of shape.faces) {
      if (!f.tags.some((t) => sameFaceTag(t, tag))) continue;
      for (const e of this.explore(f.face, 'edge')) {
        scope.track(e);
        if (e.IsSame(edge)) return scope.track(this.oc.TopoDS.Face(f.face));
      }
    }
    return null;
  }

  private edgesForRef(scope: Scope, shape: OcctShape, ref: EdgeRef): TopoDS_Edge[] {
    const facesA = shape.faces.filter((f) => f.tags.some((t) => sameFaceTag(t, ref.faces[0])));
    const facesB = shape.faces.filter((f) => f.tags.some((t) => sameFaceTag(t, ref.faces[1])));
    if (facesA.length === 0 || facesB.length === 0) return [];
    const edgesB = facesB.flatMap((f) => this.explore(f.face, 'edge').map((e) => scope.track(e)));
    const out: TopoDS_Edge[] = [];
    for (const fa of facesA) {
      for (const e of this.explore(fa.face, 'edge')) {
        scope.track(e);
        if (edgesB.some((b) => b.IsSame(e)) && !out.some((o) => o.IsSame(e))) out.push(scope.track(this.oc.TopoDS.Edge(e)));
      }
    }
    return out;
  }

  transformed(shapeIn: KernelShape, m: readonly number[], retag?: CopyTag): KernelShape {
    const base = asOcct(shapeIn);
    const oc = this.oc;
    return this.guard('placement', () =>
      withScope((scope) => {
        const trsf = scope.track(new oc.gp_Trsf());
        // gp_Trsf attend la matrice 3 × 4 par lignes.
        trsf.SetValues(m[0]!, m[4]!, m[8]!, m[12]!, m[1]!, m[5]!, m[9]!, m[13]!, m[2]!, m[6]!, m[10]!, m[14]!);
        return this.copyWith(scope, base, trsf, retag);
      }),
    );
  }

  mirrored(shapeIn: KernelShape, origin: Vec3, normal: Vec3, retag?: CopyTag): KernelShape {
    const base = asOcct(shapeIn);
    const oc = this.oc;
    return this.guard('symétrie', () =>
      withScope((scope) => {
        const trsf = scope.track(new oc.gp_Trsf());
        trsf.SetMirror(scope.track(new oc.gp_Ax2(this.pnt(scope, origin), this.dir(scope, normal))));
        return this.copyWith(scope, base, trsf, retag);
      }),
    );
  }

  /**
   * Copie transformée d'une forme. Avec `retag`, la copie garde la topologie de l'original, dans
   * le même ordre : chaque face copiée reçoit l'étiquette d'origine réécrite au nom de la copie.
   */
  private copyWith(scope: Scope, base: OcctShape, trsf: InstanceType<OpenCascadeInstance['gp_Trsf']>, retag?: CopyTag): OcctShape {
    const op = scope.track(new this.oc.BRepBuilderAPI_Transform(base.shape, trsf, true, false));
    if (!op.IsDone()) throw new KernelError('La copie n’a pas pu être placée.');
    const shape = op.Shape();
    const faces = this.taggedFaces(shape);
    if (retag) {
      const originals = this.explore(base.shape, 'face');
      originals.forEach((orig, i) => {
        const k = this.indexOfFace(base.faces, orig);
        const target = faces[i];
        if (k >= 0 && target) addTags(target.tags, base.faces[k]!.tags.map((t) => copyTag(t, retag)));
        orig.delete();
      });
    }
    return new OcctShape(shape, faces);
  }

  edgeCurves(shapeIn: KernelShape, ref: EdgeRef): EdgeCurve[] {
    const shape = asOcct(shapeIn);
    const oc = this.oc;
    return this.guard('lecture d’arête', () =>
      withScope((scope) =>
        this.edgesForRef(scope, shape, ref).map((edge): EdgeCurve => {
          const adaptor = scope.track(new oc.BRepAdaptor_Curve(edge));
          const type = adaptor.GetType();
          const pm = scope.track(adaptor.Value((adaptor.FirstParameter() + adaptor.LastParameter()) / 2));
          const mid = { x: pm.X(), y: pm.Y(), z: pm.Z() };
          // Points le long de l'arête (courbes reprises en spline : arcs vus de biais, courbes libres).
          const samples = (n: number) => {
            const [t0, t1] = [adaptor.FirstParameter(), adaptor.LastParameter()];
            return Array.from({ length: n + 1 }, (_v, i) => {
              const q = scope.track(adaptor.Value(t0 + ((t1 - t0) * i) / n));
              return { x: q.X(), y: q.Y(), z: q.Z() };
            });
          };
          if (type === oc.GeomAbs_CurveType.GeomAbs_Line) {
            const p0 = scope.track(adaptor.Value(adaptor.FirstParameter()));
            const p1 = scope.track(adaptor.Value(adaptor.LastParameter()));
            return { kind: 'line', start: { x: p0.X(), y: p0.Y(), z: p0.Z() }, end: { x: p1.X(), y: p1.Y(), z: p1.Z() }, mid };
          }
          if (type === oc.GeomAbs_CurveType.GeomAbs_Circle) {
            const circ = scope.track(adaptor.Circle());
            const loc = scope.track(circ.Location());
            const d = scope.track(scope.track(circ.Axis()).Direction());
            const p0 = scope.track(adaptor.Value(adaptor.FirstParameter()));
            const p1 = scope.track(adaptor.Value(adaptor.LastParameter()));
            return {
              kind: 'circle',
              center: { x: loc.X(), y: loc.Y(), z: loc.Z() },
              axis: { x: d.X(), y: d.Y(), z: d.Z() },
              radius: circ.Radius(),
              mid,
              start: { x: p0.X(), y: p0.Y(), z: p0.Z() },
              end: { x: p1.X(), y: p1.Y(), z: p1.Z() },
              samples: samples(EDGE_SAMPLES),
            };
          }
          return { kind: 'other', mid, samples: samples(EDGE_SAMPLES) };
        }),
      ),
    );
  }

  blend(baseIn: KernelShape, request: BlendRequest): BlendResult {
    const base = asOcct(baseIn);
    const oc = this.oc;
    try {
      return withScope((scope) => {
        const resolved = request.edges.map((ref) => this.edgesForRef(scope, base, ref));
        const probes = request.probes ?? [];
        const located = probes.map((probe) => this.edgeAtProbe(scope, base, probe));
        const missing = [
          ...resolved.flatMap((edges, i) => (edges.length === 0 ? [i] : [])),
          ...(request.skipMissing ? [] : located.flatMap((e, i) => (e ? [] : [request.edges.length + i]))),
        ];
        if (missing.length > 0) return { status: 'edges-lost', missing };
        const asymmetric = request.kind === 'chamfer' && (request.size2 !== undefined || request.angle !== undefined);
        const mk = scope.track(request.kind === 'fillet' ? new oc.BRepFilletAPI_MakeFillet(base.shape) : new oc.BRepFilletAPI_MakeChamfer(base.shape));
        // Chaque arête avec son rang (étiquette des faces créées) et, en dissymétrique, la face où
        // se mesure la première longueur.
        const jobs: { edge: TopoDS_Edge; index: number; face: TopoDS_Face | null }[] = [];
        resolved.forEach((edges, index) => {
          for (const e of edges) {
            if (jobs.some((j) => j.edge.IsSame(e))) continue;
            const ref = request.edges[index]!;
            jobs.push({ edge: e, index, face: asymmetric ? this.faceAlong(scope, base, ref.faces[request.flip ? 1 : 0], e) : null });
          }
        });
        located.forEach((e, i) => {
          if (!e || jobs.some((j) => j.edge.IsSame(e))) return;
          const at = probes[i]!.face;
          jobs.push({ edge: e, index: request.edges.length + i, face: asymmetric && at ? this.nearestFaceAlong(scope, base, e, at) : null });
        });
        const added: TopoDS_Edge[] = [];
        for (const job of jobs) {
          if (asymmetric) {
            if (!job.face) continue;
            const chamfer = mk as BRepFilletAPI_MakeChamfer;
            if (request.angle !== undefined) chamfer.AddDA(request.size, (request.angle * Math.PI) / 180, job.edge, job.face);
            else chamfer.Add(request.size, request.size2!, job.edge, job.face);
          } else mk.Add(request.size, job.edge);
          added.push(job.edge);
        }
        // Position des arêtes désignées par référence, prise avant l'arrondi (elles disparaissent).
        const own = jobs.filter((j) => j.index < request.edges.length).map((j) => this.probeOf(scope, j.edge, j.face));
        if (added.length === 0) {
          // Aucune des arêtes repérées par position n'existe (exemplaires hors de la pièce).
          if (resolved.length === 0 && probes.length > 0 && located.every((e) => !e)) return { status: 'edges-lost', missing: probes.map((_p, i) => i) };
          return { status: 'failed', detail: 'Aucune arête utilisable.' };
        }
        mk.Build(scope.track(new oc.Message_ProgressRange()));
        if (!mk.IsDone()) return { status: 'failed', detail: 'Construction impossible avec cette valeur.' };
        const result = mk.Shape();
        const faces = this.taggedFaces(result);
        for (const tf of base.faces) {
          if (tf.tags.length === 0 || mk.IsDeleted(tf.face)) continue;
          const modified = this.listToArray(scope.track(mk.Modified(tf.face)));
          if (modified.length === 0) {
            const i = this.indexOfFace(faces, tf.face);
            if (i >= 0) addTags(faces[i]!.tags, tf.tags);
          } else {
            for (const m of modified) {
              scope.track(m);
              const i = this.indexOfFace(faces, m);
              if (i >= 0) addTags(faces[i]!.tags, tf.tags);
            }
          }
        }
        for (const job of jobs) {
          for (const g of this.listToArray(scope.track(mk.Generated(job.edge)))) {
            scope.track(g);
            const i = this.indexOfFace(faces, g);
            if (i >= 0) addTags(faces[i]!.tags, [{ featureId: request.featureId, role: 'blend', index: job.index }]);
          }
        }
        return { status: 'ok', shape: new OcctShape(result, faces), probes: own, found: located.filter(Boolean).length };
      });
    } catch (err) {
      const e = this.toKernelError(request.kind === 'fillet' ? 'congé' : 'chanfrein', err);
      return { status: 'failed', detail: [e.message, e.detail].filter(Boolean).join(' — ') };
    }
  }

  shell(baseIn: KernelShape, request: ShellRequest): ShellResult {
    const base = asOcct(baseIn);
    if (!(request.thickness > 0)) return { status: 'failed', detail: 'L’épaisseur doit être positive.' };
    const resolved = request.open.map((ref) => base.faces.filter((f) => f.tags.some((t) => sameFaceTag(t, ref))));
    const missing = resolved.flatMap((faces, i) => (faces.length === 0 ? [i] : []));
    if (missing.length > 0) return { status: 'faces-lost', missing };
    const added: TaggedFace[] = [];
    for (const faces of resolved) for (const f of faces) if (!added.includes(f)) added.push(f);
    // Réglages du décalage. Coins vifs (jointures « intersection »), en intersectant toutes les faces
    // décalées entre elles : plus sûr et souvent bien plus rapide que l'intersection entre voisines,
    // qui peut tourner une minute avant d'échouer (coupes en biais de surfaces de révolution).
    // Vers l'intérieur, les jointures en arc ne changent la paroi qu'aux arêtes rentrantes
    // (épaisseur constante) : elles passent avant l'intersection entre voisines, dernier recours.
    const attempts: { arc: boolean; complete: boolean }[] = [
      { arc: false, complete: true },
      ...(request.outward ? [] : [{ arc: true, complete: true }]),
      { arc: false, complete: false },
    ];
    // Volume attendu d'une paroi : surface (hors faces ouvertes) × épaisseur, à un facteur près.
    const expected = (this.areaOf(base.shape) - added.reduce((a, f) => a + this.areaOf(f.face), 0)) * request.thickness;
    const baseVolume = Math.abs(this.volumeOf(base).volume);
    let detail = 'Construction impossible avec cette épaisseur.';
    for (const attempt of attempts) {
      try {
        const r = this.shellAttempt(base, added, request, attempt.arc, attempt.complete);
        if (r.status !== 'ok') {
          detail = r.detail;
          continue;
        }
        const { volume, solidCount } = this.volumeOf(r.shape);
        const v = Math.abs(volume);
        const ratio = expected > 0 ? v / expected : 1;
        // Vers l'intérieur, la coque est prise dans la pièce : elle doit lui retirer de la matière.
        const nested = request.outward || v < baseVolume * 0.999;
        if (solidCount === 1 && nested && ratio > 0.25 && ratio < 2.5 && this.isValid(asOcct(r.shape).shape)) return r;
        this.dispose(r.shape);
        detail = 'Le décalage des faces donne un volume incohérent.';
      } catch (err) {
        const e = this.toKernelError('coque', err);
        detail = [e.message, e.detail].filter(Boolean).join(' — ');
      }
    }
    return { status: 'failed', detail };
  }

  private areaOf(shape: TopoDS_Shape): number {
    return withScope((scope) => {
      const p = scope.track(new this.oc.GProp_GProps());
      this.surfaceProps(shape, p);
      return p.Mass();
    });
  }

  private shellAttempt(
    base: OcctShape,
    added: TaggedFace[],
    request: ShellRequest,
    arc: boolean,
    complete: boolean,
  ): { status: 'ok'; shape: KernelShape } | { status: 'failed'; detail: string } {
    const oc = this.oc;
    return withScope((scope) => {
      const list = scope.track(new oc.NCollection_List_TopoDS_Shape());
      for (const f of added) list.Append(f.face);
      const mk = scope.track(new oc.BRepOffsetAPI_MakeThickSolid());
      mk.MakeThickSolidByJoin(
        base.shape,
        list,
        request.outward ? request.thickness : -request.thickness,
        1e-3,
        oc.BRepOffset_Mode.BRepOffset_Skin,
        complete,
        false,
        arc ? oc.GeomAbs_JoinType.GeomAbs_Arc : oc.GeomAbs_JoinType.GeomAbs_Intersection,
      );
      if (!mk.IsDone()) return { status: 'failed', detail: 'Construction impossible avec cette épaisseur.' };
      let result = mk.Shape();
      // Le moteur rend parfois une simple enveloppe fermée : on la referme en solide.
      if (this.explore(result, 'solid').length === 0) {
        const shells = this.explore(result, 'shell');
        if (shells.length !== 1) return { status: 'failed', detail: 'Le décalage n’a pas donné un volume fermé.' };
        scope.track(result);
        result = scope.track(new oc.ShapeFix_Solid()).SolidFromShell(oc.TopoDS.Shell(shells[0]!));
      }
      if (added.length === 0) {
        // Sans face ouverte, le moteur rend le volume décalé (intérieur ou agrandi) : la pièce
        // creuse fermée s'obtient en le retirant de la pièce (ou la pièce du volume agrandi).
        const offsetFaces = this.taggedFaces(result);
        offsetFaces.forEach((f, index) => addTags(f.tags, [{ featureId: request.featureId, role: 'side', entityId: request.outward ? 'outer' : 'inner', index }]));
        const tool = new OcctShape(result, offsetFaces);
        try {
          const closed = request.outward ? this.boolean('cut', tool, base) : this.boolean('cut', base, tool);
          return { status: 'ok', shape: closed };
        } finally {
          this.dispose(tool);
        }
      }
      const faces = this.taggedFaces(result);
      base.faces.forEach((tf, index) => {
        if (tf.tags.length === 0) return;
        // Faces d'origine conservées (ou modifiées) : mêmes étiquettes.
        if (!mk.IsDeleted(tf.face)) {
          const modified = this.listToArray(scope.track(mk.Modified(tf.face)));
          const targets = modified.length === 0 ? [tf.face] : modified.map((m) => scope.track(m));
          for (const m of targets) {
            const i = this.indexOfFace(faces, m);
            if (i >= 0) addTags(faces[i]!.tags, tf.tags);
          }
        }
        // Faces de la paroi intérieure, engendrées par le décalage de la face d'origine.
        for (const g of this.listToArray(scope.track(mk.Generated(tf.face)))) {
          scope.track(g);
          const i = this.indexOfFace(faces, g);
          if (i >= 0 && faces[i]!.tags.length === 0) addTags(faces[i]!.tags, [{ featureId: request.featureId, role: 'side', entityId: 'inner', index }]);
        }
      });
      // Faces restantes sans étiquette (jointures) : rattachées à la coque.
      faces.forEach((f, k) => {
        if (f.tags.length === 0) addTags(f.tags, [{ featureId: request.featureId, role: 'side', entityId: 'join', index: k }]);
      });
      return { status: 'ok', shape: new OcctShape(result, faces) };
    });
  }

  thicken(baseIn: KernelShape, request: ThickenRequest): { status: 'ok'; shape: KernelShape } | { status: 'failed'; detail: string } {
    const base = asOcct(baseIn);
    const oc = this.oc;
    if (!(Math.abs(request.distance) > 0)) return { status: 'failed', detail: 'Le décalage doit être non nul.' };
    try {
      return withScope((scope) => {
        const mk = scope.track(new oc.BRepOffsetAPI_MakeThickSolid());
        const none = scope.track(new oc.NCollection_List_TopoDS_Shape());
        // Sans face ouverte, le moteur rend le solide décalé de `distance` (agrandi ou réduit).
        mk.MakeThickSolidByJoin(
          base.shape,
          none,
          request.distance,
          1e-3,
          oc.BRepOffset_Mode.BRepOffset_Skin,
          false,
          false,
          request.corners === 'round' ? oc.GeomAbs_JoinType.GeomAbs_Arc : oc.GeomAbs_JoinType.GeomAbs_Intersection,
        );
        if (!mk.IsDone()) return { status: 'failed', detail: 'Décalage impossible avec cette épaisseur.' };
        let result = mk.Shape();
        // Le moteur rend parfois une simple enveloppe (coque fermée) : on la referme en solide.
        if (this.explore(result, 'solid').length === 0) {
          const shells = this.explore(result, 'shell');
          if (shells.length !== 1) return { status: 'failed', detail: 'Le décalage n’a pas donné un volume fermé.' };
          const fix = scope.track(new oc.ShapeFix_Solid());
          scope.track(result);
          result = fix.SolidFromShell(oc.TopoDS.Shell(shells[0]!));
        }
        const faces = this.taggedFaces(result);
        base.faces.forEach((tf) => {
          if (tf.tags.length === 0) return;
          const targets = [...this.listToArray(scope.track(mk.Generated(tf.face))), ...this.listToArray(scope.track(mk.Modified(tf.face)))];
          for (const g of targets) {
            scope.track(g);
            const i = this.indexOfFace(faces, g);
            if (i >= 0) addTags(faces[i]!.tags, tf.tags);
          }
        });
        // Faces de raccord (coins arrondis) : rattachées à l'étape.
        faces.forEach((f, k) => {
          if (f.tags.length === 0) addTags(f.tags, [{ featureId: request.featureId, role: 'side', entityId: 'join', index: k }]);
        });
        // Vers l'extérieur, le moteur rend un solide retourné (volume négatif) : on le remet à l'endroit.
        const vp = scope.track(new oc.GProp_GProps());
        this.volumeProps(result, vp);
        if (vp.Mass() >= 0) return { status: 'ok' as const, shape: new OcctShape(result, faces) };
        scope.track(result);
        const reversed = result.Reversed();
        const revFaces = this.taggedFaces(reversed);
        for (const f of revFaces) {
          const i = this.indexOfFace(faces, f.face);
          if (i >= 0) addTags(f.tags, faces[i]!.tags);
        }
        return { status: 'ok' as const, shape: new OcctShape(reversed, revFaces) };
      });
    } catch (err) {
      const e = this.toKernelError('épaissir', err);
      return { status: 'failed', detail: [e.message, e.detail].filter(Boolean).join(' — ') };
    }
  }

  draft(baseIn: KernelShape, request: DraftRequest): DraftResult {
    const base = asOcct(baseIn);
    const oc = this.oc;
    try {
      return withScope((scope) => {
        const resolved = request.faces.map((ref) => base.faces.filter((f) => f.tags.some((t) => sameFaceTag(t, ref))));
        const missing = resolved.flatMap((faces, i) => (faces.length === 0 ? [i] : []));
        if (missing.length > 0) return { status: 'faces-lost', missing };
        const mk = scope.track(new oc.BRepOffsetAPI_DraftAngle(base.shape));
        const dir = this.dir(scope, request.direction);
        const neutral = scope.track(new oc.gp_Pln(this.pnt(scope, request.origin), dir));
        const done: TaggedFace[] = [];
        for (let i = 0; i < resolved.length; i++) {
          for (const f of resolved[i]!) {
            if (done.includes(f)) continue;
            done.push(f);
            mk.Add(f.face, dir, (request.angle * Math.PI) / 180, neutral, true);
            if (!mk.AddDone()) return { status: 'failed', detail: 'Cette face ne peut pas être inclinée (elle doit être plane ou cylindrique, et pas parallèle au plan neutre).', face: i };
          }
        }
        mk.Build(scope.track(new oc.Message_ProgressRange()));
        if (!mk.IsDone()) return { status: 'failed', detail: 'Les faces inclinées ne se raccordent pas : essayez un angle plus petit.' };
        const result = mk.Shape();
        const faces = this.taggedFaces(result);
        // Faces d'origine (inclinées ou simplement raccourcies) : mêmes étiquettes.
        for (const tf of base.faces) {
          if (tf.tags.length === 0) continue;
          // Le moteur ne donne pas l'historique « Modified » des faces inclinées : on prend la forme modifiée.
          const m = scope.track(mk.ModifiedShape(tf.face));
          const i = this.indexOfFace(faces, m);
          if (i >= 0) addTags(faces[i]!.tags, tf.tags);
        }
        return { status: 'ok', shape: new OcctShape(result, faces) };
      });
    } catch (err) {
      const e = this.toKernelError('dépouille', err);
      return { status: 'failed', detail: [e.message, e.detail].filter(Boolean).join(' — ') };
    }
  }

  private surfaceInfo(scope: Scope, face: TopoDS_Face): { surface: SurfaceKind; plane?: FaceMeshInfo['plane']; cylinder?: FaceMeshInfo['cylinder']; sphere?: FaceMeshInfo['sphere'] } {
    const oc = this.oc;
    const adaptor = scope.track(new oc.BRepAdaptor_Surface(face, true));
    const type = adaptor.GetType();
    const reversed = face.Orientation() === oc.TopAbs_Orientation.TopAbs_REVERSED;
    const toVec = (p: { X(): number; Y(): number; Z(): number }) => ({ x: p.X(), y: p.Y(), z: p.Z() });
    if (type === oc.GeomAbs_SurfaceType.GeomAbs_Plane) {
      const pln = scope.track(adaptor.Plane());
      const loc = toVec(scope.track(pln.Location()));
      const axis = scope.track(pln.Axis());
      // Normale de la surface : XDir × YDir, soit l'axe du plan, ou son opposé quand le repère est
      // indirect (face copiée par une symétrie).
      const axisDir = toVec(scope.track(axis.Direction()));
      const n = pln.Direct() ? axisDir : scale3(axisDir, -1);
      return { surface: 'plane', plane: { origin: loc, normal: reversed ? scale3(n, -1) : n } };
    }
    if (type === oc.GeomAbs_SurfaceType.GeomAbs_Cylinder) {
      const cyl = scope.track(adaptor.Cylinder());
      const axis = scope.track(cyl.Axis());
      return {
        surface: 'cylinder',
        cylinder: {
          origin: toVec(scope.track(axis.Location())),
          axis: toVec(scope.track(axis.Direction())),
          radius: cyl.Radius(),
        },
      };
    }
    if (type === oc.GeomAbs_SurfaceType.GeomAbs_Sphere) {
      const sph = scope.track(adaptor.Sphere());
      return { surface: 'sphere', sphere: { center: toVec(scope.track(sph.Location())), radius: sph.Radius() } };
    }
    const kinds: Record<string, SurfaceKind> = {
      GeomAbs_Cone: 'cone',
      GeomAbs_Torus: 'torus',
    };
    return { surface: kinds[type] ?? 'other' };
  }

  mesh(shapeIn: KernelShape, options: MeshOptions): MeshData {
    const src = asOcct(shapeIn);
    const oc = this.oc;
    return this.guard('maillage', () =>
      withScope((scope) => {
        const { positions, normals, indices, groups } = this.meshFaces(scope, src, options);

        const faces: FaceMeshInfo[] = [];
        /** Rang de chaque face source (src.faces) dans le tableau `faces` du maillage. */
        const meshIndexOfFace = new Map<TaggedFace, number>();
        for (let g = 0; g < groups.length; g += 3) {
          const start = groups[g]!;
          const count = groups[g + 1]!;
          const faceHash = groups[g + 2]!;
          let tf = src.faces[g / 3];
          if (!tf || tf.hash !== faceHash) tf = src.faces.find((f) => f.hash === faceHash);
          if (!tf) continue;
          meshIndexOfFace.set(tf, faces.length);
          const info = this.surfaceInfo(scope, tf.face);
          const props = scope.track(new oc.GProp_GProps());
          this.surfaceProps(tf.face, props);
          faces.push({ start, count, tags: tf.tags.map((t) => ({ ...t })), area: props.Mass(), ...info });
        }

        const eraw = scope.track(oc.ReplicadEdgeMeshExtractor.extract(src.shape, options.linearDeflection, options.angularDeflection));
        const lPtr = eraw.getLinesPtr();
        const lSize = eraw.getLinesSize();
        const egPtr = eraw.getEdgeGroupsPtr();
        const egSize = eraw.getEdgeGroupsSize();
        const buffer2 = oc.wasmMemory.buffer;
        const edgePositions = new Float32Array(buffer2, lPtr >>> 0, lSize).slice();
        const edgeGroups = new Int32Array(buffer2, egPtr >>> 0, egSize).slice();
        const uniqueEdges = this.uniqueEdges(src.shape);
        for (const e of uniqueEdges) scope.track(e);
        // Empreinte de chaque arête calculée une seule fois (appel au moteur) ; plusieurs arêtes
        // peuvent partager une empreinte, d'où des listes.
        const edgeByHash = new Map<number, TopoDS_Edge>();
        const edgesByHash = new Map<number, TopoDS_Edge[]>();
        for (const e of uniqueEdges) {
          const h = this.hash(e);
          edgeByHash.set(h, e);
          const list = edgesByHash.get(h);
          if (list) list.push(e);
          else edgesByHash.set(h, [e]);
        }
        const edges: EdgeMeshInfo[] = [];
        const meshIndexOfEdge = new Map<TopoDS_Edge, number>();
        for (let g = 0; g < edgeGroups.length; g += 3) {
          const start = edgeGroups[g]!;
          const count = edgeGroups[g + 1]!;
          const edgeHash = edgeGroups[g + 2]!;
          let edge = uniqueEdges[g / 3];
          if (!edge || this.hash(edge) !== edgeHash) edge = edgeByHash.get(edgeHash);
          const info: EdgeMeshInfo = { start, count, faces: [], curve: 'other', length: 0 };
          if (edge) {
            Object.assign(info, this.edgeInfo(scope, edge, edgePositions, start, count));
            meshIndexOfEdge.set(edge, edges.length);
          }
          edges.push(info);
        }
        // Adjacence : faces qui bordent chaque arête (pour désigner une arête par ses deux faces).
        for (const tf of src.faces) {
          const fi = meshIndexOfFace.get(tf);
          if (fi === undefined) continue;
          for (const e of this.explore(tf.face, 'edge')) {
            scope.track(e);
            const h = this.hash(e);
            const match = edgesByHash.get(h)?.find((u) => u.IsSame(e));
            const ei = match ? meshIndexOfEdge.get(match) : undefined;
            if (ei !== undefined && !edges[ei]!.faces.includes(fi)) edges[ei]!.faces.push(fi);
          }
        }
        return { positions, normals, indices, faces, edgePositions, edges };
      }),
    );
  }

  /**
   * Triangles des faces, groupés par face (début, nombre d'indices, empreinte). Avec
   * `options.thread`, les faces de filetage sont maillées à part, plus grossièrement ; la couture
   * avec les autres faces est ensuite refermée (`closeSeam`).
   */
  private meshFaces(scope: Scope, src: OcctShape, options: MeshOptions) {
    const oc = this.oc;
    const extract = (shape: TopoDS_Shape, linear: number, angular: number): FaceMesh => {
      const raw = scope.track(oc.ReplicadMeshExtractor.extract(shape, linear, angular, false));
      const buffer = oc.wasmMemory.buffer;
      return {
        positions: new Float32Array(buffer, raw.getVerticesPtr() >>> 0, raw.getVerticesSize()).slice(),
        normals: new Float32Array(buffer, raw.getNormalsPtr() >>> 0, raw.getNormalsSize()).slice(),
        indices: new Uint32Array(buffer, raw.getTrianglesPtr() >>> 0, raw.getTrianglesSize()).slice(),
        groups: new Int32Array(buffer, raw.getFaceGroupsPtr() >>> 0, raw.getFaceGroupsSize()).slice(),
      };
    };
    const isThread = (f: TaggedFace) => f.tags.some((t) => t.role === 'side' && t.entityId === THREAD_FACE);
    const coarse = options.thread;
    if (!coarse || !src.faces.some(isThread)) return extract(src.shape, options.linearDeflection, options.angularDeflection);
    const builder = scope.track(new oc.TopoDS_Builder());
    const group = (faces: TaggedFace[]) => {
      const compound = scope.track(new oc.TopoDS_Compound());
      builder.MakeCompound(compound);
      for (const f of faces) builder.Add(compound, f.face);
      return compound;
    };
    const others = src.faces.filter((f) => !isThread(f));
    const thread = extract(group(src.faces.filter(isThread)), coarse.linearDeflection, coarse.angularDeflection);
    if (others.length === 0) return thread;
    const rest = extract(group(others), options.linearDeflection, options.angularDeflection);
    closeSeam(rest, thread, 4 * coarse.linearDeflection);
    // Assemblage : sommets décalés, débuts de groupe décalés du nombre d'indices déjà posés.
    const parts = [rest, thread];
    const total = (k: keyof FaceMesh) => parts.reduce((n, x) => n + x[k].length, 0);
    const out: FaceMesh = { positions: new Float32Array(total('positions')), normals: new Float32Array(total('normals')), indices: new Uint32Array(total('indices')), groups: new Int32Array(total('groups')) };
    let v = 0;
    let i = 0;
    let g = 0;
    for (const x of parts) {
      out.positions.set(x.positions, v * 3);
      out.normals.set(x.normals, v * 3);
      for (let k = 0; k < x.indices.length; k++) out.indices[i + k] = x.indices[k]! + v;
      for (let k = 0; k < x.groups.length; k += 3) {
        out.groups[g + k] = x.groups[k]! + i;
        out.groups[g + k + 1] = x.groups[k + 1]!;
        out.groups[g + k + 2] = x.groups[k + 2]!;
      }
      v += x.positions.length / 3;
      i += x.indices.length;
      g += x.groups.length;
    }
    return out;
  }

  private edgeInfo(scope: Scope, edge: TopoDS_Edge, lines: Float32Array, start: number, count: number): Partial<EdgeMeshInfo> {
    const oc = this.oc;
    const props = scope.track(new oc.GProp_GProps());
    oc.BRepGProp.LinearProperties(edge, props, false, false);
    const adaptor = scope.track(new oc.BRepAdaptor_Curve(edge));
    const type = adaptor.GetType();
    let curve: CurveKind = 'other';
    const out: Partial<EdgeMeshInfo> = { length: props.Mass() };
    if (type === oc.GeomAbs_CurveType.GeomAbs_Line) {
      curve = 'line';
      const at = (i: number) => ({ x: lines[i * 3]!, y: lines[i * 3 + 1]!, z: lines[i * 3 + 2]! });
      if (count >= 2) out.line = { start: at(start), end: at(start + count - 1) };
    } else if (type === oc.GeomAbs_CurveType.GeomAbs_Circle) {
      curve = 'circle';
      const circ = scope.track(adaptor.Circle());
      const loc = scope.track(circ.Location());
      const axis = scope.track(circ.Axis());
      const d = scope.track(axis.Direction());
      out.circle = { center: { x: loc.X(), y: loc.Y(), z: loc.Z() }, axis: { x: d.X(), y: d.Y(), z: d.Z() }, radius: circ.Radius() };
    }
    out.curve = curve;
    return out;
  }

  exportStep(items: StepExportItem[]): string {
    if (items.length === 0) throw new KernelError('Aucune pièce à exporter.');
    return this.writeStep((scope, shapeTool, colorTool) => {
      for (const item of items) {
        const node = scope.track(shapeTool.NewShape());
        shapeTool.SetShape(node, asOcct(item.shape).shape);
        this.labelNameColor(scope, colorTool, node, item.name, item.color);
      }
    });
  }

  exportStepAssembly(name: string, parts: (StepExportItem & { key: string })[], instances: StepComponent[], blocks: StepBlock[] = []): string {
    const oc = this.oc;
    if (parts.length === 0 || instances.length === 0) throw new KernelError('Aucune pièce à exporter.');
    return this.writeStep((scope, shapeTool, colorTool) => {
      // Nœud d'assemblage : une forme vide déclarée comme assemblage, au nom du projet.
      const empty = scope.track(new oc.TopoDS_Compound());
      scope.track(new oc.TopoDS_Builder()).MakeCompound(empty);
      const root = scope.track(shapeTool.AddShape(empty, true, false));
      this.labelNameColor(scope, null, root, name, null);
      // Une définition par pièce (partagée par toutes ses instances).
      const defs = new Map<string, TDF_Label>();
      for (const p of parts) {
        const label = scope.track(shapeTool.AddShape(asOcct(p.shape).shape, false, false));
        this.labelNameColor(scope, colorTool, label, p.name, p.color);
        defs.set(p.key, label);
      }
      // Sous-assemblages : un nœud d'assemblage par bloc, défini une fois (blocs imbriqués d'abord).
      const blockDefs = new Map<string, TDF_Label>();
      const blockOf = (key: string, depth: number): TDF_Label | undefined => {
        const known = blockDefs.get(key);
        if (known || depth > 8) return known;
        const block = blocks.find((b) => b.key === key);
        if (!block) return undefined;
        const shell = scope.track(new oc.TopoDS_Compound());
        scope.track(new oc.TopoDS_Builder()).MakeCompound(shell);
        const label = scope.track(shapeTool.AddShape(shell, true, false));
        this.labelNameColor(scope, null, label, block.name, null);
        blockDefs.set(key, label);
        for (const c of block.components) addComponent(label, c, depth + 1);
        return label;
      };
      const addComponent = (parent: TDF_Label, c: StepComponent, depth: number) => {
        const def = c.partKey ? defs.get(c.partKey) : c.blockKey ? blockOf(c.blockKey, depth) : undefined;
        if (!def) return;
        const m = c.matrix;
        const trsf = scope.track(new oc.gp_Trsf());
        trsf.SetValues(m[0]!, m[4]!, m[8]!, m[12]!, m[1]!, m[5]!, m[9]!, m[13]!, m[2]!, m[6]!, m[10]!, m[14]!);
        const comp = scope.track(shapeTool.AddComponent(parent, def, scope.track(new oc.TopLoc_Location(trsf))));
        this.labelNameColor(scope, null, comp, c.name, null);
      };
      for (const inst of instances) addComponent(root, inst, 0);
    });
  }

  brep(shapeIn: KernelShape, matrix?: readonly number[]): string {
    const shape = asOcct(shapeIn).shape;
    const oc = this.oc;
    return this.guard('export BREP', () =>
      withScope((scope) => {
        if (!matrix) return oc.BRepToolsWrapper.Write(shape);
        const m = matrix;
        const trsf = scope.track(new oc.gp_Trsf());
        trsf.SetValues(m[0]!, m[4]!, m[8]!, m[12]!, m[1]!, m[5]!, m[9]!, m[13]!, m[2]!, m[6]!, m[10]!, m[14]!);
        const moved = scope.track(shape.Moved(scope.track(new oc.TopLoc_Location(trsf)), false));
        return oc.BRepToolsWrapper.Write(moved);
      }),
    );
  }

  serializeShape(shapeIn: KernelShape): SerializedShape {
    const s = asOcct(shapeIn);
    return this.guard('cache des formes (écriture)', () => {
      // Étiquettes dans l'ordre de parcours des faces : celui que la relecture retrouvera.
      const tags = this.explore(s.shape, 'face').map((f) => {
        const h = this.hash(f);
        const found = s.faces.find((t) => t.hash === h && t.face.IsSame(f));
        f.delete();
        return found ? found.tags.map((t) => ({ ...t })) : [];
      });
      return { brep: this.oc.BRepToolsWrapper.Write(s.shape), tags };
    });
  }

  deserializeShape(data: SerializedShape): KernelShape {
    return this.guard('cache des formes (lecture)', () => {
      const shape = this.oc.BRepToolsWrapper.Read(data.brep);
      const faces = this.taggedFaces(shape);
      // Texte illisible : la relecture rend une forme vide, sans erreur.
      if (faces.length === 0 || faces.length !== data.tags.length) {
        for (const f of faces) f.face.delete();
        shape.delete();
        throw new KernelError('Forme du cache incohérente (nombre de faces).');
      }
      faces.forEach((f, i) => (f.tags = data.tags[i]!.map((t) => ({ ...t }))));
      return new OcctShape(shape, faces);
    });
  }

  private labelNameColor(scope: Scope, colorTool: XCAFDoc_ColorTool | null, label: TDF_Label, name: string, color: string | null): void {
    const oc = this.oc;
    scope.track(oc.TDataStd_Name.Set(label, scope.track(new oc.TCollection_ExtendedString(name, true))));
    if (colorTool && color) {
      const [r, g, b] = hexToRgb(color);
      colorTool.SetColor(label, scope.track(new oc.Quantity_ColorRGBA(r, g, b, 1)), oc.XCAFDoc_ColorType.XCAFDoc_ColorSurf);
    }
  }

  /** Document XCAF rempli par `fill`, puis écrit en STEP AP214 (mm, noms et couleurs). */
  private writeStep(fill: (scope: Scope, shapeTool: XCAFDoc_ShapeTool, colorTool: XCAFDoc_ColorTool) => void): string {
    const oc = this.oc;
    return this.guard('export STEP', () =>
      withScope((scope) => {
        const doc = scope.track(new oc.TDocStd_Document(scope.track(new oc.TCollection_ExtendedString('XmlOcaf', true))));
        oc.XCAFDoc_ShapeTool.SetAutoNaming(false);
        const main = scope.track(doc.Main());
        const shapeTool = scope.track(oc.XCAFDoc_DocumentTool.ShapeTool(main));
        const colorTool = scope.track(oc.XCAFDoc_DocumentTool.ColorTool(main));
        fill(scope, shapeTool, colorTool);
        shapeTool.UpdateAssemblies();
        const session = scope.track(new oc.XSControl_WorkSession());
        const writer = scope.track(new oc.STEPCAFControl_Writer(session, false));
        writer.SetColorMode(true);
        writer.SetNameMode(true);
        writer.SetLayerMode(false);
        oc.Interface_Static.SetCVal('write.step.unit', 'MM');
        oc.Interface_Static.SetIVal('write.surfacecurve.mode', 1);
        oc.Interface_Static.SetIVal('write.precision.mode', 0);
        oc.Interface_Static.SetIVal('write.step.assembly', 2);
        // AP214 IS : schéma le plus largement pris en charge (FreeCAD, slicers, autres CAO).
        oc.Interface_Static.SetIVal('write.step.schema', 4);
        const fileName = `/export-${++this.fileCounter}.step`;
        const ok = writer.Perform(doc, fileName, scope.track(new oc.Message_ProgressRange()));
        if (!ok) throw new KernelError("L’écriture du fichier STEP a échoué.");
        try {
          return oc.FS.readFile(fileName, { encoding: 'utf8' });
        } finally {
          oc.FS.unlink(fileName);
        }
      }),
    );
  }

  distance(a: DistanceTarget, b: DistanceTarget): DistanceResult {
    const oc = this.oc;
    return this.guard('mesure', () =>
      withScope((scope) => {
        const pick = (p: DistanceTarget): TopoDS_Shape => {
          if ('point' in p) return scope.track(scope.track(new oc.BRepBuilderAPI_MakeVertex(this.pnt(scope, p.point))).Vertex());
          if ('segment' in p) return scope.track(scope.track(new oc.BRepBuilderAPI_MakeEdge(this.pnt(scope, p.segment.a), this.pnt(scope, p.segment.b))).Edge());
          const src = asOcct(p.shape);
          if (p.kind === 'face') {
            const f = src.faces[p.index];
            if (!f) throw new KernelError('Face introuvable.');
            return f.face;
          }
          const edges = this.uniqueEdges(src.shape);
          for (const e of edges) scope.track(e);
          const e = edges[p.index];
          if (!e) throw new KernelError('Arête introuvable.');
          return e;
        };
        const d = scope.track(new oc.BRepExtrema_DistShapeShape(pick(a), pick(b)));
        if (!d.IsDone() || d.NbSolution() < 1) throw new KernelError('La distance ne peut pas être calculée.');
        const pa = scope.track(d.PointOnShape1(1));
        const pb = scope.track(d.PointOnShape2(1));
        return {
          distance: d.Value(),
          pointA: { x: pa.X(), y: pa.Y(), z: pa.Z() },
          pointB: { x: pb.X(), y: pb.Y(), z: pb.Z() },
        };
      }),
    );
  }

  dispose(shapeIn: KernelShape): void {
    if (!(shapeIn instanceof OcctShape) || shapeIn.disposed) return;
    shapeIn.disposed = true;
    for (const f of shapeIn.faces) {
      try {
        f.face.delete();
      } catch {
        // ignoré
      }
    }
    try {
      shapeIn.shape.delete();
    } catch {
      // ignoré
    }
  }

  memoryBytes(): number {
    return this.oc.wasmMemory.buffer.byteLength;
  }
}
