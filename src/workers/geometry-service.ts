/**
 * Service géométrique : exécute les requêtes du protocole avec un noyau et un moteur.
 * Utilisé dans le worker (navigateur) et directement dans les tests (Node).
 */
import { freecadFcstd, freecadPlan, freecadScript, type FreecadLeaf, type FreecadPartInput } from '../io/freecad';
import type { Collision, CollisionPlacement, SectionPart, SectionPlane } from '../geometry/protocol';
import type { CadDocument, EdgeRef, Id, Part } from '../domain/model';
import { add3, scale3, type Vec3 } from '../math/vec';
import { foldLines } from '../features/sheet/fold';
import { variantDocument } from '../features/parameters';
import { markedDocument, zoneBox, type VariantMark } from '../features/series-mark';
import { externalParts } from '../features/sketch/definition';

/** Version d'essai : le paramètre prend la valeur, puis la valeur est gravée si un marquage est demandé. */
function seriesVersion(doc: CadDocument, partId: Id, parameter: string, value: number, mark?: VariantMark): CadDocument {
  const v = variantDocument(doc, parameter, value);
  return mark ? markedDocument(v, partId, mark) : v;
}
import { engraveSteps, faceMaterials } from '../domain/paint';
import { DISPLAY_MESH, EXPORT_MESH } from '../domain/tolerances';
import { RecomputeEngine, type PartEvaluation, type PartSnapshot } from '../features/engine';
import type { ResourceData } from '../features/evaluation';
import type { BoundingBox, DistanceTarget, GeometryKernel, KernelShape, MeshData, MeshOptions, ShapeAnalysis } from '../geometry/kernel';
import { stepProductNames } from '../io/resources';
import { meshesToBinaryStl, STL_MAX_TRIANGLES, stlTriangleCount } from '../io/stl';
import { meshesTo3mf } from '../io/threemf';
import { APP_NAME, APP_VERSION } from '../meta';
import type {
  ExportPlacement,
  StepTree,
  DocumentForWorker,
  EvaluationResult,
  EvaluationStep,
  MeasureResult,
  PartResult,
  MeasureTarget,
  SketchResult,
  StepInspection,
  WorkerResourcePayload,
  WorkerResultMap,
  VariantZone,
} from '../geometry/protocol';

export function meshOptionsFor(bbox: BoundingBox | null, quality: typeof DISPLAY_MESH | typeof EXPORT_MESH): MeshOptions {
  const diag = bbox ? Math.hypot(bbox.max.x - bbox.min.x, bbox.max.y - bbox.min.y, bbox.max.z - bbox.min.z) : 100;
  const raw = diag * quality.relativeDeflection;
  // Arrondi pour stabiliser les clés de cache malgré de petites variations de taille.
  const linear = Number(Math.min(quality.maxDeflection, Math.max(quality.minDeflection, raw)).toPrecision(2));
  if (!('thread' in quality)) return { linearDeflection: linear, angularDeflection: quality.angularDeflection };
  const thread = { linearDeflection: Number((linear * quality.thread.linearFactor).toPrecision(2)), angularDeflection: quality.thread.angularDeflection };
  return { linearDeflection: linear, angularDeflection: quality.angularDeflection, thread };
}

type EvaluationProgress = (fraction: number, step?: EvaluationStep) => void;

/** Une pièce au moins aussi longue à calculer (ms) s'enregistre dès qu'elle est finie. */
const SAVE_EARLY_MS = 1000;

const totalMs = (ev: PartEvaluation) => [...ev.stepMs.values()].reduce((a, b) => a + b, 0);

export class GeometryService {
  private readonly resources = new Map<Id, ResourceData>();
  readonly engine: RecomputeEngine;

  constructor(readonly kernel: GeometryKernel) {
    this.engine = new RecomputeEngine(kernel, { get: (id) => this.resources.get(id) });
  }

  addResources(payload: WorkerResourcePayload[]): number {
    for (const r of payload) this.resources.set(r.id, { sha256: r.sha256, fileName: r.fileName, bytes: r.bytes, ...(r.kind ? { kind: r.kind } : {}) });
    return this.resources.size;
  }

  private asDocument(doc: DocumentForWorker): CadDocument {
    return doc as unknown as CadDocument;
  }

  /**
   * Pièces calculées dont l'instantané vaut d'être mis en cache, par pièce (le dernier calcul de
   * chacune) : elles s'accumulent d'un recalcul à l'autre jusqu'à l'enregistrement.
   */
  private readonly pendingSnapshots = new Map<Id, { part: Part; ev: PartEvaluation }>();

  /** Clés d'instantané à chercher dans le cache des formes avant de calculer ce document. */
  snapshotKeys(docIn: DocumentForWorker): string[] {
    const doc = this.asDocument(docIn);
    return doc.parts.flatMap((p) => {
      const key = this.engine.snapshotKey(p);
      return key && !this.engine.hasSnapshot(key) ? [key] : [];
    });
  }

  preloadSnapshots(entries: Iterable<[string, PartSnapshot]>): void {
    this.engine.preloadSnapshots(entries);
  }

  /**
   * Instantanés des pièces calculées au dernier recalcul (à enregistrer dans le cache des formes).
   * Seules les pièces qui ont coûté du calcul ou qui ont un long historique sont gardées.
   */
  takeSnapshots(): { key: string; snap: PartSnapshot }[] {
    const out: { key: string; snap: PartSnapshot }[] = [];
    for (const { part, ev } of this.pendingSnapshots.values()) {
      const entry = this.snapshot(part, ev);
      if (entry) out.push(entry);
    }
    this.pendingSnapshots.clear();
    return out;
  }

  /** Instantané d'une pièce avec son maillage ; null si elle ne s'y prête pas. */
  private snapshot(part: Part, ev: PartEvaluation): { key: string; snap: PartSnapshot } | null {
    try {
      const options = meshOptionsFor(ev.analysis?.bbox ?? null, DISPLAY_MESH);
      const data = ev.shape ? this.engine.meshOf(ev, options) : null;
      const key = this.engine.meshCacheKey(ev, options);
      return this.engine.snapshotOf(part, ev, data && key ? { key, data } : undefined);
    } catch {
      // Une pièce qui ne se sérialise pas reste simplement hors du cache.
      return null;
    }
  }

  /** Des pièces calculées attendent d'être enregistrées dans le cache des formes. */
  get hasPendingSnapshots(): boolean {
    return this.pendingSnapshots.size > 0;
  }

  /** `onProgress` : avancement de 0 à 1 (étapes de construction, puis maillages), et l'étape qui commence. */
  evaluate(docIn: DocumentForWorker, knownMeshKeys: string[] = [], previewFeatureId?: Id, onProgress?: EvaluationProgress): EvaluationResult {
    const run = this.evaluation(docIn, knownMeshKeys, previewFeatureId, onProgress);
    for (;;) {
      const next = run.next();
      if (next.done) return next.value;
    }
  }

  /**
   * Même calcul, qui enregistre au fur et à mesure (`save`) les pièces longues déjà finies tant
   * qu'il en reste à calculer : arrêter le calcul ne perd que la pièce en cours.
   */
  async evaluateSaving(
    docIn: DocumentForWorker,
    knownMeshKeys: string[],
    previewFeatureId: Id | undefined,
    onProgress: EvaluationProgress | undefined,
    save: (entries: { key: string; snap: PartSnapshot }[]) => Promise<void>,
  ): Promise<EvaluationResult> {
    const saved = new Set<Id>();
    const run = this.evaluation(docIn, knownMeshKeys, previewFeatureId, onProgress, saved);
    for (;;) {
      const next = run.next();
      if (next.done) return next.value;
      const { part, ev, more } = next.value;
      // Aperçu : la pièce en cours de réglage change à chaque valeur, elle ne vaut pas d'être gardée.
      if (!more || ev.fromCache || totalMs(ev) < SAVE_EARLY_MS || part.features.some((f) => f.id === previewFeatureId)) continue;
      const entry = this.snapshot(part, ev);
      if (!entry) continue;
      await save([entry]);
      saved.add(part.id);
    }
  }

  private *evaluation(
    docIn: DocumentForWorker,
    knownMeshKeys: string[],
    previewFeatureId?: Id,
    onProgress?: EvaluationProgress,
    saved: ReadonlySet<Id> = new Set(),
  ): Generator<{ part: Part; ev: PartEvaluation; more: boolean }, EvaluationResult> {
    const t0 = performance.now();
    const doc = this.asDocument(docIn);
    const known = new Set(knownMeshKeys);
    // Un maillage compte comme une étape de construction.
    const meshes = doc.parts.length;
    let fraction = 0;
    if (onProgress) this.engine.onBegin = (part, index) => onProgress(fraction, { partId: part.id, featureId: part.features[index]!.id, index: index + 1, count: part.features.length });
    let evaluations: PartEvaluation[];
    try {
      evaluations = yield* this.engine.evaluation(doc, onProgress && ((done, total) => onProgress((fraction = done / (total + meshes)))));
    } finally {
      this.engine.onBegin = null;
    }
    const steps = doc.parts.reduce((n, p) => n + p.features.length, 0);
    const parts = evaluations.map((ev, i) => {
      const count = doc.parts[i]!.features.length;
      if (count) onProgress?.(fraction, { partId: ev.partId, featureId: null, index: count, count });
      const r = this.partResult(ev, known, previewFeatureId);
      onProgress?.((fraction = (steps + i + 1) / (steps + meshes)));
      return r;
    });
    if (!previewFeatureId) {
      doc.parts.forEach((part, i) => {
        const ev = evaluations[i]!;
        if (ev.fromCache || ev.stepMs.size === 0 || saved.has(part.id)) return;
        if (totalMs(ev) >= 200 || part.features.length >= 10) this.pendingSnapshots.set(part.id, { part, ev });
      });
    }
    return { parts, durationMs: performance.now() - t0, memoryBytes: this.kernel.memoryBytes() };
  }

  private partResult(ev: PartEvaluation, known: Set<string>, previewFeatureId?: Id): PartResult {
    let meshKey: string | null = null;
    let mesh = null;
    if (ev.shape && ev.shapeKey) {
      const options = meshOptionsFor(ev.analysis?.bbox ?? null, DISPLAY_MESH);
      meshKey = `${ev.shapeKey}|${options.linearDeflection}`;
      if (!known.has(meshKey)) mesh = this.engine.meshOf(ev, options);
    }
    const sketches: SketchResult[] = ev.sketches.map((s) => ({
      featureId: s.featureId,
      frame: s.frame,
      solved: s.solved,
      converged: s.converged,
      dof: s.dof,
      freeEntities: s.freeEntities,
      unsatisfied: s.unsatisfied,
      profile: s.profile.ok
        ? { ok: true, regionCount: s.profile.regions.length, area: s.profile.regions.reduce((a, r) => a + r.area, 0) }
        : { ok: false, code: s.profile.code, points: s.profile.points, positions: s.profile.positions },
    }));
    const result: PartResult = {
      partId: ev.partId,
      statuses: ev.statuses,
      sketches,
      planes: ev.datums,
      axes: ev.axes,
      meshKey,
      mesh,
      analysis: ev.analysis,
      failedFeatureId: ev.failedFeatureId,
      ...(ev.images.length ? { images: ev.images } : {}),
      ...(ev.stepMs.size ? { stepMs: Object.fromEntries(ev.stepMs) } : {}),
    };
    const sheet = ev.sheet;
    if (sheet && sheet.folds.length > 0 && ev.shapeKey) {
      const flatKey = `flat|${ev.shapeKey}`;
      const options = meshOptionsFor(ev.analysis?.bbox ?? null, DISPLAY_MESH);
      const meshKey = `${flatKey}|${options.linearDeflection}`;
      const f = sheet.frame;
      const world = (p: { x: number; y: number }) => add3(add3(f.origin, scale3(f.xAxis, p.x)), add3(scale3(f.yAxis, p.y), scale3(f.normal, sheet.thickness)));
      result.flat = {
        meshKey,
        mesh: known.has(meshKey) ? null : this.engine.meshFor(meshKey, sheet.flat, options),
        normal: f.normal,
        thickness: sheet.thickness,
        bends: foldLines(sheet).map((b, i) => {
          const dir = add3(scale3(f.xAxis, b.dir.x), scale3(f.yAxis, b.dir.y));
          return { featureId: b.featureId, angle: (b.angle * 180) / Math.PI, radius: sheet.folds[i]!.radius, lines: [{ point: world(b.start), dir }, { point: world(b.end), dir }] };
        }),
      };
    }
    if (previewFeatureId) {
      const tool = ev.tools.get(previewFeatureId);
      const stepKey = ev.stepKeys.get(previewFeatureId);
      if (tool && stepKey) {
        const options = meshOptionsFor(ev.analysis?.bbox ?? null, DISPLAY_MESH);
        result.previewTool = {
          featureId: previewFeatureId,
          mesh: this.engine.meshFor(`tool|${stepKey}|${options.linearDeflection}`, tool, options),
        };
      }
    }
    return result;
  }

  private partsToExport(docIn: DocumentForWorker, partIds: Id[]) {
    const doc = this.asDocument(docIn);
    const evaluations = this.engine.evaluateDocument(doc);
    const warnings: string[] = [];
    const items = [];
    for (const id of partIds) {
      const part = doc.parts.find((p) => p.id === id);
      const ev = evaluations.find((e) => e.partId === id);
      if (!part || !ev) continue;
      if (!ev.shape) {
        warnings.push(`La pièce « ${part.name} » n’a pas encore de volume : elle n’est pas exportée.`);
        continue;
      }
      if (ev.failedFeatureId) {
        const failed = part.features.find((f) => f.id === ev.failedFeatureId);
        warnings.push(
          `La pièce « ${part.name} » contient une erreur à l’étape « ${failed?.name ?? '?'} » : le volume exporté est celui obtenu juste avant cette étape.`,
        );
      }
      items.push({ part, ev, shape: ev.shape });
    }
    return { items, warnings };
  }

  /**
   * Formes à exporter : les pièces telles quelles, ou (assemblage) une copie placée de chaque
   * pièce insérée. Les copies placées sont à libérer par l'appelant (`placed`).
   */
  private exportShapes(doc: DocumentForWorker, partIds: Id[], placements: ExportPlacement[] | undefined) {
    const ids = placements ? Array.from(new Set(placements.map((p) => p.partId))) : partIds;
    const { items, warnings } = this.partsToExport(doc, ids);
    if (items.length === 0) throw new Error(warnings[0] ?? 'Aucune pièce à exporter.');
    if (!placements) return { warnings, placed: [] as KernelShape[], shapes: items.map((i) => ({ name: i.part.name, color: i.part.color, shape: i.shape, ev: i.ev, filament: undefined as number | undefined, faceFilaments: undefined as ExportPlacement['faceFilaments'], engraveFilaments: undefined as ExportPlacement['engraveFilaments'], marks: undefined as ReadonlySet<Id> | undefined })) };
    const placed: KernelShape[] = [];
    const shapes = placements.flatMap((pl) => {
      const item = items.find((i) => i.part.id === pl.partId);
      if (!item) return [];
      // Série d'essais : la version de la pièce pour cette valeur, calculée à part.
      let source = item.shape;
      if (pl.variant) {
        const vdoc = seriesVersion(this.asDocument(doc), pl.partId, pl.variant.parameter, pl.variant.value, pl.variant.mark);
        const ev = this.engine.evaluateDocument(vdoc, undefined, { aside: true }).find((e) => e.partId === pl.partId);
        if (!ev?.shape) {
          warnings.push(`« ${pl.name} » n’a pas de volume : elle n’est pas exportée.`);
          return [];
        }
        source = ev.shape;
        if (pl.variant.zone) {
          const cut = this.zoneCut(ev, pl.variant.zone);
          if ('problem' in cut) {
            warnings.push(`« ${pl.name} » : ${cut.problem === 'lost' ? 'la face de la zone d’essai n’existe plus' : 'la zone d’essai ne contient aucune matière'} ; elle n’est pas exportée.`);
            return [];
          }
          placed.push(cut.shape);
          source = cut.shape;
        }
      }
      // Les faces gardent leurs étiquettes (reprises par la peinture des faces, et par les exports).
      const shape = this.kernel.transformed(source, pl.matrix, { keep: true });
      placed.push(shape);
      return [{ name: pl.name, color: item.part.color, shape, ev: item.ev, filament: pl.filament, faceFilaments: pl.faceFilaments, engraveFilaments: pl.engraveFilaments, marks: engraveSteps(item.part) }];
    });
    return { warnings, placed, shapes };
  }

  /**
   * Version d'essai d'une pièce : le projet où le paramètre prend cette valeur, calculé à part
   * (le cache du projet ouvert est gardé tel quel).
   */
  variant(docIn: DocumentForWorker, partId: Id, parameter: string, value: number, mark?: VariantMark, zone?: VariantZone): WorkerResultMap['variant'] {
    const doc = seriesVersion(this.asDocument(docIn), partId, parameter, value, mark);
    const ev = this.engine.evaluateDocument(doc, undefined, { aside: true }).find((e) => e.partId === partId);
    if (!ev) return { meshKey: null, mesh: null, analysis: null, failed: null };
    const failed = ev.failedFeatureId ? (doc.parts.find((p) => p.id === partId)?.features.find((f) => f.id === ev.failedFeatureId)?.name ?? '?') : null;
    if (!ev.shape || !ev.shapeKey) return { meshKey: null, mesh: null, analysis: ev.analysis, failed };
    const options = meshOptionsFor(ev.analysis?.bbox ?? null, DISPLAY_MESH);
    if (!zone) return { meshKey: `${ev.shapeKey}|${options.linearDeflection}`, mesh: this.engine.meshOf(ev, options), analysis: ev.analysis, failed };
    const cut = this.zoneCut(ev, zone);
    if ('problem' in cut) return { meshKey: null, mesh: null, analysis: null, failed, zone: cut.problem };
    try {
      const mesh = this.kernel.mesh(cut.shape, meshOptionsFor(cut.analysis.bbox, DISPLAY_MESH));
      return { meshKey: `${ev.shapeKey}|zone|${JSON.stringify(zone)}|${options.linearDeflection}`, mesh, analysis: cut.analysis, failed };
    } finally {
      this.kernel.dispose(cut.shape);
    }
  }

  /**
   * Maillage de la pièce juste avant une étape (esquisse) : ses arêtes sont celles que l'esquisse
   * peut reprendre (Projeter), même si des étapes suivantes les ont arrondies, coupées ou fusionnées.
   * Null s'il n'y a pas encore de volume avant cette étape.
   */
  meshBefore(docIn: DocumentForWorker, partId: Id, featureId: Id): WorkerResultMap['meshBefore'] {
    const doc = this.asDocument(docIn);
    const part = doc.parts.find((p) => p.id === partId);
    const index = part?.features.findIndex((f) => f.id === featureId) ?? -1;
    if (!part || index <= 0) return { meshKey: null, mesh: null };
    const prev = part.features[index - 1]!.id;
    // Seulement cette pièce et celles qu'elle reprend : rejouer tout le projet serait bien plus long.
    const needed = new Set<Id>([partId]);
    const stack = [partId];
    while (stack.length) {
      for (const f of doc.parts.find((p) => p.id === stack.pop())?.features ?? []) {
        for (const id of externalParts(f)) if (!needed.has(id)) (needed.add(id), stack.push(id));
      }
    }
    const scoped = { ...doc, parts: doc.parts.filter((p) => needed.has(p.id)) };
    let ev = this.engine.evaluateDocument(scoped, undefined, { aside: true }).find((e) => e.partId === partId);
    // Pièce reprise du cache des formes : ses étapes intermédiaires sont rejouées.
    if (ev?.fromCache) {
      this.engine.useSnapshots = false;
      try {
        ev = this.engine.evaluateDocument(scoped, undefined, { aside: true }).find((e) => e.partId === partId);
      } finally {
        this.engine.useSnapshots = true;
      }
    }
    const shape = ev ? this.engine.shapeAfter(part, ev, prev) : null;
    const stepKey = ev?.stepKeys.get(prev);
    if (!shape || !stepKey) return { meshKey: null, mesh: null };
    const options = meshOptionsFor(this.kernel.analyze(shape).bbox, DISPLAY_MESH);
    const meshKey = `avant|${stepKey}|${options.linearDeflection}`;
    return { meshKey, mesh: this.engine.meshFor(meshKey, shape, options) };
  }

  /**
   * Zone d'essai : la partie de la version comprise dans la boîte entourant la face désignée.
   * La forme rendue est à libérer par l'appelant.
   */
  private zoneCut(ev: PartEvaluation, zone: VariantZone): { shape: KernelShape; analysis: ShapeAnalysis } | { problem: 'lost' | 'empty' } {
    const box = zoneBox(this.engine.meshOf(ev, meshOptionsFor(ev.analysis?.bbox ?? null, DISPLAY_MESH))!, zone.face, zone.margin);
    if (!box || !ev.shape) return { problem: 'lost' };
    const tool = this.kernel.makePrimitive({ featureId: 'zone-essai', shape: 'box', position: box.min, width: box.max.x - box.min.x, depth: box.max.y - box.min.y, height: box.max.z - box.min.z, diameter: 0, thickness: 0 });
    let shape: KernelShape;
    try {
      shape = this.kernel.common(ev.shape, tool);
    } finally {
      this.kernel.dispose(tool);
    }
    const analysis = this.kernel.analyze(shape);
    if (analysis.solidCount === 0 || analysis.volume <= 0) {
      this.kernel.dispose(shape);
      return { problem: 'empty' };
    }
    return { shape, analysis };
  }

  exportStep(doc: DocumentForWorker, partIds: Id[], placements?: ExportPlacement[], tree?: StepTree): { text: string; warnings: string[] } {
    if (tree) {
      // Assemblage avec sous-assemblages : un nœud par bloc, défini une fois, inséré à chaque place.
      const keys = new Set<Id>();
      const collect = (cs: StepTree['roots']) => cs.forEach((c) => c.partKey && keys.add(c.partKey));
      collect(tree.roots);
      tree.blocks.forEach((b) => collect(b.components));
      const { items, warnings } = this.partsToExport(doc, Array.from(keys));
      if (items.length === 0) throw new Error(warnings[0] ?? 'Aucune pièce à exporter.');
      const text = this.kernel.exportStepAssembly(
        this.asDocument(doc).name,
        items.map((i) => ({ key: i.part.id, name: i.part.name, color: i.part.color, shape: i.shape })),
        tree.roots,
        tree.blocks,
      );
      return { text, warnings };
    }
    if (placements) {
      // Assemblage : arborescence STEP (une définition par pièce, une instance placée par insertion).
      const { items, warnings } = this.partsToExport(doc, Array.from(new Set(placements.map((p) => p.partId))));
      if (items.length === 0) throw new Error(warnings[0] ?? 'Aucune pièce à exporter.');
      const text = this.kernel.exportStepAssembly(
        this.asDocument(doc).name,
        items.map((i) => ({ key: i.part.id, name: i.part.name, color: i.part.color, shape: i.shape })),
        placements.filter((pl) => items.some((i) => i.part.id === pl.partId)).map((pl) => ({ partKey: pl.partId, name: pl.name, matrix: pl.matrix })),
      );
      return { text, warnings };
    }
    const { shapes, warnings, placed } = this.exportShapes(doc, partIds, placements);
    try {
      const text = this.kernel.exportStep(shapes.map((i) => ({ name: i.name, color: i.color, shape: i.shape })));
      return { text, warnings };
    } finally {
      for (const p of placed) this.kernel.dispose(p);
    }
  }

  exportStl(doc: DocumentForWorker, partIds: Id[]): { bytes: Uint8Array; warnings: string[] } {
    const { items, warnings } = this.partsToExport(doc, partIds);
    if (items.length === 0) throw new Error(warnings[0] ?? 'Aucune pièce à exporter.');
    const meshes = items.map((i) => this.kernel.mesh(i.shape, meshOptionsFor(i.ev.analysis?.bbox ?? null, EXPORT_MESH)));
    const name = items.length === 1 ? items[0]!.part.name : this.asDocument(doc).name;
    return { bytes: meshesToBinaryStl(meshes, name.normalize('NFD').replace(/[^\x20-\x7e]/g, '')), warnings };
  }

  /**
   * Export FreeCAD : script Python qui reconstruit l'historique (voir io/freecad.ts) et document
   * .FCStd des formes finales. Le worker fournit les formes (finales, figées), les repères des
   * esquisses et des plans, et de quoi retrouver dans FreeCAD les arêtes et faces désignées.
   */
  async exportFreecad(docIn: DocumentForWorker, partIds: Id[], leaves: FreecadLeaf[]): Promise<{ script: string; fcstd: Uint8Array; warnings: string[] }> {
    const doc = this.asDocument(docIn);
    // L'export rejoue tout l'historique : il lui faut les formes intermédiaires, pas l'instantané.
    this.engine.useSnapshots = false;
    let evaluations: PartEvaluation[];
    try {
      evaluations = this.engine.evaluateDocument(doc);
    } finally {
      this.engine.useSnapshots = true;
    }
    const wanted = new Set([...partIds, ...leaves.map((l) => l.partId)]);
    const warnings: string[] = [];
    const parts: FreecadPartInput[] = [];
    const k = this.kernel;
    for (const part of doc.parts) {
      const ev = evaluations.find((e) => e.partId === part.id);
      if (!wanted.has(part.id) || !ev) continue;
      const plan = freecadPlan(part, ev.failedFeatureId);
      const before = (i: number) => this.engine.shapeAfter(part, ev, i > 0 ? part.features[i - 1]!.id : null);
      const frozen = new Map<Id, string>();
      const edgePoints = new Map<Id, Vec3[]>();
      const planes = new Map<Id, { origin: Vec3; normal: Vec3 }>();
      part.features.forEach((f, i) => {
        if (plan.frozen.has(f.id)) {
          const s = this.engine.shapeAfter(part, ev, f.id);
          if (s) frozen.set(f.id, k.brep(s));
          return;
        }
        if (plan.skipped.has(f.id)) return;
        const shape = before(i);
        if (!shape) return;
        const mids = (ref: EdgeRef) => k.edgeCurves(shape, ref).flatMap((c) => (c.mid ? [c.mid] : []));
        if (f.type === 'fillet' || f.type === 'chamfer') edgePoints.set(f.id, f.params.edges.flatMap(mids));
        if (f.type === 'pattern' && f.params.axis.kind === 'edge') edgePoints.set(f.id, mids(f.params.axis.edge));
        if (f.type === 'mirror' && f.params.plane.kind === 'face') {
          const found = k.findFacePlane(shape, f.params.plane.ref);
          if (found.status === 'found') planes.set(f.id, { origin: found.origin, normal: found.normal });
        }
      });
      if (plan.frozen.size) warnings.push(`« ${part.name} » : ${plan.frozen.size} étape(s) sans équivalent dans FreeCAD, reprise(s) comme forme figée.`);
      if (plan.skipped.size) warnings.push(`« ${part.name} » : l’étape en erreur et les suivantes ne sont pas reprises.`);
      parts.push({
        part,
        brep: ev.shape ? k.brep(ev.shape) : null,
        sketches: new Map(ev.sketches.flatMap((s) => (s.frame ? [[s.featureId, { frame: s.frame, solved: s.solved }] as const] : []))),
        datums: new Map(ev.datums.map((d) => [d.featureId, d.frame])),
        axes: new Map(ev.axes.map((a) => [a.featureId, { point: a.point, dir: a.dir }])),
        frozen,
        edgePoints,
        planes,
        failedFeatureId: ev.failedFeatureId,
      });
    }
    if (parts.length === 0) throw new Error('Aucune pièce à exporter.');
    // Formes placées de l'assemblage, pour le document .FCStd.
    const placedLeaves = leaves.map((l) => {
      const shape = evaluations.find((e) => e.partId === l.partId)?.shape;
      return shape ? { ...l, brep: k.brep(shape, l.matrix) } : l;
    });
    const input = { name: doc.name, parts, parameters: doc.parameters ?? [], leaves: placedLeaves };
    return { script: freecadScript(input), fcstd: await freecadFcstd(doc, input), warnings };
  }

  async export3mf(doc: DocumentForWorker, partIds: Id[], placements?: ExportPlacement[]): Promise<{ bytes: Uint8Array; warnings: string[] }> {
    const { shapes, warnings, placed } = this.exportShapes(doc, partIds, placements);
    try {
      // Plateau multicouleur : chaque objet porte l'emplacement AMS de sa matière, sur tous ses triangles.
      const multi = shapes.some((i) => i.filament !== undefined);
      const meshes = shapes.map((i) => {
        const mesh = this.kernel.mesh(i.shape, meshOptionsFor(i.ev.analysis?.bbox ?? null, EXPORT_MESH));
        const filament = i.filament ?? 1;
        if (!multi) return { name: i.name, color: i.color, mesh };
        // Une seule matière : le filament est donné à l'objet entier (pas de peinture triangle par triangle).
        if (!i.faceFilaments?.length && !i.engraveFilaments?.length) return { name: i.name, color: i.color, mesh, filament };
        const filaments = new Uint8Array(mesh.indices.length / 3).fill(filament);
        // Faces peintes et gravures colorées : reconnues par leurs étiquettes, gardées par la copie placée sur le plateau.
        if (i.faceFilaments?.length || i.engraveFilaments?.length) {
          const paint = { faces: (i.faceFilaments ?? []).map((f) => ({ ref: f.ref, material: f.filament })) };
          faceMaterials(paint, mesh.faces, (i.engraveFilaments ?? []).map((e) => ({ featureId: e.featureId, material: e.filament })), i.marks).forEach((hit, n) => {
            const f = mesh.faces[n]!;
            if (hit !== null) filaments.fill(hit, f.start / 3, (f.start + f.count) / 3);
          });
        }
        return { name: i.name, color: i.color, mesh, filament, ...(filaments.some((f) => f !== filament) ? { filaments } : {}) };
      });
      const bytes = await meshesTo3mf(meshes, { title: this.asDocument(doc).name, application: `${APP_NAME} ${APP_VERSION}` });
      return { bytes, warnings };
    } finally {
      for (const p of placed) this.kernel.dispose(p);
    }
  }

  inspectStep(bytes: Uint8Array, format: 'step' | 'stl' = 'step'): StepInspection {
    if (format === 'stl') {
      const triangles = stlTriangleCount(bytes);
      if (triangles > STL_MAX_TRIANGLES) {
        throw new Error(`Ce fichier STL est trop détaillé (${triangles.toLocaleString('fr-FR')} triangles, ${STL_MAX_TRIANGLES.toLocaleString('fr-FR')} au plus) : simplifiez-le dans un autre logiciel avant de l’importer.`);
      }
      const read = this.kernel.readStl(bytes);
      try {
        return {
          solids: read.solids.map((s) => {
            const a = this.kernel.analyze(s);
            return { volume: a.volume, bbox: a.bbox, valid: a.valid };
          }),
          productNames: [],
          triangles,
        };
      } finally {
        read.solids.forEach((s) => this.kernel.dispose(s));
      }
    }
    const read = this.kernel.readStep(bytes);
    try {
      return {
        solids: read.solids.map((s) => {
          const a = this.kernel.analyze(s);
          return { volume: a.volume, bbox: a.bbox, valid: a.valid };
        }),
        productNames: stepProductNames(bytes),
      };
    } finally {
      read.solids.forEach((s) => this.kernel.dispose(s));
    }
  }

  measure(docIn: DocumentForWorker, a: MeasureTarget, b: MeasureTarget): MeasureResult {
    const evaluations = this.engine.evaluateDocument(this.asDocument(docIn));
    // Pièces placées (mesure dans l'assemblage) : formes déplacées le temps de la mesure.
    const placed: KernelShape[] = [];
    const target = (ref: MeasureTarget): DistanceTarget => {
      if (!('partId' in ref)) return ref;
      const s = evaluations.find((e) => e.partId === ref.partId)?.shape;
      if (!s) throw new Error('La pièce sélectionnée n’a pas de volume.');
      if (!ref.matrix) return { shape: s, kind: ref.kind, index: ref.index };
      const moved = this.kernel.transformed(s, ref.matrix);
      placed.push(moved);
      return { shape: moved, kind: ref.kind, index: ref.index };
    };
    try {
      return this.kernel.distance(target(a), target(b));
    } finally {
      placed.forEach((s) => this.kernel.dispose(s));
    }
  }

  /**
   * Vue en coupe (affichage seulement) : chaque pièce est coupée par un plan d'origine décalé ;
   * la moitié du côté positif est retirée (l'autre avec `flip`). Les faces de coupe viennent de la
   * boîte retirée, étiquetée `__section__`.
   */
  section(docIn: DocumentForWorker, section: SectionPlane): { parts: SectionPart[] } {
    const evaluations = this.engine.evaluateDocument(this.asDocument(docIn));
    const axis = section.plane === 'XY' ? 'z' : section.plane === 'XZ' ? 'y' : 'x';
    const parts: SectionPart[] = [];
    for (const ev of evaluations) {
      const bbox = ev.analysis?.bbox;
      if (!ev.shape || !bbox) continue;
      const lo = bbox.min[axis];
      const hi = bbox.max[axis];
      const keepBelow = !section.flip;
      // Plan hors de la pièce : tout est gardé, ou rien.
      if ((keepBelow && section.offset >= hi) || (!keepBelow && section.offset <= lo)) {
        const mesh = this.engine.meshOf(ev, meshOptionsFor(bbox, DISPLAY_MESH));
        parts.push({ partId: ev.partId, mesh, cutFaces: [] });
        continue;
      }
      if ((keepBelow && section.offset <= lo) || (!keepBelow && section.offset >= hi)) {
        parts.push({ partId: ev.partId, mesh: null, cutFaces: [] });
        continue;
      }
      const m = 1 + Math.max(bbox.max.x - bbox.min.x, bbox.max.y - bbox.min.y, bbox.max.z - bbox.min.z);
      const min = { x: bbox.min.x - m, y: bbox.min.y - m, z: bbox.min.z - m };
      const max = { x: bbox.max.x + m, y: bbox.max.y + m, z: bbox.max.z + m };
      if (keepBelow) min[axis] = section.offset;
      else max[axis] = section.offset;
      const box = this.kernel.makePrimitive({
        featureId: '__section__',
        shape: 'box',
        position: min,
        width: max.x - min.x,
        depth: max.y - min.y,
        height: max.z - min.z,
        diameter: 1,
        thickness: 1,
      });
      let cut: KernelShape | null = null;
      try {
        cut = this.kernel.cut(ev.shape, box);
        const mesh = this.kernel.mesh(cut, meshOptionsFor(bbox, DISPLAY_MESH));
        const cutFaces = mesh.faces.flatMap((f, i) => (f.tags.some((t) => t.featureId === '__section__') ? [i] : []));
        parts.push({ partId: ev.partId, mesh, cutFaces });
      } finally {
        this.kernel.dispose(box);
        if (cut) this.kernel.dispose(cut);
      }
    }
    return { parts };
  }

  /**
   * Collisions d'un assemblage : pour chaque paire de pièces placées dont les boîtes se
   * chevauchent, la partie commune ; au-delà d'un volume négligeable (un simple contact donne un
   * volume nul), la paire est signalée avec le maillage de la partie commune.
   */
  /** Mise en plan exacte : traits vus et cachés de chaque vue d'une pièce (algorithme HLR). */
  hiddenLines(docIn: DocumentForWorker, partId: Id, views: { u: Vec3; toViewer: Vec3 }[]): { views: { a: { x: number; y: number }; b: { x: number; y: number }; hidden: boolean }[][] } {
    const ev = this.engine.evaluateDocument(this.asDocument(docIn)).find((e) => e.partId === partId);
    if (!ev?.shape) return { views: [] };
    return { views: this.kernel.hiddenLineViews(ev.shape, views) };
  }

  /**
   * Résultats des paires déjà comparées : clé = formes des deux pièces et leurs placements. Quand
   * une seule pièce bouge, seules ses paires sont recalculées (les autres viennent d'ici).
   */
  private readonly collisionCache = new Map<string, { volume: number; mesh: MeshData } | null>();

  collisions(docIn: DocumentForWorker, placements: CollisionPlacement[]): { collisions: Collision[] } {
    const evaluations = this.engine.evaluateDocument(this.asDocument(docIn));
    const placed: { pl: CollisionPlacement; ev: PartEvaluation; bbox: BoundingBox | null; key: string; shape: KernelShape | null }[] = [];
    for (const pl of placements) {
      const ev = evaluations.find((e) => e.partId === pl.partId);
      if (!ev?.shape) continue;
      // Boîte de la pièce placée : celle de la pièce, transformée (sans recalcul).
      const bbox = ev.analysis?.bbox ? transformBox(ev.analysis.bbox, pl.matrix) : null;
      const key = `${ev.shapeKey ?? ev.partId}@${pl.matrix.map((v) => Math.round(v * 1e6) / 1e6).join(',')}`;
      placed.push({ pl, ev, bbox, key, shape: null });
    }
    const shapeOf = (p: (typeof placed)[number]) => (p.shape ??= this.kernel.transformed(p.ev.shape!, p.pl.matrix));
    const overlap = (a: BoundingBox | null, b: BoundingBox | null) =>
      !!a && !!b && a.min.x < b.max.x && b.min.x < a.max.x && a.min.y < b.max.y && b.min.y < a.max.y && a.min.z < b.max.z && b.min.z < a.max.z;
    const collisions: Collision[] = [];
    const used = new Set<string>();
    try {
      for (let i = 0; i < placed.length; i++) {
        for (let j = i + 1; j < placed.length; j++) {
          const p = placed[i]!;
          const q = placed[j]!;
          if (!overlap(p.bbox, q.bbox)) continue;
          const pairKey = `${p.key}|${q.key}`;
          used.add(pairKey);
          let hit = this.collisionCache.get(pairKey);
          if (hit === undefined) {
            const common = this.kernel.common(shapeOf(p), shapeOf(q));
            try {
              const v = this.kernel.volumeOf(common);
              // Tolérance : un contact (goupille ajustée dans son trou) donne un volume quasi nul.
              hit = v.solidCount > 0 && v.volume > 1e-3 ? { volume: v.volume, mesh: this.kernel.mesh(common, meshOptionsFor(p.bbox, DISPLAY_MESH)) } : null;
            } finally {
              this.kernel.dispose(common);
            }
            this.collisionCache.set(pairKey, hit);
          }
          if (hit) collisions.push({ a: p.pl.instanceId, b: q.pl.instanceId, volume: hit.volume, mesh: hit.mesh });
        }
      }
    } finally {
      for (const p of placed) if (p.shape) this.kernel.dispose(p.shape);
    }
    // Paires qui n'existent plus (pièce modifiée ou déplacée) : oubliées.
    for (const k of this.collisionCache.keys()) if (!used.has(k)) this.collisionCache.delete(k);
    return { collisions };
  }
}

/** Boîte englobante d'une boîte transformée (ses huit coins). */
function transformBox(b: BoundingBox, m: readonly number[]): BoundingBox {
  const min = { x: Infinity, y: Infinity, z: Infinity };
  const max = { x: -Infinity, y: -Infinity, z: -Infinity };
  for (const x of [b.min.x, b.max.x])
    for (const y of [b.min.y, b.max.y])
      for (const z of [b.min.z, b.max.z]) {
        const p = { x: m[0]! * x + m[4]! * y + m[8]! * z + m[12]!, y: m[1]! * x + m[5]! * y + m[9]! * z + m[13]!, z: m[2]! * x + m[6]! * y + m[10]! * z + m[14]! };
        for (const k of ['x', 'y', 'z'] as const) {
          min[k] = Math.min(min[k], p[k]);
          max[k] = Math.max(max[k], p[k]);
        }
      }
  return { min, max };
}
