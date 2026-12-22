/**
 * Client du worker de calcul (fil principal). Les calculs lourds s'exécutent dans le worker ;
 * l'interface reste interactive. Les demandes de recalcul suivent la règle « le dernier gagne » :
 * une demande remplacée avant son envoi est résolue avec `null` et son résultat n'est jamais
 * appliqué. Les maillages déjà reçus ne sont pas renvoyés par le worker.
 */
import type { CadDocument, Id } from '../domain/model';
import { resourceBytes } from '../io/resources';
import type { MeshData } from './kernel';
import type { Vec3 } from '../math/vec';
import {
  documentForWorker,
  type EvaluationResult,
  type EvaluationStep,
  type MeasureTarget,
  type WorkerRequest,
  type WorkerResponse,
  type ExportPlacement,
  type VariantZone,
  type StepTree,
  type WorkerResultMap,
  type SectionPlane,
  type CollisionPlacement,
} from './protocol';
import type { FreecadLeaf } from '../io/freecad';
import type { VariantMark } from '../features/series-mark';

type RequestType = WorkerRequest['type'];
type RequestBody<T extends RequestType> = Omit<Extract<WorkerRequest, { type: T }>, 'id'>;

/** Avancement (0 à 1) et, quand elle commence, l'étape calculée. */
type ProgressListener = (fraction: number, step?: EvaluationStep) => void;

interface QueuedEvaluation {
  doc: CadDocument;
  previewFeatureId: Id | undefined;
  onProgress?: ProgressListener;
  resolve: (result: EvaluationResult | null) => void;
  reject: (err: Error) => void;
}

export class GeometryWorkerError extends Error {
  constructor(
    message: string,
    readonly detail?: string,
  ) {
    super(message);
    this.name = 'GeometryWorkerError';
  }
}

const MESH_CACHE_LIMIT = 40;

export class GeometryClient {
  private worker!: Worker;
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; progress?: ProgressListener }>();
  private readonly sentResources = new Set<string>();
  private readonly meshes = new Map<string, MeshData>();
  private running = false;
  /** Recalcul du document validé (prioritaire) et aperçu d'une opération en cours. */
  private queuedCommit: QueuedEvaluation | null = null;
  private queuedPreview: QueuedEvaluation | null = null;
  private crashed: Error | null = null;
  /** Recalcul en cours dans le worker (pour pouvoir abandonner un aperçu trop long). */
  private current: { job: QueuedEvaluation; requestId: number; startedAt: number } | null = null;
  readonly ready: Promise<WorkerResultMap['init']>;

  constructor(private readonly createWorker: () => Worker) {
    this.spawn();
    this.ready = this.request('init', {});
  }

  private spawn(): void {
    const worker = this.createWorker();
    this.worker = worker;
    worker.addEventListener('message', (event: MessageEvent<WorkerResponse>) => {
      if (worker === this.worker) this.onMessage(event.data);
    });
    worker.addEventListener('error', (event) => {
      if (worker !== this.worker) return;
      event.preventDefault?.();
      this.crashed = new GeometryWorkerError(
        'Le moteur de calcul géométrique ne répond plus. Enregistrez votre travail puis rechargez la page.',
        event.message,
      );
      for (const p of this.pending.values()) p.reject(this.crashed);
      this.pending.clear();
    });
  }

  /**
   * Abandonne l'aperçu en cours de calcul s'il tourne depuis au moins `minAgeMs`. Le noyau ne
   * s'interrompt pas : le worker est remplacé par un neuf, qui retrouve les formes déjà calculées
   * dans le cache du navigateur. Sans effet si d'autres requêtes attendent leur réponse.
   */
  abortPreview(minAgeMs = 0): boolean {
    const cur = this.current;
    if (!cur || !cur.job.previewFeatureId || this.crashed) return false;
    if (performance.now() - cur.startedAt < minAgeMs) return false;
    if ([...this.pending.keys()].some((id) => id !== cur.requestId)) return false;
    this.replaceWorker(cur);
    void this.pump();
    return true;
  }

  /**
   * Arrête le recalcul ou l'aperçu en cours, à la demande de l'utilisateur, avec ce qui attend
   * derrière lui (mesure, coupe… : leur demande échoue). Rien ne repart de soi-même. Rend le genre
   * de calcul arrêté, ou null si aucun n'est en cours.
   */
  stop(): 'commit' | 'preview' | null {
    const cur = this.current;
    if (!cur || this.crashed) return null;
    const waiting = [this.queuedCommit, this.queuedPreview];
    const kind = cur.job.previewFeatureId && !this.queuedCommit ? 'preview' : 'commit';
    this.queuedCommit = this.queuedPreview = null;
    this.replaceWorker(cur);
    for (const job of waiting) job?.resolve(null);
    return kind;
  }

  /** Remplace le worker, bloqué dans le noyau, par un neuf ; le calcul en cours rend `null`. */
  private replaceWorker(cur: NonNullable<GeometryClient['current']>): void {
    this.pending.delete(cur.requestId);
    const others = [...this.pending.values()];
    this.pending.clear();
    this.worker.terminate();
    this.spawn();
    this.sentResources.clear();
    this.current = null;
    this.running = false;
    cur.job.resolve(null);
    for (const p of others) p.reject(new GeometryWorkerError('Calcul arrêté.'));
  }

  private onMessage(msg: WorkerResponse): void {
    const p = this.pending.get(msg.id);
    if (!p) return;
    if ('progress' in msg) {
      p.progress?.(msg.progress, msg.step);
      return;
    }
    this.pending.delete(msg.id);
    if (msg.ok) p.resolve(msg.result);
    else p.reject(new GeometryWorkerError(msg.error.message, msg.error.detail));
  }

  private request<T extends RequestType>(
    type: T,
    body: Omit<RequestBody<T>, 'type'>,
    transfer: Transferable[] = [],
    progress?: ProgressListener,
  ): Promise<WorkerResultMap[T]> {
    if (this.crashed) return Promise.reject(this.crashed);
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, ...(progress ? { progress } : {}) });
      this.worker.postMessage({ ...body, type, id }, transfer);
    });
  }

  private async syncResources(doc: CadDocument): Promise<void> {
    // Les images (calques) ne servent qu'à l'affichage : le worker n'en a pas besoin.
    const missing = Object.values(doc.resources).filter((r) => r.kind !== 'image' && !this.sentResources.has(`${r.id}:${r.sha256}`));
    if (missing.length === 0) return;
    await this.request('resources', {
      resources: missing.map((r) => ({ id: r.id, sha256: r.sha256, fileName: r.fileName, bytes: resourceBytes(r), kind: r.kind as 'step' | 'stl' })),
    });
    for (const r of missing) this.sentResources.add(`${r.id}:${r.sha256}`);
  }

  /**
   * Recalcule le document. Avec `previewFeatureId`, il s'agit d'un aperçu : il ne remplace
   * jamais un recalcul validé en attente, et il est lui-même remplacé par l'aperçu suivant.
   * `onProgress` : avancement du calcul, de 0 à 1.
   */
  evaluate(doc: CadDocument, previewFeatureId?: Id, onProgress?: ProgressListener): Promise<EvaluationResult | null> {
    return new Promise((resolve, reject) => {
      const job: QueuedEvaluation = { doc, previewFeatureId, resolve, reject, ...(onProgress ? { onProgress } : {}) };
      if (previewFeatureId) {
        this.queuedPreview?.resolve(null);
        this.queuedPreview = job;
      } else {
        this.queuedCommit?.resolve(null);
        this.queuedCommit = job;
      }
      void this.pump();
    });
  }

  /** Vrai si un recalcul est en cours ou en attente. */
  get busy(): boolean {
    return this.running || this.queuedCommit !== null || this.queuedPreview !== null;
  }

  private async pump(): Promise<void> {
    if (this.running) return;
    const job = this.queuedCommit ?? this.queuedPreview;
    if (!job) return;
    if (job === this.queuedCommit) this.queuedCommit = null;
    else this.queuedPreview = null;
    this.running = true;
    try {
      await this.syncResources(job.doc);
      const current = { job, requestId: this.nextId, startedAt: performance.now() };
      this.current = current;
      const result = await this.request(
        'evaluate',
        {
          doc: documentForWorker(job.doc),
          knownMeshKeys: Array.from(this.meshes.keys()),
          ...(job.previewFeatureId ? { previewFeatureId: job.previewFeatureId } : {}),
        },
        [],
        job.onProgress,
      );
      for (const part of result.parts) {
        if (part.flat) {
          if (part.flat.mesh) this.rememberMesh(part.flat.meshKey, part.flat.mesh);
          else part.flat.mesh = this.meshes.get(part.flat.meshKey) ?? null;
        }
        if (!part.meshKey) continue;
        if (part.mesh) this.rememberMesh(part.meshKey, part.mesh);
        else part.mesh = this.meshes.get(part.meshKey) ?? null;
      }
      job.resolve(result);
    } catch (err) {
      job.reject(err instanceof Error ? err : new Error(String(err)));
    } finally {
      this.current = null;
      this.running = false;
      void this.pump();
    }
  }

  private rememberMesh(key: string, mesh: MeshData): void {
    this.meshes.delete(key);
    this.meshes.set(key, mesh);
    while (this.meshes.size > MESH_CACHE_LIMIT) {
      const oldest = this.meshes.keys().next().value;
      if (oldest === undefined) break;
      this.meshes.delete(oldest);
    }
  }

  /** Cache des formes du navigateur : taille, après vidage si `clear`. */
  shapeCache(clear = false): Promise<WorkerResultMap['shapeCache']> {
    return this.request('shapeCache', clear ? { clear: true } : {});
  }

  async exportStep(doc: CadDocument, partIds: Id[], placements?: ExportPlacement[], tree?: StepTree): Promise<WorkerResultMap['exportStep']> {
    await this.syncResources(doc);
    return this.request('exportStep', { doc: documentForWorker(doc), partIds, ...(placements ? { placements } : {}), ...(tree ? { tree } : {}) });
  }

  async exportStl(doc: CadDocument, partIds: Id[]): Promise<WorkerResultMap['exportStl']> {
    await this.syncResources(doc);
    return this.request('exportStl', { doc: documentForWorker(doc), partIds });
  }

  async exportFreecad(doc: CadDocument, partIds: Id[], leaves: FreecadLeaf[]): Promise<WorkerResultMap['exportFreecad']> {
    await this.syncResources(doc);
    return this.request('exportFreecad', { doc: documentForWorker(doc), partIds, leaves });
  }

  /** Maillage de la pièce juste avant une étape (arêtes reprenables par une esquisse). */
  async meshBefore(doc: CadDocument, partId: Id, featureId: Id): Promise<WorkerResultMap['meshBefore']> {
    await this.syncResources(doc);
    return this.request('meshBefore', { doc: documentForWorker(doc), partId, featureId });
  }

  /** Version d'essai d'une pièce (série d'essais) : le paramètre `parameter` vaut `value`. */
  async variant(doc: CadDocument, partId: Id, parameter: string, value: number, mark?: VariantMark, zone?: VariantZone): Promise<WorkerResultMap['variant']> {
    await this.syncResources(doc);
    return this.request('variant', { doc: documentForWorker(doc), partId, parameter, value, ...(mark ? { mark } : {}), ...(zone ? { zone } : {}) });
  }

  async export3mf(doc: CadDocument, partIds: Id[], placements?: ExportPlacement[]): Promise<WorkerResultMap['export3mf']> {
    await this.syncResources(doc);
    return this.request('export3mf', { doc: documentForWorker(doc), partIds, ...(placements ? { placements } : {}) });
  }

  inspectStep(bytes: Uint8Array, format: 'step' | 'stl' = 'step'): Promise<WorkerResultMap['inspectStep']> {
    return this.request('inspectStep', { bytes, format });
  }

  async measure(doc: CadDocument, a: MeasureTarget, b: MeasureTarget): Promise<WorkerResultMap['measure']> {
    await this.syncResources(doc);
    return this.request('measure', { doc: documentForWorker(doc), a, b });
  }

  async section(doc: CadDocument, section: SectionPlane): Promise<WorkerResultMap['section']> {
    await this.syncResources(doc);
    return this.request('section', { doc: documentForWorker(doc), section });
  }

  /** Traits vus et cachés exacts des vues d'une pièce (mise en plan). */
  async hiddenLines(doc: CadDocument, partId: Id, views: { u: Vec3; toViewer: Vec3 }[]): Promise<WorkerResultMap['hiddenLines']> {
    await this.syncResources(doc);
    return this.request('hiddenLines', { doc: documentForWorker(doc), partId, views });
  }

  async collisions(doc: CadDocument, placements: CollisionPlacement[]): Promise<WorkerResultMap['collisions']> {
    await this.syncResources(doc);
    return this.request('collisions', { doc: documentForWorker(doc), placements });
  }

  dispose(): void {
    this.worker.terminate();
  }
}
