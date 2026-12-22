/**
 * Contrôleur de l'application : traduit les actions de l'utilisateur en transactions sur le
 * document (annulables), déclenche les recalculs dans le worker, gère les modes d'édition,
 * l'enregistrement, la sauvegarde automatique et les échanges de fichiers.
 */
import { leafFilter, scopeEnsemble } from './ensemble-scope';
import { emptyHistory, recordAction, redoAction, undoAction } from '../commands/history';
import {
  addFeature,
  makeMirrorFeature,
  updatePart,
  addInstance,
  addJoint,
  addFastener,
  updateFastener,
  removeFasteners,
  insertFeatureAfter,
  fixedInstanceId,
  removeInstance,
  setFixedInstance,
  removeJoint,
  addCoupling,
  updateCoupling,
  removeCoupling,
  updateInstance,
  updateJoint,
  addPart,
  addResource,
  createDocument,
  findFeature,
  findPart,
  makeExtrudeFeature,
  makeImageFeature,
  makeImportedSolidFeature,
  makeSketchFeature,
  newMaterialId,
  newResourceId,
  removeFeaturesCascade,
  removePart,
  renameFeature,
  renamePart,
  replaceFeature,
  setPartColor,
  setPartMaterial,
  setPartVisible,
  updateFeature,
} from '../domain/document';
import { renderSettings, storedRender, type RenderSettings } from '../domain/render';
import {
  addIndependentCopy,
  addLinkedCopy,
  createEnsemble,
  dissolveEnsemble,
  ensembleInsertions,
  ensembleIsJointed,
  ensembleOf,
  ensembleParent,
  ensembleParts,
  moveEnsembleTo,
  movePartToEnsemble,
  partIsJointed,
  renameEnsemble,
  wrapEnsemble,
} from '../domain/ensembles';
import { addFolder, folderList, removeFolder, renameFolder, setFolderVisible, setPartFolder } from '../domain/folders';
import type { Assembly, ControlLawSpec, ScenarioTimeline, TimelineKey, SketchEntity, DrawingDimension, DrawingTitle, PartDrawing, MotionDof, MotionScenario, AssemblyFastener, AssemblyInstance, AssemblyJoint, CadDocument, JointEnd, FabricationSettings, Feature, FeatureType, Id, JointKind, LaserMaterial, MirrorFeature, ExtrudeFeature, PatternFeature, PlaneFeature, AxisFeature, SplitFeature, DraftFeature, ShellFeature, FaceRef, PlaneName, JointCoupling, ProjectParameter, PrintItem, PrintPlate, PrintSeries, SimulationStudy, StudyFace, SketchFeature, SketchSupport, ImageFeature, HoleFeature, LaserPlacement, MechanismStudy, MoveFeature, RevolveFeature, ServoFeature, Part, PartComponent } from '../domain/model';
import { ASSEMBLY_STUDY } from '../domain/model';
import { expressionNames, formatArea, formatLength, formatNumber, formatVolume, PARAMETER_NAME, setParameterScope } from '../domain/units';
import { applyParameters, parameterUses, renameParameterUses, resolveParameters } from '../features/parameters';
import type { FeatureDefinition, ToolInput } from '../features/definition';
import type { FeatureDraft, FieldUpdate } from '../features/panel-types';
import { FEATURE_DEFINITIONS, featureDependencies } from '../features/registry';
import { moveDefinition } from '../features/move/definition';
import { servoTargetInSketch } from '../features/servo/definition';
import { pickFaceReference, pickPlanarFaceReference } from '../features/sketch/support';
import type { GeometryClient } from '../geometry/client';
import type { EvaluationStep, ExportPlacement, MeasureTarget, PartResult, VariantZone } from '../geometry/protocol';
import type { VariantMark } from '../features/series-mark';
import { NATIVE_EXTENSION, NATIVE_MIME, parseNativeFile, serializeDocument } from '../io/native-format';
import { canonicalHistory, historyToFile, objectsComplete, packObjects, unpackObjects, type VersionHistory } from '../io/version-store';
import { addBranch, advanceBranch, commitDiff, commitOf, createVersion, deleteBranch, diffTrees, documentAt, documentOfTree, headOf, mergeBase, mergeState, mergeTrees, sameTree, switchBranch, treeAt, treeOf, type MergeSide } from '../io/versions';
import { bytesToBase64, createStepResource, verifyResources } from '../io/resources';
import { meshesToBinaryStl, STL_UNIT_NOTE } from '../io/stl';
import { canonicalFrame, originPlaneFrame, signedDistanceToFrame, type Frame3D } from '../math/frame';
import { distance3 } from '../math/vec';
import { AutosaveScheduler } from '../persistence/autosave';
import { isQuotaError, requestPersistentStorage, type ProjectRecord, type ProjectStore } from '../persistence/db';
import { ensureWritable, pickFile, pickFolder, pickFileWithHandle, readFileBytes, readGrayImage, renderSvgGray, safeFileName, saveFile, type SaveTarget } from '../persistence/files';
import { diskState, fileLinkKey, fileReadable, fileStamp, modifiedOutside, type FileLink } from '../persistence/file-link';
import { importSvgShape } from '../io/svg-import';
import type { StampShape } from '../sketch/stamp';
import { addProjected, chooseStamp, createSession, selectedStamp, setStampOptions, setPixelSize, setProjectable, setTool, type ProjectableCurve, type ProjectableFace, type SketchSession } from '../sketch/session';
import type { AdviceAction } from './advice';
import { STOP_CALC_AFTER_MS } from './calc-step';
import type { SectionPlane } from '../geometry/protocol';
import type { MeshData } from '../geometry/kernel';
import { perfSnapshot, recordEvaluation, type PerfSnapshot } from './perf';
import { allows, parseLevel, type Capability, type Level } from './levels';
import type { TutorialId } from '../tutorials';
import { applyUpdate } from './offline';
import { eulerXYZ, invertRigid4, multiply4, rotationX4, rotationY4, rotationZ4, transformDirection4, transformPoint4, translation4, type Mat4 } from '../math/mat4';
import { assemblyStepTree, clampToLimits, couplingPhase, endPart, flattenAssembly, instanceMatrix, isSphereLcs, type PlacedLeaf, type SolveOptions, JOINT_ISSUE_MESSAGES, jointFreedoms, lcsFromPick, rayAxisParam, rayPlane, solveAssembly, type AssemblyPlacement } from './assembly';
import { add3, cross3, dot3, normalize3, scale3, sub3, type Vec3 } from '../math/vec';
import { projectableGeometry, type ProjectableGeometry } from './projection';
import { externalParts } from '../features/sketch/definition';
import { DISPLAY_STYLES, type DisplayStyle } from '../viewport/part-meshes';
import { importProject, importProjectAsSubassembly } from '../io/import-subassembly';
import { addSubassembly, addSubassemblyInstance, closedDocument, openSubassembly, removeSubassembly, renameSubassembly, subassemblyContains, subassemblyContent, subassemblyList, subassemblyUses } from '../domain/subassemblies';
import { amsSlots, fabricationSettings, formatSeriesValue, newLaserMaterial, newPlate, printableParts, printLayout, selectedPlate, seriesMark, seriesValues, variantKey, type PrintLayout } from './fabrication';
import { findPlanarFace, laserLayout, optimizedPlacements, placementWarnings, type LaserLayout } from './laser';
import { partEngravings, type Engraving } from './engravings';
import { toDxf, toSvg, type VectorDocument } from '../io/vector';
import { billOfMaterials, bomCsv, DEFAULT_DIMENSIONS, technicalDrawing, templatePages, viewFromLines, VIEW_ORDER, VIEWS, type Bom, type DrawingLayout, type ProjectedView, type ViewName } from './drawings';
import { drawingsToPdf, drawingToDxf, drawingToSvg, type DrawingPage } from '../io/drawing';
import { activeCount, insertionPoint, isRolledBack, normalizeRollback, rolledBackDocument, withRollbackAt } from './rollback';
import type { Projection, StandardView } from '../viewport/camera-rig';
import type { AssemblyDragEvent, ModelPick, Viewport } from '../viewport/viewport';
import { activePart, exportAvailability, lockedReason, measureAvailability, partLocked, planarFaceSelected, sketchAvailability, suggestedSketch, toolAvailability } from './availability';
import { blendIndexFromFacePick, edgePickHint, edgeRefFromPick, faceEdgeRefs, toggleEdge, toggleFaceEdges, type EdgePickHint } from './edges';
import type { Store } from './store';
import { fastenerColor, fastenerForHole, fastenerMesh, holeFromPick, holeOf, placeFasteners, sizeFitsHole, type FastenerPlacement } from './fasteners';
import { toGlb, type GltfMesh, type GltfNode } from '../io/gltf';
import { APP_NAME, APP_VERSION } from '../meta';
import { designation, lengthsOf, type FastenerKind } from '../domain/fasteners';
import { studyMaterialId, meshSize, sameFaceRef, studyInput, studyKey, studyOf, topologyKey, withStudy, type ResultDisplay, type StudySource } from './simulation';
import { AbortedStudy, inlineSimRunner, type SimRunner } from '../sim/runner';
import { StudyError, type StudyErrorCode } from '../sim/study';
import { topologySurface } from '../sim/topology';
import { topologyOutline } from '../sim/topology-outline';
import { addClosedPolyline } from '../sketch/model';
import { libraryMaterials, fetchLibrary, libraryBaseUrl, type LibraryCatalog } from './library';
import { copyPartsInto } from '../domain/part-copy';
import { computeMechanism, computeMotion, coursePosition, defaultMechanismStudy, dofRange, drivableJoints, jointDofs, MECHANISM_STUDY, mechanismStudyOf, SCENARIO_STUDY, solveScenario, withValue } from './mechanism';
import { bakedPose, emptyTimeline, frameTimes, isAnimated, moveKey, putKey, removeKey, timelineValues, trackKey, trackKeys, valueAt, withDuration, type ScenarioView } from './scenario-timeline';
import { axisValues, checkPoints, cIdentifier, forwardOrder, invertLaw, lawCsv, lawHeader, lawPoint, type LawLabel } from './control-law';
import { massOf, partMaterial, partMaterialId } from '../domain/part-material';
import { createId, nextLocalId } from '../domain/ids';
import { fileNameFromUrl, OPEN_PARAM, projectFileUrl } from './open-link';
import { engraveSteps, paintFace } from '../domain/paint';
import { assignSheet, catalogueText, engraveColors, importSheetsFor, pruneSheets, setEngraveColor, setPaint, sheetOf, STARTER_MATERIALS, readCatalogue, removeSheet, sheetProblems, toSheet, updateSheet, type MaterialSheet } from '../domain/material-sheets';
import { activeContext, CONTEXT_PREFIX, contextOf, frameInFrame, syncContexts } from './assembly-context';
import { EMPTY_VERSION_VIEW, isDirty, partShown, type AppState, type ControlLawRun, type TimelineBake, type TimelineFrame, type ColorMode, type Dialog, type ExportFormat, type Workspace, type FabricationTab, type Mode, type PartDisplay, type Selection, type ThemeChoice, type Toast } from './state';

export interface ControllerDeps {
  client: GeometryClient;
  projects: ProjectStore | null;
  /** Calcul de simulation (worker dédié) ; absent : calcul sur le fil principal. */
  simulation?: SimRunner;
  /** Téléchargement des bibliothèques de composants (par défaut : fetch du navigateur). */
  fetch?: typeof fetch;
}

const model: Mode = { kind: 'model' };

const STUDY_ERRORS: Record<StudyErrorCode, string> = {
  NO_FIXED: 'Les faces fixées sont trop petites pour la précision choisie : choisissez une précision plus fine.',
  NO_LOAD: 'Les faces chargées sont trop petites pour la précision choisie : choisissez une précision plus fine.',
  EMPTY: 'La pièce est trop fine pour être découpée en cubes : choisissez une précision plus fine.',
  LOAD_FLOATING: 'La charge appuie sur une pièce qui ne touche pas les pièces tenues (même par une autre pièce) : elle flotterait. Vérifiez que les pièces se touchent.',
};

function displayFor(prev: PartDisplay | undefined, result: PartResult): PartDisplay {
  const failed = result.failedFeatureId !== null;
  // Durées : la dernière mesure de chaque étape encore présente (une étape en cache garde la sienne).
  const present = new Set(result.statuses.map((st) => st.featureId));
  const stepMs = Object.fromEntries(Object.entries({ ...prev?.stepMs, ...result.stepMs }).filter(([id]) => present.has(id)));
  if (failed && prev?.mesh) return { result, mesh: prev.mesh, meshKey: prev.meshKey, stale: true, stepMs };
  return { result, mesh: result.mesh, meshKey: result.meshKey, stale: failed, stepMs };
}

/** Durée (ms) avant de nommer l'étape en cours de calcul : un recalcul bref ne ferait que clignoter. */
const CALC_STEP_DELAY_MS = 300;

export class AppController {
  private viewport: Viewport | null = null;
  private readonly autosave: AutosaveScheduler | null;
  private toastId = 1;
  private evalSeq = 0;
  /**
   * Ouverture d'un projet qui n'avance plus (barre d'avancement immobile) : au-delà de ce délai,
   * on propose de recharger la page. Modifiable pour les tests.
   */
  openingStallMs = 30_000;
  private openingTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * (Re)lance la surveillance de l'ouverture en cours. Si l'avancement est le même au bout du
   * délai, le calcul ne répond sans doute plus (en général : page restée sur une version
   * précédente pendant une mise à jour) ; un message propose de recharger la page.
   */
  private watchOpening(): void {
    if (this.openingTimer) clearTimeout(this.openingTimer);
    this.openingTimer = null;
    const watched = this.state.opening;
    if (!watched) return;
    this.openingTimer = setTimeout(() => {
      this.openingTimer = null;
      const now = this.state.opening;
      if (!now || now.name !== watched.name || now.progress !== watched.progress) return;
      // Une étape longue est en cours (elle est affichée, et peut s'arrêter) : ce n'est pas un blocage.
      if (this.lastStep) return;
      this.toast('error', `L’ouverture de « ${now.name} » n’avance plus. Si VibeCAD vient d’être mis à jour, recharger la page la débloque (le projet est conservé).`, {
        actionLabel: 'Recharger la page',
        action: () => applyUpdate(),
      });
    }, this.openingStallMs);
  }
  private previewSeq = 0;
  private fitPending = true;
  /** Nouvelle esquisse en cours de création (pas encore dans le document). */
  private newSketch: SketchFeature | null = null;
  /** Derniers repères connus des esquisses (édition d'une esquisse bloquée). */
  private readonly lastFrames = new Map<Id, Frame3D>();

  constructor(
    readonly store: Store<AppState>,
    private readonly deps: ControllerDeps,
  ) {
    this.autosave = deps.projects ? new AutosaveScheduler(deps.projects, (autosave) => this.patchProject({ autosave }), undefined, (doc, savedAt) => this.projectText(doc, savedAt)) : null;
  }

  get state(): AppState {
    return this.store.get();
  }

  private set(partial: Partial<AppState>): void {
    if (partial.evaluating !== undefined && partial.evaluating !== this.state.evaluating) {
      this.busySince = performance.now();
      if (!partial.evaluating) {
        if (this.stepTimer) clearTimeout(this.stepTimer);
        this.stepTimer = null;
        this.lastStep = null;
        partial = { ...partial, calcStep: null };
      }
    }
    // Les champs numériques connaissent les paramètres du projet (équations comme « largeur/2 »).
    if (partial.doc && partial.doc.parameters !== this.state.doc.parameters) setParameterScope(resolveParameters(partial.doc.parameters ?? []).values);
    // Séries d'essais : les versions calculées ne valent plus dès que le modèle change.
    if (partial.doc && !partial.printVariants && (partial.doc.parts !== this.state.doc.parts || partial.doc.parameters !== this.state.doc.parameters || partial.doc.resources !== this.state.doc.resources)) {
      if (Object.keys(this.state.printVariants).length) partial = { ...partial, printVariants: {} };
    }
    // Esquisse refermée : la pièce d'avant l'esquisse ne sert plus.
    if (partial.mode && partial.mode.kind !== 'sketch' && this.state.sketchBase) partial = { ...partial, sketchBase: null };
    // Changement d'atelier : la liste survolée disparaît, la liaison montrée aussi.
    if (partial.workspace && partial.workspace !== this.state.workspace && this.state.hoverJoint) partial = { ...partial, hoverJoint: null };
    this.store.patch(partial);
    if (partial.doc || partial.display || partial.workspace || partial.fabricationTab) this.schedulePrintVariants();
  }

  private patchProject(partial: Partial<AppState['project']>): void {
    this.set({ project: { ...this.state.project, ...partial } });
  }

  /** Relevé du moniteur de charge (recalculs, mémoire, rendu 3D). */
  perfSnapshot(): PerfSnapshot {
    return perfSnapshot(this.viewport?.stats() ?? null);
  }

  /** Cache des formes (pièces déjà calculées, gardées dans le navigateur) : taille ; `clear` le vide. */
  async shapeCache(clear = false): Promise<{ count: number; bytes: number } | null> {
    try {
      const r = await this.deps.client.shapeCache(clear);
      if (clear) this.toast('info', 'Cache des formes vidé : les pièces seront recalculées à la prochaine ouverture.');
      return r;
    } catch {
      return null;
    }
  }

  /** Moniteur ouvert : la vue mesure aussi le temps de la carte graphique (si le navigateur le permet). */
  setPerfMonitoring(on: boolean): void {
    if (this.viewport) {
      this.viewport.measureGpu = on;
      this.viewport.requestRender();
    }
  }

  attachViewport(viewport: Viewport | null): void {
    this.viewport = viewport;
  }

  // =========================================================================
  // Démarrage

  async start(): Promise<void> {
    this.deps.client.ready
      .then((info) => {
        this.set({ kernel: { status: 'ready', initMs: info.initMs } });
        void this.evaluate();
      })
      .catch((err: Error) => {
        this.set({ kernel: { status: 'error', message: err.message } });
      });
    // Lien d'ouverture (?open=adresse) : le projet en ligne remplace la reprise de la dernière session.
    const linked = takeOpenParam();
    if (!linked || !(await this.openFromLink(linked))) await this.restoreLastSession();
    if (this.deps.projects) void requestPersistentStorage();
    const mascot = await this.deps.projects?.getSetting<{ hidden?: boolean; collapsed?: boolean }>('mascot').catch(() => undefined);
    if (mascot) this.set({ mascot: { ...this.state.mascot, hidden: mascot.hidden ?? true, collapsed: !!mascot.collapsed } });
    // Niveau : celui de l'adresse (?niveau=expert, pratique pour un lien donné en classe), sinon celui retenu.
    const fromUrl = parseLevel(new URLSearchParams(globalThis.location?.search ?? '').get('niveau'));
    const saved = parseLevel(await this.deps.projects?.getSetting<string>('level').catch(() => undefined));
    if (fromUrl) this.setLevel(fromUrl);
    else if (saved) this.setLevel(saved, false);
    // Première ouverture (aucun niveau retenu) : on propose de le choisir ; Expert par défaut.
    else if (this.deps.projects && !this.state.dialog) this.set({ dialog: { kind: 'choose-level' } });
    const tips = await this.deps.projects?.getSetting<boolean>('tips').catch(() => undefined);
    if (tips === false) this.set({ tips: false });
    const theme = await this.deps.projects?.getSetting<string>('theme').catch(() => undefined);
    if (theme === 'light' || theme === 'dark') this.set({ theme });
    const style = await this.deps.projects?.getSetting<string>('displayStyle').catch(() => undefined);
    if (DISPLAY_STYLES.includes(style as DisplayStyle)) this.set({ displayStyle: style as DisplayStyle });
    const edgeWidth = await this.deps.projects?.getSetting<number>('edgeWidth').catch(() => undefined);
    if (typeof edgeWidth === 'number' && edgeWidth >= 0.5 && edgeWidth <= 4) this.set({ edgeWidth });
    const zoomSpeed = await this.deps.projects?.getSetting<number>('zoomSpeed').catch(() => undefined);
    if (typeof zoomSpeed === 'number' && zoomSpeed >= 0.2 && zoomSpeed <= 4) this.set({ zoomSpeed });
    const shown = await this.deps.projects?.getSetting<{ sketches?: boolean; datums?: boolean }>('shownInView').catch(() => undefined);
    if (shown) this.set({ showSketches: shown.sketches !== false, showDatums: shown.datums !== false });
    if ((await this.deps.projects?.getSetting<boolean>('blendXray').catch(() => undefined)) === false) this.set({ blendXray: false });
    const grid = await this.deps.projects?.getSetting<boolean>('sketchGrid').catch(() => undefined);
    if (grid === false) this.set({ sketchGrid: false });
    if (await this.deps.projects?.getSetting<boolean>('slicerHelpSeen').catch(() => undefined)) this.set({ slicerHelpSeen: true });
    // Matières réelles par défaut : une pièce sans fiche garde sa couleur de conception.
    if ((await this.deps.projects?.getSetting<string>('colorMode').catch(() => undefined)) === 'design') this.set({ colorMode: 'design' });
    const catalogue = await this.deps.projects?.getSetting<unknown[]>('materialCatalogue').catch(() => undefined);
    if (Array.isArray(catalogue)) this.set({ materialCatalogue: catalogue.map(toSheet).filter((m): m is MaterialSheet => !!m && sheetProblems(m).length === 0) });
    const libraries = await this.deps.projects?.getSetting<string[]>('libraries').catch(() => undefined);
    if (Array.isArray(libraries) && libraries.every((l) => typeof l === 'string')) this.set({ libraries });
  }

  // ----- Matières (voir docs/conception-matieres.md)

  /** Couleurs de conception ou matières réelles, dans tous les ateliers. */
  setColorMode(colorMode: ColorMode): void {
    this.set({ colorMode });
    void this.deps.projects?.setSetting('colorMode', colorMode).catch(() => undefined);
  }

  /** Pinceau : la fiche à poser sur les faces touchées, la gomme, ou arrêter (null). */
  setBrush(brush: MaterialSheet | 'erase' | null): void {
    this.set({ brush });
  }

  /** Face touchée avec le pinceau : elle prend la matière choisie, ou reprend celle de sa pièce (gomme). */
  private paintPick(pick: ModelPick | null): void {
    const brush = this.state.brush;
    if (!brush || !pick || pick.kind !== 'face') return;
    const partId = pick.partId.split(':')[1] ?? pick.partId;
    const part = findPart(this.state.doc, partId);
    const face = this.state.display[partId]?.mesh?.faces[pick.index];
    // Zone gravée : désignée par sa gravure (elle porte aussi l'étiquette de la face où elle est posée).
    const marks = part ? engraveSteps(part) : new Set<Id>();
    const own = face?.tags.filter((t) => marks.has(t.featureId)) ?? [];
    const ref = part && face ? pickFaceReference(own.length ? own : face.tags, part) : null;
    if (!part || !ref) return;
    if (sheetOf(this.state.doc, part)?.process !== 'print') return this.explain(`Seule une pièce imprimée se peint : choisissez d’abord une matière d’impression 3D pour « ${part.name} ».`);
    const sheet = brush === 'erase' ? null : brush;
    // Zone gravée : sa couleur est gardée même si c'est celle de la pièce, sinon elle suivrait la
    // face où elle est posée (peinte, peut-être, d'une autre couleur).
    const paint = paintFace(part.paint, ref, sheet?.id ?? null, marks.has(ref.featureId) ? undefined : part.make);
    // Ancienne couleur donnée à toute la gravure : le pinceau la remplace, zone par zone.
    const legacy = part.features.find((f) => f.id === ref.featureId && f.type === 'engrave' && f.params.material);
    if (!legacy && JSON.stringify(paint ?? null) === JSON.stringify(part.paint ?? null)) return;
    const doc = legacy ? setEngraveColor(this.state.doc, partId, legacy.id, null) : this.state.doc;
    this.commit(setPaint(doc, partId, paint, sheet ?? undefined), sheet ? `Peindre une face de « ${part.name} » en ${sheet.name}` : `Rendre sa matière à une face de « ${part.name} »`);
  }

  /** Fiches de tous les catalogues : le sien, ceux des bibliothèques, ceux livrés avec VibeCAD. */
  allCatalogueSheets(): MaterialSheet[] {
    return [...this.state.materialCatalogue, ...libraryMaterials(this.state.libraryCatalogs).flatMap((l) => l.sheets), ...STARTER_MATERIALS];
  }

  /** Ouvre l'atelier Fabrication sur les matières des pièces. */
  showMaterials(): void {
    this.setWorkspace('fabrication');
    if (this.state.workspace === 'fabrication') this.setFabricationTab('materials');
  }

  /** Fiche matière d'une pièce (copiée dans le projet si elle vient d'un catalogue) ; null : aucune. */
  setPartSheet(partId: Id, sheet: MaterialSheet | null): void {
    const part = findPart(this.state.doc, partId);
    if (!part || (part.make ?? null) === (sheet?.id ?? null)) return;
    this.commit(assignSheet(this.state.doc, partId, sheet), sheet ? `« ${part.name} » en ${sheet.name}` : `« ${part.name} » sans matière choisie`);
  }

  /** Nouvelle fiche, à compléter, donnée à la pièce et ouverte dans le panneau des matières. */
  createSheetFor(partId: Id): void {
    const part = findPart(this.state.doc, partId);
    if (!part) return;
    const from = sheetOf(this.state.doc, part);
    const id = newMaterialId(this.state.doc);
    const sheet: MaterialSheet = from ? { ...from, id, name: `${from.name} (variante)` } : { id, name: 'Nouvelle matière', base: part.material ?? 'pla', process: 'print', color: part.color };
    this.commit(assignSheet(this.state.doc, partId, sheet), `Nouvelle matière pour « ${part.name} »`);
    this.set({ openSheet: id, rightPanelHidden: false });
  }

  setOpenSheet(id: Id | null): void {
    this.set({ openSheet: id });
  }

  /** Modifie une fiche du projet (les pièces qui l'utilisent suivent). */
  updateProjectSheet(sheet: MaterialSheet): void {
    const before = this.state.doc.materials?.find((m) => m.id === sheet.id);
    if (!before || JSON.stringify(before) === JSON.stringify(sheet)) return;
    const problems = sheetProblems(sheet);
    if (problems.length) return this.explain(`Fiche non modifiée : ${problems.join(', ')}.`);
    this.commit(updateSheet(this.state.doc, sheet), `Modifier la matière « ${sheet.name} »`);
  }

  /** Retire une fiche du projet ; ses pièces n'ont plus de matière choisie. */
  removeProjectSheet(sheetId: Id): void {
    const sheet = this.state.doc.materials?.find((m) => m.id === sheetId);
    if (!sheet) return;
    this.commit(removeSheet(this.state.doc, sheetId), `Retirer la matière « ${sheet.name} » de ses pièces`);
  }

  /** Garde une fiche dans le catalogue personnel de l'appareil (remplace celle de même identifiant). */
  keepSheetInCatalogue(sheet: MaterialSheet): void {
    const own = sheet.id.startsWith('my-') ? sheet : { ...sheet, id: createId('my', new Set(this.state.materialCatalogue.map((m) => m.id))) };
    const list = [...this.state.materialCatalogue.filter((m) => m.id !== own.id), own];
    this.saveCatalogue(list);
    this.toast('success', `« ${own.name} » est dans votre catalogue : vous la retrouverez dans vos autres projets.`);
  }

  removeSheetFromCatalogue(sheetId: Id): void {
    this.saveCatalogue(this.state.materialCatalogue.filter((m) => m.id !== sheetId));
  }

  private saveCatalogue(list: MaterialSheet[]): void {
    this.set({ materialCatalogue: list });
    void this.deps.projects?.setSetting('materialCatalogue', list).catch(() => undefined);
  }

  /** Enregistre le catalogue personnel dans un fichier, pour le passer à un autre appareil. */
  async exportCatalogue(): Promise<void> {
    const list = this.state.materialCatalogue;
    if (list.length === 0) return this.explain('Votre catalogue est vide : gardez d’abord une matière du projet.');
    await this.download(new Blob([catalogueText(list)], { type: 'application/json' }), 'Mes matières VibeCAD', 'json', `${list.length} matière(s).`);
  }

  /** Ajoute au catalogue personnel les fiches d'un fichier exporté. */
  async importCatalogue(): Promise<void> {
    const file = await pickFile('.json,application/json');
    if (!file) return;
    const read = readCatalogue(await file.text());
    if (!read) return this.toast('error', `« ${file.name} » n’est pas un catalogue de matières.`);
    const byId = new Map(this.state.materialCatalogue.map((m) => [m.id, m]));
    for (const s of read.sheets) byId.set(s.id, s);
    this.saveCatalogue([...byId.values()]);
    this.toast('success', `${read.sheets.length} matière(s) ajoutée(s) à votre catalogue${read.rejected ? `, ${read.rejected} écartée(s) (incomplètes)` : ''}.`);
  }

  // ----- Bibliothèques de composants (voir docs/bibliotheques.md)

  /** Ouvre la fenêtre des composants ; les catalogues se chargent (une fois par session). */
  openComponents(replacing?: Id): void {
    if (this.state.mode.kind !== 'model') return this.explain('Terminez d’abord l’opération en cours.');
    this.set({ dialog: { kind: 'components', inserting: null, ...(replacing ? { replacing } : {}) } });
    void this.loadLibraries();
  }

  /** Rend modifiable l'historique d'un composant de bibliothèque. */
  unlockComponent(partId: Id): void {
    const part = findPart(this.state.doc, partId);
    if (!part?.component || part.component.editable) return;
    this.commit(
      { ...this.state.doc, parts: this.state.doc.parts.map((p) => (p.id === partId ? { ...p, component: { ...part.component!, editable: true } } : p)) },
      `Rendre « ${part.name} » modifiable`,
    );
  }

  /** Charge les catalogues pas encore chargés (tous si `force`, pour actualiser). */
  async loadLibraries(force = false): Promise<void> {
    const sources = this.state.libraries;
    const known = new Map(this.state.libraryCatalogs.map((c) => [c.source, c]));
    const todo = sources.filter((src) => force || !known.has(src) || known.get(src)!.status === 'error');
    const order = () => sources.map((src) => known.get(src)).filter((c): c is LibraryCatalog => !!c);
    // Un catalogue déjà chargé reste affiché pendant qu'on l'actualise.
    for (const src of todo) if (known.get(src)?.status !== 'ready') known.set(src, { source: src, status: 'loading' });
    this.set({ libraryCatalogs: order() });
    await Promise.all(
      todo.map(async (src) => {
        const catalog = await fetchLibrary(src, this.deps.fetch ?? fetch);
        if (!this.state.libraries.includes(src)) return;
        // Actualisation ratée : on garde le catalogue déjà chargé.
        if (catalog.status === 'error' && known.get(src)?.status === 'ready') {
          this.toast('error', `Bibliothèque non actualisée : ${catalog.error}`);
          return;
        }
        known.set(src, catalog);
        this.set({ libraryCatalogs: this.state.libraries.map((l) => known.get(l) ?? this.state.libraryCatalogs.find((c) => c.source === l)).filter((c): c is LibraryCatalog => !!c) });
      }),
    );
  }

  /** Ajoute une bibliothèque (adresse d'un dépôt GitHub ou d'un dossier web avec index.json). */
  addLibrary(source: string): boolean {
    const src = source.trim().replace(/\/+$/, '');
    if (!libraryBaseUrl(src)) {
      this.explain('Adresse invalide : indiquez l’adresse https d’un dépôt GitHub (https://github.com/compte/dépôt) ou d’un dossier web contenant index.json.');
      return false;
    }
    if (this.state.libraries.includes(src)) return true;
    const libraries = [...this.state.libraries, src];
    this.set({ libraries });
    void this.deps.projects?.setSetting('libraries', libraries).catch(() => undefined);
    void this.loadLibraries();
    return true;
  }

  removeLibrary(source: string): void {
    const libraries = this.state.libraries.filter((l) => l !== source);
    this.set({ libraries, libraryCatalogs: this.state.libraryCatalogs.filter((c) => c.source !== source) });
    void this.deps.projects?.setSetting('libraries', libraries).catch(() => undefined);
  }

  /**
   * Insère un composant : sa pièce paramétrique (.vibecad, historique complet) est copiée dans le
   * projet ; dans l'atelier Assemblage, elle est aussi insérée dans l'assemblage. Un composant livré
   * seulement en STEP passe par la fenêtre d'import.
   */
  async insertComponent(source: string, componentId: string): Promise<void> {
    const catalog = this.state.libraryCatalogs.find((c) => c.source === source);
    const component = catalog?.status === 'ready' ? catalog.index.collections.flatMap((c) => c.components).find((k) => k.id === componentId) : undefined;
    if (!catalog || catalog.status !== 'ready' || !component) return;
    const fetcher = this.deps.fetch ?? fetch;
    const dialog = this.state.dialog;
    const replacing = dialog?.kind === 'components' && dialog.replacing ? findPart(this.state.doc, dialog.replacing) : undefined;
    this.set({ dialog: { kind: 'components', inserting: `${source}|${componentId}`, ...(replacing ? { replacing: replacing.id } : {}) } });
    try {
      if (!component.files.vibecad) {
        if (replacing) throw new Error('Ce composant n’existe qu’en STEP : il ne peut pas en remplacer un autre. Insérez-le comme nouvelle pièce.');
        const res = await fetcher(`${catalog.base}${component.files.step}`);
        if (!res.ok) throw new Error(`Fichier STEP introuvable (réponse ${res.status}).`);
        const bytes = new Uint8Array(await res.arrayBuffer());
        await this.beginImport(new File([bytes], `${component.id}.step`, { type: 'model/step' }));
        return;
      }
      const res = await fetcher(`${catalog.base}${component.files.vibecad}`);
      if (!res.ok) throw new Error(`Fichier du composant introuvable (réponse ${res.status}).`);
      const parsed = parseNativeFile(await res.text());
      if (!parsed.ok) throw new Error(parsed.error);
      if (this.state.mode.kind !== 'model') throw new Error('Terminez d’abord l’opération en cours.');
      // Esquisses masquées : seul le volume du composant s'affiche (l'œil de l'historique les remontre).
      const copy = copyPartsInto(this.state.doc, parsed.doc, parsed.doc.parts.slice(0, 1).map((p) => p.id), { hideSketches: true });
      const partId = copy.partIds[0]!;
      // Nom unique dans le projet : « Roulement 608-2RS (2) » pour un second exemplaire.
      const base = findPart(copy.doc, partId)!.name;
      const taken = new Set(this.state.doc.parts.filter((p) => p.id !== replacing?.id).map((p) => p.name));
      let name = base;
      for (let n = 2; taken.has(name); n++) name = `${base} (${n})`;
      let doc = name === base ? copy.doc : renamePart(copy.doc, partId, name);
      // Origine : le composant garde un historique verrouillé tant qu'il n'est pas rendu modifiable.
      const origin: PartComponent = { library: source, id: component.id, name: component.name };
      doc = { ...doc, parts: doc.parts.map((p) => (p.id === partId ? { ...p, component: origin } : p)) };
      // Matière : les fiches du composant s'il en a, sinon une fiche « achetée » d'après sa matière (acier, aluminium).
      doc = importSheetsFor(doc, partId, parsed.doc.materials);
      const inserted = findPart(doc, partId)!;
      const bought = inserted.make ? undefined : STARTER_MATERIALS.find((m) => m.process === 'bought' && m.base === inserted.material);
      if (bought) doc = assignSheet(doc, partId, bought);
      if (replacing) return this.finishReplace(doc, replacing, partId);
      const inAssembly = this.state.workspace === 'assembly';
      if (!inAssembly) this.fitPending = true;
      this.commit(doc, `Insérer le composant « ${name} »`, {
        dialog: null,
        ...(inAssembly ? {} : { activePartId: partId, selection: { kind: 'part' as const, partId } }),
      });
      this.toast('success', `« ${name} » ajouté au projet (${catalog.index.name}).`);
      if (inAssembly) await this.insertWhenComputed(partId);
    } catch (err) {
      const d = this.state.dialog;
      if (d?.kind === 'components') this.set({ dialog: { ...d, inserting: null } });
      this.toast('error', `Le composant « ${component.name} » n’a pas pu être inséré.`, { detail: (err as Error).message });
    }
  }

  /**
   * Remplace une pièce par un composant fraîchement copié (`newId`) : la pièce garde son
   * identifiant (assemblage, dossier, visibilité), prend la forme, le nom et la matière du composant.
   * Si les deux historiques ont la même suite d'étapes (même famille de composants), les liaisons
   * et la visserie qui s'accrochaient à l'ancienne forme suivent la nouvelle.
   */
  private finishReplace(doc: CadDocument, old: Part, newId: Id): void {
    const fresh = findPart(doc, newId)!;
    const same = fresh.features.length === old.features.length && fresh.features.every((f, i) => f.type === old.features[i]!.type);
    const map = new Map(same ? old.features.map((f, i) => [f.id, fresh.features[i]!.id] as const) : []);
    const { folder, visible } = old;
    const replaced: Part = { ...fresh, id: old.id, visible, ...(folder ? { folder } : {}) };
    if (!folder) delete replaced.folder;
    doc = { ...doc, parts: doc.parts.filter((p) => p.id !== newId).map((p) => (p.id === old.id ? replaced : p)) };
    // Exemplaires dans l'assemblage nommés d'après l'ancienne pièce : nommés d'après la nouvelle.
    if (doc.assembly) {
      const rename = (n: string) => (n.startsWith(old.name) ? replaced.name + n.slice(old.name.length) : n);
      doc = { ...doc, assembly: { ...doc.assembly, instances: doc.assembly.instances.map((i) => (i.partId === old.id ? { ...i, name: rename(i.name) } : i)) } };
    }
    if (map.size) {
      const remap = <T>(value: T): T => JSON.parse(JSON.stringify(value), (_k, v) => (typeof v === 'string' && map.has(v) ? map.get(v) : v)) as T;
      doc = { ...doc, ...(doc.assembly ? { assembly: remap(doc.assembly) } : {}), ...(doc.subassemblies ? { subassemblies: remap(doc.subassemblies) } : {}) };
    }
    const { [old.id]: _r, ...rollback } = this.state.rollback;
    this.commit(doc, `Remplacer « ${old.name} » par « ${replaced.name} »`, { dialog: null, rollback, selection: { kind: 'part', partId: old.id } });
    const used = (this.state.doc.assembly?.instances ?? []).some((i) => i.partId === old.id);
    this.toast(
      'success',
      used && !same ? `« ${old.name} » remplacé par « ${replaced.name} ». Les liaisons accrochées à l’ancienne forme sont à reprendre.` : `« ${old.name} » remplacé par « ${replaced.name} ».`,
    );
  }

  /** Insère la pièce dans l'assemblage dès que son volume est calculé. */
  private async insertWhenComputed(partId: Id, timeout = 30_000): Promise<void> {
    // La pose d'office (`placeMissingParts`) laisse cette pièce de côté : sinon elle serait posée deux fois.
    this.insertPending.add(partId);
    try {
      const start = Date.now();
      while (Date.now() - start < timeout) {
        if ((this.state.display[partId]?.result.analysis?.solidCount ?? 0) > 0) return this.insertInstance(partId);
        await new Promise((r) => setTimeout(r, 100));
      }
    } finally {
      this.insertPending.delete(partId);
    }
  }

  /** Pièces dont l'insertion dans l'assemblage attend la fin de leur calcul. */
  private readonly insertPending = new Set<Id>();

  // ----- Collisions de l'assemblage

  private collisionBusy = false;
  private collisionAgain = false;

  /** Active ou coupe la recherche de collisions de l'assemblage (refaite après chaque changement). */
  toggleCollisions(on?: boolean): void {
    const check = on ?? !this.state.collisionCheck;
    this.set({ collisionCheck: check, collisions: check ? this.state.collisions : null });
    if (check) void this.refreshCollisions();
  }

  private async refreshCollisions(): Promise<void> {
    if (this.collisionBusy) {
      this.collisionAgain = true;
      return;
    }
    const placement = this.assemblyPlacement();
    if (!this.state.collisionCheck || !placement || this.state.kernel.status !== 'ready') return;
    const leaves = this.assemblyLeaves(placement);
    this.collisionBusy = true;
    const revision = this.state.revision;
    try {
      const placements = leaves.map((l) => ({ instanceId: l.key, partId: l.partId, matrix: [...l.matrix] }));
      const { collisions } = await this.deps.client.collisions(this.state.doc, placements);
      if (this.state.collisionCheck) this.set({ collisions: { key: `${revision}`, items: collisions } });
    } catch (err) {
      this.toast('error', 'La recherche de collisions a échoué.', { detail: (err as Error).message });
    } finally {
      this.collisionBusy = false;
      if (this.collisionAgain || revision !== this.state.revision) {
        this.collisionAgain = false;
        if (this.state.collisionCheck) void this.refreshCollisions();
      }
    }
  }

  /** Montre ou cache le centre de gravité de la pièce active. */
  /** Montre les pièces de tôlerie à plat (développé), ou pliées. */
  toggleUnfolded(on?: boolean): void {
    this.set({ unfolded: on ?? !this.state.unfolded, fitRequest: this.state.fitRequest + 1 });
  }

  toggleCentroid(on?: boolean): void {
    this.set({ showCentroid: on ?? !this.state.showCentroid });
  }

  // ----- Vue en coupe (affichage seulement)

  private sectionSeq = 0;
  private sectionBusy = false;
  private sectionAgain = false;

  /** Active, règle ou coupe la vue en coupe. Au premier affichage, le plan passe au milieu des pièces. */
  setSection(patch: Partial<SectionPlane> | null): void {
    if (patch === null) {
      this.set({ section: null, sectionParts: null });
      return;
    }
    const current = this.state.section ?? { plane: 'XZ' as const, offset: 0, flip: false };
    let next: SectionPlane = { ...current, ...patch };
    if (!this.state.section || (patch.plane && patch.plane !== current.plane && patch.offset === undefined)) {
      const range = this.sectionRange(next.plane);
      if (range) next = { ...next, offset: Math.round(((range[0] + range[1]) / 2) * 10) / 10 };
    }
    this.set({ section: next, hover: null });
    void this.refreshSection();
  }

  /** Étendue des pièces le long de l'axe perpendiculaire au plan de coupe (null : aucun volume). */
  sectionRange(plane: SectionPlane['plane']): [number, number] | null {
    const axis = plane === 'XY' ? 'z' : plane === 'XZ' ? 'y' : 'x';
    let lo = Infinity;
    let hi = -Infinity;
    for (const d of Object.values(this.state.display)) {
      const b = d.result.analysis?.bbox;
      if (!b) continue;
      lo = Math.min(lo, b.min[axis]);
      hi = Math.max(hi, b.max[axis]);
    }
    return lo <= hi ? [lo, hi] : null;
  }

  /** Demande au moteur les pièces coupées (une seule demande à la fois, la dernière gagne). */
  private async refreshSection(): Promise<void> {
    if (this.sectionBusy) {
      this.sectionAgain = true;
      return;
    }
    const section = this.state.section;
    if (!section || this.state.kernel.status !== 'ready') return;
    this.sectionBusy = true;
    const seq = ++this.sectionSeq;
    try {
      const doc = rolledBackDocument(this.state.doc, this.state.rollback);
      const result = await this.deps.client.section(doc, section);
      if (seq === this.sectionSeq && this.state.section) {
        const parts: Record<Id, { mesh: MeshData | null; cutFaces: number[] }> = {};
        for (const p of result.parts) parts[p.partId] = { mesh: p.mesh, cutFaces: p.cutFaces };
        this.set({ sectionParts: { key: `${this.state.revision}|${section.plane}|${section.offset}|${section.flip}`, parts } });
      }
    } catch (err) {
      this.toast('error', 'La vue en coupe n’a pas pu être calculée.', { detail: (err as Error).message });
    } finally {
      this.sectionBusy = false;
      if (this.sectionAgain) {
        this.sectionAgain = false;
        void this.refreshSection();
      }
    }
  }

  /** Bulles d'explication du chat au survol : activées ou non (retenu sur l'appareil). */
  setTips(on: boolean): void {
    this.set({ tips: on });
    void this.deps.projects?.setSetting('tips', on).catch(() => undefined);
  }

  /** Thème de l'interface (automatique : celui du système). */
  /** Mode d'affichage des pièces, retenu sur l'appareil. */
  setDisplayStyle(displayStyle: DisplayStyle): void {
    this.set({ displayStyle });
    void this.deps.projects?.setSetting('displayStyle', displayStyle).catch(() => undefined);
  }

  /** Affiche ou masque toutes les esquisses, ou tous les plans et axes de construction (retenu sur l'appareil). */
  setShownInView(what: 'sketches' | 'datums', on: boolean): void {
    this.set(what === 'sketches' ? { showSketches: on } : { showDatums: on });
    void this.deps.projects?.setSetting('shownInView', { sketches: this.state.showSketches, datums: this.state.showDatums }).catch(() => undefined);
  }

  /** Vitesse du zoom à la molette (0,2 à 4 ; 1 : normale), retenue sur l'appareil. */
  setZoomSpeed(speed: number): void {
    const zoomSpeed = Math.max(0.2, Math.min(4, Math.round(speed * 10) / 10));
    this.set({ zoomSpeed });
    void this.deps.projects?.setSetting('zoomSpeed', zoomSpeed).catch(() => undefined);
  }

  /** Arêtes cachées montrées pendant le choix des arêtes d'un congé ou d'un chanfrein. */
  setBlendXray(on: boolean): void {
    this.set({ blendXray: on });
    void this.deps.projects?.setSetting('blendXray', on).catch(() => undefined);
  }

  /**
   * Arête de la liste des arêtes choisies mise en avant dans la vue 3D : `picked` (clic sur sa
   * ligne, un second clic la relâche) ou `hover` (survol de la ligne) ; `null` : aucune.
   */
  focusDraftEdge(kind: 'picked' | 'hover', index: number | null): void {
    if (this.state.mode.kind !== 'feature') return;
    const draftId = this.state.mode.draft.feature.id;
    const prev = this.state.edgeFocus?.draftId === draftId ? this.state.edgeFocus : { draftId, picked: null, hover: null };
    const next = kind === 'picked' ? { ...prev, picked: index !== null && prev.picked === index ? null : index } : { ...prev, hover: index };
    if (next.picked === prev.picked && next.hover === prev.hover && this.state.edgeFocus === prev) return;
    this.set({ edgeFocus: next.picked === null && next.hover === null ? null : next });
  }

  /** Épaisseur des arêtes des pièces (0,5 à 4 px), retenue sur l'appareil. */
  setEdgeWidth(width: number): void {
    const edgeWidth = Math.max(0.5, Math.min(4, Math.round(width * 2) / 2));
    this.set({ edgeWidth });
    void this.deps.projects?.setSetting('edgeWidth', edgeWidth).catch(() => undefined);
  }

  setTheme(theme: ThemeChoice): void {
    this.set({ theme });
    void this.deps.projects?.setSetting('theme', theme).catch(() => undefined);
  }

  /** Aimantation à la grille au début des esquisses ; s'applique aussi à l'esquisse ouverte. */
  setSketchGrid(on: boolean): void {
    this.set({ sketchGrid: on });
    void this.deps.projects?.setSetting('sketchGrid', on).catch(() => undefined);
    const mode = this.state.mode;
    if (mode.kind === 'sketch' && mode.session.snapToGrid !== on) this.updateSession((x) => ({ ...x, snapToGrid: on }));
  }

  /** Préférences de l'appareil remises à leur valeur de départ. */
  resetPreferences(): void {
    this.setLevel('expert');
    this.setTips(true);
    this.setTheme('auto');
    this.setSketchGrid(true);
    this.setDisplayStyle('shaded-edges');
    this.setEdgeWidth(1);
    this.setMascot({ hidden: true, collapsed: false, dismissed: null });
    this.set({ slicerHelpSeen: false });
    void this.deps.projects?.setSetting('slicerHelpSeen', false).catch(() => undefined);
  }

  /** Change le niveau de l'interface ; ce qui n'est plus montré est refermé. */
  setLevel(level: Level, persist = true): void {
    const s = this.state;
    const patch: Partial<AppState> = { level };
    // Les sous-assemblages ne sont plus montrés : on revient à l'assemblage principal.
    if (s.doc.editingSubassembly && !allows(level, 'assembly:subassemblies')) Object.assign(patch, { doc: closedDocument(s.doc), assemblySelection: null });
    if (s.workspace === 'assembly' && !allows(level, 'workspace:assembly')) Object.assign(patch, { workspace: 'parts', assemblySelection: null });
    if ((s.fabricationTab === 'laser' && !allows(level, 'fabrication:laser')) || (s.fabricationTab === 'docs' && !allows(level, 'fabrication:docs'))) {
      patch.fabricationTab = 'print';
    }
    this.set(patch);
    const mode = this.state.mode;
    if (mode.kind === 'sketch' && !allows(level, `sketch:${mode.session.tool}`)) this.updateSession((x) => setTool(x, 'select'));
    if (persist) void this.deps.projects?.setSetting('level', level).catch(() => undefined);
  }

  /** Vrai si le niveau actuel montre cet outil. */
  can(cap: Capability): boolean {
    return allows(this.state.level, cap);
  }

  private async restoreLastSession(): Promise<void> {
    const store = this.deps.projects;
    if (!store) {
      this.patchProject({ storageAvailable: false });
      return;
    }
    try {
      const lastId = await store.getSetting<string>('lastProjectId');
      const drafts = await store.listAutosaves();
      const draft = drafts.find((d) => d.projectId === lastId) ?? drafts[0];
      if (draft) {
        const saved = await store.getProject(draft.projectId);
        this.set({ dialog: { kind: 'recovery', autosave: draft, savedAt: saved?.savedAt ?? null } });
        return;
      }
      if (lastId) {
        const project = await store.getProject(lastId);
        if (project) await this.loadStored(project);
      }
    } catch {
      this.patchProject({ storageAvailable: false });
    }
  }

  async recover(): Promise<void> {
    const d = this.state.dialog;
    if (d?.kind !== 'recovery' || !this.deps.projects) return;
    const rec = await this.deps.projects.getAutosave(d.autosave.projectId);
    this.set({ dialog: null });
    if (rec) {
      this.loadFromText(rec.text, { savedAt: d.savedAt, dirty: true, file: await this.linkedTarget(rec.projectId) });
      this.toast('success', 'Travail récupéré. Pensez à l’enregistrer.');
    }
  }

  async openSavedInsteadOfRecovery(): Promise<void> {
    const d = this.state.dialog;
    if (d?.kind !== 'recovery' || !this.deps.projects) return;
    const project = await this.deps.projects.getProject(d.autosave.projectId);
    await this.deps.projects.deleteAutosave(d.autosave.projectId);
    this.set({ dialog: null });
    if (project) await this.loadStored(project);
  }

  async discardRecovery(): Promise<void> {
    const d = this.state.dialog;
    if (d?.kind !== 'recovery') return;
    await this.deps.projects?.deleteAutosave(d.autosave.projectId);
    this.set({ dialog: null });
  }

  // =========================================================================
  // Document, annuler / rétablir

  /** Applique une transaction annulable sur le document. */
  commit(doc: CadDocument, label: string, extra: Partial<AppState> = {}): void {
    // Une modification pendant l'animation d'un mécanisme l'arrête, à la position atteinte.
    if (this.animation) this.stopJointAnimation(false);
    // Une action franche clôt tout réglage en continu resté ouvert : le prochain glisser repart d'ici.
    this.liveStart = null;
    const s = this.state;
    // Conception en contexte : les voisines suivent l'assemblage modifié (même étape d'annulation).
    doc = this.syncContexts(doc);
    this.set({ ...extra, doc, history: recordAction(s.history, s.doc, label), revision: s.revision + 1 });
    this.sanitize();
    this.afterChange();
  }

  /** Positions des voisines dans les références en contexte d'assemblage, recalculées. */
  private syncContexts(doc: CadDocument): CadDocument {
    return syncContexts(doc, (partId) => this.state.display[partId]?.mesh, this.sketchesOf);
  }

  private afterChange(): void {
    // Atelier Versions : le projet a changé (annuler, restaurer), la comparaison aussi.
    if (this.state.workspace === 'versions') void this.selectVersion(null);
    void this.evaluate();
    this.autosave?.schedule(this.state.doc, this.state.project.savedAt);
  }

  /** Corrige la pièce active et la sélection si elles n'existent plus. */
  private sanitize(): void {
    const s = this.state;
    const patch: Partial<AppState> = {};
    if (!findPart(s.doc, s.activePartId) && s.doc.parts[0]) patch.activePartId = s.doc.parts[0].id;
    const sel = s.selection;
    if (sel) {
      const part = findPart(s.doc, sel.partId);
      if (!part || (sel.kind === 'feature' && !part.features.some((f) => f.id === sel.featureId))) patch.selection = null;
    }
    // Onglets et isolement d'ensembles disparus (ensemble défait, annulation, autre projet).
    const ensembles = new Set(subassemblyList(s.doc).map((e) => e.id));
    if (s.ensembleTabs.some((id) => !ensembles.has(id))) patch.ensembleTabs = s.ensembleTabs.filter((id) => ensembles.has(id));
    if (s.ensembleTab && !ensembles.has(s.ensembleTab)) patch.ensembleTab = null;
    if (s.isolatedEnsembleId && !ensembles.has(s.isolatedEnsembleId)) patch.isolatedEnsembleId = null;
    if (Object.keys(patch).length > 0) this.set(patch);
  }

  undo(): void {
    if (this.animation) this.stopJointAnimation();
    const s = this.state;
    if (s.mode.kind === 'sketch') return;
    if (s.mode.kind !== 'model') {
      this.explain('Validez ou annulez d’abord l’opération en cours.');
      return;
    }
    const r = undoAction(s.history, s.doc);
    if (!r) {
      this.toast('info', 'Rien à annuler.');
      return;
    }
    this.set({ doc: r.doc, history: r.history, revision: s.revision + 1, selection: null });
    this.sanitize();
    this.toast('info', `Annulé : ${r.label}`);
    this.afterChange();
  }

  redo(): void {
    if (this.animation) this.stopJointAnimation();
    const s = this.state;
    if (s.mode.kind !== 'model') return;
    const r = redoAction(s.history, s.doc);
    if (!r) {
      this.toast('info', 'Rien à rétablir.');
      return;
    }
    this.set({ doc: r.doc, history: r.history, revision: s.revision + 1, selection: null });
    this.sanitize();
    this.toast('info', `Rétabli : ${r.label}`);
    this.afterChange();
  }

  private loadFromText(text: string, meta: { savedAt: string | null; dirty: boolean; file?: SaveTarget }, adjust?: (doc: CadDocument) => CadDocument): boolean {
    const parsed = parseNativeFile(text);
    if (!parsed.ok) {
      this.set({ dialog: { kind: 'problem', title: 'Impossible d’ouvrir ce projet', message: parsed.error, details: parsed.details } });
      return false;
    }
    this.loadDocument(adjust ? adjust(parsed.doc) : parsed.doc, { ...meta, versions: parsed.history });
    if (parsed.migratedFrom !== null) this.toast('info', `Projet converti depuis le format ${parsed.migratedFrom}. Enregistrez-le pour garder la nouvelle version.`);
    if (parsed.warnings.length > 0) this.toast('info', `Le projet a été ouvert avec ${parsed.warnings.length} avertissement(s).`, { detail: parsed.warnings.join('\n') });
    void verifyResources(parsed.doc.resources).then((altered) => {
      if (altered.length > 0) this.toast('error', `Les données importées de ${altered.join(', ')} semblent modifiées.`);
    });
    return true;
  }

  private loadDocument(docIn: CadDocument, meta: { savedAt: string | null; dirty: boolean; file?: SaveTarget; versions?: VersionHistory | null }): void {
    const doc = docIn.parts.length > 0 ? docIn : addPart(docIn).doc;
    this.autosave?.cancel();
    this.newSketch = null;
    this.lastFrames.clear();
    const revision = meta.dirty ? 1 : 0;
    this.set({
      doc,
      versions: meta.versions ?? null,
      versionView: EMPTY_VERSION_VIEW,
      ...(this.state.workspace === 'versions' ? { workspace: 'parts' as const } : {}),
      history: emptyHistory(),
      revision,
      activePartId: doc.parts[0]!.id,
      mode: model,
      selection: null,
      hover: null,
      ensembleTabs: [],
      ensembleTab: null,
      isolatedEnsembleId: null,
      rollback: {},
      display: {},
      calcStopped: null,
      preview: null,
      dialog: null,
      opening: doc.parts.some((p) => p.features.length > 0) ? { name: doc.name, progress: 0 } : null,
      project: {
        ...this.state.project,
        savedAt: meta.savedAt,
        savedRevision: meta.dirty ? (meta.savedAt ? 0 : null) : 0,
        file: meta.file ?? null,
        autosave: { kind: 'idle' },
      },
    });
    this.fitPending = true;
    this.watchOpening();
    void this.deps.projects?.setSetting('lastProjectId', doc.id).catch(() => undefined);
    void this.evaluate();
    if (meta.dirty) this.autosave?.schedule(doc, meta.savedAt);
  }

  // =========================================================================
  // Barre de retour en arrière (historique du panneau de gauche)

  /** Place la barre après les `count` premières étapes de la pièce (toutes : fin de l'historique). */
  setRollback(partId: Id, count: number): void {
    if (this.state.mode.kind !== 'model') return this.explain('Terminez d’abord l’opération en cours pour revenir en arrière dans l’historique.');
    const part = findPart(this.state.doc, partId);
    if (!part || this.refuseLocked(partId)) return;
    const rollback = withRollbackAt(this.state.rollback, part, count);
    if (activeCount(part, rollback) === activeCount(part, this.state.rollback)) return;
    const sel = this.state.selection;
    // Faces et arêtes sélectionnées appartiennent à l'ancien état de la pièce.
    this.set({ rollback, activePartId: partId, hover: null, selection: sel && (sel.kind === 'face' || sel.kind === 'edge') ? null : sel });
    void this.evaluate();
  }

  stepRollback(partId: Id, delta: number): void {
    const part = findPart(this.state.doc, partId);
    if (part) this.setRollback(partId, activeCount(part, this.state.rollback) + delta);
  }

  rollbackToEnd(partId: Id): void {
    const part = findPart(this.state.doc, partId);
    if (part) this.setRollback(partId, part.features.length);
  }

  // =========================================================================
  // Recalcul

  /** Début du calcul en cours (ou de sa dernière fin). */
  private busySince = 0;
  private lastStep: EvaluationStep | null = null;
  private stepTimer: ReturnType<typeof setTimeout> | null = null;
  /** Pièces du dernier recalcul mené à bout : ce qui a changé depuis n'est plus à jour. */
  private evaluatedParts = new Map<Id, Part>();
  private holdPreview = false;

  /** Étape annoncée par le moteur : montrée si elle dure, sans suivre chaque étape brève. */
  private noteStep(step: EvaluationStep | undefined): void {
    if (!step) return;
    this.lastStep = step;
    this.stepTimer ??= setTimeout(() => {
      this.stepTimer = null;
      if (this.state.evaluating) this.set({ calcStep: this.lastStep });
    }, CALC_STEP_DELAY_MS);
  }

  /** Le calcul en cours dure assez pour que son arrêt soit proposé. */
  get canStopCalculation(): boolean {
    return this.state.evaluating && performance.now() - this.busySince >= STOP_CALC_AFTER_MS;
  }

  /**
   * Arrête le calcul en cours. Aperçu : l'opération reste ouverte avec ses valeurs. Recalcul : le
   * projet garde la modification, ses pièces pas recalculées restent affichées dans leur dernier
   * état, marquées comme plus à jour, jusqu'à une reprise ou une autre modification.
   */
  stopCalculation(): boolean {
    const step = this.lastStep;
    const ms = performance.now() - this.busySince;
    const kind = this.deps.client.stop();
    if (!kind) return false;
    this.evalSeq++;
    this.previewSeq++;
    const s = this.state;
    const patch: Partial<AppState> = { evaluating: false, opening: null };
    if (s.mode.kind === 'feature') patch.previewStopped = true;
    if (kind === 'commit') {
      const partId = step?.partId ?? s.activePartId;
      patch.calcStopped = { partId, featureId: step?.featureId ?? null, ms };
      const current = rolledBackDocument(s.doc, s.rollback).parts;
      patch.display = Object.fromEntries(
        Object.entries(s.display).map(([id, d]) => [id, id === partId || current.find((p) => p.id === id) !== this.evaluatedParts.get(id) ? { ...d, stale: true } : d]),
      );
    }
    this.set(patch);
    return true;
  }

  /** Reprend le recalcul arrêté (les pièces déjà finies viennent du cache des formes). */
  resumeCalculation(): void {
    if (this.state.calcStopped) void this.evaluate();
  }

  /** Relance l'aperçu arrêté, sans changer de réglage. */
  resumePreview(): void {
    if (this.state.previewStopped) void this.previewDraft();
  }

  /** Ouvre l'étape où le recalcul s'est arrêté, sans relancer aussitôt le même calcul en aperçu. */
  editStoppedStep(): void {
    const id = this.state.calcStopped?.featureId;
    if (!id) return;
    this.holdPreview = true;
    this.editFeature(id);
    this.holdPreview = false;
  }

  /** Échap pendant une opération : un aperçu qui dure s'arrête d'abord ; sinon l'opération se ferme. */
  escapeDraft(): void {
    if (this.canStopCalculation && this.stopCalculation()) return;
    this.cancelDraft();
  }

  async evaluate(): Promise<void> {
    if (this.state.kernel.status !== 'ready') return;
    const { doc, revision } = this.state;
    // Barre de retour en arrière : seules les étapes actives sont calculées et affichées.
    const rollback = normalizeRollback(doc, this.state.rollback);
    if (rollback !== this.state.rollback) this.set({ rollback });
    const seq = ++this.evalSeq;
    const opened = !!this.state.opening;
    this.set({ evaluating: true, calcStopped: null });
    // Ouverture d'un projet : la barre d'avancement suit le calcul.
    const onProgress = (progress: number, step?: EvaluationStep) => {
      this.noteStep(step);
      const o = this.state.opening;
      if (o && seq === this.evalSeq && progress !== o.progress) {
        this.set({ opening: { ...o, progress } });
        this.watchOpening();
      }
    };
    try {
      const evaluated = rolledBackDocument(doc, rollback);
      const result = await this.deps.client.evaluate(evaluated, undefined, onProgress);
      if (!result || seq !== this.evalSeq || revision !== this.state.revision || rollback !== this.state.rollback) return;
      recordEvaluation({ durationMs: result.durationMs, memoryBytes: result.memoryBytes, parts: doc.parts.length, steps: doc.parts.reduce((n, p) => n + p.features.length, 0) });
      this.evaluatedParts = new Map(evaluated.parts.map((p) => [p.id, p]));
      const prev = this.state.display;
      const hadSolid = Object.values(prev).some((d) => (d.result.analysis?.solidCount ?? 0) > 0);
      const display: Record<Id, PartDisplay> = {};
      for (const part of result.parts) {
        display[part.partId] = displayFor(prev[part.partId], part);
        for (const sk of part.sketches) if (sk.frame) this.lastFrames.set(sk.featureId, sk.frame);
      }
      const hasSolid = result.parts.some((p) => (p.analysis?.solidCount ?? 0) > 0);
      if (!hadSolid && hasSolid) this.fitPending = true;
      // Le cadrage voyage avec les maillages : la vue cadre après les avoir reçus.
      const fitRequest = this.fitPending ? this.state.fitRequest + 1 : this.state.fitRequest;
      this.fitPending = false;
      this.set({ display, fitRequest, evaluating: this.deps.client.busy, opening: null, lastEvaluation: { durationMs: result.durationMs, memoryBytes: result.memoryBytes } });
      // Une pièce a changé de forme : les repères des liaisons, donc la place des voisines, aussi.
      // Report silencieux (sans nouvelle étape d'annulation), puis recalcul.
      const synced = this.syncContexts(this.state.doc);
      if (synced !== this.state.doc) {
        this.set({ doc: synced, revision: this.state.revision + 1 });
        this.afterChange();
        return;
      }
      // Une seule scène : toute pièce qui a un volume est posée dans l'assemblage, là où elle a été
      // dessinée (hors parcours guidé, qui fait insérer les pièces une à une).
      // Pas à l'ouverture d'un projet : l'ouvrir ne le modifie pas (ses pièces se posent en passant en Assembler).
      if (!opened && !this.state.tutorial && this.state.mode.kind === 'model' && this.placeMissingParts(true)) return;
      if (this.state.section) void this.refreshSection();
      if (this.state.collisionCheck) void this.refreshCollisions();
      // Esquisse ouverte : les arêtes projetables suivent la pièce recalculée.
      const mode = this.state.mode;
      if (mode.kind === 'sketch') {
        const g = this.projectables(mode.session.partId, mode.session.frame, mode.session.featureId);
        const session = setProjectable(mode.session, g.curves, g.faces);
        if (session !== mode.session) this.set({ mode: { kind: 'sketch', session } });
        if (!mode.session.isNew) void this.refreshMeshBefore(mode.session.partId, mode.session.featureId);
      }
    } catch (err) {
      if (seq !== this.evalSeq) return;
      this.set({ evaluating: false, opening: null });
      this.toast('error', 'Le recalcul de la géométrie a échoué.', { detail: (err as Error).message });
    }
  }

  // =========================================================================
  // Sélection

  select(selection: Selection): void {
    const patch: Partial<AppState> = { selection };
    if (selection) patch.activePartId = selection.partId;
    this.set(patch);
  }

  setHover(pick: ModelPick | null): void {
    // Vue en coupe : les faces affichées ne sont pas celles de la pièce, on ne les désigne pas.
    if (this.state.section && this.state.workspace === 'parts') pick = null;
    const h = this.state.hover;
    if (h === pick || (h && pick && h.partId === pick.partId && h.kind === pick.kind && h.index === pick.index)) return;
    this.set({ hover: pick });
  }

  handlePick(pick: ModelPick | null, info: { shift: boolean; double: boolean }): void {
    if (this.state.section && this.state.workspace === 'parts' && pick && this.state.mode.kind !== 'sketch') {
      return this.explain('Vue en coupe : quittez-la (bouton « Coupe ») pour choisir une face ou une arête.');
    }
    // Mesure dans l'assemblage : les éléments cliqués sont ceux des pièces posées.
    if (this.state.workspace === 'assembly' && this.state.mode.kind === 'measure') {
      if (pick) void this.measurePick(pick);
      return;
    }
    if (this.state.workspace === 'assembly') return this.assemblyPick(pick, info.double);
    if (this.state.workspace === 'fabrication') return this.fabricationPick(pick);
    if (this.state.workspace === 'simulation') return this.simulationPick(pick);
    if (this.state.workspace === 'versions') return this.versionsPick(pick);
    // Rendu : la vue ne sert qu'à cadrer.
    if (this.state.workspace === 'render') return;
    const mode = this.state.mode;
    // Pièce voisine (conception en contexte d'assemblage) : seulement pour poser une esquisse.
    if (pick?.partId.startsWith(CONTEXT_PREFIX)) {
      const key = pick.partId.slice(CONTEXT_PREFIX.length);
      if (pick.kind === 'face' && mode.kind === 'pick-support') this.sketchOnContextFace(key, pick.index, mode.repairFeatureId, mode.partId);
      else if (pick.kind === 'face' && mode.kind === 'model' && info.double) this.sketchOnContextFace(key, pick.index, null, this.state.activePartId);
      else if (mode.kind === 'model' && !info.double) this.activateNeighbour(key);
      else if (mode.kind !== 'model') this.explain('Pièce voisine dans l’assemblage : elle sert d’appui à une esquisse (double-clic sur une de ses faces), pas aux autres outils.');
      return;
    }
    if (mode.kind === 'pick-support') {
      // La face peut être celle d'une autre pièce : l'esquisse reste dans la pièce choisie.
      if (pick?.kind === 'face') this.sketchOnFace(pick.partId, pick.index, mode.repairFeatureId, mode.partId);
      return;
    }
    if (mode.kind === 'measure') {
      if (pick) void this.measurePick(pick);
      return;
    }
    if (mode.kind === 'feature') {
      if (pick) this.pickForDraft(pick);
      return;
    }
    if (mode.kind !== 'model') return;
    if (!pick) {
      this.select(null);
      return;
    }
    if (pick.kind === 'vertex') return;
    this.select({ kind: pick.kind, partId: pick.partId, index: pick.index });
    if (info.double && pick.kind === 'face') this.sketchOnFace(pick.partId, pick.index, null);
  }

  // =========================================================================
  // Pièces et fonctions

  addPart(): void {
    if (this.state.mode.kind !== 'model') return this.explain('Terminez d’abord l’opération en cours.');
    const r = addPart(this.state.doc);
    // Onglet d'un ensemble : la nouvelle pièce y entre (sinon elle serait cachée).
    const scope = this.state.workspace === 'parts' ? scopeEnsemble(this.state) : null;
    const doc = scope ? this.keepOpenLevel(movePartToEnsemble(r.doc, r.partId, scope)) : r.doc;
    this.commit(doc, 'Ajouter une pièce', { activePartId: r.partId, selection: { kind: 'part', partId: r.partId } });
  }

  // ----- Onglets du projet : un ensemble ouvert à part (voir app/ensemble-scope.ts)

  /** Ouvre l'ensemble dans un onglet (ou passe à son onglet s'il est déjà ouvert). */
  openEnsembleTab(subId: Id): void {
    if (!subassemblyList(this.state.doc).some((s) => s.id === subId)) return;
    if (!this.state.ensembleTabs.includes(subId)) this.set({ ensembleTabs: [...this.state.ensembleTabs, subId] });
    this.showEnsembleTab(subId);
  }

  /**
   * Passe à un onglet : un ensemble (déjà ouvert), ou le projet entier (null). Onglet Assemblage :
   * l'ensemble s'y ouvre ; onglet Pièces : sa pièce active devient une des siennes.
   */
  showEnsembleTab(subId: Id | null): void {
    if (this.state.mode.kind !== 'model') return this.explain('Terminez d’abord l’opération en cours.');
    if (subId && !this.state.ensembleTabs.includes(subId)) return;
    this.set({ ensembleTab: subId, isolatedEnsembleId: null, isolatedPartId: null, assemblyContext: null, fitRequest: this.state.fitRequest + 1 });
    if (this.state.workspace === 'assembly') {
      if ((this.state.doc.editingSubassembly ?? null) !== subId) this.editSubassembly(subId, true);
      return;
    }
    if (subId) this.activateScopePart(subId);
  }

  /** Ferme l'onglet d'un ensemble (le projet entier s'affiche s'il était au premier plan). */
  closeEnsembleTab(subId: Id): void {
    const tabs = this.state.ensembleTabs.filter((id) => id !== subId);
    if (this.state.ensembleTab === subId) {
      this.showEnsembleTab(null);
      if (this.state.ensembleTab === subId) return;
    }
    this.set({ ensembleTabs: tabs });
  }

  /** Isole un ensemble (ses pièces seules sont affichées), ou revient à l'affichage d'avant. */
  toggleIsolateEnsemble(subId: Id): void {
    if (this.state.isolatedEnsembleId === subId) return this.set({ isolatedEnsembleId: null });
    if (!subassemblyList(this.state.doc).some((s) => s.id === subId)) return;
    this.set({ isolatedEnsembleId: subId, isolatedPartId: null, fitRequest: this.state.fitRequest + 1 });
    if (this.state.mode.kind === 'model') this.activateScopePart(subId);
  }

  /** Pièce active hors de l'ensemble montré : la première de ses pièces le devient. */
  private activateScopePart(subId: Id): void {
    const inside = ensembleParts(this.state.doc, subId);
    if (inside.has(this.state.activePartId)) return;
    const first = this.state.doc.parts.find((p) => inside.has(p.id));
    if (first) this.set({ activePartId: first.id, selection: null, assemblyContext: null });
  }

  /** Isoler une pièce (elle seule est affichée), ou revenir à l'affichage d'avant. */
  toggleIsolate(partId: Id): void {
    const part = findPart(this.state.doc, partId);
    if (!part) return;
    if (this.state.isolatedPartId === partId) return this.set({ isolatedPartId: null });
    this.set({ isolatedPartId: partId, ...(this.state.mode.kind === 'model' ? { activePartId: partId, selection: { kind: 'part' as const, partId } } : {}) });
  }

  setActivePart(partId: Id): void {
    if (this.state.mode.kind !== 'model') return;
    // Une autre pièce choisie : on quitte la conception dans l'assemblage.
    const ctx = this.state.assemblyContext;
    const keep = ctx && this.state.doc.assembly?.instances.find((i) => i.id === ctx.instanceId)?.partId === partId;
    // Second clic sur la pièce choisie : elle reste active, mais les autres ne sont plus estompées.
    const sel = this.state.selection;
    if (sel?.kind === 'part' && sel.partId === partId) return this.set({ selection: null });
    this.set({ activePartId: partId, selection: { kind: 'part', partId }, ...(keep ? {} : { assemblyContext: null }) });
  }

  // ----- Conception en contexte d'assemblage (voir docs/conception-en-contexte.md)

  /** Modifie la pièce d'une insertion à sa place dans l'assemblage (onglet Pièces, voisines autour). */
  editInAssembly(instanceId: Id): void {
    const instance = this.state.doc.assembly?.instances.find((i) => i.id === instanceId);
    if (!instance) return;
    if (instance.subassemblyId) return this.explain('Un ensemble se modifie de l’intérieur : choisissez une de ses pièces dans la liste, ou « Ouvrir dans l’assemblage » dans son menu ⋯.');
    if (this.state.mode.kind !== 'model') return this.explain('Terminez d’abord l’opération en cours.');
    this.setWorkspace('parts');
    if (this.state.workspace !== 'parts') return;
    this.set({ assemblyContext: { instanceId }, activePartId: instance.partId, selection: { kind: 'part', partId: instance.partId }, fitRequest: this.state.fitRequest + 1 });
  }

  /** Quitte la conception dans l'assemblage et revient à l'onglet Assemblage, sur l'insertion. */
  leaveAssemblyContext(): void {
    const ctx = this.state.assemblyContext;
    if (this.state.mode.kind !== 'model') return this.explain('Terminez d’abord l’opération en cours.');
    this.set({ assemblyContext: null });
    this.setWorkspace('assembly');
    if (ctx && this.state.workspace === 'assembly') this.set({ assemblySelection: { kind: 'instance', id: ctx.instanceId } });
  }

  /**
   * Fige (ou libère) la place des voisines dans une esquisse en contexte d'assemblage : figée, elle
   * ne suit plus les changements de l'assemblage (la forme de la voisine, elle, est toujours suivie).
   */
  toggleContextFrozen(featureId: Id): void {
    const found = findFeature(this.state.doc, featureId);
    if (!found || found.feature.type !== 'sketch') return;
    const sketch = found.feature;
    const support = sketch.params.support;
    const current = support.kind === 'face' ? support.context : undefined;
    const refs = sketch.params.entities.filter((e) => (e.type === 'line' || e.type === 'circle') && e.reference?.context);
    if (!current && refs.length === 0) return;
    const frozen = !(current?.frozen ?? false);
    const set = <T extends { frozen?: boolean }>(c: T): T => {
      const { frozen: _f, ...rest } = c;
      return (frozen ? { ...rest, frozen: true } : rest) as T;
    };
    const params = {
      ...sketch.params,
      support: support.kind === 'face' && support.context ? { ...support, context: set(support.context) } : support,
      entities: sketch.params.entities.map((e) => ((e.type === 'line' || e.type === 'circle') && e.reference?.context ? { ...e, reference: { ...e.reference, context: set(e.reference.context) } } : e)),
    };
    this.commit(updateFeature<SketchFeature>(this.state.doc, featureId, (f) => ({ ...f, params })), frozen ? `Figer « ${sketch.name} » dans l’assemblage` : `Suivre l’assemblage pour « ${sketch.name} »`);
  }

  /** Clic sur une pièce voisine : elle devient la pièce active, modifiée à cette place-là de l'assemblage. */
  private activateNeighbour(leafKey: string): void {
    const ctx = activeContext(this.state);
    const leaf = ctx?.leaves.find((l) => l.key === leafKey);
    // « Modifier dans l'assemblage » : la pièce modifiée reste active (un double-clic sur une
    // voisine y pose son esquisse) ; seule la scène prise d'office change de pièce au clic.
    if (!ctx?.auto || !leaf || !findPart(this.state.doc, leaf.partId)) return this.select(null);
    this.set({ activePartId: leaf.partId, selection: { kind: 'part', partId: leaf.partId }, assemblyContext: { instanceId: leafKey, auto: true } });
  }

  /**
   * Pièce vue dans l'assemblage sans y être encore (nouvelle pièce) : avant de s'appuyer sur une
   * voisine, elle y est posée à sa place de dessin, pour que ses références suivent l'assemblage.
   */
  private realizeContext(partId: Id): void {
    const ctx = activeContext(this.state);
    const part = findPart(this.state.doc, partId);
    if (!ctx?.virtual || ctx.partId !== partId || !part) return;
    this.commit(addInstance(this.state.doc, partId, { x: 0, y: 0, z: 0 }).doc, `Placer « ${part.name} » dans l’assemblage`);
  }

  /** Esquisse de la pièce `targetPartId` posée sur la face d'une pièce voisine dans l'assemblage. */
  sketchOnContextFace(leafKey: string, faceIndex: number, repairFeatureId: Id | null, targetPartId: Id): boolean {
    this.realizeContext(targetPartId);
    const ctx = activeContext(this.state);
    const leaf = ctx?.leaves.find((l) => l.key === leafKey);
    if (!ctx || !leaf) return false;
    const display = this.state.display[leaf.partId];
    const face = display?.mesh?.faces[faceIndex];
    const part = findPart(this.state.doc, leaf.partId);
    if (!display || !face || !part) return false;
    if (face.surface !== 'plane' || !face.plane) {
      this.explain('Cette face n’est pas plane : une esquisse se pose sur une face plate ou sur un plan d’origine.');
      return false;
    }
    if (leaf.partId === targetPartId) {
      this.explain('C’est une autre insertion de la même pièce : une pièce ne peut pas s’appuyer sur elle-même.');
      return false;
    }
    if (partDependsOn(this.state.doc, leaf.partId, targetPartId)) {
      this.explain(`« ${part.name} » reprend déjà cette pièce : s’appuyer sur elle ferait une boucle. Choisissez une autre face ou un plan.`);
      return false;
    }
    // Les références en contexte suivent la position de référence (liaisons à zéro) : la voisine
    // vue ailleurs, l'esquisse ne serait pas là où l'on a cliqué.
    if (leaf.moved) {
      this.explain(`« ${leaf.name} » n’est pas à sa position de référence : en mode Assembler, remettez les liaisons à zéro ou prenez la pose actuelle comme zéro.`);
      return false;
    }
    const ref = pickFaceReference(face.tags, part);
    if (!ref) return false;
    // Repère de la face dans le repère de la pièce modifiée (la voisine placée comme dans l'assemblage).
    const frame = canonicalFrame(transformPoint4(leaf.reference, face.plane.origin), transformDirection4(leaf.reference, face.plane.normal));
    this.beginSketchOn(targetPartId, { kind: 'face', ref, partId: leaf.partId, context: contextOf(ctx.instanceId, leaf) }, frame, repairFeatureId);
    return true;
  }

  renamePart(partId: Id, name: string): void {
    const trimmed = name.trim();
    const part = findPart(this.state.doc, partId);
    if (!part || !trimmed || trimmed === part.name) return;
    this.commit(renamePart(this.state.doc, partId, trimmed), `Renommer la pièce « ${trimmed} »`);
  }

  togglePartVisible(partId: Id): void {
    const part = findPart(this.state.doc, partId);
    if (!part) return;
    this.commit(setPartVisible(this.state.doc, partId, !part.visible), part.visible ? `Masquer « ${part.name} »` : `Afficher « ${part.name} »`);
  }

  // ----- Dossiers de la liste des pièces (rangement seul)

  /** Crée un dossier (et y range la pièce donnée) ; rend son identifiant. */
  addFolder(partId?: Id): Id {
    const r = addFolder(this.state.doc);
    this.commit(partId ? setPartFolder(r.doc, partId, r.folderId) : r.doc, 'Nouveau dossier');
    return r.folderId;
  }

  renameFolder(folderId: Id, name: string): void {
    const folder = folderList(this.state.doc).find((f) => f.id === folderId);
    const trimmed = name.trim();
    if (!folder || !trimmed || trimmed === folder.name) return;
    this.commit(renameFolder(this.state.doc, folderId, trimmed), `Renommer le dossier « ${trimmed} »`);
  }

  /** Supprime le dossier ; ses pièces restent dans le projet, hors dossier. */
  deleteFolder(folderId: Id): void {
    const folder = folderList(this.state.doc).find((f) => f.id === folderId);
    if (!folder) return;
    this.commit(removeFolder(this.state.doc, folderId), `Supprimer le dossier « ${folder.name} »`);
  }

  movePartToFolder(partId: Id, folderId: Id | null): void {
    const part = findPart(this.state.doc, partId);
    if (!part || (part.folder ?? null) === folderId) return;
    const folder = folderList(this.state.doc).find((f) => f.id === folderId);
    if (folderId !== null && !folder) return;
    this.commit(setPartFolder(this.state.doc, partId, folderId), folder ? `Ranger « ${part.name} » dans « ${folder.name} »` : `Sortir « ${part.name} » de son dossier`);
  }

  toggleFolderVisible(folderId: Id): void {
    const folder = folderList(this.state.doc).find((f) => f.id === folderId);
    const parts = this.state.doc.parts.filter((p) => p.folder === folderId);
    if (!folder || parts.length === 0) return;
    const show = parts.some((p) => !p.visible);
    this.commit(setFolderVisible(this.state.doc, folderId, show), show ? `Afficher le dossier « ${folder.name} »` : `Masquer le dossier « ${folder.name} »`);
  }

  // ----- Ensembles de la liste des pièces (sous-assemblages maniés depuis la liste)

  /** Les ensembles touchent à l'assemblage : hors opération en cours, et sans liaison à casser. */
  private ensembleBlocked(partId: Id): boolean {
    const part = findPart(this.state.doc, partId);
    if (!part) return true;
    if (this.state.mode.kind !== 'model') {
      this.explain('Terminez d’abord l’opération en cours.');
      return true;
    }
    if (partIsJointed(this.state.doc, partId)) {
      this.explain(`« ${part.name} » porte des liaisons ou de la visserie : retirez-les d’abord en mode Assembler.`);
      return true;
    }
    return false;
  }

  /**
   * Les opérations d'ensemble travaillent sur le document refermé : l'ensemble ouvert dans le mode
   * Assembler le reste (s'il existe encore), au lieu de ramener à l'assemblage principal.
   */
  private keepOpenLevel(doc: CadDocument): CadDocument {
    const open = this.state.doc.editingSubassembly;
    if (!open || doc.editingSubassembly || doc === this.state.doc || !doc.subassemblies?.some((s) => s.id === open)) return doc;
    return openSubassembly(doc, open);
  }

  /** Crée un ensemble contenant la pièce ; rend son identifiant. */
  createEnsemble(partId: Id): Id | null {
    if (this.ensembleBlocked(partId)) return null;
    const r = createEnsemble(this.state.doc, partId);
    this.commit(this.keepOpenLevel(r.doc), 'Nouvel ensemble');
    return r.id;
  }

  movePartToEnsemble(partId: Id, subId: Id | null): void {
    if (ensembleOf(this.state.doc, partId) === subId || this.ensembleBlocked(partId)) return;
    const part = findPart(this.state.doc, partId)!;
    const name = subassemblyList(this.state.doc).find((s) => s.id === subId)?.name;
    const doc = this.keepOpenLevel(movePartToEnsemble(this.state.doc, partId, subId));
    if (doc === this.state.doc) return;
    this.commit(doc, name ? `Ranger « ${part.name} » dans l’ensemble « ${name} »` : `Sortir « ${part.name} » de son ensemble`);
  }

  /** Range un ensemble dans un autre, ou le remet dans l'assemblage principal (`null`), sans le déplacer. */
  moveEnsembleTo(subId: Id, target: Id | null): void {
    const list = subassemblyList(this.state.doc);
    const sub = list.find((s) => s.id === subId);
    if (!sub || ensembleParent(this.state.doc, subId) === target) return;
    if (this.state.mode.kind !== 'model') return this.explain('Terminez d’abord l’opération en cours.');
    if (target && subassemblyContains(this.state.doc, subId, target)) return this.explain('Un ensemble ne peut pas se ranger dans lui-même, ni dans un ensemble qu’il contient.');
    if (ensembleIsJointed(this.state.doc, subId)) return this.explain(`« ${sub.name} » porte des liaisons ou de la visserie : retirez-les d’abord en mode Assembler.`);
    const doc = this.keepOpenLevel(moveEnsembleTo(this.state.doc, subId, target));
    if (doc === this.state.doc) return;
    const name = list.find((s) => s.id === target)?.name;
    this.commit(doc, name ? `Ranger l’ensemble « ${sub.name} » dans « ${name} »` : `Sortir l’ensemble « ${sub.name} » de son ensemble`, { assemblySelection: null });
  }

  /** Crée un ensemble qui contient celui-ci, à sa place ; rend son identifiant. */
  wrapEnsemble(subId: Id): Id | null {
    const sub = subassemblyList(this.state.doc).find((s) => s.id === subId);
    if (!sub) return null;
    if (this.state.mode.kind !== 'model') return (this.explain('Terminez d’abord l’opération en cours.'), null);
    if (ensembleIsJointed(this.state.doc, subId)) return (this.explain(`« ${sub.name} » porte des liaisons ou de la visserie : retirez-les d’abord en mode Assembler.`), null);
    const r = wrapEnsemble(this.state.doc, subId);
    this.commit(this.keepOpenLevel(r.doc), 'Nouvel ensemble', { assemblySelection: null });
    return r.id;
  }

  renameEnsemble(subId: Id, name: string): void {
    const clean = name.trim();
    if (!clean) return;
    const doc = this.keepOpenLevel(renameEnsemble(this.state.doc, subId, clean));
    if (doc !== this.state.doc) this.commit(doc, `Renommer l’ensemble « ${clean} »`);
  }

  /** Défait l'ensemble : ses pièces restent dans le projet et dans l'assemblage. */
  dissolveEnsemble(subId: Id): void {
    const sub = subassemblyList(this.state.doc).find((s) => s.id === subId);
    if (!sub) return;
    if (this.state.mode.kind !== 'model') return this.explain('Terminez d’abord l’opération en cours.');
    // Inséré ailleurs que là où il est rangé : son contenu n'aurait pas de place unique.
    const closed = closedDocument(this.state.doc);
    const parent = ensembleParent(closed, subId);
    const elsewhere = [...new Set(ensembleInsertions(closed, subId).filter((b) => b.container !== parent).map((b) => b.container))];
    const names = elsewhere.map((id) => (id ? `« ${subassemblyList(closed).find((s) => s.id === id)?.name ?? '?'} »` : 'l’assemblage principal'));
    if (names.length) return this.explain(`« ${sub.name} » est aussi inséré dans ${names.join(', ')} : retirez-le d’abord de là.`);
    this.commit(dissolveEnsemble(this.state.doc, subId), `Défaire l’ensemble « ${sub.name} »`, { assemblySelection: null });
    if (sub.joints.length) this.toast('info', `Ensemble « ${sub.name} » défait : ses liaisons internes sont perdues.`, { actionLabel: 'Annuler', action: () => this.undo() });
  }

  /** Copie liée d'une pièce : un exemplaire de plus dans l'assemblage, à côté du précédent. */
  duplicatePart(partId: Id): void {
    const part = findPart(this.state.doc, partId);
    if (!part) return;
    if (this.state.mode.kind !== 'model') return this.explain('Terminez d’abord l’opération en cours.');
    const bbox = this.state.display[partId]?.result.analysis?.bbox;
    const doc = this.keepOpenLevel(addLinkedCopy(this.state.doc, partId, bbox ? bbox.max.x - bbox.min.x + 10 : 20));
    this.commit(doc, `Dupliquer « ${part.name} »`);
    this.toast('info', `Copie liée de « ${part.name} » ajoutée à l’assemblage.`, { actionLabel: 'Voir', action: () => this.setWorkspace('assembly') });
  }

  /** Copie indépendante : une nouvelle pièce, avec son propre historique, qui devient la pièce active. */
  /**
   * Variante symétrique : une nouvelle pièce, reflet de celle-ci par rapport au plan YZ (à changer
   * dans son étape Symétrie), qui suit ses modifications (pièce gauche / pièce droite).
   */
  mirrorVariant(partId: Id): void {
    const part = findPart(this.state.doc, partId);
    if (!part) return;
    if (this.state.mode.kind !== 'model') return this.explain('Terminez d’abord l’opération en cours.');
    if ((this.state.display[partId]?.result.analysis?.solidCount ?? 0) === 0) return this.explain(`« ${part.name} » n’a pas encore de volume à refléter.`);
    const added = addPart(this.state.doc, `${part.name} (symétrique)`);
    let doc = updatePart(added.doc, added.partId, (p) => ({ ...p, color: part.color, ...(part.make ? { make: part.make } : {}) }));
    const mirror = makeMirrorFeature(doc, findPart(doc, added.partId)!, { kind: 'otherPart', partId }, { kind: 'plane', plane: 'YZ' });
    doc = addFeature(doc, added.partId, { ...mirror, name: 'Variante symétrique' });
    this.commit(this.keepOpenLevel(doc), `Variante symétrique de « ${part.name} »`, { activePartId: added.partId, selection: null });
    this.toast('info', `« ${part.name} (symétrique) » ajoutée : elle suit les modifications de « ${part.name} ». Le plan du miroir se change dans son étape « Variante symétrique ».`);
  }

  copyPart(partId: Id): void {
    const part = findPart(this.state.doc, partId);
    if (!part) return;
    if (this.state.mode.kind !== 'model') return this.explain('Terminez d’abord l’opération en cours.');
    const bbox = this.state.display[partId]?.result.analysis?.bbox;
    const r = addIndependentCopy(this.state.doc, partId, bbox ? bbox.max.x - bbox.min.x + 10 : 20);
    if (!r) return;
    this.commit(this.keepOpenLevel(r.doc), `Copier « ${part.name} »`, { activePartId: r.partId, selection: null });
  }

  /** Copie liée d'un ensemble : un bloc de plus dans l'assemblage. */
  duplicateEnsemble(subId: Id): void {
    if (this.state.mode.kind !== 'model') return this.explain('Terminez d’abord l’opération en cours.');
    const before = this.state.doc;
    this.insertSubassembly(subId);
    if (this.state.doc === before) return;
    const name = subassemblyList(this.state.doc).find((s) => s.id === subId)?.name ?? 'Ensemble';
    this.toast('info', `Copie liée de « ${name} » ajoutée à l’assemblage.`, { actionLabel: 'Voir', action: () => this.setWorkspace('assembly') });
  }

  toggleEnsembleVisible(subId: Id): void {
    const sub = subassemblyList(this.state.doc).find((s) => s.id === subId);
    if (!sub) return;
    const ids = ensembleParts(this.state.doc, subId);
    const parts = this.state.doc.parts.filter((p) => ids.has(p.id));
    if (parts.length === 0) return;
    const show = parts.some((p) => !p.visible);
    const doc = { ...this.state.doc, parts: this.state.doc.parts.map((p) => (ids.has(p.id) && p.visible !== show ? { ...p, visible: show } : p)) };
    this.commit(doc, show ? `Afficher l’ensemble « ${sub.name} »` : `Masquer l’ensemble « ${sub.name} »`);
  }

  /** Ouvre l'ensemble dans l'onglet Assemblage (liaisons entre ses pièces). */
  openEnsemble(subId: Id): void {
    this.setWorkspace('assembly');
    if (this.state.workspace === 'assembly') this.editSubassembly(subId);
  }

  setPartColor(partId: Id, color: string): void {
    const part = findPart(this.state.doc, partId);
    if (!part || part.color === color) return;
    this.commit(setPartColor(this.state.doc, partId, color), `Changer la couleur de « ${part.name} »`);
  }

  /** Matière de la pièce : masse (Propriétés), matériau par défaut de ses études de simulation. */
  setPartMaterial(partId: Id, material: string): void {
    const part = findPart(this.state.doc, partId);
    if (!part || part.material === material) return;
    this.commit(setPartMaterial(this.state.doc, partId, material), `Matière de « ${part.name} »`);
  }

  /** Ouvre ou ferme le panneau Propriétés de la pièce active. */
  toggleProperties(open?: boolean): void {
    const next = open ?? !this.state.propertiesOpen;
    this.set({ propertiesOpen: next, ...(next ? { rightPanelHidden: false } : {}) });
  }

  deletePart(partId: Id): void {
    const part = findPart(this.state.doc, partId);
    if (!part || this.state.mode.kind !== 'model') return;
    let doc = removePart(this.state.doc, partId);
    if (doc.parts.length === 0) doc = addPart(doc).doc;
    this.commit(doc, `Supprimer la pièce « ${part.name} »`, { selection: null });
    this.toast('info', `Pièce « ${part.name} » supprimée.`, { actionLabel: 'Annuler', action: () => this.undo() });
  }

  /** Vrai (avec explication) si la pièce est un composant verrouillé. */
  private refuseLocked(partId: Id): boolean {
    const part = findPart(this.state.doc, partId);
    if (!part || !partLocked(part)) return false;
    this.explain(lockedReason(part));
    return true;
  }

  renameFeature(featureId: Id, name: string): void {
    const found = findFeature(this.state.doc, featureId);
    const trimmed = name.trim();
    if (!found || !trimmed || trimmed === found.feature.name || this.refuseLocked(found.part.id)) return;
    this.commit(renameFeature(this.state.doc, featureId, trimmed), `Renommer « ${trimmed} »`);
  }

  /** Afficher ou masquer une esquisse ou une image de référence. */
  /** Affiche ou masque une esquisse, une image, un plan ou un axe de construction. */
  toggleSketchVisible(featureId: Id): void {
    const found = findFeature(this.state.doc, featureId);
    const f = found?.feature;
    if (!found || !f || (f.type !== 'sketch' && f.type !== 'image' && f.type !== 'plane' && f.type !== 'axis')) return;
    const visible = f.visible === false;
    this.commit(
      updateFeature<SketchFeature | ImageFeature | PlaneFeature | AxisFeature>(this.state.doc, featureId, (x) => {
        if (x.type === 'plane' || x.type === 'axis') {
          const { visible: _v, ...rest } = x;
          return (visible ? rest : { ...rest, visible: false }) as typeof x;
        }
        return { ...x, visible };
      }),
      visible ? `Afficher « ${f.name} »` : `Masquer « ${f.name} »`,
    );
  }

  deleteFeature(featureId: Id): void {
    const found = findFeature(this.state.doc, featureId);
    if (!found || this.state.mode.kind !== 'model' || this.refuseLocked(found.part.id)) return;
    const { doc, removed } = removeFeaturesCascade(this.state.doc, found.part.id, [featureId], featureDependencies);
    const names = removed.map((id) => found.part.features.find((f) => f.id === id)?.name ?? id);
    const label = names.length > 1 ? `Supprimer « ${names[0]} » et ${names.length - 1} étape(s) dépendante(s)` : `Supprimer « ${names[0]} »`;
    this.commit(doc, label, { selection: null });
    const text = names.length > 1 ? `Supprimé : ${names.join(', ')} (ces étapes dépendaient de « ${names[0]} »).` : `« ${names[0]} » supprimé.`;
    this.toast('info', text, { actionLabel: 'Annuler', action: () => this.undo() });
  }

  deleteSelection(): void {
    const sel = this.state.selection;
    if (!sel) return this.explain('Sélectionnez d’abord une étape de l’historique ou une pièce à supprimer.');
    if (sel.kind === 'feature') return this.deleteFeature(sel.featureId);
    if (sel.kind === 'part') return this.deletePart(sel.partId);
    this.explain('Une face ou une arête ne se supprime pas directement : pour retirer de la matière, dessinez une esquisse puis faites une poche.');
  }

  /** Ouvre l'édition d'une étape existante (double-clic dans l'historique). */
  editFeature(featureId: Id): void {
    if (this.state.mode.kind !== 'model') return this.explain('Terminez d’abord l’opération en cours.');
    const found = findFeature(this.state.doc, featureId);
    if (!found) return;
    const { feature, part } = found;
    if (this.refuseLocked(part.id)) return;
    if (part.features.indexOf(feature) >= activeCount(part, this.state.rollback)) {
      return this.explain(`« ${feature.name} » est après la barre de retour : descendez la barre de l’historique pour la recalculer avant de la modifier.`);
    }
    if (feature.type === 'sketch') {
      const result = this.state.display[part.id]?.result.sketches.find((s) => s.featureId === featureId);
      const frame = result?.frame ?? this.lastFrames.get(featureId) ?? null;
      const status = this.state.display[part.id]?.result.statuses.find((s) => s.featureId === featureId);
      if (!frame || status?.code === 'SUPPORT_LOST' || status?.code === 'SUPPORT_NOT_PLANAR' || status?.code === 'SUPPORT_AMBIGUOUS') {
        this.set({ mode: { kind: 'pick-support', partId: part.id, repairFeatureId: featureId }, selection: null, activePartId: part.id });
        this.toast('info', `Choisissez le nouveau plan ou la nouvelle face de « ${feature.name} » : son dessin sera conservé.`);
        return;
      }
      // Les éléments repris de la pièce ont pu bouger au recalcul : on part de la géométrie résolue.
      const params = result?.converged ? { ...feature.params, entities: result.solved.entities } : feature.params;
      this.openSession(part.id, featureId, false, frame, params);
      return;
    }
    const def = FEATURE_DEFINITIONS[feature.type] as unknown as FeatureDefinition;
    if (def.tool) {
      // Un champ lié à un paramètre se rouvre avec son équation.
      this.openDraft({ partId: part.id, isNew: false, feature, fields: { ...def.tool.initialFields(feature), ...(feature.expressions ?? {}) }, errors: {} });
      return;
    }
    this.toast('info', 'Un solide importé n’a pas de paramètres modifiables : sa forme vient du fichier STEP.');
  }

  /**
   * Change le support d'une esquisse : référence perdue, ou face à remplacer après une modification
   * en amont. Le dessin est conservé (mêmes coordonnées dans le repère du nouveau support).
   */
  repairSketch(featureId: Id): void {
    const found = findFeature(this.state.doc, featureId);
    if (!found) return;
    if (this.state.mode.kind !== 'model') return this.explain('Terminez d’abord l’opération en cours.');
    const { part, feature } = found;
    if (this.refuseLocked(part.id)) return;
    if (part.features.indexOf(feature) >= activeCount(part, this.state.rollback)) {
      return this.explain(`« ${feature.name} » est après la barre de retour : descendez la barre de l’historique pour la recalculer avant de changer son support.`);
    }
    this.set({ mode: { kind: 'pick-support', partId: part.id, repairFeatureId: featureId }, selection: null, activePartId: part.id });
  }

  // =========================================================================
  // Esquisses

  startSketch(): void {
    const avail = sketchAvailability(this.state);
    if (!avail.ok) return this.explain(avail.reason);
    const sel = this.state.selection;
    if (sel?.kind === 'face' && this.sketchOnFace(sel.partId, sel.index, null)) return;
    this.set({ mode: { kind: 'pick-support', partId: this.state.activePartId, repairFeatureId: null }, selection: null });
  }

  // ----- Copier / coller une esquisse

  /** Copie une esquisse (celle choisie dans l'historique par défaut) : Ctrl+V la colle dans la pièce active. */
  copySketch(featureId?: Id): void {
    const sel = this.state.selection;
    const id = featureId ?? (sel?.kind === 'feature' ? sel.featureId : null);
    const found = id ? findFeature(this.state.doc, id) : null;
    if (!found || found.feature.type !== 'sketch') return this.explain('Choisissez une esquisse dans l’historique pour la copier.');
    this.set({ sketchClipboard: { name: found.feature.name, partId: found.part.id, params: found.feature.params } });
    this.toast('info', `« ${found.feature.name} » copiée : Ctrl+V pour la coller dans la pièce active.`);
  }

  /** Colle l'esquisse copiée dans la pièce active : on choisit son plan ou sa face, puis on la termine. */
  pasteSketch(): void {
    const clip = this.state.sketchClipboard;
    if (!clip) return this.explain('Aucune esquisse copiée : choisissez une esquisse dans l’historique, puis Ctrl+C.');
    if (this.state.mode.kind !== 'model') return this.explain('Terminez d’abord l’opération en cours.');
    const avail = sketchAvailability(this.state);
    if (!avail.ok) return this.explain(avail.reason);
    if (this.refuseLocked(this.state.activePartId)) return;
    this.set({ mode: { kind: 'pick-support', partId: this.state.activePartId, repairFeatureId: null, paste: true }, selection: null });
    this.toast('info', `Choisissez le plan ou la face de la copie de « ${clip.name} ».`);
  }

  /**
   * Repère du support de l'esquisse copiée dans la pièce où on la colle (null s'il n'y existe pas) :
   * plan d'origine, plan de construction ou face de cette pièce, face d'une autre pièce du projet.
   */
  pasteSupportFrame(): Frame3D | null {
    const mode = this.state.mode;
    const clip = this.state.sketchClipboard;
    if (mode.kind !== 'pick-support' || !mode.paste || !clip) return null;
    const support = clip.params.support;
    if (support.kind === 'plane') return originPlaneFrame(support.plane, support.offset);
    if (support.kind === 'datum') return this.state.display[mode.partId]?.result.planes.find((p) => p.featureId === support.featureId)?.frame ?? null;
    // Face : de la pièce d'origine (si on colle dans la même), ou d'une autre pièce désignée.
    const facePart = support.partId ?? (clip.partId === mode.partId ? mode.partId : null);
    if (!facePart || support.context) return null;
    const mesh = this.state.display[facePart]?.mesh;
    const face = mesh?.faces.find((f) => f.plane && f.tags.some((t) => sameFaceRef(t, support.ref)));
    return face?.plane ? canonicalFrame(face.plane.origin, face.plane.normal) : null;
  }

  /** Colle l'esquisse copiée sur le même support que l'original. */
  pasteOnSameSupport(): void {
    const mode = this.state.mode;
    const clip = this.state.sketchClipboard;
    const frame = this.pasteSupportFrame();
    if (mode.kind !== 'pick-support' || !clip || !frame) return;
    this.beginSketchOn(mode.partId, clip.params.support, frame, null);
  }

  cancelPickSupport(): void {
    if (this.state.mode.kind === 'pick-support') this.set({ mode: model });
  }

  pickPlane(plane: PlaneName): void {
    const mode = this.state.mode;
    if (mode.kind !== 'pick-support') return;
    this.beginSketchOn(mode.partId, { kind: 'plane', plane, offset: 0 }, originPlaneFrame(plane), mode.repairFeatureId);
  }

  /** Esquisse sur un plan de construction de la pièce. */
  pickDatum(featureId: Id): void {
    const mode = this.state.mode;
    if (mode.kind !== 'pick-support') return;
    const frame = this.state.display[mode.partId]?.result.planes.find((p) => p.featureId === featureId)?.frame;
    if (!frame) return this.explain('Ce plan de construction n’a pas pu être calculé : corrigez-le d’abord.');
    this.beginSketchOn(mode.partId, { kind: 'datum', featureId }, frame, mode.repairFeatureId);
  }

  /**
   * Esquisse sur une face : dans la pièce de la face, ou dans `targetPartId` si c'est une autre
   * pièce (la face d'appui est alors désignée avec la pièce qui la porte, et suit sa forme finale).
   */
  sketchOnFace(partId: Id, faceIndex: number, repairFeatureId: Id | null, targetPartId: Id = partId): boolean {
    const display = this.state.display[partId];
    const face = display?.mesh?.faces[faceIndex];
    const part = findPart(this.state.doc, partId);
    if (!display || !face || !part) return false;
    if (display.stale) {
      this.explain('La pièce affichée n’est pas à jour : corrigez d’abord l’étape en erreur avant de dessiner sur ses faces.');
      return false;
    }
    if (face.surface !== 'plane' || !face.plane) {
      this.explain('Cette face n’est pas plane : une esquisse se pose sur une face plate ou sur un plan d’origine.');
      return false;
    }
    const ref = pickFaceReference(face.tags, part);
    if (!ref) return false;
    if (targetPartId !== partId) {
      if (partDependsOn(this.state.doc, partId, targetPartId)) {
        this.explain(`« ${part.name} » reprend déjà la pièce active : s’appuyer sur elle ferait une boucle. Choisissez une autre face ou un plan.`);
        return false;
      }
      this.beginSketchOn(targetPartId, { kind: 'face', ref, partId }, canonicalFrame(face.plane.origin, face.plane.normal), repairFeatureId);
      return true;
    }
    if (repairFeatureId) {
      const index = part.features.findIndex((f) => f.id === repairFeatureId);
      const refIndex = part.features.findIndex((f) => f.id === ref.featureId);
      if (refIndex >= index) {
        this.explain('Cette face est créée après l’esquisse dans l’historique : choisissez une face plus ancienne ou un plan.');
        return false;
      }
    }
    this.beginSketchOn(partId, { kind: 'face', ref }, canonicalFrame(face.plane.origin, face.plane.normal), repairFeatureId);
    return true;
  }

  private beginSketchOn(partId: Id, support: SketchSupport, frame: Frame3D, repairFeatureId: Id | null): void {
    const s = this.state;
    const part = findPart(s.doc, partId);
    if (!part || this.refuseLocked(partId)) return;
    if (repairFeatureId) {
      const found = findFeature(s.doc, repairFeatureId);
      if (!found || found.feature.type !== 'sketch') return;
      this.openSession(partId, repairFeatureId, false, frame, { ...found.feature.params, support }, true);
      return;
    }
    const base = makeSketchFeature(s.doc, part, support);
    // Collage : le dessin copié, sur le support choisi. Dans une autre pièce, les arêtes reprises de
    // la pièce d'origine n'ont plus de sens : elles restent comme traits de construction.
    const clip = s.mode.kind === 'pick-support' && s.mode.paste ? s.sketchClipboard : null;
    const params = clip
      ? {
          ...clip.params,
          support,
          entities: clip.partId === partId ? clip.params.entities : clip.params.entities.map((e): SketchEntity => (e.type !== 'point' && e.reference ? (({ reference: _r, ...rest }) => ({ ...rest, construction: true }) as SketchEntity)(e) : e)),
        }
      : base.params;
    const feature = { ...base, params };
    this.newSketch = feature;
    this.openSession(partId, feature.id, true, frame, feature.params, !!clip);
  }

  /**
   * Arêtes reprenables par « Projeter » : celles de la pièce (avant l'esquisse) et celles des autres
   * pièces visibles du projet, sauf celles qui dépendent de cette pièce (boucle).
   */
  private projectables(partId: Id, frame: Frame3D, featureId: Id): ProjectableGeometry {
    const s = this.state;
    const part = findPart(s.doc, partId);
    if (!part) return { curves: [], faces: [] };
    // Plusieurs pièces : arêtes mises bout à bout, rangs des arêtes de chaque face décalés d'autant.
    const merge = (parts: ProjectableGeometry[]): ProjectableGeometry => {
      const curves: ProjectableCurve[] = [];
      const faces: ProjectableFace[] = [];
      for (const g of parts) {
        const offset = curves.length;
        curves.push(...g.curves);
        faces.push(...g.faces.map((f) => ({ ...f, curves: f.curves.map((i) => i + offset), outer: f.outer.map((i) => i + offset) })));
      }
      return { curves, faces };
    };
    // La pièce telle qu'elle est juste avant l'esquisse (sinon, en attendant, la pièce affichée).
    const before = s.sketchBase;
    const ownMesh = before && before.partId === partId && before.featureId === featureId && before.features === part.features ? before.mesh : s.display[partId]?.mesh;
    const own = projectableGeometry(ownMesh, frame, part, featureId);
    // Conception dans l'assemblage : les arêtes des voisines, à leur place (repère de l'esquisse
    // exprimé dans celui de la voisine), reprises avec le contexte.
    const ctx = activeContext(s);
    if (ctx && ctx.partId === partId) {
      // Exemplaires masqués dans l'assemblage (eux-mêmes ou leur bloc) : pas proposés, comme dans la vue.
      const hiddenCopies = new Set([...(s.doc.assembly?.instances ?? []), ...(s.doc.subassemblies ?? []).flatMap((x) => x.instances)].filter((i) => i.hidden).map((i) => i.id));
      const inScope = leafFilter(s, ctx.leaves.map((l) => l.key), ctx.instanceId || null);
      const neighbours = ctx.leaves.flatMap((leaf) => {
        const p = findPart(s.doc, leaf.partId);
        if (!inScope(leaf.key)) return [];
        // Pièce masquée ou isolement d'une autre : les voisines cachées ne sont pas proposées.
        if (!p || p.id === partId || !partShown(s, p) || hiddenCopies.has(leaf.instanceId) || leaf.member.some((id) => hiddenCopies.has(id)) || leaf.moved || s.display[p.id]?.stale || partDependsOn(s.doc, p.id, partId)) return [];
        const local = frameInFrame(invertRigid4(leaf.reference), frame);
        const context = contextOf(ctx.instanceId, leaf);
        const g = projectableGeometry(s.display[p.id]?.mesh, local, p, featureId, true);
        return [{ ...g, curves: g.curves.map((c) => ({ ...c, context })) }];
      });
      return merge([own, ...neighbours]);
    }
    // Pièce isolée : les autres sont cachées, leurs arêtes ne sont pas proposées.
    const others = s.doc.parts
      .filter((p) => p.id !== partId && partShown(s, p) && !s.display[p.id]?.stale && !partDependsOn(s.doc, p.id, partId))
      .map((p) => projectableGeometry(s.display[p.id]?.mesh, frame, p, featureId, true));
    return merge([own, ...others]);
  }


  /**
   * Demande au worker la pièce juste avant l'esquisse (une esquisse existante) : des étapes
   * suivantes ont pu arrondir, couper ou fusionner les arêtes de la pièce affichée.
   */
  private async refreshMeshBefore(partId: Id, featureId: Id): Promise<void> {
    const doc = this.state.doc;
    const part = findPart(doc, partId);
    if (!part || part.features.findIndex((f) => f.id === featureId) <= 0) return;
    const c = this.state.sketchBase;
    if (c && c.partId === partId && c.featureId === featureId && c.features === part.features) return;
    let r: { mesh: MeshData | null; meshKey: string | null };
    try {
      r = await this.deps.client.meshBefore(doc, partId, featureId);
    } catch {
      return;
    }
    if (findPart(this.state.doc, partId)?.features !== part.features) return;
    const mode = this.state.mode;
    // L'esquisse a été refermée entre-temps : rien à montrer.
    if (mode.kind !== 'sketch' || mode.session.partId !== partId || mode.session.featureId !== featureId) return;
    this.set({ sketchBase: { partId, featureId, features: part.features, mesh: r.mesh, meshKey: r.meshKey } });
    const g = this.projectables(partId, mode.session.frame, featureId);
    const session = setProjectable(mode.session, g.curves, g.faces);
    if (session !== mode.session) this.set({ mode: { kind: 'sketch', session } });
  }

  private openSession(partId: Id, featureId: Id, isNew: boolean, frame: Frame3D, params: SketchFeature['params'], supportChanged = false): void {
    this.realizeContext(partId);
    const geometry = this.projectables(partId, frame, featureId);
    let session = createSession({ featureId, partId, isNew, frame, sketch: params, projectable: geometry.curves, projectableFaces: geometry.faces });
    if (!this.state.sketchGrid) session = { ...session, snapToGrid: false };
    if (supportChanged) session = { ...session, dirty: true };
    const px = this.viewport?.pixelSize();
    if (px) session = setPixelSize(session, px);
    this.set({ mode: { kind: 'sketch', session }, activePartId: partId, selection: null, hover: null });
    if (!isNew) void this.refreshMeshBefore(partId, featureId);
  }

  /** Applique une transformation à la session d'esquisse en cours. */
  updateSession(fn: (session: SketchSession) => SketchSession): void {
    const mode = this.state.mode;
    if (mode.kind !== 'sketch') return;
    const next = fn(mode.session);
    if (next !== mode.session) this.set({ mode: { kind: 'sketch', session: next } });
  }

  /** Ferme la fenêtre de vectorisation et applique la forme obtenue (rien si `shape` est null). */
  finishTrace(shape: StampShape | null): void {
    this.set({ dialog: null });
    if (shape) this.updateSession((s) => chooseStamp(s, shape));
  }

  /** Tampon : ouvre la fenêtre d'import, avec le tracé exact d'un SVG et le dessin à vectoriser. */
  async importStamp(): Promise<void> {
    const file = await pickFile('.svg,image/svg+xml,.dxf,.png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp');
    if (!file) return;
    const name = file.name.replace(/\.[^.]+$/, '');
    // DXF : un dessin technique, posé à l'échelle du fichier, sans passer par la fenêtre de vectorisation.
    if (/\.dxf$/i.test(file.name)) {
      if (file.size > 5_000_000) return this.toast('error', 'Ce fichier DXF est trop lourd (5 Mo au plus) : exportez seulement le contour utile.');
      const { importDxfShape } = await import('../io/dxf-import');
      const r = importDxfShape(await file.text(), name);
      if (!r.ok) return this.toast('error', r.error);
      const size = r.size ? Math.round(r.size * 1000) / 1000 : null;
      this.updateSession((s) => {
        const next = chooseStamp(s, r.shape, size ? `À l’échelle du fichier : ${formatLength(size)} de plus grand côté.` : '');
        return size && !selectedStamp(s) ? setStampOptions(next, { size }) : next;
      });
      if (r.warnings.length) this.toast('info', `DXF importé avec ${r.warnings.length} remarque(s).`, { detail: r.warnings.join('\n') });
      return;
    }
    if (!/\.svg$/i.test(file.name) && file.type !== 'image/svg+xml') {
      const image = await readGrayImage(file);
      if (!image) return this.toast('error', `« ${file.name} » n’est pas une image lisible (SVG, PNG, JPEG ou WebP).`);
      return this.set({ dialog: { kind: 'trace-stamp', name, image, exact: null } });
    }
    if (file.size > 2_000_000) return this.toast('error', 'Ce fichier SVG est trop lourd (2 Mo au plus) : simplifiez le dessin.');
    const text = await file.text();
    const exact = importSvgShape(text, name);
    const image = await renderSvgGray(text);
    if (!image && !exact.ok) return this.toast('error', exact.error);
    this.set({ dialog: { kind: 'trace-stamp', name: exact.ok ? exact.shape.name : name, image, exact } });
  }

  finishSketch(): void {
    const mode = this.state.mode;
    if (mode.kind !== 'sketch') return;
    const session = mode.session;
    const s = this.state;
    if (session.isNew) {
      const feature = this.newSketch;
      this.newSketch = null;
      if (!feature || session.sketch.entities.length === 0) {
        this.set({ mode: model });
        this.toast('info', 'Esquisse vide : rien n’a été ajouté.');
        return;
      }
      const sketch: SketchFeature = { ...feature, params: session.sketch };
      this.commit(this.insertAtMarker(s.doc, session.partId, sketch), `Créer « ${sketch.name} »`, {
        mode: model,
        selection: { kind: 'feature', partId: session.partId, featureId: sketch.id },
        ...this.markerAfterInsert(session.partId, sketch.id),
      });
      return;
    }
    const found = findFeature(s.doc, session.featureId);
    if (!found || found.feature.type !== 'sketch') {
      this.set({ mode: model });
      return;
    }
    if (!session.dirty) {
      this.set({ mode: model, selection: { kind: 'feature', partId: session.partId, featureId: session.featureId } });
      return;
    }
    const updated: SketchFeature = { ...found.feature, params: session.sketch };
    this.commit(replaceFeature(s.doc, updated), `Modifier « ${updated.name} »`, {
      mode: model,
      selection: { kind: 'feature', partId: session.partId, featureId: updated.id },
    });
  }

  cancelSketch(force = false): void {
    const mode = this.state.mode;
    if (mode.kind !== 'sketch') return;
    if (mode.session.dirty && !force) {
      this.set({ dialog: { kind: 'confirm-leave-sketch' } });
      return;
    }
    this.newSketch = null;
    this.set({ mode: model, dialog: null });
  }

  // =========================================================================
  // Opérations volumiques (extrusion, poche…) : panneau de paramètres avec aperçu

  /** Démarre une opération proposée par la barre d'outils (voir `FeatureDefinition.tool`). */
  startFeature(type: FeatureType): void {
    if (!this.can(`feature:${type}`)) return this.explain('Cet outil n’est pas disponible à ce niveau (en bas à droite : « Niveau »).');
    if (type === 'image') return void this.startImage();
    const avail = toolAvailability(this.state, type);
    if (!avail.ok) return this.explain(avail.reason);
    const def = FEATURE_DEFINITIONS[type] as unknown as FeatureDefinition;
    const tool = def.tool!;
    const fromFace = this.faceSketch(type);
    if (fromFace) {
      const { part, frame, sketch } = fromFace;
      const bbox = this.state.display[part.id]?.result.analysis?.bbox ?? null;
      let feature = tool.create(this.state.doc, part, { kind: 'sketch', sketchId: sketch.id }, { sketchFrame: frame, partBounds: bbox });
      // Face poussée : une poche traversante retirerait toute la matière sous la face ; elle
      // descend de la moitié de l'épaisseur de la pièce sous la face.
      if (feature.type === 'pocket' && bbox) {
        let depth = 0;
        for (const x of [bbox.min.x, bbox.max.x]) for (const y of [bbox.min.y, bbox.max.y]) for (const z of [bbox.min.z, bbox.max.z]) depth = Math.max(depth, -signedDistanceToFrame(frame, { x, y, z }));
        feature = { ...feature, params: { ...feature.params, extent: { kind: 'distance', distance: Math.max(1, Math.round(depth / 2)) }, direction: 'default' } };
      }
      this.openDraft({ partId: part.id, isNew: true, feature, fields: tool.initialFields(feature), errors: {}, extra: [sketch] });
      return;
    }
    const sel = this.state.selection;
    const part = (sel && findPart(this.state.doc, sel.partId)) || activePart(this.state)!;
    const result = this.state.display[part.id]?.result;
    let input: ToolInput;
    let sketchFrame = null;
    if (tool.input === 'sketch') {
      const sketch = suggestedSketch(this.state, part, type)!;
      input = { kind: 'sketch', sketchId: sketch.id };
      sketchFrame = result?.sketches.find((x) => x.featureId === sketch.id)?.frame ?? null;
    } else if (tool.input === 'part') {
      input = { kind: 'part' };
    } else if (tool.input === 'faces') {
      // Face déjà sélectionnée dans la vue : elle devient la première face de l'opération.
      const mesh = this.state.display[part.id]?.mesh;
      const face = sel?.kind === 'face' && mesh ? mesh.faces[sel.index] : undefined;
      const ref = face ? pickFaceReference(face.tags, part) : null;
      input = { kind: 'faces', faces: ref ? [ref] : [] };
    } else {
      // Arête déjà sélectionnée dans la vue : elle devient la première arête de l'opération.
      const mesh = this.state.display[part.id]?.mesh;
      // Cannelure de servo : seulement un bord rond.
      const round = type !== 'servo' || (sel?.kind === 'edge' && mesh?.edges[sel.index]?.curve === 'circle');
      const pick = sel?.kind === 'edge' && mesh && round ? edgeRefFromPick(mesh, sel.index, part, null) : null;
      input = { kind: 'edges', edges: pick?.kind === 'ref' ? [pick.ref] : [] };
    }
    let feature = tool.create(this.state.doc, part, input, { sketchFrame, partBounds: result?.analysis?.bbox ?? null });
    // Cannelure de servo lancée avec une esquisse sélectionnée : centrée sur son cercle ou son point.
    if (feature.type === 'servo' && input.kind === 'edges' && input.edges.length === 0 && sel?.kind === 'feature') {
      const sketch = part.features.find((f) => f.id === sel.featureId);
      const target = sketch?.type === 'sketch' ? servoTargetInSketch(sketch) : null;
      if (target) feature = { ...feature, params: { ...feature.params, target } };
    }
    this.openDraft({ partId: part.id, isNew: true, feature, fields: tool.initialFields(feature), errors: {} });
  }

  /**
   * Extrusion ou poche lancée avec une face plane sélectionnée : esquisse posée sur la face, qui
   * reprend toutes ses arêtes comme contour (elles suivent la pièce). Elle n'entre dans le projet
   * qu'avec l'opération (voir `FeatureDraft.extra`).
   */
  private faceSketch(type: FeatureType): { part: Part; frame: Frame3D; sketch: SketchFeature } | null {
    if (type !== 'extrude' && type !== 'pocket') return null;
    const sel = this.state.selection;
    if (sel?.kind !== 'face' || !planarFaceSelected(this.state)) return null;
    const part = findPart(this.state.doc, sel.partId);
    const mesh = this.state.display[sel.partId]?.mesh;
    const face = mesh?.faces[sel.index];
    if (!part || !mesh || !face?.plane || partLocked(part)) return null;
    const ref = pickFaceReference(face.tags, part);
    if (!ref) return null;
    const frame = canonicalFrame(face.plane.origin, face.plane.normal);
    const base = makeSketchFeature(this.state.doc, part, { kind: 'face', ref });
    const geometry = projectableGeometry(mesh, frame, part, base.id);
    const outline = geometry.faces.find((f) => f.index === sel.index);
    if (!outline || outline.skipped > 0) return null;
    const params = outline.curves.map((i) => geometry.curves[i]!).reduce(addProjected, base.params);
    // Arêtes reprises comptées dans le contour (elles sont de construction par défaut).
    const entities = params.entities.map((e): SketchEntity => (e.type !== 'point' && e.type !== 'text' && e.type !== 'stamp' && e.reference ? ({ ...e, construction: false } as SketchEntity) : e));
    return { part, frame, sketch: { ...base, params: { ...params, entities } } };
  }

  /** Maillage affiché d'une pièce (l'aperçu pendant l'édition d'une opération). */
  private displayedMesh(partId: Id) {
    const s = this.state;
    if (s.mode.kind === 'feature' && s.mode.draft.partId === partId) {
      const preview = s.preview?.parts[partId];
      if (preview?.mesh) return preview.mesh;
    }
    return s.display[partId]?.mesh ?? null;
  }

  /** Effet d'un clic pendant le choix d'arêtes (congé, chanfrein, bord plié) ; null hors de ces opérations. */
  edgePickHint(pick: ModelPick): EdgePickHint | null {
    const mode = this.state.mode;
    if (mode.kind !== 'feature' || pick.kind === 'vertex') return null;
    const feature = mode.draft.feature;
    if (feature.type !== 'fillet' && feature.type !== 'chamfer' && feature.type !== 'flange') return null;
    if (pick.partId !== mode.draft.partId) return { action: 'invalid', label: 'Autre pièce', edges: [] };
    const mesh = this.displayedMesh(pick.partId);
    const part = findPart(this.state.doc, pick.partId);
    return mesh && part ? edgePickHint(mesh, { kind: pick.kind, index: pick.index }, part, feature) : null;
  }

  /** Clic dans la vue pendant l'édition d'un congé ou d'un chanfrein : ajoute ou retire une arête. */
  private pickForDraft(pick: ModelPick): void {
    const mode = this.state.mode;
    if (mode.kind !== 'feature') return;
    const { draft } = mode;
    const feature = draft.feature;
    if (feature.type === 'pattern') return this.pickPatternAxis(pick, feature);
    if (feature.type === 'mirror') return this.pickMirrorPlane(pick, feature);
    if (feature.type === 'split') return this.pickSplitPlane(pick, feature);
    if (feature.type === 'plane') return this.pickDatumPlane(pick, feature);
    if (feature.type === 'revolve' && draft.fields.pick === 'axis') return this.pickRevolveAxis(pick, feature);
    if (feature.type === 'axis') return this.pickDatumAxis(pick, feature);
    if (feature.type === 'servo') return this.pickServoEdge(pick, feature);
    if (feature.type === 'draft') return this.pickDraftFace(pick, feature);
    if (feature.type === 'extrude') return this.pickExtrudeUpTo(pick, feature);
    if (feature.type === 'shell') return this.pickShellFace(pick, feature);
    if (feature.type !== 'fillet' && feature.type !== 'chamfer' && feature.type !== 'flange') return;
    if (pick.partId !== draft.partId) return this.explain('Choisissez des arêtes de la pièce en cours de modification.');
    const mesh = this.displayedMesh(pick.partId);
    const part = findPart(this.state.doc, pick.partId);
    if (!mesh || !part) return;
    let edges = feature.params.edges;
    if (pick.kind === 'face' && feature.type === 'flange') return this.explain('Cliquez une arête du bord de la tôle (le trait entre le dessus et le côté) pour y ajouter un bord plié.');
    if (pick.kind === 'face') {
      const index = blendIndexFromFacePick(mesh, pick.index, feature.id);
      if (index !== null) edges = edges.filter((_e, i) => i !== index);
      else {
        // Face cliquée : toutes ses arêtes (cliquée à nouveau : elles sont retirées).
        const around = faceEdgeRefs(mesh, pick.index, part, feature.id);
        if (around.length === 0) return this.explain('Les arêtes de cette face ne peuvent pas être choisies : cliquez-les une à une.');
        edges = toggleFaceEdges(edges, around);
      }
    } else {
      const r = edgeRefFromPick(mesh, pick.index, part, feature.id);
      if (r.kind === 'invalid') return this.explain(r.reason);
      edges = r.kind === 'blend' ? edges.filter((_e, i) => i !== r.index) : toggleEdge(edges, r.ref);
    }
    this.updateDraft((f) => ({ ...f, params: { ...f.params, edges } }) as Feature);
  }

  /** Clic dans la vue pendant l'édition d'une coque : la face cliquée est ouverte, ou refermée. */
  private pickShellFace(pick: ModelPick, feature: ShellFeature): void {
    const mode = this.state.mode;
    if (mode.kind !== 'feature') return;
    if (pick.partId !== mode.draft.partId) return this.explain('Choisissez une face de la pièce en cours de modification.');
    if (pick.kind !== 'face') return this.explain('Cliquez une face (pas une arête) pour l’ouvrir ou la refermer.');
    const part = findPart(this.state.doc, pick.partId);
    const shown = this.displayedMesh(pick.partId);
    const face = shown?.faces[pick.index];
    if (!part || !face) return;
    let tags = face.tags.filter((t) => t.featureId !== feature.id);
    if (tags.length === 0) {
      // Clic sur la paroi intérieure de l'aperçu : la face d'origine la plus proche du point cliqué,
      // sur la pièce telle qu'elle était avant la coque.
      const before = this.state.display[pick.partId]?.mesh;
      const nearest = before ? nearestFace(before, pick.point) : -1;
      tags = nearest >= 0 ? before!.faces[nearest]!.tags.filter((t) => t.featureId !== feature.id) : [];
    }
    const ref = pickFaceReference(tags, part);
    if (!ref) return this.explain('Cette face appartient à la paroi intérieure : cliquez une face de la pièce d’origine.');
    const same = (a: FaceRef, b: FaceRef) => a.featureId === b.featureId && a.role === b.role && (a.entityId ?? null) === (b.entityId ?? null) && (a.index ?? null) === (b.index ?? null);
    const open = feature.params.open.some((f) => same(f, ref)) ? feature.params.open.filter((f) => !same(f, ref)) : [...feature.params.open, ref];
    this.updateDraft((f) => ({ ...f, params: { ...(f as ShellFeature).params, open } }) as Feature);
  }

  /** Clic dans la vue pendant « Jusqu'à une face… » d'une extrusion : la face plane cliquée devient l'arrivée. */
  private pickExtrudeUpTo(pick: ModelPick, feature: ExtrudeFeature): void {
    const mode = this.state.mode;
    if (mode.kind !== 'feature' || mode.draft.fields.pick !== 'upTo') return;
    if (pick.partId !== mode.draft.partId) return this.explain('Choisissez une face de la pièce en cours de modification.');
    if (pick.kind !== 'face') return this.explain('Cliquez une face plane : l’extrusion s’arrêtera sur son plan.');
    const part = findPart(this.state.doc, pick.partId);
    const face = this.displayedMesh(pick.partId)?.faces[pick.index];
    if (!part || !face) return;
    if (!face.plane) return this.explain('Cette face est courbe : choisissez une face plane.');
    const ref = pickFaceReference(face.tags.filter((t) => t.featureId !== feature.id), part);
    if (!ref) return this.explain('Choisissez une face de la pièce, pas de l’extrusion elle-même.');
    this.setDraftField('pick', '', { feature: { ...feature, params: { ...feature.params, upTo: ref } } });
  }

  /**
   * Clic dans la vue pendant l'édition d'une dépouille : la face cliquée est ajoutée aux faces à
   * incliner (ou retirée), ou devient le plan neutre quand on choisit « Face… ».
   */
  private pickDraftFace(pick: ModelPick, feature: DraftFeature): void {
    const mode = this.state.mode;
    if (mode.kind !== 'feature') return;
    if (pick.partId !== mode.draft.partId) return this.explain('Choisissez une face de la pièce en cours de modification.');
    if (pick.kind !== 'face') return this.explain('Cliquez une face (pas une arête).');
    const part = findPart(this.state.doc, pick.partId);
    const face = this.displayedMesh(pick.partId)?.faces[pick.index];
    if (!part || !face) return;
    const ref = pickFaceReference(face.tags, part);
    if (!ref) return this.explain('Cette face ne peut pas être désignée : choisissez-en une autre.');
    if (mode.draft.fields.pick === 'neutral') {
      if (!face.plane) return this.explain('Cette face est courbe : le plan neutre doit être une face plane.');
      return this.setDraftField('pick', '', { feature: { ...feature, params: { ...feature.params, neutral: { kind: 'face', ref } } } });
    }
    if (face.surface !== 'plane' && face.surface !== 'cylinder' && face.surface !== 'cone') return this.explain('Seules les faces planes ou cylindriques peuvent être inclinées.');
    const same = (a: FaceRef, b: FaceRef) => a.featureId === b.featureId && a.role === b.role && (a.entityId ?? null) === (b.entityId ?? null) && (a.index ?? null) === (b.index ?? null);
    const faces = feature.params.faces.some((f) => same(f, ref)) ? feature.params.faces.filter((f) => !same(f, ref)) : [...feature.params.faces, ref];
    this.updateDraft((f) => ({ ...f, params: { ...(f as DraftFeature).params, faces } }) as Feature);
  }

  /** Clic dans la vue pendant l'édition d'une symétrie : la face plane cliquée devient le plan. */
  private pickMirrorPlane(pick: ModelPick, feature: MirrorFeature): void {
    const mode = this.state.mode;
    if (mode.kind !== 'feature') return;
    if (pick.partId !== mode.draft.partId) return this.explain('Choisissez une face de la pièce en cours de modification.');
    if (pick.kind !== 'face') return this.explain('Cliquez une face plane : elle servira de miroir.');
    const mesh = this.displayedMesh(pick.partId);
    const part = findPart(this.state.doc, pick.partId);
    const face = mesh?.faces[pick.index];
    if (!face || !part) return;
    if (!face.plane) return this.explain('Cette face est courbe : choisissez une face plane.');
    const ref = pickFaceReference(face.tags.filter((t) => t.featureId !== feature.id), part);
    if (!ref) return this.explain('Choisissez une face de la pièce, pas du reflet.');
    this.setDraftField('pick', '', { feature: { ...feature, params: { ...feature.params, plane: { kind: 'face', ref } } } });
  }

  /**
   * Clic dans la vue pendant l'édition d'une découpe : la face plane cliquée donne le plan, placé
   * d'abord à mi-épaisseur de la pièce (décalage négatif, vers l'intérieur).
   */
  private pickSplitPlane(pick: ModelPick, feature: SplitFeature): void {
    const mode = this.state.mode;
    if (mode.kind !== 'feature') return;
    if (pick.partId !== mode.draft.partId) return this.explain('Choisissez une face de la pièce en cours de modification.');
    if (pick.kind !== 'face') return this.explain('Cliquez une face plane : le plan de découpe lui sera parallèle.');
    const mesh = this.displayedMesh(pick.partId);
    const part = findPart(this.state.doc, pick.partId);
    const face = mesh?.faces[pick.index];
    if (!mesh || !face || !part) return;
    if (!face.plane) return this.explain('Cette face est courbe : choisissez une face plane.');
    const ref = pickFaceReference(face.tags.filter((t) => t.featureId !== feature.id), part);
    if (!ref) return this.explain('Choisissez une face de la pièce d’origine, pas une face de coupe.');
    const { origin, normal } = face.plane;
    let depth = 0;
    const pos = mesh.positions;
    for (let k = 0; k < pos.length; k += 3) depth = Math.max(depth, -((pos[k]! - origin.x) * normal.x + (pos[k + 1]! - origin.y) * normal.y + (pos[k + 2]! - origin.z) * normal.z));
    const offset = -Math.round((depth / 2) * 10) / 10;
    const next: SplitFeature = { ...feature, params: { ...feature.params, plane: { kind: 'face', ref }, offset } };
    this.setDraftField('offset', String(offset).replace('.', ','), { feature: next });
    this.setDraftField('pick', '', { feature: next });
  }

  /**
   * Clic dans la vue pendant l'édition d'un plan de construction : une face plane devient le plan
   * de départ, une arête droite la charnière autour de laquelle il s'incline.
   */
  /** Clic dans la vue pendant une révolution (« Autre axe ») : l'arête cliquée devient l'axe. */
  private pickRevolveAxis(pick: ModelPick, feature: RevolveFeature): void {
    const mode = this.state.mode;
    if (mode.kind !== 'feature') return;
    if (pick.partId !== mode.draft.partId) return this.explain('Choisissez une arête de la pièce en cours de modification.');
    if (pick.kind !== 'edge') return this.explain('Cliquez une arête : un trait droit, ou le bord rond d’un trou (son axe).');
    const mesh = this.displayedMesh(pick.partId);
    const part = findPart(this.state.doc, pick.partId);
    if (!mesh || !part) return;
    const curve = mesh.edges[pick.index]?.curve;
    if (curve !== 'line' && curve !== 'circle') return this.explain('Cette arête est courbe : choisissez un trait droit ou le bord rond d’un trou.');
    const r = edgeRefFromPick(mesh, pick.index, part, feature.id);
    if (r.kind !== 'ref') return this.explain(r.kind === 'invalid' ? r.reason : 'Choisissez une arête de la pièce.');
    this.setDraftField('pick', '', { feature: { ...feature, params: { ...feature.params, axis: { kind: 'axis', axis: { kind: 'edge', edge: r.ref } } } } });
  }

  private pickDatumPlane(pick: ModelPick, feature: PlaneFeature): void {
    const mode = this.state.mode;
    if (mode.kind !== 'feature') return;
    if (pick.partId !== mode.draft.partId) return this.explain('Choisissez une face ou une arête de la pièce en cours de modification.');
    const mesh = this.displayedMesh(pick.partId);
    const part = findPart(this.state.doc, pick.partId);
    if (!mesh || !part) return;
    const slot = mode.draft.fields.pick ?? '';
    const construction = feature.params.mode ?? 'offset';
    // Élément suivant à choisir (les points s'enchaînent), sinon fin du choix.
    const next = (params: PlaneFeature['params']): string => {
      if (construction === 'threePoints') {
        const missing = [0, 1, 2].find((i) => !params.points?.[i]);
        return missing === undefined ? '' : `p${missing}`;
      }
      if (construction === 'edgePoint' && !params.points?.[0]) return 'p0';
      return '';
    };
    const apply = (params: PlaneFeature['params']) => this.setDraftField('pick', next(params), { feature: { ...feature, params } });
    const hasBase = construction === 'offset' || construction === 'midplane' || construction === 'parallelPoint';
    if (pick.kind === 'face') {
      // Sans choix en cours : la face devient le plan de départ (s'il y en a un).
      if (slot !== 'face2' && !(slot === 'face' || (slot === '' && hasBase))) return this.explain(slot ? 'Cliquez une arête.' : 'Choisissez d’abord ce que vous désignez (« Choisir… »).');
      const face = mesh.faces[pick.index];
      if (!face) return;
      if (!face.plane) return this.explain('Cette face est courbe : choisissez une face plane.');
      const ref = pickFaceReference(face.tags, part);
      if (!ref) return;
      return apply(slot === 'face2' ? { ...feature.params, second: { kind: 'face', ref } } : { ...feature.params, base: { kind: 'face', ref } });
    }
    const edge = mesh.edges[pick.index];
    const r = edgeRefFromPick(mesh, pick.index, part, feature.id);
    if (r.kind !== 'ref') return this.explain(r.kind === 'invalid' ? r.reason : 'Choisissez une arête de la pièce.');
    if (/^p[0-2]$/.test(slot)) {
      // Point : le bout, le milieu ou le centre de l'arête le plus proche du clic.
      const candidates: { at: 'start' | 'end' | 'mid' | 'center'; p: Vec3 }[] = [];
      if (edge?.line) candidates.push({ at: 'start', p: edge.line.start }, { at: 'end', p: edge.line.end }, { at: 'mid', p: scale3(add3(edge.line.start, edge.line.end), 0.5) });
      else if (edge) {
        const v = (k: number) => ({ x: mesh.edgePositions[3 * k]!, y: mesh.edgePositions[3 * k + 1]!, z: mesh.edgePositions[3 * k + 2]! });
        const [a, b] = [v(edge.start), v(edge.start + edge.count - 1)];
        if (Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) > 1e-6) candidates.push({ at: 'start', p: a }, { at: 'end', p: b });
        candidates.push({ at: 'mid', p: v(edge.start + Math.floor(edge.count / 2)) });
        if (edge.circle) candidates.push({ at: 'center', p: edge.circle.center });
      }
      const best = candidates.sort((u, w) => Math.hypot(u.p.x - pick.point.x, u.p.y - pick.point.y, u.p.z - pick.point.z) - Math.hypot(w.p.x - pick.point.x, w.p.y - pick.point.y, w.p.z - pick.point.z))[0];
      if (!best) return;
      const points = [...(feature.params.points ?? [])];
      points[Number(slot.slice(1))] = { kind: 'edge', edge: r.ref, at: best.at };
      return apply({ ...feature.params, points });
    }
    if (slot === 'edgeRef') {
      if (construction === 'tangent' && edge?.curve !== 'circle') return this.explain('Choisissez le bord rond d’un cylindre ou d’un trou.');
      if (construction === 'edgePoint' && edge?.curve !== 'line') return this.explain('Choisissez une arête droite.');
      return apply({ ...feature.params, edge: r.ref, sketchElement: undefined });
    }
    if (construction !== 'offset') return this.explain('Choisissez d’abord ce que vous désignez (« Choisir… »).');
    if (edge?.curve !== 'line') return this.explain('Pour incliner le plan, choisissez une arête droite (la charnière).');
    this.setDraftField('pick', '', { feature: { ...feature, params: { ...feature.params, hinge: { kind: 'edge', edge: r.ref } } } });
  }


  /** Clic dans la vue pendant l'édition d'un axe de construction : l'arête cliquée (droite, ou bord d'un trou) le définit. */
  private pickDatumAxis(pick: ModelPick, feature: AxisFeature): void {
    const mode = this.state.mode;
    if (mode.kind !== 'feature') return;
    if (pick.partId !== mode.draft.partId) return this.explain('Choisissez une arête de la pièce en cours de modification.');
    if (pick.kind !== 'edge') return this.explain('Cliquez une arête : un trait droit, ou le bord d’un trou pour prendre son axe.');
    const mesh = this.displayedMesh(pick.partId);
    const part = findPart(this.state.doc, pick.partId);
    if (!mesh || !part) return;
    const curve = mesh.edges[pick.index]?.curve;
    if (curve !== 'line' && curve !== 'circle') return this.explain('Cette arête est courbe : choisissez un trait droit ou le bord rond d’un trou.');
    const r = edgeRefFromPick(mesh, pick.index, part, feature.id);
    if (r.kind !== 'ref') return this.explain(r.kind === 'invalid' ? r.reason : 'Choisissez une arête de la pièce.');
    this.updateDraft(() => ({ ...feature, params: { ...feature.params, kind: 'edge', edge: r.ref } }));
  }

  /** Clic dans la vue pendant l'édition d'une cannelure de servo : le bord rond cliqué la centre. */
  private pickServoEdge(pick: ModelPick, feature: ServoFeature): void {
    const mode = this.state.mode;
    if (mode.kind !== 'feature') return;
    if (pick.partId !== mode.draft.partId) return this.explain('Choisissez un bord rond de la pièce en cours de modification.');
    if (pick.kind !== 'edge') return this.explain('Cliquez le bord rond (une arête circulaire) d’un bossage ou d’un trou : la cannelure se centre dessus.');
    const mesh = this.displayedMesh(pick.partId);
    const part = findPart(this.state.doc, pick.partId);
    if (!mesh || !part) return;
    if (mesh.edges[pick.index]?.curve !== 'circle') return this.explain('Cette arête n’est pas ronde : cliquez le bord circulaire d’un bossage ou d’un trou.');
    const r = edgeRefFromPick(mesh, pick.index, part, feature.id);
    if (r.kind !== 'ref') return this.explain(r.kind === 'invalid' ? r.reason : 'Choisissez un bord de la pièce, pas de la cannelure elle-même.');
    this.updateDraft(() => ({ ...feature, params: { ...feature.params, target: { kind: 'edge', edge: r.ref } } }));
  }

  /** Clic dans la vue pendant l'édition d'une répétition : l'arête cliquée devient la direction ou l'axe. */
  private pickPatternAxis(pick: ModelPick, feature: PatternFeature): void {
    const mode = this.state.mode;
    if (mode.kind !== 'feature') return;
    const target = mode.draft.fields.pick === 'second' && feature.params.second ? 'second' : 'axis';
    if (pick.partId !== mode.draft.partId) return this.explain('Choisissez une arête de la pièce en cours de modification.');
    if (pick.kind !== 'edge') return this.explain('Cliquez une arête : un trait droit (direction) ou le bord d’un trou (axe).');
    const mesh = this.displayedMesh(pick.partId);
    const part = findPart(this.state.doc, pick.partId);
    if (!mesh || !part) return;
    const curve = mesh.edges[pick.index]?.curve;
    if (curve !== 'line' && curve !== 'circle') return this.explain('Cette arête est courbe : choisissez un trait droit ou le bord rond d’un trou.');
    const r = edgeRefFromPick(mesh, pick.index, part, feature.id);
    if (r.kind !== 'ref') return this.explain(r.kind === 'invalid' ? r.reason : 'Choisissez une arête de la pièce, pas d’un exemplaire répété.');
    if (r.ref.faces.some((f) => f.featureId === feature.id)) return this.explain('Choisissez une arête de la pièce, pas d’un exemplaire répété.');
    const axis = { kind: 'edge' as const, edge: r.ref };
    const next: PatternFeature =
      target === 'second' ? { ...feature, params: { ...feature.params, second: { ...feature.params.second!, axis } } } : { ...feature, params: { ...feature.params, axis } };
    this.setDraftField('pick', '', { feature: next });
  }

  private openDraft(draft: FeatureDraft): void {
    if (this.refuseLocked(draft.partId)) return;
    this.set({ mode: { kind: 'feature', draft }, activePartId: draft.partId, selection: null, preview: null });
    void this.previewDraft();
  }

  private draftDocument(draft: FeatureDraft): CadDocument {
    // Image en cours d'ajout : son fichier rejoint le projet avec l'étape.
    const pending = this.state.pendingImage;
    const base = pending && draft.feature.type === 'image' && draft.feature.params.resourceId === pending.id ? addResource(this.state.doc, pending) : this.state.doc;
    if (!draft.isNew) return replaceFeature(base, draft.feature);
    // Étapes créées avec l'opération : seulement celles dont elle se sert encore.
    const uses = new Set(featureDependencies(draft.feature));
    const extra = (draft.extra ?? []).filter((f) => uses.has(f.id));
    if (extra.length === 0) return this.insertAtMarker(base, draft.partId, draft.feature);
    let doc = this.insertAtMarker(base, draft.partId, extra[0]!);
    const chain = [...extra, draft.feature];
    for (let i = 1; i < chain.length; i++) doc = insertFeatureAfter(doc, draft.partId, chain[i - 1]!.id, chain[i]!);
    return doc;
  }

  /**
   * Image de référence : choix du fichier (PNG, JPEG, WebP), puis l'étape « Image » s'ouvre sur la
   * face sélectionnée, ou sur le plan XY, à 100 mm de large (réglages dans le panneau).
   */
  async startImage(): Promise<void> {
    const avail = toolAvailability(this.state, 'image');
    if (!avail.ok) return this.explain(avail.reason);
    const file = await pickFile('image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp');
    if (!file) return;
    const bytes = await readFileBytes(file);
    const mime = file.type || (/\.jpe?g$/i.test(file.name) ? 'image/jpeg' : /\.webp$/i.test(file.name) ? 'image/webp' : 'image/png');
    let pixels: { w: number; h: number };
    try {
      const bitmap = await createImageBitmap(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mime }));
      pixels = { w: bitmap.width, h: bitmap.height };
      bitmap.close();
    } catch {
      return this.explain(`« ${file.name} » n’est pas une image lisible (PNG, JPEG ou WebP).`);
    }
    if (this.state.mode.kind !== 'model') return this.explain('Terminez d’abord l’opération en cours.');
    const resource = { ...(await createStepResource(newResourceId(this.state.doc), file.name, bytes, undefined, 'image')), encoding: 'base64' as const, mime };
    resource.data = bytesToBase64(bytes);
    const sel = this.state.selection;
    const part = (sel && findPart(this.state.doc, sel.partId)) || activePart(this.state)!;
    // Face plane sélectionnée : l'image s'y pose ; sinon le plan XY.
    const mesh = this.state.display[part.id]?.mesh;
    const face = sel?.kind === 'face' && mesh ? mesh.faces[sel.index] : undefined;
    const ref = face?.plane ? pickFaceReference(face.tags, part) : null;
    const feature = makeImageFeature(this.state.doc, part, resource.id, pixels, ref ? { kind: 'face', ref } : { kind: 'plane', plane: 'XY', offset: 0 });
    this.set({ pendingImage: resource });
    this.openDraft({ partId: part.id, isNew: true, feature, fields: FEATURE_DEFINITIONS.image.tool!.initialFields(feature), errors: {} });
  }

  /** Une image vient de se charger : la vue est redessinée. */
  imagesChanged(): void {
    this.set({ imageVersion: this.state.imageVersion + 1 });
  }

  /** Ajoute une étape à la position de la barre de retour (à la fin si elle n'est pas utilisée). */
  private insertAtMarker(doc: CadDocument, partId: Id, feature: Feature): CadDocument {
    const part = findPart(doc, partId);
    const after = part ? insertionPoint(part, this.state.rollback) : undefined;
    return after === undefined ? addFeature(doc, partId, feature) : insertFeatureAfter(doc, partId, after, feature);
  }

  /** Après une insertion en arrière, la barre se place juste après la nouvelle étape. */
  private markerAfterInsert(partId: Id, featureId: Id): Partial<AppState> {
    const part = findPart(this.state.doc, partId);
    if (!part || !isRolledBack(part, this.state.rollback)) return {};
    return { rollback: { ...this.state.rollback, [partId]: featureId } };
  }

  /** Document de l'aperçu : en cas de retour en arrière, calculé jusqu'à l'étape éditée. */
  private previewDocument(draft: FeatureDraft): CadDocument {
    const doc = this.draftDocument(draft);
    const part = findPart(this.state.doc, draft.partId);
    if (!part || !isRolledBack(part, this.state.rollback)) return rolledBackDocument(doc, this.state.rollback);
    return rolledBackDocument(doc, { ...this.state.rollback, [draft.partId]: draft.feature.id });
  }

  private async previewDraft(): Promise<void> {
    const mode = this.state.mode;
    if (mode.kind !== 'feature' || this.state.kernel.status !== 'ready') return;
    const draft = mode.draft;
    const seq = ++this.previewSeq;
    if (this.holdPreview !== this.state.previewStopped) this.set({ previewStopped: this.holdPreview });
    if (this.holdPreview) return;
    // Un aperçu long devenu inutile (paramètres changés) n'empêche pas le suivant de partir.
    this.deps.client.abortPreview(3000);
    // Témoin de calcul (barre d'état) pendant l'aperçu : un générateur lourd peut prendre plusieurs secondes.
    if (!this.state.evaluating) this.set({ evaluating: true });
    try {
      const result = await this.deps.client.evaluate(this.previewDocument(draft), draft.feature.id, (_, step) => this.noteStep(step));
      const now = this.state.mode;
      if (!result || seq !== this.previewSeq || now.kind !== 'feature') return;
      const parts: Record<Id, PartResult> = {};
      for (const p of result.parts) parts[p.partId] = p;
      const toolPart = result.parts.find((p) => p.previewTool);
      const baseKind = (FEATURE_DEFINITIONS[draft.feature.type] as unknown as FeatureDefinition).tool?.previewKind ?? 'add';
      // Une étape qui peut ajouter ou creuser : volume vert (ajouté) ou rouge (retiré).
      const op = (draft.feature.params as { operation?: string }).operation;
      const previewKind = baseKind === 'add' && op === 'cut' ? 'cut' : baseKind === 'add' && op === 'common' ? 'modify' : baseKind;
      const tool = toolPart?.previewTool && previewKind !== 'modify'
        ? {
            partId: toolPart.partId,
            key: `${toolPart.previewTool.featureId}|${toolPart.meshKey}|${JSON.stringify(now.draft.feature.params)}`,
            mesh: toolPart.previewTool.mesh,
            kind: previewKind,
          }
        : null;
      this.set({ preview: { parts, tool }, evaluating: this.deps.client.busy });
    } catch (err) {
      this.toast('error', 'L’aperçu n’a pas pu être calculé.', { detail: (err as Error).message });
    } finally {
      // Aperçu abandonné ou en échec : le témoin suit le travail réellement en cours.
      if (seq === this.previewSeq && this.state.evaluating && !this.deps.client.busy) this.set({ evaluating: false });
    }
  }

  /** Clic sur un point de l'esquisse pendant l'édition d'un perçage : il est ajouté, ou retiré. */
  toggleHolePoint(pointId: string): void {
    const mode = this.state.mode;
    if (mode.kind !== 'feature' || mode.draft.feature.type !== 'hole') return;
    const chosen = mode.draft.feature.params.points ?? [];
    const points = chosen.includes(pointId) ? chosen.filter((id) => id !== pointId) : [...chosen, pointId];
    this.updateDraft((f) => ({ ...f, params: { ...(f as HoleFeature).params, points } }) as Feature);
  }

  /** Modifie l'opération en cours puis recalcule l'aperçu. */
  updateDraft(change: (feature: Feature) => Feature): void {
    const mode = this.state.mode;
    if (mode.kind !== 'feature') return;
    this.set({ mode: { kind: 'feature', draft: { ...mode.draft, feature: change(mode.draft.feature) } } });
    void this.previewDraft();
  }

  /** Mémorise la saisie d'un champ ; une saisie valide met à jour l'opération et l'aperçu. */
  setDraftField(name: string, text: string, result: FieldUpdate<Feature>): void {
    const mode = this.state.mode;
    if (mode.kind !== 'feature') return;
    const fields = { ...mode.draft.fields, [name]: text };
    const errors = { ...mode.draft.errors };
    if ('error' in result) {
      errors[name] = result.error;
      this.set({ mode: { kind: 'feature', draft: { ...mode.draft, fields, errors } } });
      return;
    }
    delete errors[name];
    // Une saisie qui utilise des paramètres du projet est retenue : elle suivra leurs changements.
    const { [name]: _old, ...others } = result.feature.expressions ?? {};
    const expressions = expressionNames(text).length > 0 ? { ...others, [name]: text.trim() } : others;
    const { expressions: _e, ...bare } = result.feature;
    const feature = (Object.keys(expressions).length ? { ...bare, expressions } : bare) as Feature;
    this.set({ mode: { kind: 'feature', draft: { ...mode.draft, feature, fields, errors } } });
    void this.previewDraft();
  }

  /** Statut de l'opération en cours d'après le dernier aperçu (null : pas encore calculé). */
  draftStatus() {
    const mode = this.state.mode;
    if (mode.kind !== 'feature') return null;
    const part = this.state.preview?.parts[mode.draft.partId];
    return part?.statuses.find((s) => s.featureId === mode.draft.feature.id) ?? null;
  }

  /** Raison qui empêche de valider l'opération en cours (null : validation possible). */
  draftBlockReason(): string | null {
    const mode = this.state.mode;
    if (mode.kind !== 'feature') return null;
    const firstError = Object.values(mode.draft.errors)[0];
    if (firstError) return firstError;
    const status = this.draftStatus();
    return status?.state === 'error' ? (status.message ?? 'Cette opération est impossible avec ces paramètres.') : null;
  }

  confirmDraft(): void {
    const mode = this.state.mode;
    if (mode.kind !== 'feature') return;
    const { draft } = mode;
    const reason = this.draftBlockReason();
    if (reason) return this.explain(reason);
    let doc = this.draftDocument(draft);
    // Gravure colorée : une matière choisie dans un catalogue entre dans le projet ; l'ancienne en sort si elle ne sert plus.
    if (draft.feature.type === 'engrave') {
      const id = draft.feature.params.material;
      const sheet = id && !doc.materials?.some((m) => m.id === id) ? this.allCatalogueSheets().find((m) => m.id === id) : undefined;
      if (sheet) doc = { ...doc, materials: [...(doc.materials ?? []), { ...sheet }] };
      doc = pruneSheets(doc);
    }
    // Comme dans FreeCAD, l'esquisse utilisée par un nouveau volume est masquée (elle reste dans l'historique).
    if (draft.isNew) {
      for (const dep of featureDependencies(draft.feature)) {
        doc = updateFeature<SketchFeature>(doc, dep, (f) => (f.type === 'sketch' ? { ...f, visible: false } : f));
      }
    }
    const label = draft.isNew ? `Créer « ${draft.feature.name} »` : `Modifier « ${draft.feature.name} »`;
    this.commit(doc, label, {
      mode: model,
      preview: null,
      pendingImage: null,
      selection: { kind: 'feature', partId: draft.partId, featureId: draft.feature.id },
      ...(draft.isNew ? this.markerAfterInsert(draft.partId, draft.feature.id) : {}),
    });
  }

  cancelDraft(): void {
    if (this.state.mode.kind !== 'feature') return;
    this.previewSeq++;
    this.deps.client.abortPreview();
    this.set({ mode: model, preview: null, pendingImage: null, evaluating: this.deps.client.busy });
  }

  // =========================================================================
  // Mesure

  startMeasure(): void {
    const avail = measureAvailability(this.state);
    if (!avail.ok) return this.explain(avail.reason);
    this.set({ mode: { kind: 'measure', picks: [], info: null, busy: false }, selection: null, assemblySelection: null });
  }

  exitMeasure(): void {
    if (this.state.mode.kind === 'measure') this.set({ mode: model });
  }

  /**
   * Pièce et placement d'un élément cliqué : en mode Assembler, l'élément appartient à un exemplaire
   * posé dans l'assemblage (sa clé) ; ailleurs, à une pièce à sa place de dessin.
   */
  private measuredPart(pick: ModelPick): { partId: Id; matrix: Mat4 | null } | null {
    if (this.state.workspace !== 'assembly') return { partId: pick.partId, matrix: null };
    const leaf = this.assemblyLeaves().find((l) => l.key === pick.partId);
    return leaf ? { partId: leaf.partId, matrix: leaf.matrix } : null;
  }

  /** Centre d'une arête circulaire, ou axe d'une face cylindrique, à sa place (null : l'élément n'en a pas). */
  private measureAxis(pick: ModelPick): MeasureTarget | null {
    const at = this.measuredPart(pick);
    const mesh = at ? this.state.display[at.partId]?.mesh : undefined;
    if (!at || !mesh) return null;
    const place = (p: Vec3) => (at.matrix ? transformPoint4(at.matrix, p) : p);
    if (pick.kind === 'edge') {
      const circle = mesh.edges[pick.index]?.circle;
      return circle ? { point: place(circle.center) } : null;
    }
    const cyl = pick.kind === 'face' ? mesh.faces[pick.index]?.cylinder : undefined;
    if (!cyl) return null;
    // Axe : une droite, rendue par un très long segment.
    const reach = 1e5;
    const end = (k: number) => place({ x: cyl.origin.x + k * reach * cyl.axis.x, y: cyl.origin.y + k * reach * cyl.axis.y, z: cyl.origin.z + k * reach * cyl.axis.z });
    return { segment: { a: end(-1), b: end(1) } };
  }

  private async measurePick(pick: ModelPick): Promise<void> {
    const mode = this.state.mode;
    if (mode.kind !== 'measure' || pick.kind === 'vertex') return;
    if (!this.measuredPart(pick)) return this.explain('La visserie ne se mesure pas : cliquez une face ou une arête d’une pièce.');
    const picks = (mode.picks.length >= 2 ? [pick] : [...mode.picks, pick]) as (ModelPick & { kind: 'face' | 'edge' })[];
    const single = this.describePick(pick);
    if (picks.length === 1) {
      this.set({ mode: { kind: 'measure', picks, info: single, busy: false } });
      return;
    }
    this.set({ mode: { kind: 'measure', picks, info: null, busy: true } });
    try {
      const [a, b] = picks as [ModelPick & { kind: 'face' | 'edge' }, ModelPick & { kind: 'face' | 'edge' }];
      const ref = (p: ModelPick & { kind: 'face' | 'edge' }): MeasureTarget => {
        const at = this.measuredPart(p)!;
        return { partId: at.partId, kind: p.kind, index: p.index, ...(at.matrix ? { matrix: [...at.matrix] } : {}) };
      };
      const doc = this.state.doc;
      const r = await this.deps.client.measure(doc, ref(a), ref(b));
      const gaps = (m: { pointA: Vec3; pointB: Vec3 }) => `X ${formatLength(Math.abs(m.pointB.x - m.pointA.x))} · Y ${formatLength(Math.abs(m.pointB.y - m.pointA.y))} · Z ${formatLength(Math.abs(m.pointB.z - m.pointA.z))}`;
      const lines = [`Distance minimale : ${formatLength(r.distance)}`, `Écarts : ${gaps(r)}`];
      // Cercle ou cylindre : aussi la distance prise depuis son centre (ou son axe).
      const ca = this.measureAxis(a);
      const cb = this.measureAxis(b);
      if (ca || cb) {
        const c = await this.deps.client.measure(doc, ca ?? ref(a), cb ?? ref(b));
        const axis = [ca, cb].some((t) => t && 'segment' in t);
        const label = ca && cb ? (axis ? 'Entre axes' : 'Entre centres') : axis ? 'De l’axe à l’autre élément' : 'Du centre à l’autre élément';
        lines.push(`${label} : ${formatLength(c.distance)}`);
        // Deux axes parallèles : les points rendus sont quelconques le long des axes, les écarts ne diraient rien.
        if (!(ca && cb && axis)) lines.push(`Écarts : ${gaps(c)}`);
      }
      const now = this.state.mode;
      if (now.kind !== 'measure') return;
      this.set({
        mode: {
          kind: 'measure',
          picks,
          busy: false,
          info: { title: 'Distance entre les deux éléments', lines, segment: { a: r.pointA, b: r.pointB, label: formatLength(r.distance) } },
        },
      });
    } catch (err) {
      this.set({ mode: { kind: 'measure', picks: [], info: { title: 'Mesure impossible', lines: [(err as Error).message] }, busy: false } });
    }
  }

  describePick(pick: ModelPick): { title: string; lines: string[] } {
    const partId = this.measuredPart(pick)?.partId ?? pick.partId;
    const mesh = this.state.display[partId]?.mesh;
    if (pick.kind === 'face') {
      const f = mesh?.faces[pick.index];
      if (!f) return { title: 'Face', lines: [] };
      const lines = [`Aire : ${formatArea(f.area)}`];
      if (f.surface === 'cylinder' && f.cylinder) lines.unshift(`Face cylindrique — diamètre ${formatLength(f.cylinder.radius * 2)}`);
      if (f.surface === 'plane' && f.plane) lines.unshift('Face plane');
      const volume = this.state.display[partId]?.result.analysis?.volume;
      if (volume !== undefined) lines.push(`Volume de la pièce : ${formatVolume(volume)}`);
      return { title: 'Face sélectionnée', lines };
    }
    const e = mesh?.edges[pick.index];
    if (!e) return { title: 'Arête', lines: [] };
    const lines = [`Longueur : ${formatLength(e.length)}`];
    if (e.curve === 'circle' && e.circle) lines.unshift(`Arête circulaire — diamètre ${formatLength(e.circle.radius * 2)}`);
    if (e.curve === 'line' && e.line) lines.unshift(`Arête droite de ${formatLength(distance3(e.line.start, e.line.end))}`);
    return { title: 'Arête sélectionnée', lines };
  }

  // =========================================================================
  // Projet et fichiers

  renameProject(name: string): void {
    const trimmed = name.trim();
    if (!trimmed || trimmed === this.state.doc.name) return;
    this.commit({ ...this.state.doc, name: trimmed }, `Renommer le projet « ${trimmed} »`);
  }

  private guardUnsaved(action: Extract<Dialog, { kind: 'unsaved' }>['action'], payload?: string): boolean {
    if (!isDirty(this.state)) return false;
    this.set({ dialog: { kind: 'unsaved', action, ...(payload ? { payload } : {}) } });
    return true;
  }

  async resolveUnsaved(choice: 'save' | 'discard'): Promise<void> {
    const d = this.state.dialog;
    if (d?.kind !== 'unsaved') return;
    if (choice === 'save' && !(await this.save())) return;
    if (choice === 'discard') await this.deps.projects?.deleteAutosave(this.state.doc.id).catch(() => undefined);
    this.set({ dialog: null });
    if (d.action === 'new') this.newProject(true);
    else if (d.action === 'open-project' && d.payload) void this.openProject(d.payload, true);
    else if (d.action === 'open-draft' && d.payload) void this.openAutosaveDraft(d.payload, true);
    else if (d.action === 'open-file') void this.openFile(true);
    else if (d.action === 'open-link' && d.payload) void this.openFromLink(d.payload, true);
  }

  newProject(force = false): void {
    if (this.state.mode.kind !== 'model') this.set({ mode: model });
    if (!force && this.guardUnsaved('new')) return;
    this.loadDocument(createDocument(), { savedAt: null, dirty: false });
    this.toast('info', 'Nouveau projet créé.');
  }

  async showOpenDialog(): Promise<void> {
    this.set({ dialog: { kind: 'open', projects: [], drafts: [], loading: true } });
    try {
      const [projects, drafts] = await Promise.all([this.deps.projects?.listProjects() ?? [], this.deps.projects?.listAutosaves() ?? []]);
      if (this.state.dialog?.kind === 'open') this.set({ dialog: { kind: 'open', projects, drafts, loading: false } });
    } catch {
      this.set({ dialog: { kind: 'open', projects: [], drafts: [], loading: false } });
    }
  }

  async openProject(id: Id, force = false): Promise<void> {
    if (!force && id !== this.state.doc.id && this.guardUnsaved('open-project', id)) return;
    const rec = await this.deps.projects?.getProject(id);
    if (!rec) return this.toast('error', 'Ce projet est introuvable dans le navigateur.');
    if (await this.loadStored(rec, true)) this.toast('success', `Projet « ${rec.name} » ouvert.`);
  }

  async openAutosaveDraft(projectId: Id, force = false): Promise<void> {
    if (!force && projectId !== this.state.doc.id && this.guardUnsaved('open-draft', projectId)) return;
    const rec = await this.deps.projects?.getAutosave(projectId);
    if (!rec) return;
    const saved = await this.deps.projects?.getProject(projectId);
    if (this.loadFromText(rec.text, { savedAt: saved?.savedAt ?? null, dirty: true, file: await this.linkedTarget(projectId) })) this.toast('success', 'Brouillon récupéré. Pensez à l’enregistrer.');
  }

  /**
   * Ouvre un projet publié en ligne (lien d'ouverture, dépôt GitHub public). Il n'est pas enregistré
   * dans le navigateur tant que l'utilisateur ne l'enregistre pas ; si une copie du même projet y
   * existe déjà, il reçoit un nouvel identifiant pour que Ctrl+S ne la remplace pas.
   */
  async openFromLink(source: string, force = false): Promise<boolean> {
    const url = projectFileUrl(source);
    const name = fileNameFromUrl(url ?? source);
    if (!url) {
      this.set({ dialog: { kind: 'problem', title: 'Impossible d’ouvrir ce lien', message: 'Adresse non reconnue : indiquez l’adresse https d’un fichier .vibecad (par exemple https://github.com/compte/dépôt/blob/main/projet.vibecad).', details: [source] } });
      return false;
    }
    if (!force && this.guardUnsaved('open-link', source)) return false;
    let text: string;
    try {
      const res = await fetch(url, { cache: 'no-cache' });
      if (!res.ok) throw new Error(res.status === 404 ? 'Fichier introuvable (dépôt privé, branche ou chemin erroné).' : `Réponse du serveur : ${res.status} ${res.statusText}`);
      text = await res.text();
    } catch (err) {
      const message = err instanceof TypeError ? 'Téléchargement impossible : pas de connexion, ou le site n’autorise pas la lecture depuis une autre page.' : (err as Error).message;
      this.set({ dialog: { kind: 'problem', title: `Impossible d’ouvrir « ${name} »`, message, details: [url] } });
      return false;
    }
    const existing = new Set((await this.deps.projects?.listProjects().catch(() => []))?.map((p) => p.id) ?? []);
    const adjust = (doc: CadDocument) => (existing.has(doc.id) ? { ...doc, id: createId('doc', existing) } : doc);
    if (!this.loadFromText(text, { savedAt: null, dirty: false, file: { name } }, adjust)) return false;
    this.set({ dialog: null });
    this.toast('success', `« ${name} » ouvert depuis le lien.`);
    return true;
  }

  /** Fichier lié au projet du navigateur (Chrome, Edge), s'il y en a un. */
  private async fileLink(projectId: Id): Promise<FileLink | null> {
    const link = await this.deps.projects?.getSetting<FileLink | null>(fileLinkKey(projectId)).catch(() => null);
    return link?.handle ? link : null;
  }

  private async linkedTarget(projectId: Id): Promise<SaveTarget | undefined> {
    const link = await this.fileLink(projectId);
    return link ? { name: link.name, handle: link.handle, stamp: link.stamp } : undefined;
  }

  /**
   * Ouvre un projet du navigateur. S'il est lié à un fichier, c'est le fichier qui fait foi : sa
   * version est relue s'il a changé ailleurs (synchronisation cloud, git pull), et Ctrl+S y écrit.
   */
  private async loadStored(rec: ProjectRecord, interactive = false): Promise<boolean> {
    const link = await this.fileLink(rec.id);
    const stored = (file?: SaveTarget) => this.loadFromText(rec.text, { savedAt: rec.savedAt, dirty: false, file });
    if (!link) return stored();
    const target: SaveTarget = { name: link.name, handle: link.handle, stamp: link.stamp };
    // Après un rechargement, le navigateur peut redemander l'accès : il faut alors un geste (clic).
    if (!(await fileReadable(link.handle, interactive))) {
      if (!stored(target)) return false;
      this.toast('info', `Accès à « ${link.name} » à confirmer.`, { actionLabel: 'Relire', action: () => void this.rereadLinkedFile() });
      return true;
    }
    const disk = await diskState(link, rec.savedAt);
    if (disk.kind === 'changed') return this.loadDiskVersion(disk.file, target);
    if (disk.kind === 'missing') {
      if (!stored()) return false;
      this.toast('info', `« ${link.name} » introuvable : copie du navigateur ouverte.`);
      return true;
    }
    if (!stored(target)) return false;
    if (disk.kind === 'conflict') this.warnConflict(disk.file, target);
    return true;
  }

  /** Relit le fichier lié après confirmation de l'accès (bouton « Relire »). */
  async rereadLinkedFile(): Promise<void> {
    const file = this.state.project.file;
    const id = this.state.doc.id;
    if (!file?.handle || !(await fileReadable(file.handle, true))) return;
    const [rec, link] = await Promise.all([this.deps.projects?.getProject(id), this.fileLink(id)]);
    if (!rec || !link) return;
    const disk = await diskState(link, rec.savedAt);
    if (disk.kind === 'same') return this.toast('success', `« ${file.name} » est à jour.`);
    if (disk.kind === 'missing') return this.toast('info', `« ${file.name} » introuvable.`);
    // Modifié depuis l'ouverture : la version du fichier ne remplace pas ce travail sans accord.
    if (disk.kind === 'conflict' || this.state.revision !== this.state.project.savedRevision) return this.warnConflict(disk.file, file);
    await this.loadDiskVersion(disk.file, file);
  }

  private warnConflict(disk: File, target: SaveTarget): void {
    this.toast('info', `« ${target.name} » a aussi été modifié en dehors de VibeCAD.`, {
      detail: 'La copie du navigateur est ouverte. Ctrl+S demandera avant de remplacer le fichier.',
      actionLabel: 'Ouvrir le fichier',
      action: () => void this.loadDiskVersion(disk, target),
    });
  }

  /** Ouvre la version du fichier sur le disque et la reporte dans le navigateur. */
  private async loadDiskVersion(disk: File, target: SaveTarget): Promise<boolean> {
    const text = await disk.text();
    if (!this.loadFromText(text, { savedAt: new Date(disk.lastModified).toISOString(), dirty: false, file: { ...target, stamp: disk.lastModified } })) return false;
    await this.save({ silent: true, browserOnly: true });
    this.toast('info', `« ${target.name} » relu depuis le disque.`);
    return true;
  }

  async deleteProject(id: Id): Promise<void> {
    await this.deps.projects?.deleteProject(id);
    await this.deps.projects?.setSetting(fileLinkKey(id), null).catch(() => undefined);
    await this.showOpenDialog();
  }

  async openFile(force = false): Promise<void> {
    if (!force && this.guardUnsaved('open-file')) return;
    this.set({ dialog: null });
    const picked = await pickFileWithHandle([
      { description: 'Projet VibeCAD', accept: { [NATIVE_MIME]: [NATIVE_EXTENSION], 'application/json': ['.json'] } },
      { description: 'STEP ou STL', accept: { 'model/step': ['.step', '.stp'], 'model/stl': ['.stl'] } },
    ]);
    if (!picked) return;
    const { file, handle } = picked;
    if (/\.(step|stp|stl)$/i.test(file.name)) {
      await this.beginImport(file);
      return;
    }
    const text = await file.text();
    // Un .json n'est pas réécrit : Ctrl+S demandera où enregistrer le projet.
    const target: SaveTarget = handle && file.name.toLowerCase().endsWith(NATIVE_EXTENSION) ? { name: file.name, handle, stamp: file.lastModified } : { name: file.name };
    if (this.loadFromText(text, { savedAt: new Date(file.lastModified || Date.now()).toISOString(), dirty: false, file: target })) {
      // Le projet ouvert rejoint la liste « Mes projets » du navigateur.
      await this.save({ silent: true, browserOnly: true });
      this.toast('success', `Fichier « ${file.name} » ouvert.`);
    }
  }

  /**
   * Enregistre dans le navigateur et, si le projet vient d'un fichier dont le navigateur donne
   * l'accès (Chrome, Edge), dans ce fichier. `browserOnly` : le fichier est déjà à jour.
   */
  async save(options: { silent?: boolean; browserOnly?: boolean; overwrite?: boolean } = {}): Promise<boolean> {
    const { silent = false, browserOnly = false, overwrite = false } = options;
    const s = this.state;
    const savedAt = new Date().toISOString();
    const text = this.projectText({ ...s.doc, modifiedAt: savedAt }, savedAt);
    if (!this.deps.projects) {
      if (!silent) return this.saveAs();
      return false;
    }
    const file = s.project.file;
    const handle = browserOnly ? undefined : file?.handle;
    // L'autorisation d'écrire se demande tant que le geste (Ctrl+S, clic) est récent.
    let fileError: string | null = null;
    const writable = handle ? await ensureWritable(handle).catch((err: Error) => ((fileError = err.message), false)) : false;
    if (handle && !writable) fileError ??= 'Autorisation d’écriture refusée.';
    // Fichier modifié ailleurs depuis la dernière lecture (synchronisation, git pull) : pas remplacé sans accord.
    const changedOutside = !!(handle && writable && file && !overwrite && (await modifiedOutside(file)));
    try {
      await this.deps.projects.putProject({ id: s.doc.id, name: s.doc.name, savedAt, text, size: text.length });
      await this.deps.projects.setSetting('lastProjectId', s.doc.id);
    } catch (err) {
      this.toast(
        'error',
        isQuotaError(err)
          ? 'Le stockage du navigateur est plein : utilisez « Enregistrer sous… » pour télécharger le projet.'
          : 'L’enregistrement dans le navigateur a échoué : utilisez « Enregistrer sous… » pour télécharger le projet.',
        { detail: (err as Error).message },
      );
      return false;
    }
    let synced = browserOnly && !!file?.handle;
    if (handle && writable && file && !changedOutside) {
      try {
        await saveFile(new Blob([text], { type: NATIVE_MIME }), file.name, { description: 'Projet VibeCAD', mime: NATIVE_MIME, extension: NATIVE_EXTENSION, reuse: file });
        synced = true;
      } catch (err) {
        fileError = (err as Error).message;
      }
    }
    this.autosave?.cancel();
    await this.deps.projects.deleteAutosave(s.doc.id).catch(() => undefined);
    // Fichier à jour : son accès est gardé avec le projet, pour le relire et y réenregistrer après un rechargement.
    const syncedFile = synced && file?.handle ? { ...file, stamp: await fileStamp(file.handle) } : null;
    if (syncedFile) {
      const link: FileLink = { name: syncedFile.name, handle: syncedFile.handle!, stamp: syncedFile.stamp, savedAt };
      await this.deps.projects.setSetting(fileLinkKey(s.doc.id), link).catch(() => undefined);
    } else if (file && !file.handle) {
      // Enregistré ailleurs (téléchargement) : l'ancien fichier n'est plus celui du projet.
      await this.deps.projects.setSetting(fileLinkKey(s.doc.id), null).catch(() => undefined);
    }
    this.patchProject({ savedAt, savedRevision: s.revision, autosave: { kind: 'idle' }, ...(syncedFile ? { file: syncedFile } : {}) });
    if (changedOutside && file) {
      this.toast('error', `« ${file.name} » a été modifié en dehors de VibeCAD : il n’a pas été remplacé.`, {
        detail: 'Projet enregistré dans le navigateur. Rouvrez le fichier pour voir sa version, ou remplacez-le par celle-ci.',
        actionLabel: 'Remplacer',
        action: () => void this.save({ overwrite: true }),
      });
      return true;
    }
    if (fileError && file) {
      this.toast('error', `Projet enregistré dans le navigateur, mais « ${file.name} » n’a pas pu être modifié.`, { detail: fileError });
      return true;
    }
    if (silent || browserOnly) return true;
    if (handle && file) {
      this.toast('success', `Projet enregistré dans « ${file.name} ».`);
    } else if (file) {
      this.toast('info', `Projet enregistré dans le navigateur. « ${file.name} » n’est pas modifié : Enregistrer sous… (Ctrl+Maj+S) pour l’enregistrer.`);
    } else {
      const first = !(await this.deps.projects.getSetting<boolean>('downloadHintShown'));
      this.toast(
        'success',
        first
          ? 'Projet enregistré dans ce navigateur. Pour en garder une copie sûre, utilisez aussi « Enregistrer sous… » (fichier).'
          : 'Projet enregistré dans ce navigateur.',
      );
      if (first) await this.deps.projects.setSetting('downloadHintShown', true);
    }
    return true;
  }

  /** Télécharge le projet (ou l'écrit dans un fichier choisi, si le navigateur le permet). */
  async saveAs(): Promise<boolean> {
    const s = this.state;
    const savedAt = new Date().toISOString();
    const text = this.projectText({ ...s.doc, modifiedAt: savedAt }, savedAt);
    try {
      const target = await saveFile(new Blob([text], { type: NATIVE_MIME }), safeFileName(s.doc.name, NATIVE_EXTENSION), {
        description: 'Projet VibeCAD',
        mime: NATIVE_MIME,
        extension: NATIVE_EXTENSION,
        forcePicker: true,
      });
      if (!target) return false;
      this.patchProject({ file: target });
      await this.save({ silent: true, browserOnly: true });
      this.toast('success', target.handle ? `Projet enregistré dans « ${target.name} ».` : `Fichier « ${target.name} » téléchargé.`);
      return true;
    } catch (err) {
      this.toast('error', 'Le fichier n’a pas pu être enregistré.', { detail: (err as Error).message });
      return false;
    }
  }

  // =========================================================================
  // Versions du projet

  /** Texte du projet à enregistrer, historique des versions compris. */
  private projectText(doc: CadDocument, savedAt: string): string {
    const h = this.state.versions;
    return serializeDocument(doc, savedAt, h ? historyToFile(h, doc.resources) : undefined);
  }

  /**
   * Historique avec ses contenus décodés (le bloc compressé du fichier n'est lu qu'ici, à la
   * première demande). `null` : pas d'historique, ou bloc illisible.
   */
  private async versionObjects(): Promise<VersionHistory | null> {
    const h = this.state.versions;
    if (!h || h.objects) return h;
    try {
      const objects = await unpackObjects(h.packed ?? '');
      if (!objectsComplete(h.commits, objects)) throw new Error('contenus manquants');
      // Autre projet ouvert entre-temps : son historique à lui.
      if (this.state.versions !== h) return this.versionObjects();
      // Historique d'avant les empreintes à clés triées : remis à jour, bloc compressé à refaire.
      const canonical = canonicalHistory({ commits: h.commits, objects });
      const next = canonical.objects === objects ? { ...h, objects } : { ...h, commits: canonical.commits, objects: canonical.objects, packed: null };
      this.set({ versions: next });
      return next;
    } catch (err) {
      if (this.state.versions === h) this.toast('error', 'L’historique des versions de ce projet est illisible.', { detail: (err as Error).message });
      return null;
    }
  }

  /** Remplace l'historique : le projet est à enregistrer, et le bloc compressé se refait en arrière-plan. */
  private setVersions(next: VersionHistory | null): void {
    const s = this.state;
    this.set({ versions: next, revision: s.revision + 1 });
    this.autosave?.schedule(s.doc, s.project.savedAt);
    // Atelier Versions : la version regardée reste, si elle existe encore.
    if (s.workspace === 'versions') void this.selectVersion(next && commitOf(next, s.versionView.commitId ?? '') ? s.versionView.commitId : null);
    if (!next?.objects || next.packed) return;
    const objects = next.objects;
    void packObjects(objects)
      .then((packed) => {
        const now = this.state.versions;
        if (packed && now?.objects === objects && !now.packed) this.set({ versions: { ...now, packed } });
      })
      .catch(() => undefined);
  }

  private versionsReady(): boolean {
    if (this.state.mode.kind === 'model') return true;
    this.explain('Terminez d’abord l’opération en cours.');
    return false;
  }

  /** Enregistre l'état du projet comme une nouvelle version de la branche de travail. */
  async createVersion(message: string): Promise<void> {
    if (!this.versionsReady()) return;
    const before = this.state.versions;
    const h = await this.versionObjects();
    if (before && !h) return;
    const label = message.trim() || `Version ${(h?.commits.length ?? 0) + 1}`;
    const next = createVersion(h, this.state.doc, label, new Date().toISOString());
    if (!next) return this.toast('info', 'Aucune modification depuis la dernière version.');
    this.setVersions(next);
    void this.selectVersion(null);
  }

  // --- Atelier Versions : la vue montre le projet tel qu'il était à la version choisie.

  private versionSeq = 0;

  /**
   * Regarde une version (`null` : l'état actuel). La comparaison est faite avec la version dont
   * elle dérive ; pour l'état actuel, avec la dernière version de la branche de travail.
   */
  async selectVersion(commitId: string | null): Promise<void> {
    const seq = ++this.versionSeq;
    const h = await this.versionObjects();
    if (seq !== this.versionSeq) return;
    const partId = this.state.versionView.partId;
    const commit = h && commitId ? commitOf(h, commitId) : undefined;
    const tree = treeOf(this.state.doc);
    // Version d'avant : celle dont la version regardée dérive ; pour l'état actuel, la dernière de la branche.
    const before = h ? (commit ? commitOf(h, commit.parents[0] ?? '') : headOf(h)) : undefined;
    const diff = commit && h ? commitDiff(h, commit) : diffTrees(before ?? null, tree, (hash) => h?.objects?.[hash] ?? tree.texts[hash]);
    const view = { commitId: commit?.id ?? null, partId, diff, scene: null, loading: false };
    // Même contenu que le projet ouvert : sa géométrie est déjà là.
    const parsed = h && commit && !sameTree(commit, tree) ? documentAt(h, commit, this.state.doc) : null;
    if (parsed && !parsed.ok) this.toast('error', 'Cette version ne peut pas être affichée.', { detail: parsed.error });
    // Pièces supprimées par la version : reprises du projet d'avant, pour les montrer à leur place.
    const gone = h && before && diff.parts.some((p) => p.status === 'removed') ? documentAt(h, before, this.state.doc) : null;
    const scene = parsed?.ok ? parsed.doc : null;
    const removed = gone?.ok ? gone.doc : null;
    this.set({ versionView: { ...view, loading: !!scene || !!removed } });
    if (!scene && !removed) return;
    try {
      const shown = scene ? await this.evaluateAside(scene, seq) : null;
      const old = removed ? await this.evaluateAside(removed, seq) : null;
      if (seq !== this.versionSeq) return;
      this.set({ versionView: { ...this.state.versionView, scene: scene && shown ? { doc: scene, display: shown } : null, removed: removed && old ? { doc: removed, display: old } : null, loading: false } });
    } catch (err) {
      if (seq !== this.versionSeq) return;
      this.set({ versionView: { ...this.state.versionView, loading: false } });
      this.toast('error', 'Cette version n’a pas pu être recalculée.', { detail: (err as Error).message });
    }
  }

  /** Recalcule un autre projet que le projet ouvert (une version), sans toucher à l'affichage courant. */
  private async evaluateAside(doc: CadDocument, seq: number): Promise<Record<Id, PartDisplay> | null> {
    // Le recalcul du projet ouvert passe d'abord : une demande en attente remplacerait l'autre.
    let result: Awaited<ReturnType<typeof this.deps.client.evaluate>> = null;
    for (let attempt = 0; attempt < 20 && !result && seq === this.versionSeq; attempt++) {
      while (this.deps.client.busy && seq === this.versionSeq) await new Promise((r) => setTimeout(r, 40));
      if (seq !== this.versionSeq) return null;
      result = await this.deps.client.evaluate(doc);
    }
    return result ? Object.fromEntries(result.parts.map((p) => [p.partId, displayFor(undefined, p)])) : null;
  }

  /** Pièce suivie dans l'atelier Versions (mise en avant dans la vue, versions qui l'ont touchée). */
  selectVersionPart(partId: Id | null): void {
    const v = this.state.versionView;
    this.set({ versionView: { ...v, partId: partId === v.partId ? null : partId } });
  }

  private versionsPick(pick: ModelPick | null): void {
    const v = this.state.versionView;
    if (!pick || pick.partId.startsWith('fs:')) return this.set({ versionView: { ...v, partId: null } });
    // Pièce supprimée par la version (« gone:… ») : elle est dans le projet d'avant.
    const gone = pick.partId.startsWith('gone:');
    const key = gone ? pick.partId.slice(5) : pick.partId;
    const doc = (gone ? v.removed?.doc : v.scene?.doc) ?? this.state.doc;
    // Pièce hors assemblage (« ver:pièce »), ou exemplaire (dernier maillon de sa clé).
    const instanceId = key.split('/').pop()!;
    const instances = [...(doc.assembly?.instances ?? []), ...(doc.subassemblies ?? []).flatMap((x) => x.instances)];
    const partId = key.startsWith('ver:') ? key.slice(4) : (instances.find((i) => i.id === instanceId)?.partId ?? null);
    this.set({ versionView: { ...v, partId } });
  }

  /** Remplace le projet par son état à une version (annulable). */
  private loadVersion(h: VersionHistory, commitId: string, label: string): boolean {
    const commit = commitOf(h, commitId);
    if (!commit) return false;
    if (sameTree(commit, treeOf(this.state.doc))) return true;
    const parsed = documentAt(h, commit, this.state.doc);
    if (!parsed.ok) {
      this.set({ dialog: { kind: 'problem', title: 'Impossible de revenir à cette version', message: parsed.error, details: parsed.details } });
      return false;
    }
    const doc = parsed.doc.parts.length > 0 ? parsed.doc : addPart(parsed.doc).doc;
    this.newSketch = null;
    this.commit(doc, label, { rollback: {}, selection: null, assemblySelection: null });
    return true;
  }

  /** Reprend le contenu d'une version dans le projet, sans changer de branche. */
  async restoreVersion(commitId: string): Promise<void> {
    if (!this.versionsReady()) return;
    const h = await this.versionObjects();
    const commit = h ? commitOf(h, commitId) : undefined;
    if (!h || !commit) return;
    if (!this.loadVersion(h, commitId, `Restaurer « ${commit.message} »`)) return;
    this.toast('success', `Version « ${commit.message} » restaurée.`, { actionLabel: 'Annuler', action: () => this.undo() });
  }

  /** Change de branche de travail : le projet prend l'état de sa dernière version. */
  async switchVersionBranch(name: string): Promise<void> {
    if (!this.versionsReady()) return;
    const h = await this.versionObjects();
    const head = h ? headOf(h, name) : undefined;
    if (!h || !head || h.current === name) return;
    if (!this.loadVersion(h, head.id, `Passer sur la branche « ${name} »`)) return;
    this.setVersions(switchBranch(h, name));
  }

  /**
   * Fusionne une version dans la branche de travail. Ce qu'un seul côté a changé est repris ; une
   * pièce (ou une partie du projet) changée des deux côtés est un conflit : sans `choices`, la
   * fusion attend dans le panneau que chaque conflit soit tranché.
   */
  async mergeVersion(commitId: string, choices?: Record<string, MergeSide>): Promise<void> {
    if (!this.versionsReady()) return;
    const h = await this.versionObjects();
    const head = h ? headOf(h) : undefined;
    const theirs = h ? commitOf(h, commitId) : undefined;
    if (!h || !head || !theirs) return;
    const doc = this.state.doc;
    if (!sameTree(head, treeOf(doc))) return this.explain('Créez d’abord une version de l’état actuel.');
    const state = mergeState(h, head.id, theirs.id);
    if (state === 'merged') return this.toast('info', `Cette version est déjà dans « ${h.current} ».`);
    const branch = h.branches.find((b) => b.head === theirs.id && b.name !== h.current)?.name;
    const label = `Fusion de « ${branch ?? theirs.message} »`;
    if (state === 'forward') {
      // Même lignée : la branche avance simplement jusqu'à cette version.
      if (!this.loadVersion(h, theirs.id, label)) return;
      this.setVersions(advanceBranch(h, theirs.id));
      void this.selectVersion(theirs.id);
      return this.toast('success', `« ${h.current} » avancée jusqu’à « ${theirs.message} ».`);
    }
    const base = mergeBase(h, head.id, theirs.id);
    const [bt, ot, tt] = [base ? treeAt(h, base, doc) : null, treeAt(h, head, doc), treeAt(h, theirs, doc)];
    if (!ot || !tt) return this.toast('error', 'Cette version ne peut pas être fusionnée : son contenu est illisible.');
    const merged = mergeTrees(bt, ot, tt, choices ?? {});
    if (merged.conflicts.length > 0 && !choices) {
      if (this.state.versionView.commitId !== theirs.id) await this.selectVersion(theirs.id);
      return this.set({ versionView: { ...this.state.versionView, merge: { theirs: theirs.id, label: branch ?? theirs.message, conflicts: merged.conflicts } } });
    }
    const date = new Date().toISOString();
    const parsed = documentOfTree(h, merged.tree, doc, date);
    if (!parsed.ok) {
      this.set({ dialog: { kind: 'problem', title: 'Fusion impossible', message: parsed.error, details: parsed.details } });
      return;
    }
    const result = parsed.doc.parts.length > 0 ? parsed.doc : addPart(parsed.doc).doc;
    this.newSketch = null;
    this.commit(result, label, { rollback: {}, selection: null, assemblySelection: null });
    const next = createVersion(h, result, label, date, [theirs.id]);
    if (!next) return;
    this.setVersions(next);
    void this.selectVersion(headOf(next)?.id ?? null);
    this.toast('success', `« ${branch ?? theirs.message} » fusionnée dans « ${h.current} ».`);
  }

  /** Abandonne une fusion en attente de choix. */
  cancelVersionMerge(): void {
    const v = this.state.versionView;
    if (v.merge) this.set({ versionView: { ...v, merge: null } });
  }

  /**
   * Nouvelle branche partant d'une version. Depuis la dernière version de la branche de travail,
   * les modifications en cours sont gardées ; depuis une autre, le projet prend son état.
   */
  async createVersionBranch(nameIn: string, from: string): Promise<boolean> {
    if (!this.versionsReady()) return false;
    const name = nameIn.trim();
    const h = await this.versionObjects();
    if (!h || !name || !commitOf(h, from)) return false;
    if (h.branches.some((b) => b.name === name)) {
      this.toast('error', `La branche « ${name} » existe déjà.`);
      return false;
    }
    if (headOf(h)?.id !== from && !this.loadVersion(h, from, `Nouvelle branche « ${name} »`)) return false;
    this.setVersions(addBranch(h, name, from));
    return true;
  }

  async deleteVersionBranch(name: string): Promise<void> {
    const h = await this.versionObjects();
    if (!h || h.current === name || !h.branches.some((b) => b.name === name)) return;
    this.setVersions(deleteBranch(h, name));
  }

  clearVersions(): void {
    if (this.state.versions) this.setVersions(null);
  }

  /** Télécharge le projet sans son historique (le projet ouvert garde le sien). */
  async exportWithoutVersions(): Promise<void> {
    const s = this.state;
    const savedAt = new Date().toISOString();
    const text = serializeDocument({ ...s.doc, modifiedAt: savedAt }, savedAt);
    try {
      const target = await saveFile(new Blob([text], { type: NATIVE_MIME }), safeFileName(`${s.doc.name} (sans historique)`, NATIVE_EXTENSION), {
        description: 'Projet VibeCAD',
        mime: NATIVE_MIME,
        extension: NATIVE_EXTENSION,
        forcePicker: true,
      });
      if (target) this.toast('success', target.handle ? `Copie enregistrée dans « ${target.name} ».` : `Fichier « ${target.name} » téléchargé.`);
    } catch (err) {
      this.toast('error', 'Le fichier n’a pas pu être enregistré.', { detail: (err as Error).message });
    }
  }

  // =========================================================================
  // Import et export

  /**
   * Carte électronique KiCad : on choisit le dossier du projet ; la carte (`.kicad_pcb`) y est
   * trouvée, et les modèles 3D de ses composants (`.step`, `.stp`, souvent dans `packages3D`)
   * donnent leur hauteur réelle. La carte arrive comme un ensemble à son nom.
   */
  async importKicadBoard(): Promise<void> {
    if (this.state.mode.kind !== 'model') return this.explain('Terminez d’abord l’opération en cours.');
    const files = await pickFolder();
    if (!files || files.length === 0) return;
    const path = (f: File) => (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
    // La carte : hors des sauvegardes de KiCad ; celle du projet (.kicad_pro) en priorité, sinon la moins profonde.
    const boards = files.filter((f) => /\.kicad_pcb$/i.test(f.name) && !/-backups\//i.test(path(f)));
    const projects = new Set(files.filter((f) => /\.kicad_pro$/i.test(f.name)).map((f) => f.name.replace(/\.kicad_pro$/i, '').toLowerCase()));
    const depth = (f: File) => path(f).split('/').length;
    const file = [...boards].sort((a, b) => Number(projects.has(b.name.replace(/\.kicad_pcb$/i, '').toLowerCase())) - Number(projects.has(a.name.replace(/\.kicad_pcb$/i, '').toLowerCase())) || depth(a) - depth(b))[0];
    if (!file) return this.toast('error', 'Aucune carte KiCad (.kicad_pcb) dans ce dossier : choisissez le dossier du projet KiCad.');
    const { parseKicadBoard, modelCandidates } = await import('../io/kicad-pcb');
    const { addKicadBoard } = await import('./kicad-board');
    let board: ReturnType<typeof parseKicadBoard>;
    try {
      board = parseKicadBoard(await file.text(), file.name.replace(/\.kicad_pcb$/i, ''));
    } catch (err) {
      return this.toast('error', `« ${file.name} » n’a pas pu être lue.`, { detail: (err as Error).message });
    }
    // Modèles 3D du dossier, par nom de fichier (les sauvegardes de KiCad sont ignorées).
    const steps = new Map(files.filter((f) => /\.(step|stp)$/i.test(f.name) && !/-backups\//i.test(path(f))).map((f) => [f.name.toLowerCase(), f]));
    const wanted = [...new Map(board.components.flatMap((c) => c.models).map((m) => [m.file.toLowerCase(), m])).values()];
    const boxes = new Map<string, { min: Vec3; max: Vec3 } | null>();
    // Barre d'avancement : lecture des modèles, puis calcul des pièces (le recalcul la reprend et la retire).
    this.set({ opening: { name: board.name, progress: 0 } });
    {
      for (const [i, m] of wanted.entries()) {
        const found = modelCandidates(m).map((n) => steps.get(n)).find(Boolean);
        let box: { min: Vec3; max: Vec3 } | null = null;
        if (found) {
          try {
            const inspection = await this.deps.client.inspectStep(new Uint8Array(await found.arrayBuffer()), 'step');
            for (const s of inspection.solids) {
              const b = s.bbox;
              if (b) box = box ? { min: { x: Math.min(box.min.x, b.min.x), y: Math.min(box.min.y, b.min.y), z: Math.min(box.min.z, b.min.z) }, max: { x: Math.max(box.max.x, b.max.x), y: Math.max(box.max.y, b.max.y), z: Math.max(box.max.z, b.max.z) } } : b;
            }
          } catch {
            box = null;
          }
        }
        boxes.set(m.file.toLowerCase(), box);
        this.set({ opening: { name: board.name, progress: (i + 1) / Math.max(1, wanted.length) } });
      }
    }
    // Projet tout neuf : sa pièce vide de départ laisse la place à la carte.
    let doc = this.state.doc;
    const lone = doc.parts.length === 1 ? doc.parts[0]! : null;
    if (lone && lone.features.length === 0 && !doc.assembly?.instances.length && !doc.subassemblies?.length) doc = { ...doc, parts: [] };
    const r = addKicadBoard(doc, board, boxes);
    const boardPartId = r.doc.parts.find((p) => p.name === board.name)?.id ?? r.doc.parts[0]!.id;
    this.commit(r.doc, `Importer la carte « ${board.name} »`, { activePartId: boardPartId, selection: null, fitRequest: this.state.fitRequest + 1 });
    const missing = wanted.filter((m) => !boxes.get(m.file.toLowerCase())).map((m) => m.file);
    const lines = [
      ...(r.estimated.length ? [`Hauteur estimée (pas de modèle 3D) : ${r.estimated.join(', ')}`] : []),
      ...(missing.length ? [`Modèles introuvables dans le dossier : ${missing.join(', ')}`] : []),
    ];
    this.toast(
      'success',
      `Carte « ${board.name} » importée : ${r.components} composants (${r.parts} formes), ${r.fromModel} hauteurs lues dans les modèles 3D${r.estimated.length ? `, ${r.estimated.length} estimées` : ''}.`,
      lines.length ? { detail: lines.join('\n') } : {},
    );
  }

  async importStep(): Promise<void> {
    if (!this.can('import-step')) return this.explain('L’import de fichiers STEP et STL est disponible au niveau Expert (en bas à droite : « Niveau »).');
    if (this.state.mode.kind !== 'model') return this.explain('Terminez d’abord l’opération en cours.');
    const file = await pickFile('.step,.stp,.stl,model/step,application/step,model/stl');
    if (file) await this.beginImport(file);
  }

  async beginImport(file: File): Promise<void> {
    const bytes = await readFileBytes(file);
    const format = /\.stl$/i.test(file.name) ? 'stl' : 'step';
    this.set({ dialog: { kind: 'import-step', fileName: file.name, format, bytes, inspection: null, error: null, target: 'new-part', busy: true } });
    try {
      await this.deps.client.ready;
      const inspection = await this.deps.client.inspectStep(bytes, format);
      const d = this.state.dialog;
      if (d?.kind === 'import-step') this.set({ dialog: { ...d, inspection, busy: false } });
    } catch (err) {
      const d = this.state.dialog;
      if (d?.kind === 'import-step') this.set({ dialog: { ...d, busy: false, error: (err as Error).message } });
    }
  }

  setImportTarget(target: 'new-part' | 'active-part'): void {
    const d = this.state.dialog;
    if (d?.kind === 'import-step') this.set({ dialog: { ...d, target } });
  }

  async confirmImport(): Promise<void> {
    const d = this.state.dialog;
    if (d?.kind !== 'import-step' || !d.inspection) return;
    let doc = this.state.doc;
    const resource = await createStepResource(newResourceId(doc), d.fileName, d.bytes, undefined, d.format);
    doc = addResource(doc, resource);
    const baseName = d.fileName.replace(/\.(step|stp|stl)$/i, '');
    let partId = this.state.activePartId;
    if (d.target !== 'new-part' && this.refuseLocked(partId)) return;
    if (d.target === 'new-part') {
      const r = addPart(doc, d.inspection.productNames.length === 1 ? d.inspection.productNames[0]! : baseName);
      doc = r.doc;
      partId = r.partId;
    }
    let lastId: Id | null = null;
    d.inspection.solids.forEach((_s, i) => {
      const part = findPart(doc, partId)!;
      const name = d.inspection!.solids.length > 1 ? `${baseName} (solide ${i + 1})` : baseName;
      const feature = makeImportedSolidFeature(doc, part, resource.id, i, name);
      const after = lastId ?? insertionPoint(findPart(this.state.doc, partId) ?? part, this.state.rollback);
      doc = after === undefined ? addFeature(doc, partId, feature) : insertFeatureAfter(doc, partId, after, feature);
      lastId = feature.id;
    });
    this.fitPending = true;
    this.commit(doc, `Importer « ${d.fileName} »`, {
      dialog: null,
      activePartId: partId,
      selection: { kind: 'part', partId },
      ...(lastId ? this.markerAfterInsert(partId, lastId) : {}),
    });
    this.toast(
      'success',
      d.format === 'stl'
        ? `« ${d.fileName} » importé : ${d.inspection.solids.length} solide(s). Le fichier est conservé dans le projet ; les surfaces courbes restent en facettes.`
        : `« ${d.fileName} » importé : ${d.inspection.solids.length} solide(s). Le fichier est conservé dans le projet ; ses étapes de construction d’origine ne sont pas récupérables.`,
    );
  }

  /** Format proposé à l'ouverture de la fenêtre d'export : le dernier choisi. */
  private lastExportFormat: ExportFormat = 'step';

  /** Ouvre la fenêtre d'export (format au choix dans la fenêtre ; le dernier utilisé par défaut). */
  showExportDialog(format?: ExportFormat): void {
    if (!format) format = this.state.workspace === 'assembly' && this.lastExportFormat === 'stl' ? 'step' : this.lastExportFormat;
    const avail = exportAvailability(this.state);
    if (!avail.ok) return this.explain(avail.reason);
    const s = this.state;
    const withSolid = s.doc.parts.filter((p) => (s.display[p.id]?.result.analysis?.solidCount ?? 0) > 0).map((p) => p.id);
    if (s.workspace === 'fabrication' && format === '3mf') {
      const layout = this.printLayout();
      if (layout.placements.length === 0) return this.explain('Le plateau est vide : indiquez au moins un exemplaire à imprimer.');
      this.set({ dialog: { kind: 'export', format, partIds: Array.from(new Set(layout.placements.map((p) => p.partId))), busy: false, plate: this.printPlate() } });
      return;
    }
    if (s.workspace === 'assembly') {
      if (!s.doc.assembly?.instances.length) return this.explain('L’assemblage est vide : insérez d’abord des pièces.');
      this.set({ dialog: { kind: 'export', format, partIds: Array.from(new Set(this.assemblyLeaves().map((l) => l.partId))), busy: false, assembly: true } });
      return;
    }
    // Impression : la pièce active par défaut ; STEP et GLB : toutes les pièces.
    const partIds = (format === 'stl' || format === '3mf') && withSolid.includes(s.activePartId) ? [s.activePartId] : withSolid;
    this.set({ dialog: { kind: 'export', format, partIds, busy: false } });
  }

  /** Change le format dans la fenêtre d'export (les pièces cochées sont gardées). */
  setExportFormat(format: ExportFormat): void {
    const d = this.state.dialog;
    if (d?.kind !== 'export' || d.plate !== undefined) return;
    if (d.assembly && format === 'stl') return;
    this.lastExportFormat = format;
    this.set({ dialog: { ...d, format } });
  }

  /** Choix du plateau exporté (dialogue d'export du plateau d'impression). */
  setExportPlate(plate: number | 'all'): void {
    const d = this.state.dialog;
    if (d?.kind === 'export' && d.plate !== undefined) this.set({ dialog: { ...d, plate } });
  }

  /** Export 3MF d'un plateau d'impression, ou de tous (un fichier par plateau). */
  private sendingToSlicer = false;

  private async exportPlates(which: number | 'all', forSlicer = false): Promise<boolean> {
    const s = this.state;
    const layout = this.printLayout();
    const plates = which === 'all' ? Array.from({ length: layout.plates }, (_v, i) => i) : [which];
    // Matières imprimées du plateau : leur emplacement AMS part dans le 3MF (s'il y en a au moins une).
    const slots = amsSlots(s.doc, this.platePrint());
    const plateName = this.currentPlate().name;
    try {
      for (const plate of plates) {
        const on = layout.placements.filter((p) => p.plate === plate);
        const partIds = Array.from(new Set(on.map((p) => p.partId)));
        const { bytes, warnings } = await this.deps.client.export3mf(
          s.doc,
          partIds,
          on.map((p) => ({ partId: p.partId, name: p.name, matrix: p.matrix, ...this.filamentOf(p.partId, slots), ...(p.variant ? { variant: this.exportVariant(p.partId, p.variant.value) } : {}) })),
        );
        const name = layout.plates > 1 ? `${s.doc.name} - ${plateName} (${plate + 1})` : `${s.doc.name} - ${plateName}`;
        const target = await saveFile(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'model/3mf' }), safeFileName(name, '.3mf'), {
          description: 'Fichier 3MF',
          mime: 'model/3mf',
          extension: '.3mf',
          download: true,
        });
        if (target) {
          const where = layout.plates > 1 ? ` (plateau ${plate + 1} sur ${layout.plates})` : '';
          const options = { ...(warnings.length ? { detail: warnings.join('\n') } : {}), ...(forSlicer ? { actionLabel: 'Ouvrir automatiquement…', action: () => this.setDialog({ kind: 'slicer-help' }) } : {}) };
          this.toast('success', forSlicer ? `Plateau envoyé : ${on.length} pièce(s)${where}.` : `Fichier 3MF « ${target.name} » téléchargé : ${on.length} pièce(s)${where}, en millimètres.`, options);
        }
      }
      this.set({ dialog: null });
      return true;
    } catch (err) {
      const now = this.state.dialog;
      if (now?.kind === 'export') this.set({ dialog: { ...now, busy: false } });
      this.toast('error', 'L’export a échoué.', { detail: (err as Error).message });
      return false;
    }
  }

  /** Matières imprimées du plateau, dans l'ordre des emplacements de l'AMS. */
  amsSlots(): MaterialSheet[] {
    return amsSlots(this.state.doc, this.platePrint());
  }

  /** Emplacement AMS d'une pièce pour l'export (rien si aucune matière imprimée n'est choisie). */
  private filamentOf(partId: Id, slots: readonly MaterialSheet[]): Pick<ExportPlacement, 'filament' | 'faceFilaments' | 'engraveFilaments'> {
    if (slots.length === 0) return {};
    const part = findPart(this.state.doc, partId);
    const slotOf = (id: Id | undefined) => {
      const index = id ? slots.findIndex((m) => m.id === id) : -1;
      return index >= 0 ? index + 1 : 1;
    };
    const printed = sheetOf(this.state.doc, part ?? { make: undefined })?.process === 'print';
    const painted = printed ? (part?.paint?.faces ?? []) : [];
    const engraved = printed && part ? engraveColors(part) : [];
    return {
      filament: slotOf(part?.make),
      ...(painted.length ? { faceFilaments: painted.map((f) => ({ ref: f.ref, filament: slotOf(f.material) })) } : {}),
      ...(engraved.length ? { engraveFilaments: engraved.map((e) => ({ featureId: e.featureId, filament: slotOf(e.material) })) } : {}),
    };
  }

  /** Charge une matière dans un emplacement de l'AMS (celle qui y était prend son ancienne place). */
  setAmsSlot(sheetId: Id, slot: number): void {
    const order = amsSlots(this.state.doc, this.platePrint()).map((m) => m.id);
    const from = order.indexOf(sheetId);
    if (from < 0 || slot < 0 || slot >= order.length || from === slot) return;
    [order[from], order[slot]] = [order[slot]!, order[from]!];
    this.updateFabrication((f) => ({ ...f, print: { ...f.print, ams: order } }), `Emplacement AMS ${slot + 1}`);
  }

  /**
   * Impression 3D : télécharge le plateau affiché en un clic. Une page web ne peut pas lancer un
   * logiciel avec un fichier : c'est le navigateur, une fois réglé, qui ouvre le téléchargement.
   * Ce réglage est expliqué au premier envoi.
   */
  async sendToSlicer(): Promise<void> {
    const avail = exportAvailability(this.state);
    if (!avail.ok) return this.explain(avail.reason);
    if (this.printLayout().placements.length === 0) return this.explain('Le plateau est vide : indiquez au moins un exemplaire à imprimer.');
    if (this.sendingToSlicer) return;
    this.sendingToSlicer = true;
    const sent = await this.exportPlates(this.printPlate(), true);
    this.sendingToSlicer = false;
    if (!sent || this.state.slicerHelpSeen) return;
    this.set({ slicerHelpSeen: true, dialog: { kind: 'slicer-help' } });
    void this.deps.projects?.setSetting('slicerHelpSeen', true).catch(() => undefined);
  }

  /**
   * Contenu GLB : les maillages d'affichage des pièces ; pour l'assemblage, chaque pièce insérée à
   * sa place et la visserie.
   */
  private glbBytes(partIds: readonly Id[], assembly: boolean): Uint8Array {
    const s = this.state;
    const meshes: GltfMesh[] = [];
    const nodes: GltfNode[] = [];
    const addPart = (partId: Id) => {
      const part = findPart(s.doc, partId);
      const mesh = s.display[partId]?.mesh;
      if (!part || !mesh || meshes.some((m) => m.key === partId)) return;
      meshes.push({ key: partId, name: part.name, color: part.color, positions: mesh.positions, normals: mesh.normals, indices: mesh.indices });
    };
    if (assembly && s.doc.assembly) {
      for (const leaf of this.assemblyLeaves()) {
        addPart(leaf.partId);
        nodes.push({ name: leaf.name, mesh: leaf.partId, matrix: leaf.matrix });
      }
      const fasteners = this.fastenerPlacement();
      for (const f of s.doc.assembly.fasteners ?? []) {
        const matrix = fasteners?.matrices.get(f.id);
        if (!matrix) continue;
        const { key, mesh } = fastenerMesh(f.kind, f.size, f.length);
        if (!meshes.some((m) => m.key === key)) meshes.push({ key, name: designation(f.kind, f.size, f.length), color: fastenerColor(f.kind), positions: mesh.positions, normals: mesh.normals, indices: mesh.indices });
        nodes.push({ name: designation(f.kind, f.size, f.length), mesh: key, matrix });
      }
    } else {
      for (const id of partIds) {
        addPart(id);
        nodes.push({ name: findPart(s.doc, id)?.name ?? id, mesh: id });
      }
    }
    return toGlb(meshes, nodes, `${APP_NAME} ${APP_VERSION}`);
  }

  toggleExportPart(partId: Id): void {
    const d = this.state.dialog;
    if (d?.kind !== 'export') return;
    const partIds = d.partIds.includes(partId) ? d.partIds.filter((id) => id !== partId) : [...d.partIds, partId];
    this.set({ dialog: { ...d, partIds } });
  }

  async confirmExport(): Promise<void> {
    const d = this.state.dialog;
    if (d?.kind !== 'export' || d.partIds.length === 0) return;
    this.set({ dialog: { ...d, busy: true } });
    const s = this.state;
    const parts = s.doc.parts.filter((p) => d.partIds.includes(p.id));
    if (d.plate !== undefined && d.format === '3mf') {
      await this.exportPlates(d.plate);
      return;
    }
    const baseName = d.assembly ? `${s.doc.name} - assemblage` : parts.length === 1 ? parts[0]!.name : s.doc.name;
    // Assemblage : chaque pièce insérée est exportée à sa place.
    const placement = d.assembly ? this.assemblyPlacement() : null;
    const placements = placement ? this.assemblyLeaves(placement).map((l) => ({ partId: l.partId, name: l.name, matrix: l.matrix })) : undefined;
    try {
      if (d.format === 'step') {
        // Avec des sous-assemblages : arborescence à plusieurs niveaux (un nœud par bloc).
        const withBlocks = d.assembly && placement && s.doc.assembly?.instances.some((i) => i.subassemblyId);
        const tree = withBlocks ? assemblyStepTree(s.doc.assembly!, placement, (partId) => s.display[partId]?.mesh, this.solveOptions()) : undefined;
        const { text, warnings } = await this.deps.client.exportStep(s.doc, d.partIds, tree ? undefined : placements, tree);
        const target = await saveFile(new Blob([text], { type: 'model/step' }), safeFileName(baseName, '.step'), {
          description: 'Fichier STEP',
          mime: 'model/step',
          extension: '.step',
          download: true,
        });
        this.set({ dialog: null });
        if (target) this.toast('success', `Fichier STEP « ${target.name} » téléchargé : ${parts.length} pièce(s), en millimètres.`, warnings.length ? { detail: warnings.join('\n') } : {});
      } else if (d.format === 'freecad' || d.format === 'fcstd') {
        // FreeCAD : script qui reconstruit l'historique, ou document des formes finales.
        const blocks = new Map((s.doc.assembly?.instances ?? []).filter((i) => i.subassemblyId).map((i) => [i.id, i.name]));
        const leaves = d.assembly && placement ? this.assemblyLeaves(placement).map((l) => ({ name: l.name, partId: l.partId, matrix: [...l.matrix], group: blocks.get(l.instanceId) ?? null })) : [];
        const { script, fcstd, warnings } = await this.deps.client.exportFreecad(s.doc, d.assembly ? [] : d.partIds, leaves);
        const isScript = d.format === 'freecad';
        const target = await saveFile(
          isScript ? new Blob([script], { type: 'text/x-python' }) : new Blob([fcstd as Uint8Array<ArrayBuffer>], { type: 'application/x-freecad' }),
          safeFileName(baseName, isScript ? '.py' : '.FCStd'),
          { description: isScript ? 'Script FreeCAD (Python)' : 'Document FreeCAD', mime: isScript ? 'text/x-python' : 'application/x-freecad', extension: isScript ? '.py' : '.FCStd', download: true },
        );
        this.set({ dialog: null });
        if (target) {
          this.toast(
            'success',
            isScript
              ? `Script FreeCAD « ${target.name} » téléchargé. Dans FreeCAD : Macro → Macros…, choisissez son dossier puis « Exécuter » : le projet est reconstruit (et enregistré en .FCStd à côté).`
              : `Document FreeCAD « ${target.name} » téléchargé : formes finales, sans historique.`,
            warnings.length ? { detail: warnings.join('\n') } : {},
          );
        }
      } else if (d.format === 'glb') {
        const bytes = this.glbBytes(d.partIds, !!d.assembly);
        const target = await saveFile(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'model/gltf-binary' }), safeFileName(baseName, '.glb'), {
          description: 'Fichier GLB (glTF)',
          mime: 'model/gltf-binary',
          extension: '.glb',
          download: true,
        });
        this.set({ dialog: null });
        if (target) this.toast('success', `Fichier GLB « ${target.name} » téléchargé : ${d.assembly ? `${s.doc.assembly?.instances.length ?? 0} pièce(s) insérée(s)` : `${parts.length} pièce(s)`}, en mètres comme le veut le glTF.`);
      } else if (d.format === '3mf') {
        const { bytes, warnings } = await this.deps.client.export3mf(s.doc, d.partIds, placements);
        const mime = 'model/3mf';
        const target = await saveFile(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mime }), safeFileName(baseName, '.3mf'), {
          description: 'Fichier 3MF',
          mime,
          extension: '.3mf',
          download: true,
        });
        this.set({ dialog: null });
        if (target) this.toast('success', `Fichier 3MF « ${target.name} » téléchargé : ${parts.length} pièce(s), en millimètres.`, warnings.length ? { detail: warnings.join('\n') } : {});
      } else {
        const { bytes, warnings } = await this.deps.client.exportStl(s.doc, d.partIds);
        const target = await saveFile(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'model/stl' }), safeFileName(baseName, '.stl'), {
          description: 'Fichier STL',
          mime: 'model/stl',
          extension: '.stl',
          download: true,
        });
        this.set({ dialog: null });
        if (target) this.toast('success', `Fichier STL « ${target.name} » téléchargé. ${STL_UNIT_NOTE}`, warnings.length ? { detail: warnings.join('\n') } : {});
      }
    } catch (err) {
      const now = this.state.dialog;
      if (now?.kind === 'export') this.set({ dialog: { ...now, busy: false } });
      this.toast('error', 'L’export a échoué.', { detail: (err as Error).message });
    }
  }

  // =========================================================================
  // Vue

  setView(view: StandardView): void {
    this.viewport?.setStandardView(view);
  }

  fitAll(): void {
    this.viewport?.fitAll();
  }

  setProjection(projection: Projection): void {
    this.viewport?.setProjection(projection);
    this.set({ projection });
  }

  lookAtSketch(): void {
    this.viewport?.lookAtSketch();
  }

  // =========================================================================
  // Interface

  setDialog(dialog: Dialog | null): void {
    this.set({ dialog });
  }

  toggleHelp(open?: boolean): void {
    this.set({ helpOpen: open ?? !this.state.helpOpen });
  }

  /**
   * Bouton du panneau des pièces : sur écran étroit, ouvre ou ferme le tiroir ; sur écran large,
   * masque ou réaffiche le panneau (la vue 3D prend la place).
   */
  toggleLeftPanel(open?: boolean, narrow = false): void {
    if (narrow) this.set({ leftPanelOpen: open ?? !this.state.leftPanelOpen });
    else this.set({ leftPanelHidden: open === undefined ? !this.state.leftPanelHidden : !open });
  }

  /** Replie ou rouvre le panneau de droite (réglages de l'opération, de la liaison…). */
  toggleRightPanel(open?: boolean): void {
    this.set({ rightPanelHidden: open === undefined ? !this.state.rightPanelHidden : !open });
  }

  // =========================================================================
  // Assemblage (voir docs/assemblage.md)

  /** Document au début d'un réglage en continu (curseur, glisser) : une seule action à annuler. */
  private liveStart: CadDocument | null = null;
  private drag: {
    jointId: Id;
    rotate: boolean;
    /** Rotule : centre, point attrapé (direction et rayon) et axe de la pièce au départ. */
    ball?: { center: Vec3; grab: Vec3; radius: number; axis0: Vec3; flip: boolean; base: { x: Vec3; y: Vec3; z: Vec3 } };
    origin: Vec3;
    axis: Vec3;
    startAngle: number;
    startOffset: number;
    ref: Vec3 | null;
    s0: number;
    lastDelta: number;
    /** Appui plan : point attrapé sur le plan, glissement de départ et axes du plan. */
    slide?: { p0: Vec3; x0: number; y0: number; x: Vec3; y: Vec3 };
    /** −1 : la pièce attrapée est la référence de sa liaison (placée depuis la mobile) : le réglage va en sens inverse. */
    sign: 1 | -1;
    /** Pièce attrapée (pour le nom de l'action). */
    instanceId: Id;
  } | null = null;

  setWorkspace(workspace: Workspace): void {
    if (this.state.workspace === workspace) return;
    if (this.animation) this.stopJointAnimation();
    if (workspace === 'assembly' && !this.can('workspace:assembly')) return this.explain('L’assemblage est disponible à partir du niveau Intermédiaire (en bas à droite : « Niveau »).');
    if (workspace === 'simulation' && !this.can('workspace:simulation')) return this.explain('La simulation est disponible à partir du niveau Intermédiaire (en bas à droite : « Niveau »).');
    if (workspace === 'versions' && !this.can('versions')) return this.explain('Les versions sont disponibles à partir du niveau Intermédiaire (en bas à droite : « Niveau »).');
    if (workspace === 'render' && !this.can('workspace:render')) return this.explain('Le rendu est disponible à partir du niveau Intermédiaire (en bas à droite : « Niveau »).');
    if (!['model', 'joint', 'fastener', 'pick-fab-face', 'pick-sim-face'].includes(this.state.mode.kind)) return this.explain('Terminez d’abord l’opération en cours.');
    const design = (w: Workspace) => w === 'parts' || w === 'assembly';
    // Modéliser ↔ Assembler : même scène, la caméra reste où elle est et la sélection suit.
    const switching = design(this.state.workspace) && design(workspace);
    const follow = switching ? this.followSelection(workspace as 'parts' | 'assembly') : {};
    // Les autres onglets (fabrication, simulation…) travaillent sur l'assemblage principal.
    const closed = workspace !== 'assembly' && this.state.doc.editingSubassembly ? { doc: closedDocument(this.state.doc), explode: 0 } : {};
    // Fabrication : on commence toujours par décider comment chaque pièce est fabriquée.
    this.set({
      workspace,
      mode: model,
      selection: null,
      hover: null,
      assemblySelection: null,
      ...(switching ? {} : { fitRequest: this.state.fitRequest + 1 }),
      ...closed,
      ...(workspace !== 'parts' ? { assemblyContext: null } : {}),
      ...(workspace === 'fabrication' ? { fabricationTab: 'materials' as const } : {}),
      brush: null,
      ...follow,
    });
    // Les bibliothèques peuvent proposer des matières : on les charge (une fois par session).
    if (workspace === 'fabrication') void this.loadLibraries();
    // Versions : on arrive sur l'état actuel (comparé à la dernière version).
    if (workspace === 'versions') {
      this.set({ versionView: EMPTY_VERSION_VIEW });
      void this.selectVersion(null);
    }
    // Hors parcours guidé : les parcours font insérer les pièces une à une.
    if (workspace === 'assembly' && !this.state.tutorial) this.placeMissingParts();
    // Onglet d'un ensemble : il s'ouvre dans l'assemblage ; retour aux pièces : sa pièce active.
    const tab = this.state.ensembleTab;
    if (workspace === 'assembly' && tab && this.state.doc.editingSubassembly !== tab) this.editSubassembly(tab, true);
    if (workspace === 'parts' && tab) this.activateScopePart(tab);
    // Pièce active posée à l'instant : son exemplaire devient la sélection.
    if (switching && workspace === 'assembly' && !this.state.assemblySelection) {
      const follow2 = this.followSelection('assembly');
      if (follow2.assemblySelection) this.set(follow2);
    }
  }

  /**
   * Sélection reprise en changeant de mode dans l'onglet Conception : la pièce active devient
   * l'exemplaire choisi (si elle n'en a qu'un au niveau ouvert), et l'exemplaire choisi devient la
   * pièce active, à sa place (s'il a des copies, c'est celui-là que l'on modifie).
   */
  private followSelection(to: 'parts' | 'assembly'): Partial<AppState> {
    const s = this.state;
    const instances = s.doc.assembly?.instances ?? [];
    if (to === 'assembly') {
      const mine = instances.filter((i) => i.partId === s.activePartId && !i.subassemblyId);
      return mine.length === 1 ? { assemblySelection: { kind: 'instance', id: mine[0]!.id } } : {};
    }
    const sel = s.assemblySelection;
    const inst = sel?.kind === 'instance' && !s.doc.editingSubassembly ? instances.find((i) => i.id === sel.id && !i.subassemblyId) : undefined;
    if (!inst || !findPart(s.doc, inst.partId)) return {};
    const copies = instances.filter((i) => i.partId === inst.partId && !i.subassemblyId).length;
    return { activePartId: inst.partId, ...(copies > 1 ? { assemblyContext: { instanceId: inst.id } } : {}) };
  }

  /**
   * Essai « la liste des pièces est l'assemblage » : toute pièce qui a un volume et n'est insérée
   * nulle part (assemblage ou sous-assemblage) est posée dans l'assemblage, là où elle a été
   * dessinée (repère commun de l'onglet Pièces).
   */
  private placeMissingParts(silent = false): boolean {
    const s = this.state;
    if (s.doc.editingSubassembly) return false;
    const placed = new Set<Id>();
    for (const a of [s.doc.assembly, ...(s.doc.subassemblies ?? [])]) for (const i of a?.instances ?? []) if (i.partId) placed.add(i.partId);
    const missing = s.doc.parts.filter((p) => !placed.has(p.id) && !this.insertPending.has(p.id) && (s.display[p.id]?.result.analysis?.solidCount ?? 0) > 0);
    if (missing.length === 0) return false;
    const existing = s.doc.assembly?.instances.length ?? 0;
    let doc = s.doc;
    for (const p of missing) doc = addInstance(doc, p.id, { x: 0, y: 0, z: 0 }).doc;
    // Pièce qui vient de prendre du volume : posée d'office là où elle a été dessinée, sans étape
    // d'annulation à part (annuler l'extrusion ne demande pas un second Ctrl+Z).
    if (silent) {
      const clean = !isDirty(s);
      this.set({ doc, revision: s.revision + 1 });
      // Projet tout juste ouvert (ancien fichier aux pièces non posées) : il ne devient pas « modifié ».
      if (clean) {
        this.patchProject({ savedRevision: this.state.revision });
        void this.evaluate();
      } else this.afterChange();
      return true;
    }
    // Posées là où elles ont été dessinées : la vue ne bouge pas.
    this.commit(doc, 'Placer les pièces dans l’assemblage');
    // Assemblage déjà commencé : on signale l'ajout, qui peut ne pas être voulu.
    if (existing > 0) {
      this.toast('info', missing.length === 1 ? `« ${missing[0]!.name} » ajoutée à l’assemblage.` : `${missing.length} pièces ajoutées à l’assemblage.`, { actionLabel: 'Annuler', action: () => this.undo() });
    }
    return true;
  }

  // ----- Paramètres du projet

  /** Ajoute un paramètre (nom libre suivant : p1, p2…). */
  addParameter(): void {
    const params = this.state.doc.parameters ?? [];
    const taken = new Set(params.map((p) => p.name.toLowerCase()));
    let n = params.length + 1;
    while (taken.has(`p${n}`)) n++;
    this.commit({ ...this.state.doc, parameters: [...params, { name: `p${n}`, expression: '10' }] }, 'Ajouter un paramètre');
  }

  /**
   * Change un paramètre : son nom (repris dans toutes les équations qui l'utilisent) ou sa valeur.
   * Les cotes et les champs qui en dépendent sont recalculés.
   */
  updateParameter(index: number, patch: Partial<ProjectParameter>): void {
    const params = [...(this.state.doc.parameters ?? [])];
    const old = params[index];
    if (!old) return;
    const next = { ...old, ...patch };
    if (patch.name !== undefined && patch.name !== old.name) {
      if (!PARAMETER_NAME.test(patch.name)) return this.explain('Un nom de paramètre commence par une lettre et ne contient que des lettres, des chiffres et _ (pas d’espace).');
      if (params.some((p, i) => i !== index && p.name.toLowerCase() === patch.name!.toLowerCase())) return this.explain(`Le nom « ${patch.name} » est déjà utilisé.`);
    }
    params[index] = next;
    let doc: CadDocument = { ...this.state.doc, parameters: params };
    if (patch.name !== undefined && patch.name !== old.name) doc = renameParameterUses(doc, old.name, patch.name);
    this.commit(applyParameters(doc), patch.name !== undefined && patch.name !== old.name ? `Renommer le paramètre « ${old.name} »` : `Paramètre « ${next.name} »`);
  }

  /** Supprime un paramètre, s'il n'est utilisé nulle part. */
  removeParameter(index: number): void {
    const params = this.state.doc.parameters ?? [];
    const p = params[index];
    if (!p) return;
    const users = parameterUses(this.state.doc, p.name);
    if (users.length) return this.explain(`« ${p.name} » est utilisé par : ${users.slice(0, 4).join(', ')}${users.length > 4 ? '…' : ''}. Remplacez-le d’abord par un nombre.`);
    const rest = params.filter((_q, i) => i !== index);
    const { parameters: _p, ...bare } = this.state.doc;
    this.commit(rest.length ? { ...this.state.doc, parameters: rest } : (bare as CadDocument), `Supprimer le paramètre « ${p.name} »`);
  }

  // ----- Simulation

  /**
   * Pièce étudiée (ou `ASSEMBLY_STUDY`) : celle choisie, sinon la pièce active, sinon la première
   * qui a un volume. L'assemblage n'est étudiable qu'au niveau Expert, avec au moins une pièce.
   */
  simulationPartId(): Id | null {
    const s = this.state;
    if (s.simulationPart === ASSEMBLY_STUDY && this.simulationSource(ASSEMBLY_STUDY)) return ASSEMBLY_STUDY;
    if (s.simulationPart === MECHANISM_STUDY && drivableJoints(s.doc.assembly).length > 0) return MECHANISM_STUDY;
    if (s.simulationPart === SCENARIO_STUDY && drivableJoints(s.doc.assembly).length > 0) return SCENARIO_STUDY;
    const ok = (id: Id | null): id is Id => !!id && !!s.display[id]?.mesh && s.doc.parts.some((p) => p.id === id);
    if (ok(s.simulationPart)) return s.simulationPart;
    if (ok(s.activePartId)) return s.activePartId;
    return s.doc.parts.find((p) => ok(p.id))?.id ?? null;
  }

  // ----- Étude « Mécanisme » (voir docs/mecanisme.md)

  /** Étude enregistrée si sa liaison mène encore, sinon l'étude par défaut de la première liaison. */
  mechanismStudy(): MechanismStudy | null {
    return mechanismStudyOf(this.state.doc)?.study ?? null;
  }

  /** Change un réglage de l'étude (une autre liaison repart de ses réglages par défaut). */
  setMechanismStudy(patch: Partial<MechanismStudy>): void {
    const current = this.mechanismStudy();
    if (!current) return;
    let next: MechanismStudy = { ...current, ...patch };
    if (patch.jointId && patch.jointId !== current.jointId) {
      const d = drivableJoints(this.state.doc.assembly).find((x) => x.joint.id === patch.jointId);
      if (!d) return;
      next = { ...defaultMechanismStudy(d.joint, d.kind), friction: current.friction, acceleration: current.acceleration, safety: current.safety };
    }
    const simulation = { studies: [], ...this.state.doc.simulation, mechanism: next };
    this.stopMechanismPlay();
    this.commit({ ...this.state.doc, simulation }, 'Étude du mécanisme', { mechanismHover: null, mechanismTime: null });
  }

  /** Masse (kg) et centre de gravité d'une pièce, d'après son volume et sa matière. */
  private massOf = (partId: Id) => {
    const part = findPart(this.state.doc, partId);
    const a = this.state.display[partId]?.result.analysis;
    if (!part || !a?.centroid || a.solidCount === 0) return null;
    const material = partMaterial(partMaterialId(part));
    // Inertie : mm⁵ (masse volumique 1) × g/cm³ → kg·m² (facteur 10⁻¹²).
    const inertia = a.inertia ? a.inertia.map((v) => v * material.density * 1e-12) : null;
    return { mass: massOf(a.volume, material) / 1000, centroid: a.centroid, inertia };
  };

  /** Clé du calcul : l'étude, l'assemblage et les formes (un changement rend le résultat périmé). */
  mechanismKey(): string | null {
    const study = this.mechanismStudy();
    const assembly = this.state.doc.assembly;
    if (!study || !assembly) return null;
    const shapes = assembly.instances.map((i) => `${i.partId}:${this.state.display[i.partId]?.meshKey ?? '-'}:${findPart(this.state.doc, i.partId)?.material ?? ''}`).join('|');
    return JSON.stringify([study, assembly.joints, assembly.instances.map((i) => [i.id, i.position]), assembly.couplings ?? [], shapes]);
  }

  /** Calcule le couple sur toute la plage de la liaison motrice. */
  async runMechanism(): Promise<void> {
    const study = this.mechanismStudy();
    const assembly = this.state.doc.assembly;
    const key = this.mechanismKey();
    if (!study || !assembly || !key) return this.explain('Il faut un assemblage avec au moins une liaison pivot ou glissière.');
    this.set({ mechanismRun: { key, result: null, busy: true } });
    // Laisse l'affichage indiquer « calcul… » avant le calcul (sur le fil principal, quelques centaines de placements).
    await new Promise((r) => setTimeout(r, 30));
    try {
      const meshOf = (id: Id) => this.state.display[id]?.mesh;
      const result = computeMechanism(assembly, study, meshOf, this.massOf, this.solveOptions());
      const motion = result ? computeMotion(assembly, study, meshOf, (id) => this.state.display[id]?.result.analysis?.centroid ?? null, this.solveOptions()) : null;
      this.stopMechanismPlay();
      this.set({ mechanismRun: { key, result, motion, busy: false, ...(result ? {} : { error: 'Liaison motrice introuvable.' }) }, mechanismTime: null, mechanismCollisions: null });
    } catch (err) {
      this.set({ mechanismRun: { key, result: null, busy: false, error: (err as Error).message } });
    }
  }

  /** Position survolée sur la courbe : l'assemblage y est montré (null : position du projet). */
  setMechanismHover(at: number | null): void {
    // Pendant la lecture du mouvement, c'est l'instant lu qui place l'assemblage.
    if (this.state.mechanismTime !== null && at === null) return;
    if (this.state.mechanismHover !== at) this.set({ mechanismHover: at });
  }

  // ----- Mouvement : lecture de la course dans le temps, collisions le long de la course

  private mechanismFrame = 0;

  /** Montre l'assemblage à l'instant `t` (s) de la course ; null : retour à la position du projet. */
  setMechanismTime(t: number | null): void {
    const motion = this.state.mechanismRun?.motion;
    const found = mechanismStudyOf(this.state.doc);
    if (t === null || !motion || !found) return this.set({ mechanismTime: null, mechanismHover: null });
    const time = Math.min(motion.duration, Math.max(0, t));
    this.set({ mechanismTime: time, mechanismHover: coursePosition(found.study, found.kind, time) });
  }

  private stopMechanismPlay(): void {
    if (this.mechanismFrame) cancelAnimationFrame(this.mechanismFrame);
    this.mechanismFrame = 0;
    if (this.state.mechanismPlaying) this.set({ mechanismPlaying: false });
  }

  /** Lit le mouvement en temps réel, de l'instant montré (ou du début) jusqu'à la fin de la course. */
  toggleMechanismPlay(): void {
    if (this.state.mechanismPlaying) return this.stopMechanismPlay();
    const motion = this.state.mechanismRun?.motion;
    if (!motion) return;
    const from = this.state.mechanismTime !== null && this.state.mechanismTime < motion.duration - 1e-6 ? this.state.mechanismTime : 0;
    const started = performance.now() - from * 1000;
    this.set({ mechanismPlaying: true });
    const step = () => {
      const now = this.state.mechanismRun?.motion;
      if (!this.state.mechanismPlaying || now !== motion || this.state.workspace !== 'simulation') return this.stopMechanismPlay();
      const t = (performance.now() - started) / 1000;
      this.setMechanismTime(t);
      if (t >= motion.duration) return this.stopMechanismPlay();
      this.mechanismFrame = requestAnimationFrame(step);
    };
    this.mechanismFrame = requestAnimationFrame(step);
  }

  /**
   * Cherche les collisions le long de la course : l'assemblage est placé à des positions
   * régulières de la liaison motrice, et chaque paire de pièces qui se rentrent dedans est notée
   * avec les positions où cela arrive.
   */
  async checkMechanismCollisions(positions = 25): Promise<void> {
    const found = mechanismStudyOf(this.state.doc);
    const assembly = this.state.doc.assembly;
    const key = this.mechanismKey();
    if (!found || !assembly || !key || this.state.mechanismCollisions?.busy) return;
    const { study, kind } = found;
    const doc = this.state.doc;
    const meshOf = (id: Id) => this.state.display[id]?.mesh;
    const pairs = new Map<string, { a: string; b: string; at: number[] }>();
    this.set({ mechanismCollisions: { key, busy: true, progress: 0, items: [] } });
    try {
      for (let i = 0; i < positions; i++) {
        const at = study.from + ((study.to - study.from) * i) / (positions - 1);
        const a = withValue(assembly, study.jointId, kind, at);
        const placement = solveAssembly(a, meshOf, { ...this.solveOptions(), driver: study.jointId });
        if (!placement.issues.has(study.jointId)) {
          const leaves = flattenAssembly(a, placement, meshOf, this.solveOptions());
          const names = new Map(leaves.map((l) => [l.key, l.name]));
          const { collisions } = await this.deps.client.collisions(doc, leaves.map((l) => ({ instanceId: l.key, partId: l.partId, matrix: [...l.matrix] })));
          for (const c of collisions) {
            const id = `${c.a}|${c.b}`;
            const pair = pairs.get(id) ?? { a: names.get(c.a) ?? c.a, b: names.get(c.b) ?? c.b, at: [] };
            pair.at.push(at);
            pairs.set(id, pair);
          }
        }
        // Projet ou étude changés entre-temps : la recherche est abandonnée.
        if (this.state.mechanismCollisions?.key !== key || this.mechanismKey() !== key) return this.set({ mechanismCollisions: null });
        this.set({ mechanismCollisions: { key, busy: true, progress: (i + 1) / positions, items: [] } });
      }
      const items = [...pairs.values()].map((p) => ({ a: p.a, b: p.b, from: Math.min(...p.at), to: Math.max(...p.at) }));
      this.set({ mechanismCollisions: { key, busy: false, progress: 1, items } });
    } catch (err) {
      this.set({ mechanismCollisions: null });
      this.toast('error', 'La recherche de collisions a échoué.', { detail: (err as Error).message });
    }
  }

  /** Ce qu'on étudie : le maillage de la pièce, ou les pièces de l'assemblage à leur place. */
  simulationSource(partId: Id): StudySource | null {
    const s = this.state;
    if (partId !== ASSEMBLY_STUDY) {
      const d = s.display[partId];
      return d?.mesh && d.meshKey ? { kind: 'part', mesh: d.mesh, key: d.meshKey } : null;
    }
    const assembly = s.doc.assembly;
    if (!assembly || !this.can('simulation:assembly')) return null;
    const items = this.assemblyLeaves().flatMap((leaf) => {
      const d = s.display[leaf.partId];
      return d?.mesh && d.meshKey ? [{ instanceId: leaf.key, mesh: d.mesh, matrix: leaf.matrix, meshKey: d.meshKey }] : [];
    });
    if (items.length === 0) return null;
    const key = items.map((i) => `${i.instanceId}:${i.meshKey}:${i.matrix.map((v) => v.toFixed(4)).join(',')}`).join('|');
    return { kind: 'assembly', items: items.map(({ meshKey: _k, ...rest }) => rest), key };
  }

  setSimulationPart(partId: Id): void {
    if (this.simulationPartId() === partId) return;
    this.cancelSimulation();
    this.closeTopology();
    this.set({ simulationPart: partId, mode: this.state.mode.kind === 'pick-sim-face' ? model : this.state.mode, fitRequest: this.state.fitRequest + 1 });
  }

  // ----- Scénarios de mouvement (liaisons pilotantes et pilotées)

  scenarios(): MotionScenario[] {
    return this.state.doc.simulation?.scenarios ?? [];
  }

  /** Scénario ouvert : celui choisi s'il existe encore, sinon le premier. */
  currentScenario(): MotionScenario | null {
    const list = this.scenarios();
    return list.find((x) => x.id === this.state.scenarioId) ?? list[0] ?? null;
  }

  private setScenarios(next: MotionScenario[], label: string, extra: Partial<AppState> = {}): void {
    const simulation = { studies: [], ...this.state.doc.simulation, scenarios: next };
    this.commit({ ...this.state.doc, simulation }, label, { scenarioLive: {}, ...extra });
  }

  private updateScenario(change: (s: MotionScenario) => MotionScenario, label: string): void {
    const current = this.currentScenario();
    if (!current) return;
    this.setScenarios(this.scenarios().map((x) => (x.id === current.id ? change(x) : x)), label);
  }

  // ----- Loi de pilotage (positions voulues → commandes)

  /** Réglages de la loi du scénario ouvert : ceux enregistrés, ou par défaut (relevées et premières pilotantes). */
  controlLawSpec(): ControlLawSpec | null {
    const scenario = this.currentScenario();
    const joints = this.state.doc.assembly?.joints ?? [];
    if (!scenario || scenario.drivers.length === 0 || scenario.sensors.length === 0) return null;
    const isDriver = (x: { jointId: Id; dof: MotionDof }) => scenario.drivers.some((d) => d.jointId === x.jointId && d.dof === x.dof);
    const isSensor = (x: { jointId: Id; dof: MotionDof }) => scenario.sensors.some((d) => d.jointId === x.jointId && d.dof === x.dof);
    const saved = scenario.law;
    if (saved && saved.inputs.length === saved.outputs.length && saved.inputs.length > 0 && saved.inputs.every(isDriver) && saved.outputs.every(isSensor)) return saved;
    const count = Math.min(2, scenario.drivers.length, scenario.sensors.length);
    const inputs = scenario.drivers.slice(0, count).map((d) => {
      const joint = joints.find((j) => j.id === d.jointId);
      const [min, max] = joint ? dofRange(joint, d.dof) : [-90, 90];
      return { jointId: d.jointId, dof: d.dof, min, max };
    });
    return { inputs, outputs: scenario.sensors.slice(0, count).map((s) => ({ jointId: s.jointId, dof: s.dof })), steps: count === 1 ? 61 : 25 };
  }

  setControlLawSpec(spec: ControlLawSpec): void {
    this.updateScenario((s) => ({ ...s, law: spec }), 'Loi de pilotage');
  }

  /** Le résultat affiché correspond-il encore aux réglages et à l'assemblage ? */
  controlLawStale(): boolean {
    const run = this.state.controlLaw;
    const spec = this.controlLawSpec();
    return !!run && (run.specKey !== JSON.stringify([spec, this.currentScenario()?.drivers]) || run.assembly !== this.state.doc.assembly);
  }

  private lawSeq = 0;

  /**
   * Calcule la loi : balayage des commandes (en serpentin, chaque point part du précédent), inversion,
   * puis vérification sur des points de contrôle (les commandes trouvées, recalculées). Par
   * morceaux, pour ne pas figer l'interface ; un nouveau calcul arrête le précédent.
   */
  async computeControlLaw(): Promise<void> {
    const scenario = this.currentScenario();
    const assembly = this.state.doc.assembly;
    const spec = this.controlLawSpec();
    if (!scenario || !assembly || !spec) return this.explain('Il faut au moins une liaison pilotante et une liaison pilotée.');
    const seq = ++this.lawSeq;
    const specKey = JSON.stringify([spec, scenario.drivers]);
    const display = this.state.display;
    const options = this.solveOptions();
    const lawScenario: MotionScenario = { ...scenario, sensors: spec.outputs };
    const axes = spec.inputs.map((i) => axisValues(i.min, i.max, spec.steps));
    const n2 = axes[1]?.length ?? 1;
    const order = forwardOrder(spec);
    const checks = 60;
    const total = order.length + checks;
    const run = (patch: Partial<ControlLawRun>) => this.set({ controlLaw: { scenarioId: scenario.id, specKey, assembly, status: 'running', done: 0, total, ...this.state.controlLaw, ...patch } as ControlLawRun });
    this.set({ controlLaw: { scenarioId: scenario.id, specKey, assembly, status: 'running', done: 0, total } });
    // Réglages trouvés à chaque point de la grille : départ des calculs voisins.
    const settledAt: (Assembly | null)[] = new Array(axes[0]!.length * n2).fill(null);
    let warm: Assembly = assembly;
    const evaluate = (values: number[], from: Assembly): { outputs: number[]; settled: Assembly } | null => {
      const live = Object.fromEntries(spec.inputs.map((inp, k) => [`${inp.jointId}:${inp.dof}`, values[k]!]));
      const r = solveScenario(from, lawScenario, (id) => display[id]?.mesh, options, live);
      if (r.blocked || r.readings.some((x) => x.value === null)) return null;
      const settled = { ...r.assembly, joints: r.assembly.joints.map((j) => ({ ...j, ...(r.placement.solvedValues.get(j.id) ?? {}) })) };
      return { outputs: r.readings.map((x) => x.value!), settled };
    };
    const pause = () => new Promise((resolve) => setTimeout(resolve, 0));
    const outputs: (number[] | null)[] = new Array(axes[0]!.length * n2).fill(null);
    let t0 = performance.now();
    for (let k = 0; k < order.length; k++) {
      const idx = order[k]!;
      const flat = idx[0]! * n2 + (idx[1] ?? 0);
      const r = evaluate(idx.map((v, a) => axes[a]![v]!), warm);
      if (r) {
        outputs[flat] = r.outputs;
        settledAt[flat] = r.settled;
        warm = r.settled;
      } else warm = assembly;
      if (performance.now() - t0 > 30) {
        run({ done: k + 1 });
        await pause();
        if (seq !== this.lawSeq) return;
        t0 = performance.now();
      }
    }
    const law = invertLaw(spec, { axes, outputs });
    // Vérification : les commandes trouvées, recalculées depuis le point de la grille le plus proche.
    const nearest = (values: number[]) => {
      const idx = values.map((v, a) => {
        const ax = axes[a]!;
        return Math.max(0, Math.min(ax.length - 1, Math.round(((v - ax[0]!) / (ax[ax.length - 1]! - ax[0]! || 1)) * (ax.length - 1))));
      });
      return settledAt[idx[0]! * n2 + (idx[1] ?? 0)] ?? assembly;
    };
    const points = checkPoints(law, checks);
    const maxError = points.length ? spec.outputs.map(() => 0) : null;
    for (let k = 0; k < points.length; k++) {
      const p = lawPoint(law, points[k]!);
      const r = evaluate(p.commands, nearest(p.commands));
      if (r && maxError) r.outputs.forEach((v, a) => (maxError[a] = Math.max(maxError[a]!, Math.abs(v - p.targets[a]!))));
      if (performance.now() - t0 > 30) {
        run({ done: order.length + k + 1 });
        await pause();
        if (seq !== this.lawSeq) return;
        t0 = performance.now();
      }
    }
    if (seq !== this.lawSeq) return;
    this.set({ controlLaw: { scenarioId: scenario.id, specKey, assembly, status: 'done', done: total, total, law, maxError } });
  }

  /** Noms des liaisons de la loi (positions voulues, commandes), pour l'export. */
  private lawLabels(spec: ControlLawSpec): { outputs: LawLabel[]; inputs: LawLabel[] } {
    const joints = this.state.doc.assembly?.joints ?? [];
    const label = (x: { jointId: Id; dof: MotionDof }) => {
      const j = joints.find((y) => y.id === x.jointId);
      const many = j && jointDofs(j).length > 1;
      return { name: `${j?.name ?? '?'}${many ? (x.dof === 'angle' ? ' rotation' : ' translation') : ''}`, dof: x.dof };
    };
    return { outputs: spec.outputs.map(label), inputs: spec.inputs.map(label) };
  }

  /** Exporte la loi calculée : en-tête C (microcontrôleur) ou CSV. */
  async exportControlLaw(format: 'h' | 'csv'): Promise<void> {
    const run = this.state.controlLaw;
    const spec = this.controlLawSpec();
    const scenario = this.currentScenario();
    if (!run?.law || !spec || !scenario) return this.explain('Calculez d’abord la loi.');
    const labels = this.lawLabels(spec);
    const base = `${this.state.doc.name} - loi ${scenario.name}`;
    if (format === 'csv') return this.download(new Blob([lawCsv(run.law, labels)], { type: 'text/csv' }), base, 'csv', 'Loi de pilotage téléchargée (CSV).');
    const text = lawHeader(run.law, { scenario: scenario.name, ...labels, application: `${APP_NAME} ${APP_VERSION}`, maxError: run.maxError ?? null });
    await this.download(new Blob([text], { type: 'text/x-c' }), cIdentifier(base), 'h', `Loi de pilotage téléchargée (en-tête C) : fonction ${cIdentifier(scenario.name)}_commandes().`);
  }

  /** Nouveau scénario, vide, qui devient le scénario ouvert. */
  addScenario(): void {
    const list = this.scenarios();
    const taken = new Set(list.map((x) => x.id));
    let n = list.length + 1;
    while (list.some((x) => x.name === `Scénario ${n}`)) n++;
    const id = createId('sc', taken);
    this.setScenarios([...list, { id, name: `Scénario ${n}`, drivers: [], sensors: [] }], 'Nouveau scénario', { scenarioId: id });
  }

  openScenario(id: Id): void {
    if (this.state.scenarioId === id) return;
    this.stopScenarioPlay();
    this.set({ scenarioId: id, scenarioLive: {}, scenarioTime: 0 });
  }

  renameScenario(id: Id, name: string): void {
    const clean = name.trim();
    if (!clean) return;
    this.setScenarios(this.scenarios().map((x) => (x.id === id ? { ...x, name: clean } : x)), `Renommer le scénario « ${clean} »`);
  }

  removeScenario(id: Id): void {
    const s = this.scenarios().find((x) => x.id === id);
    if (s) this.setScenarios(this.scenarios().filter((x) => x.id !== id), `Supprimer le scénario « ${s.name} »`);
  }

  /** Rôle d'un mouvement de liaison dans le scénario ouvert : pilotant, piloté, ou libre (null). */
  setScenarioRole(jointId: Id, dof: MotionDof, role: 'driver' | 'sensor' | null): void {
    const joint = this.state.doc.assembly?.joints.find((j) => j.id === jointId);
    if (!joint) return;
    const same = (x: { jointId: Id; dof: MotionDof }) => x.jointId === jointId && x.dof === dof;
    this.updateScenario(
      (s) => ({
        ...s,
        drivers: role === 'driver' ? [...s.drivers.filter((x) => !same(x)), { jointId, dof, value: joint[dof] }] : s.drivers.filter((x) => !same(x)),
        sensors: role === 'sensor' ? [...s.sensors.filter((x) => !same(x)), { jointId, dof }] : s.sensors.filter((x) => !same(x)),
      }),
      role === 'driver' ? `« ${joint.name} » pilotante` : role === 'sensor' ? `« ${joint.name} » pilotée` : `« ${joint.name} » libre`,
    );
  }

  /**
   * Curseur d'une pilotante : `live` pendant le glissement (sans étape d'annulation), puis
   * enregistré. Une pilotante menée par la timeline reçoit une clé à l'instant montré.
   */
  setScenarioDriver(jointId: Id, dof: MotionDof, value: number, live = false): void {
    const key = `${jointId}:${dof}`;
    if (live) return this.set({ scenarioLive: { ...this.state.scenarioLive, [key]: value } });
    const scenario = this.currentScenario();
    if (scenario && trackKeys(scenario.timeline, { jointId, dof }).length > 0) {
      return this.updateScenario((s) => ({ ...s, timeline: putKey(s.timeline ?? emptyTimeline(), { jointId, dof, t: this.state.scenarioTime, value }) }), 'Clé de la timeline');
    }
    this.updateScenario((s) => ({ ...s, drivers: s.drivers.map((d) => (d.jointId === jointId && d.dof === dof ? { ...d, value } : d)) }), 'Réglage d’une liaison pilotante');
  }

  /** Réglage montré d'une pilotante : en cours de glissement, sinon celui de la timeline à l'instant montré, sinon le sien. */
  scenarioDriverValue(d: { jointId: Id; dof: MotionDof; value: number }): number {
    const scenario = this.currentScenario();
    return this.state.scenarioLive[trackKey(d)] ?? valueAt(trackKeys(scenario?.timeline, d), this.state.scenarioTime) ?? d.value;
  }

  /** Dernier état calculé du scénario (mêmes entrées : même résultat, sans recalcul). */
  private scenarioCache: {
    assembly: Assembly;
    scenario: MotionScenario;
    live: Record<string, number>;
    time: number;
    display: AppState['display'];
    bake: TimelineBake | null;
    result: ScenarioView;
  } | null = null;

  /**
   * État du scénario ouvert : relevés des pilotées, blocage, et `settled` (l'assemblage aux
   * réglages trouvés, montré dans la vue). Un seul calcul par réglage, partagé par le panneau et la
   * vue ; pendant un glissement, le calcul repart des réglages trouvés au pas précédent (comme le
   * glisser d'une liaison dans l'assemblage) : la boucle se referme en quelques itérations au lieu
   * de repartir de la position enregistrée. Timeline : les poses pré-calculées, sinon un calcul
   * aux réglages de l'instant montré.
   */
  scenarioState(): ScenarioView | null {
    const scenario = this.currentScenario();
    const assembly = this.state.doc.assembly;
    if (!scenario || !assembly) return null;
    const { scenarioLive: live, display, scenarioTime: time } = this.state;
    const animated = isAnimated(scenario);
    const bake = animated ? this.validBake() : null;
    const prev = this.scenarioCache;
    if (prev && prev.assembly === assembly && prev.scenario === scenario && prev.live === live && prev.display === display && prev.bake === bake && (!animated || prev.time === time)) return prev.result;
    const remember = (result: ScenarioView) => {
      this.scenarioCache = { assembly, scenario, live, time, display, bake, result };
      return result;
    };
    // Pose pré-calculée (entre les deux images voisines), hors glissement d'un curseur.
    if (bake && Object.keys(live).length === 0) {
      const frame = bakedPose(bake, time);
      if (frame) return remember(frame);
    }
    // Départ : les réglages trouvés au pas précédent, tant que l'assemblage et le scénario sont les mêmes.
    const warm = prev && prev.assembly === assembly && prev.scenario.id === scenario.id && !prev.result.blocked ? prev.result.settled : assembly;
    const values = animated ? { ...timelineValues(scenario, time), ...live } : live;
    const r = solveScenario(warm, scenario, (id) => display[id]?.mesh, this.solveOptions(), values);
    const settled = { ...r.assembly, joints: r.assembly.joints.map((j) => ({ ...j, ...(r.placement.solvedValues.get(j.id) ?? {}) })) };
    return remember({ readings: r.readings, blocked: r.blocked, settled });
  }

  // ----- Timeline du scénario : images clés des pilotantes, lecture, poses pré-calculées

  /** Timeline du scénario ouvert (vide s'il n'en a pas). */
  timeline(): ScenarioTimeline {
    return this.currentScenario()?.timeline ?? emptyTimeline();
  }

  private updateTimeline(change: (t: ScenarioTimeline) => ScenarioTimeline, label: string): void {
    this.updateScenario((s) => ({ ...s, timeline: change(s.timeline ?? emptyTimeline()) }), label);
  }

  /** Montre l'instant `t` (s) de la timeline. */
  setScenarioTime(t: number): void {
    const time = Math.min(this.timeline().duration, Math.max(0, t));
    if (time !== this.state.scenarioTime || Object.keys(this.state.scenarioLive).length) this.set({ scenarioTime: time, scenarioLive: {} });
  }

  private scenarioFrame = 0;

  stopScenarioPlay(): void {
    if (this.scenarioFrame) cancelAnimationFrame(this.scenarioFrame);
    this.scenarioFrame = 0;
    if (this.state.scenarioPlaying) this.set({ scenarioPlaying: false });
  }

  /** Lit la timeline en temps réel depuis l'instant montré (du début s'il est à la fin), en boucle si demandé. */
  toggleScenarioPlay(): void {
    if (this.state.scenarioPlaying) return this.stopScenarioPlay();
    const scenario = this.currentScenario();
    if (!scenario) return;
    const { duration } = this.timeline();
    let origin = performance.now() - (this.state.scenarioTime >= duration - 1e-6 ? 0 : this.state.scenarioTime) * 1000;
    this.set({ scenarioPlaying: true });
    const step = () => {
      const s = this.state;
      if (!s.scenarioPlaying || s.workspace !== 'simulation' || this.simulationPartId() !== SCENARIO_STUDY || this.currentScenario()?.id !== scenario.id) return this.stopScenarioPlay();
      const tl = this.timeline();
      let t = (performance.now() - origin) / 1000;
      if (t >= tl.duration) {
        if (!tl.loop) {
          this.setScenarioTime(tl.duration);
          return this.stopScenarioPlay();
        }
        origin += Math.floor(t / tl.duration) * tl.duration * 1000;
        t = (performance.now() - origin) / 1000;
      }
      this.setScenarioTime(t);
      this.scenarioFrame = requestAnimationFrame(step);
    };
    this.scenarioFrame = requestAnimationFrame(step);
  }

  setTimelineLoop(loop: boolean): void {
    this.updateTimeline(({ loop: _l, ...t }) => (loop ? { ...t, loop: true } : t), loop ? 'Lecture en boucle' : 'Lecture sans boucle');
  }

  setTimelineDuration(duration: number): void {
    if (!(duration > 0)) return;
    this.updateTimeline((t) => withDuration(t, duration), 'Durée de la timeline');
    if (this.state.scenarioTime > duration) this.set({ scenarioTime: duration });
  }

  /** Pose une clé à l'instant montré : sur une pilotante (`track`), ou sur toutes, à leur réglage montré. */
  keyScenarioDrivers(track?: { jointId: Id; dof: MotionDof }): void {
    const scenario = this.currentScenario();
    if (!scenario) return;
    const drivers = scenario.drivers.filter((d) => !track || (d.jointId === track.jointId && d.dof === track.dof));
    if (drivers.length === 0) return;
    const t = this.state.scenarioTime;
    this.updateTimeline((tl) => drivers.reduce((acc, d) => putKey(acc, { jointId: d.jointId, dof: d.dof, t, value: this.scenarioDriverValue(d) }), tl), drivers.length > 1 ? 'Clés de la timeline' : 'Clé de la timeline');
  }

  removeTimelineKey(key: Pick<TimelineKey, 'jointId' | 'dof' | 't'>): void {
    this.updateTimeline((t) => removeKey(t, key), 'Supprimer une clé');
  }

  /** Change l'instant, la valeur ou le passage d'une clé. */
  editTimelineKey(key: Pick<TimelineKey, 'jointId' | 'dof' | 't'>, patch: Partial<Pick<TimelineKey, 't' | 'value' | 'ease'>>): void {
    this.updateTimeline((t) => moveKey(t, key, patch), patch.t !== undefined ? 'Déplacer une clé' : 'Modifier une clé');
  }

  /** Clé des poses pré-calculées : ce qui les détermine dans le scénario. */
  private bakeKey(scenario: MotionScenario): string {
    return JSON.stringify([scenario.id, scenario.timeline?.duration, scenario.timeline?.keys, scenario.drivers, scenario.sensors]);
  }

  /** Poses pré-calculées du scénario ouvert, si elles valent encore (calcul terminé ou en cours). */
  private validBake(): TimelineBake | null {
    const bake = this.state.timelineBake;
    const scenario = this.currentScenario();
    if (!bake || !scenario || bake.scenarioId !== scenario.id) return null;
    return bake.key === this.bakeKey(scenario) && bake.assembly === this.state.doc.assembly && bake.display === this.state.display ? bake : null;
  }

  private bakeSeq = 0;

  /**
   * Pré-calcule les poses de la timeline (si elles ne sont pas à jour) : une image par instant
   * régulier, chaque calcul repartant de l'image précédente. Par morceaux, pour ne pas figer
   * l'interface ; un nouveau calcul arrête le précédent.
   */
  async bakeTimeline(): Promise<void> {
    const scenario = this.currentScenario();
    const assembly = this.state.doc.assembly;
    if (!scenario || !assembly || !isAnimated(scenario) || this.validBake()) return;
    const seq = ++this.bakeSeq;
    const display = this.state.display;
    const options = this.solveOptions();
    const { duration } = scenario.timeline!;
    const times = frameTimes(duration);
    const base = { scenarioId: scenario.id, key: this.bakeKey(scenario), assembly, display, duration, total: times.length };
    const frames: TimelineFrame[] = [];
    this.set({ timelineBake: { ...base, status: 'running', frames: [] } });
    const pause = () => new Promise((resolve) => setTimeout(resolve, 0));
    let warm: Assembly = assembly;
    let t0 = performance.now();
    for (const t of times) {
      const r = solveScenario(warm, scenario, (id) => display[id]?.mesh, options, timelineValues(scenario, t));
      const settled = { ...r.assembly, joints: r.assembly.joints.map((j) => ({ ...j, ...(r.placement.solvedValues.get(j.id) ?? {}) })) };
      frames.push({ t, settled, readings: r.readings, blocked: r.blocked });
      if (!r.blocked) warm = settled;
      if (performance.now() - t0 > 30) {
        this.set({ timelineBake: { ...base, status: 'running', frames: [...frames] } });
        await pause();
        if (seq !== this.bakeSeq) return;
        t0 = performance.now();
      }
    }
    if (seq !== this.bakeSeq) return;
    this.set({ timelineBake: { ...base, status: 'done', frames } });
  }

  /** Assemblage placé à l'instant `t` de la timeline : pose pré-calculée, sinon calculée. */
  scenarioPoseAt(t: number): Assembly | null {
    const scenario = this.currentScenario();
    const assembly = this.state.doc.assembly;
    if (!scenario || !assembly) return null;
    const bake = this.validBake();
    const baked = bake ? bakedPose(bake, t) : null;
    if (baked) return baked.settled;
    const display = this.state.display;
    const r = solveScenario(assembly, scenario, (id) => display[id]?.mesh, this.solveOptions(), timelineValues(scenario, t));
    return { ...r.assembly, joints: r.assembly.joints.map((j) => ({ ...j, ...(r.placement.solvedValues.get(j.id) ?? {}) })) };
  }

  /** Vue 3D (rendus hors écran de l'export vidéo). */
  currentViewport(): Viewport | null {
    return this.viewport;
  }

  /** Enregistre la vidéo du scénario ouvert. */
  async saveScenarioVideo(blob: Blob): Promise<void> {
    const scenario = this.currentScenario();
    await this.download(blob, `${this.state.doc.name} - ${scenario?.name ?? 'scénario'}`, 'mp4', 'vidéo du scénario téléchargée.');
  }

  // ----- Atelier Rendu : scène (lumière, sol, fond), image et vidéo

  /** Réglages de la scène de rendu du projet (valeurs par défaut pour ceux qu'il n'a pas). */
  renderSettings(): RenderSettings {
    return renderSettings(this.state.doc.render);
  }

  /** Change des réglages de la scène ; `live` : pendant un glisser (une seule annulation à la fin, par `commitLive`). */
  setRender(patch: Partial<RenderSettings>, live = false): void {
    const stored = storedRender({ ...this.renderSettings(), ...patch });
    const { render: _old, ...rest } = this.state.doc;
    const doc: CadDocument = stored ? { ...rest, render: stored } : rest;
    if (live) {
      if (!this.liveStart) this.liveStart = this.state.doc;
      this.set({ doc });
    } else this.commit(doc, 'Régler la scène de rendu');
  }

  /** Scène de rendu remise aux réglages par défaut. */
  resetRender(): void {
    if (!this.state.doc.render) return;
    const { render: _old, ...rest } = this.state.doc;
    this.commit(rest, 'Scène de rendu par défaut');
  }

  /** Sujet de l'atelier Rendu : un scénario de mouvement (sa timeline), ou null : l'assemblage tel quel. */
  setRenderSubject(scenarioId: Id | null): void {
    this.stopScenarioPlay();
    if (scenarioId && !this.scenarios().some((x) => x.id === scenarioId)) return;
    this.set({ renderScenario: !!scenarioId, ...(scenarioId ? { scenarioId, scenarioLive: {}, scenarioTime: 0 } : {}) });
  }

  /** L'atelier Rendu montre-t-il un scénario ? */
  renderShowsScenario(): boolean {
    return this.state.workspace === 'render' && this.state.renderScenario && !!this.currentScenario() && drivableJoints(this.state.doc.assembly).length > 0;
  }

  /** Enregistre une image rendue. */
  async saveRenderImage(blob: Blob): Promise<void> {
    await this.download(blob, `${this.state.doc.name} - rendu`, 'png', 'image téléchargée.');
  }

  /** Les poses pré-calculées sont-elles à refaire (timeline animée, calcul absent ou périmé) ? */
  timelineBakeStale(): boolean {
    return isAnimated(this.currentScenario()) && !this.validBake();
  }

  updateStudy(partId: Id, change: (s: SimulationStudy) => SimulationStudy, label: string): void {
    this.commit(withStudy(this.state.doc, change(studyOf(this.state.doc, partId))), label);
  }

  /** Choisir à la souris les faces fixées ou chargées (un second appel termine). */
  pickSimulationFaces(role: 'fixed' | 'load' | 'keep'): void {
    const partId = this.simulationPartId();
    if (!partId) return;
    const m = this.state.mode;
    this.set({ mode: m.kind === 'pick-sim-face' && m.role === role ? model : { kind: 'pick-sim-face', role, partId } });
  }

  cancelSimulationPick(): void {
    if (this.state.mode.kind === 'pick-sim-face') this.set({ mode: model });
  }

  clearSimulationFaces(role: 'fixed' | 'load' | 'keep'): void {
    const partId = this.simulationPartId();
    if (!partId) return;
    if (role === 'keep') return this.updateStudy(partId, ({ keep: _k, ...st }) => st, 'Retirer les faces à garder');
    this.updateStudy(partId, (st) => (role === 'fixed' ? { ...st, fixed: [] } : { ...st, load: { ...st.load, faces: [] } }), role === 'fixed' ? 'Retirer les faces fixées' : 'Retirer les faces chargées');
  }

  /** Clic en mode « faces » : ajoute la face à la liste, ou la retire si elle y est déjà. */
  private simulationPick(pick: ModelPick | null): void {
    const mode = this.state.mode;
    if (mode.kind !== 'pick-sim-face' || !pick || pick.kind !== 'face') return;
    // Étude de l'assemblage : la face est repérée sur une pièce insérée.
    const instance = mode.partId === ASSEMBLY_STUDY ? this.state.doc.assembly?.instances.find((i) => i.id === pick.partId) : undefined;
    if (mode.partId !== ASSEMBLY_STUDY && pick.partId !== mode.partId) return this.explain('Cliquez une face de la pièce étudiée.');
    const partId = instance ? instance.partId : pick.partId;
    const part = findPart(this.state.doc, partId);
    const face = this.state.display[partId]?.mesh?.faces[pick.index];
    const faceRef = part && face ? pickFaceReference(face.tags, part) : null;
    if (!faceRef) return;
    const ref: StudyFace = instance ? { ...faceRef, instanceId: instance.id } : faceRef;
    const role = mode.role;
    // Faces à garder (allègement) : indépendantes des faces fixées et chargées.
    if (role === 'keep') {
      return this.updateStudy(
        mode.partId,
        (st) => {
          const list = st.keep ?? [];
          const next = list.some((r) => sameFaceRef(r, ref)) ? list.filter((r) => !sameFaceRef(r, ref)) : [...list, ref];
          const { keep: _k, ...rest } = st;
          return next.length ? { ...rest, keep: next } : rest;
        },
        'Choisir les faces à garder',
      );
    }
    this.updateStudy(
      mode.partId,
      (st) => {
        const list = role === 'fixed' ? st.fixed : st.load.faces;
        const other = role === 'fixed' ? st.load.faces : st.fixed;
        const has = list.some((r) => sameFaceRef(r, ref));
        // Une face est fixée ou chargée, pas les deux.
        const mine = has ? list.filter((r) => !sameFaceRef(r, ref)) : [...list, ref];
        const theirs = has ? other : other.filter((r) => !sameFaceRef(r, ref));
        return role === 'fixed' ? { ...st, fixed: mine, load: { ...st.load, faces: theirs } } : { ...st, fixed: theirs, load: { ...st.load, faces: mine } };
      },
      role === 'fixed' ? 'Choisir les faces fixées' : 'Choisir les faces chargées',
    );
  }

  /** Lance le calcul de la pièce étudiée (dans le worker de simulation). */
  async runSimulation(): Promise<void> {
    const partId = this.simulationPartId();
    const source = partId ? this.simulationSource(partId) : null;
    if (!partId || !source) return this.explain('Choisissez une pièce qui a un volume.');
    const stale = partId === ASSEMBLY_STUDY ? (this.state.doc.assembly?.instances ?? []).some((i) => this.state.display[i.partId]?.stale) : this.state.display[partId]?.stale;
    if (stale) return this.explain('Une pièce a une erreur : corrigez-la en mode Modéliser avant de lancer le calcul.');
    const study = studyOf(this.state.doc, partId);
    const problem = studyInput(study, source, studyMaterialId(this.state.doc, study));
    if (!problem.ok) return this.explain(problem.message);
    const key = studyKey(study, source.key, studyMaterialId(this.state.doc, study));
    // Un seul calcul à la fois dans le worker : une optimisation en cours est abandonnée.
    if (this.state.topologyRun?.status === 'running') this.set({ topologyRun: null });
    this.set({ mode: this.state.mode.kind === 'pick-sim-face' ? model : this.state.mode, simulationRun: { partId, key, status: 'running', progress: 0, size: meshSize(problem.input.positions) }, topologyRun: null });
    const runner = this.deps.simulation ?? inlineSimRunner;
    const current = () => {
      const r = this.state.simulationRun;
      return r?.key === key ? r : null;
    };
    try {
      const result = await runner.run(problem.input, (progress) => {
        const r = current();
        if (r?.status === 'running') this.set({ simulationRun: { ...r, progress } });
      });
      const r = current();
      if (r) this.set({ simulationRun: { ...r, status: 'done', progress: 1, result } });
    } catch (err) {
      if (err instanceof AbortedStudy) return;
      const r = current();
      if (r) this.set({ simulationRun: { ...r, status: 'error', error: err instanceof StudyError ? STUDY_ERRORS[err.code] : 'Le calcul a échoué.' } });
    }
  }

  cancelSimulation(): void {
    if (this.state.simulationRun?.status === 'running') this.deps.simulation?.cancel();
    if (this.state.simulationRun) this.set({ simulationRun: null });
  }

  // ----- Optimisation topologique (« Alléger la pièce »)

  /** Part de la matière à garder (10 à 90 %). */
  setTopologyFraction(fraction: number): void {
    this.set({ topologyFraction: Math.min(0.9, Math.max(0.1, fraction)) });
  }

  /** Forme symétrique (plan médian de la pièce normal à cet axe), ou forme libre. */
  setTopologySymmetry(axis: 0 | 1 | 2 | null): void {
    this.set({ topologySymmetry: axis });
  }

  /**
   * Cherche où la matière de la pièce étudiée est utile, avec ses faces fixées et sa charge (dans
   * le worker de simulation ; une étude de déformation en cours est abandonnée).
   */
  async runTopology(): Promise<void> {
    if (!this.can('simulation:topology')) return;
    const partId = this.simulationPartId();
    const source = partId ? this.simulationSource(partId) : null;
    if (!partId || !source) return this.explain('Choisissez une pièce qui a un volume.');
    if (partId === ASSEMBLY_STUDY) return this.explain('L’allègement se fait sur une pièce à la fois : choisissez une pièce dans la liste.');
    if (this.state.display[partId]?.stale) return this.explain('La pièce a une erreur : corrigez-la en mode Modéliser avant de lancer le calcul.');
    const study = studyOf(this.state.doc, partId);
    const problem = studyInput(study, source, studyMaterialId(this.state.doc, study));
    if (!problem.ok) return this.explain(problem.message);
    const volumeFraction = this.state.topologyFraction;
    const symmetry = this.state.topologySymmetry;
    const key = topologyKey(study, source.key, volumeFraction, symmetry);
    if (this.state.simulationRun?.status === 'running') this.set({ simulationRun: null });
    const threshold = this.state.topologyRun?.threshold ?? 0.5;
    this.set({ mode: this.state.mode.kind === 'pick-sim-face' ? model : this.state.mode, topologyRun: { partId, key, status: 'running', progress: 0, volumeFraction, threshold } });
    const runner = this.deps.simulation ?? inlineSimRunner;
    const current = () => {
      const r = this.state.topologyRun;
      return r?.key === key ? r : null;
    };
    try {
      const result = await runner.optimize({ ...problem.input, volumeFraction, ...(symmetry !== null ? { symmetry: [symmetry] } : {}) }, (progress) => {
        const r = current();
        if (r?.status === 'running') this.set({ topologyRun: { ...r, progress } });
      });
      const r = current();
      if (r) this.set({ topologyRun: { ...r, status: 'done', progress: 1, result, surface: topologySurface(result, r.threshold) } });
    } catch (err) {
      if (err instanceof AbortedStudy) return;
      const r = current();
      if (r) this.set({ topologyRun: { ...r, status: 'error', error: err instanceof StudyError ? STUDY_ERRORS[err.code] : 'Le calcul a échoué.' } });
    }
  }

  /** Seuil de densité de la forme montrée : plus haut, seule la matière la plus utile reste. */
  setTopologyThreshold(threshold: number): void {
    const r = this.state.topologyRun;
    if (!r) return;
    const t = Math.min(0.8, Math.max(0.2, threshold));
    this.set({ topologyRun: { ...r, threshold: t, ...(r.result ? { surface: topologySurface(r.result, t) } : {}) } });
  }

  /** Arrête le calcul, ou referme la forme obtenue (retour à la pièce). */
  closeTopology(): void {
    if (this.state.topologyRun?.status === 'running') this.deps.simulation?.cancel();
    if (this.state.topologyRun) this.set({ topologyRun: null });
  }

  /** La forme obtenue, en STL (à redessiner proprement ou à imprimer telle quelle). */
  async exportTopologyStl(): Promise<void> {
    const r = this.state.topologyRun;
    if (!r?.surface || r.surface.cells === 0) return this.explain('Lancez d’abord « Alléger la pièce ».');
    const part = findPart(this.state.doc, r.partId);
    const bytes = meshesToBinaryStl([r.surface], 'VibeCAD - piece allegee');
    const target = await saveFile(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'model/stl' }), safeFileName(`${part?.name ?? 'Pièce'} allégée`, '.stl'), {
      description: 'Fichier STL',
      mime: 'model/stl',
      extension: '.stl',
      download: true,
    });
    if (target) this.toast('success', `Fichier STL « ${target.name} » téléchargé. ${STL_UNIT_NOTE}`);
  }

  /**
   * La forme obtenue devient une nouvelle pièce du projet. Pièce plate : une esquisse (le contour
   * de la forme) extrudée de l'épaisseur de la plaque, modifiable et découpable au laser ; sinon,
   * la forme en STL, par la fenêtre d'import.
   */
  async keepTopologyAsPart(): Promise<void> {
    const r = this.state.topologyRun;
    if (!r?.surface || r.surface.cells === 0) return this.explain('Lancez d’abord « Alléger la pièce ».');
    const part = findPart(this.state.doc, r.partId);
    const outline = r.result ? topologyOutline(r.result, r.threshold) : null;
    if (outline) {
      const name = `${part?.name ?? 'Pièce'} allégée`;
      const added = addPart(this.state.doc, name);
      let doc = added.doc;
      const partId = added.partId;
      // Plan XZ : normale −Y ; l'esquisse est posée sur la face arrière et extrudée vers l'avant.
      const offset = outline.plane === 'XZ' ? -outline.end : outline.start;
      const sketch = makeSketchFeature(doc, findPart(doc, partId)!, { kind: 'plane', plane: outline.plane, offset });
      let params = sketch.params;
      for (const loop of outline.loops) params = addClosedPolyline(params, loop).sketch;
      doc = addFeature(doc, partId, { ...sketch, params });
      const thickness = Math.round((outline.end - outline.start) * 1000) / 1000;
      doc = addFeature(doc, partId, makeExtrudeFeature(doc, findPart(doc, partId)!, sketch.id, thickness));
      this.commit(doc, 'Garder la pièce allégée', { activePartId: partId, selection: { kind: 'part', partId } });
      this.toast('success', `« ${name} » ajoutée : le contour de la forme, dessiné dans une esquisse et extrudé de ${formatLength(thickness)}. Elle est à la place de « ${part?.name ?? 'la pièce'} » (masquez celle-ci pour mieux la voir), se modifie comme une autre pièce et se découpe au laser.`);
      return;
    }
    const bytes = meshesToBinaryStl([r.surface], 'VibeCAD - piece allegee');
    await this.beginImport(new File([bytes as Uint8Array<ArrayBuffer>], `${part?.name ?? 'Pièce'} allégée.stl`, { type: 'model/stl' }));
  }

  setSimulationDisplay(display: ResultDisplay): void {
    this.set({ simulationDisplay: display });
  }

  setSimulationDeformed(on: boolean): void {
    this.set({ simulationDeformed: on });
  }

  setSimulationAnimate(on: boolean): void {
    this.set({ simulationAnimate: on });
  }

  // ----- Fabrication

  setFabricationTab(tab: FabricationTab): void {
    if ((tab === 'laser' && !this.can('fabrication:laser')) || (tab === 'docs' && !this.can('fabrication:docs'))) {
      return this.explain('Cet outil est disponible à partir du niveau Intermédiaire (en bas à droite : « Niveau »).');
    }
    this.set({ fabricationTab: tab, mode: this.state.mode.kind === 'pick-fab-face' ? model : this.state.mode, fitRequest: this.state.fitRequest + 1, brush: tab === 'materials' ? this.state.brush : null });
  }

  /** Réglages de fabrication complétés (une ligne par pièce ayant un volume). */
  fabrication(): FabricationSettings {
    return fabricationSettings(this.state.doc, (id) => (this.state.display[id]?.result.analysis?.solidCount ?? 0) > 0);
  }

  /** Modifie les réglages de fabrication (enregistrés dans le projet, annulables). */
  updateFabrication(change: (f: FabricationSettings) => FabricationSettings, label: string): void {
    const next = change(this.fabrication());
    this.commit({ ...this.state.doc, fabrication: next }, label);
  }

  pickFabricationFace(purpose: 'print' | 'laser' | 'mark' | 'zone', partId: Id): void {
    // Découpe laser : la vue 3D ne montre que cette pièce, cadrée, le temps de choisir.
    this.set({ mode: { kind: 'pick-fab-face', purpose, partId }, fitRequest: this.state.fitRequest + 1 });
  }

  cancelFabricationPick(): void {
    if (this.state.mode.kind === 'pick-fab-face') this.set({ mode: model });
  }

  /** Disposition actuelle des pièces à découper au laser. */
  laserLayout(): LaserLayout {
    const s = this.state;
    // La disposition ne dépend que du projet et des maillages. L'atelier la demande à chaque rendu,
    // depuis plusieurs composants, et l'imbrication autour de pièces placées à la main coûte cher
    // sur des pièces très ajourées : on garde le dernier calcul tant que rien de cela n'a changé.
    const memo = this.laserLayoutMemo;
    if (memo && memo.doc === s.doc && memo.display === s.display) return memo.layout;
    // Tôle pliée : on découpe son développé (la tôle à plat), avec ses lignes de pli.
    const layout = laserLayout(
      this.fabrication().laser,
      s.doc.parts,
      (id) => s.display[id]?.result.flat?.mesh ?? s.display[id]?.mesh,
      (id) => s.display[id]?.result.flat?.bends.flatMap((b) => b.lines.map((l) => ({ point: l.point, dir: l.dir, angle: b.angle }))),
      (id) => this.engravingsOf(id),
    );
    this.laserLayoutMemo = { doc: s.doc, display: s.display, layout };
    return layout;
  }

  private laserLayoutMemo: { doc: CadDocument; display: AppState['display']; layout: LaserLayout } | null = null;

  /** Dessins des opérations Gravure d'une pièce, en 3D (pas sur une tôle dépliée). */
  private engravingsOf(partId: Id): Engraving[] {
    const d = this.state.display[partId];
    const part = findPart(this.state.doc, partId);
    return d && part && !d.result.flat ? partEngravings(part, d.result.sketches) : [];
  }

  /**
   * Liaison survolée dans une liste (null : aucune) : ses repères sont montrés ; avec `parts`, ses
   * deux pièces sont surlignées aussi (pour choisir une liaison ; au pilotage, les repères suffisent).
   */
  setHoverJoint(jointId: Id | null, parts = true): void {
    const h = this.state.hoverJoint;
    if (jointId === null ? h !== null : h?.id !== jointId || h.parts !== parts) this.set({ hoverJoint: jointId === null ? null : { id: jointId, parts } });
  }

  /** Pièce survolée dans la liste des pièces (null : aucune). */
  setHoverPart(partId: Id | null): void {
    if (this.state.hoverPart !== partId) this.set({ hoverPart: partId });
  }

  /** Matériau dont les plaques sont affichées dans l'atelier découpe laser. */
  setLaserPage(materialId: Id | null): void {
    this.set({ laserPage: materialId });
  }

  private setLaserPlacements(materialId: Id, placements: LaserPlacement[] | null, label: string): void {
    this.updateFabrication(
      (f) => ({
        ...f,
        laser: {
          ...f.laser,
          materials: f.laser.materials.map((m) => {
            if (m.id !== materialId) return m;
            const { placements: _old, ...rest } = m;
            return placements ? { ...rest, placements } : rest;
          }),
        },
      }),
      label,
    );
  }

  /**
   * Déplace ou tourne un exemplaire de pièce sur les plaques d'un matériau. La première fois, la
   * disposition actuelle de toutes les pièces est figée (elles ne bougent plus d'elles-mêmes).
   */
  placeLaserPiece(materialId: Id, partId: Id, copy: number, placement: { sheet: number; x: number; y: number; angle: number }, label = 'Déplacer une pièce sur la plaque'): void {
    const group = this.laserLayout().materials.find((g) => g.material.id === materialId);
    if (!group) return;
    const current: LaserPlacement[] = group.placed.map((p) => ({ partId: p.partId, copy: p.copy, sheet: p.sheet, ...p.placement }));
    const next = current.map((p) => (p.partId === partId && p.copy === copy ? { partId, copy, ...placement, angle: ((placement.angle % 360) + 360) % 360 } : p));
    this.setLaserPlacements(materialId, next, label);
  }

  /** Imbrication serrée de toutes les pièces d'un matériau (rotations par quart de tour). */
  optimizeLaser(materialId: Id): void {
    const placements = optimizedPlacements(this.laserLayout(), materialId, this.fabrication().laser.spacing);
    if (!placements.length) return this.explain('Aucune pièce à placer pour ce matériau.');
    const before = this.laserLayout().materials.find((g) => g.material.id === materialId)?.sheets ?? 0;
    this.setLaserPlacements(materialId, placements, 'Optimiser le placement');
    const after = this.laserLayout().materials.find((g) => g.material.id === materialId)?.sheets ?? 0;
    this.toast('success', `Pièces imbriquées au plus serré : ${after} plaque${after > 1 ? 's' : ''}${before !== after ? ` (au lieu de ${before})` : ''}.`);
  }

  /** Retour au rangement automatique par rangées. */
  resetLaserPlacements(materialId: Id): void {
    this.setLaserPlacements(materialId, null, 'Ranger automatiquement les pièces');
  }

  /** Fichier de découpe laser (SVG ou DXF) des plaques d'un matériau. */
  laserDocument(materialId: Id): VectorDocument | null {
    const f = this.fabrication().laser;
    const group = this.laserLayout().materials.find((g) => g.material.id === materialId);
    if (!group) return null;
    const sheets = Array.from({ length: group.sheets }, (_v, i) => ({
      items: group.placed.filter((p) => p.sheet === i).map((p) => ({ loops: p.loops, label: { at: p.labelAt, text: p.name }, ...(p.bends ? { bends: p.bends } : {}), ...(p.engrave ? { engrave: p.engrave } : {}) })),
    }));
    return { sheet: group.material.sheet, sheets, engraveNames: !!f.engraveNames };
  }

  /** Export laser : un fichier par matériau (celui demandé, ou chacun de ceux qui ont des pièces). */
  async exportLaser(format: 'svg' | 'dxf', materialId?: Id): Promise<void> {
    const layout = this.laserLayout();
    const groups = layout.materials.filter((g) => g.placed.length > 0 && (!materialId || g.material.id === materialId));
    if (groups.length === 0) return this.explain('Aucune pièce à découper : indiquez au moins un exemplaire.');
    // Pièces hors de leur plaque ou qui se chevauchent : l'export se fait quand même (la planche réelle
    // peut être plus grande, le chevauchement voulu), avec un rappel des pièces concernées.
    const problems = groups.flatMap((g) => placementWarnings(g.placed, g.material));
    const mime = format === 'svg' ? 'image/svg+xml' : 'application/dxf';
    try {
      for (const g of groups) {
        const doc = this.laserDocument(g.material.id)!;
        const text = format === 'svg' ? toSvg(doc) : toDxf(doc);
        const target = await saveFile(new Blob([text], { type: mime }), safeFileName(`${this.state.doc.name} - laser - ${g.material.name}`, `.${format}`), {
          description: format === 'svg' ? 'Fichier SVG' : 'Fichier DXF',
          mime,
          extension: `.${format}`,
          download: true,
        });
        if (target) {
          this.toast(
            'success',
            `Fichier ${format.toUpperCase()} « ${target.name} » téléchargé : ${g.placed.length} pièce(s) sur ${g.sheets} plaque(s) de ${g.material.name}, à l’échelle 1:1 en millimètres (rouge : découpe, bleu : gravure).`,
          );
        }
      }
      if (problems.length) this.toast('info', problems.join(' '));
    } catch (err) {
      this.toast('error', 'L’export a échoué.', { detail: (err as Error).message });
    }
  }

  addLaserMaterial(): Id {
    const material = newLaserMaterial(this.fabrication().laser.materials);
    this.updateFabrication((f) => ({ ...f, laser: { ...f.laser, materials: [...f.laser.materials, material] } }), 'Ajouter un matériau');
    return material.id;
  }

  updateLaserMaterial(id: Id, patch: Partial<Omit<LaserMaterial, 'id'>>, label: string): void {
    this.updateFabrication((f) => ({ ...f, laser: { ...f.laser, materials: f.laser.materials.map((m) => (m.id === id ? { ...m, ...patch } : m)) } }), label);
  }

  /** Supprime un matériau (sauf le dernier) : ses pièces reprennent le matériau automatique. */
  removeLaserMaterial(id: Id): void {
    const materials = this.fabrication().laser.materials;
    if (materials.length <= 1) return this.explain('Il faut garder au moins un matériau.');
    const name = materials.find((m) => m.id === id)?.name ?? '';
    this.updateFabrication(
      (f) => ({
        ...f,
        laser: {
          ...f.laser,
          materials: f.laser.materials.filter((m) => m.id !== id),
          items: f.laser.items.map((i) => (i.materialId === id ? { partId: i.partId, copies: i.copies, ...(i.face ? { face: i.face } : {}) } : i)),
        },
      }),
      `Supprimer le matériau « ${name} »`,
    );
  }

  // ----- Plateaux d'impression

  /** Plateau choisi dans la liste (le premier si aucun ne l'est). */
  currentPlate(): PrintPlate {
    return selectedPlate(this.fabrication().print, this.state.printPlateId);
  }

  /** Réglages d'impression limités aux pièces du plateau choisi. */
  private platePrint(): FabricationSettings['print'] {
    return { ...this.fabrication().print, items: this.currentPlate().items };
  }

  /** Modifie le plateau choisi (enregistré dans le projet, annulable). */
  private updatePlate(change: (plate: PrintPlate) => PrintPlate, label: string): void {
    const id = this.currentPlate().id;
    this.updateFabrication((f) => {
      const plates = f.print.plates?.length ? f.print.plates : [this.currentPlate()];
      return { ...f, print: { ...f.print, plates: plates.map((p) => (p.id === id ? change(p) : p)) } };
    }, label);
  }

  selectPrintPlate(id: Id): void {
    this.set({ printPlateId: id, printItem: null, printPlate: 0, fitRequest: this.state.fitRequest + 1 });
  }

  addPrintPlate(): void {
    const plates = this.fabrication().print.plates ?? [];
    const plate = newPlate(plates);
    this.updateFabrication((f) => ({ ...f, print: { ...f.print, plates: [...plates, plate] } }), `Ajouter « ${plate.name} »`);
    this.selectPrintPlate(plate.id);
  }

  removePrintPlate(id: Id): void {
    const plates = this.fabrication().print.plates ?? [];
    const plate = plates.find((p) => p.id === id);
    if (!plate || plates.length < 2) return;
    this.updateFabrication((f) => ({ ...f, print: { ...f.print, plates: plates.filter((p) => p.id !== id) } }), `Supprimer « ${plate.name} »`);
    if (this.currentPlate().id === id || this.state.printPlateId === id) this.set({ printPlateId: null, printItem: null, printPlate: 0 });
  }

  renamePrintPlate(name: string): void {
    const clean = name.trim();
    if (!clean || clean === this.currentPlate().name) return;
    this.updatePlate((p) => ({ ...p, name: clean }), `Renommer le plateau « ${clean} »`);
  }

  /** Ajoute une pièce au plateau choisi (un exemplaire) et l'ouvre à droite. */
  addToPlate(partId: Id): void {
    const part = findPart(this.state.doc, partId);
    if (!part || this.currentPlate().items.some((i) => i.partId === partId)) return;
    this.updatePlate((p) => ({ ...p, items: [...p.items, { partId, copies: 1, scale: 100 }] }), `Ajouter « ${part.name} » au plateau`);
    this.set({ printItem: partId });
  }

  removeFromPlate(partId: Id): void {
    const part = findPart(this.state.doc, partId);
    this.updatePlate((p) => ({ ...p, items: p.items.filter((i) => i.partId !== partId) }), `Retirer « ${part?.name ?? '?'} » du plateau`);
    if (this.state.printItem === partId) this.set({ printItem: null });
  }

  /** Pièces qu'on peut ajouter au plateau choisi (imprimées, avec un volume, pas encore dessus). */
  partsToAddToPlate(): Part[] {
    const on = new Set(this.currentPlate().items.map((i) => i.partId));
    return printableParts(this.state.doc, (id) => (this.state.display[id]?.result.analysis?.solidCount ?? 0) > 0).filter((p) => !on.has(p.id));
  }

  /** Pièce du plateau réglée à droite (null : réglages du plateau). */
  selectPrintItem(partId: Id | null): void {
    if (this.state.mode.kind === 'pick-fab-face') this.set({ mode: model });
    this.set({ printItem: partId });
  }

  /** Pièce du plateau ouverte à droite, si elle y est toujours. */
  printItem(): PrintItem | null {
    const id = this.state.printItem;
    return id ? (this.currentPlate().items.find((i) => i.partId === id) ?? null) : null;
  }

  updatePrintItem(partId: Id, patch: Partial<PrintItem>, label: string): void {
    this.updatePlate((p) => ({ ...p, items: p.items.map((i) => (i.partId === partId ? { ...i, ...patch } : i)) }), label);
  }

  /** Impression affichée (et exportée par défaut) quand le plateau ne tient pas en une fois. */
  setPrintPlate(plate: number): void {
    const plates = this.printLayout().plates;
    this.set({ printPlate: Math.max(0, Math.min(plate, plates - 1)), fitRequest: this.state.fitRequest + 1 });
  }

  /** Plateau affiché, ramené dans les plateaux existants. */
  printPlate(): number {
    return Math.max(0, Math.min(this.state.printPlate, this.printLayout().plates - 1));
  }

  // ----- Documents (mise en plan, gabarit, nomenclature)

  private drawingCache = new Map<string, { page: DrawingPage; scale: number; layout: DrawingLayout }>();

  /** Pièce montrée seule (Matières, Documents) ; la vue se recadre sur elle. */
  setFabricationPart(partId: Id): void {
    if (this.state.fabricationPart === partId) return;
    this.set({ fabricationPart: partId, fitRequest: this.state.fitRequest + 1 });
  }

  private hasSolid(partId: Id): boolean {
    return (this.state.display[partId]?.result.analysis?.solidCount ?? 0) > 0;
  }

  /** Pièce dont la mise en plan est affichée : celle choisie, sinon la première ayant un volume. */
  docsPart(): Id | null {
    const s = this.state;
    if (s.fabricationPart && this.hasSolid(s.fabricationPart)) return s.fabricationPart;
    return s.doc.parts.find((p) => this.hasSolid(p.id))?.id ?? null;
  }

  /** Vues exactes (traits cachés calculés par le noyau) par version de maillage de pièce. */
  private exactViews = new Map<string, Record<ViewName, ProjectedView> | 'pending' | 'failed'>();

  /**
   * Demande au worker les vues exactes d'une pièce (une fois par version) ; à leur arrivée, la
   * mise en plan affichée est refaite avec elles.
   */
  private ensureExactViews(partId: Id): Promise<void> {
    const s = this.state;
    const d = s.display[partId];
    if (!d?.meshKey) return Promise.resolve();
    const key = d.meshKey;
    const known = this.exactViews.get(key);
    if (known && known !== 'pending') return Promise.resolve();
    const pending = this.exactRequests.get(key);
    if (pending) return pending;
    this.exactViews.set(key, 'pending');
    const request = this.deps.client
      .hiddenLines(s.doc, partId, VIEW_ORDER.map((v) => ({ u: VIEWS[v].u, toViewer: VIEWS[v].toViewer })))
      .then((r) => {
        if (r.views.length !== VIEW_ORDER.length) return void this.exactViews.set(key, 'failed');
        const views = Object.fromEntries(VIEW_ORDER.map((v, i) => [v, viewFromLines(r.views[i]!)])) as Record<ViewName, ProjectedView>;
        if (this.exactViews.size > 40) this.exactViews.clear();
        this.exactViews.set(key, views);
        this.set({ drawingRevision: this.state.drawingRevision + 1 });
      })
      .catch(() => void this.exactViews.set(key, 'failed'))
      .finally(() => this.exactRequests.delete(key));
    this.exactRequests.set(key, request);
    return request;
  }

  private exactRequests = new Map<string, Promise<void>>();

  /**
   * Mise en plan d'une pièce (mise en cache par maillage). Les traits cachés exacts arrivent du
   * worker ; en attendant, ceux déduits du maillage s'affichent.
   */
  drawingOf(partId: Id): { page: DrawingPage; scale: number; layout: DrawingLayout } | null {
    const s = this.state;
    const part = findPart(s.doc, partId);
    const d = s.display[partId];
    if (!part || !d?.mesh || !this.hasSolid(partId)) return null;
    const exact = d.meshKey ? this.exactViews.get(d.meshKey) : undefined;
    const views = exact && exact !== 'pending' && exact !== 'failed' ? exact : undefined;
    if (!exact) void this.ensureExactViews(partId);
    const settings = this.drawingSettings(partId);
    const material = sheetOf(s.doc, part)?.name;
    const key = `${d.meshKey}|${part.name}|${s.doc.name}|${material ?? ''}|${views ? 'exact' : 'mesh'}|${settings ? JSON.stringify(settings) : ''}`;
    let drawing = this.drawingCache.get(key);
    if (!drawing) {
      drawing = technicalDrawing(d.mesh, { partName: part.name, projectName: s.doc.name, ...(material ? { material } : {}) }, views, settings);
      if (this.drawingCache.size > 20) this.drawingCache.clear();
      this.drawingCache.set(key, drawing);
    }
    return drawing;
  }

  /** Échelle que la mise en plan prendrait d'elle-même (sans échelle imposée). */
  drawingAutoScale(partId: Id): number {
    const d = this.state.display[partId];
    const exact = d?.meshKey ? this.exactViews.get(d.meshKey) : undefined;
    const settings = this.drawingSettings(partId);
    if (!d?.mesh || !exact || exact === 'pending' || exact === 'failed') return this.drawingOf(partId)?.scale ?? 1;
    return technicalDrawing(d.mesh, { partName: '', projectName: '' }, exact, settings?.format ? { partId, format: settings.format } : undefined).scale;
  }

  /** Retouches enregistrées de la mise en plan d'une pièce (absentes : mise en page automatique). */
  drawingSettings(partId: Id): PartDrawing | undefined {
    return this.state.doc.fabrication?.drawings?.find((x) => x.partId === partId);
  }

  /** Retouche la mise en plan d'une pièce (enregistrée dans le projet, annulable). */
  updateDrawing(partId: Id, change: (d: PartDrawing) => PartDrawing, label: string): void {
    const next = change(this.drawingSettings(partId) ?? { partId });
    this.updateFabrication((f) => ({ ...f, drawings: [...(f.drawings ?? []).filter((x) => x.partId !== partId), next] }), label);
  }

  /** Cotes d'une mise en plan, pour les retoucher : celles enregistrées, sinon les cotes d'encombrement. */
  drawingDimensions(partId: Id): DrawingDimension[] {
    return this.drawingSettings(partId)?.dimensions ?? [...DEFAULT_DIMENSIONS];
  }

  /** Ajoute une cote à la mise en plan d'une pièce ; rend son identifiant. */
  addDrawingDimension(partId: Id, dim: Omit<DrawingDimension, 'id'>): Id {
    const current = this.drawingDimensions(partId);
    const id = nextLocalId('cote', current.map((x) => x.id));
    this.updateDrawing(partId, (d) => ({ ...d, dimensions: [...current, { ...dim, id }] }), 'Ajouter une cote au plan');
    return id;
  }

  /** Déplace ou modifie une cote de la mise en plan. */
  changeDrawingDimension(partId: Id, id: Id, change: Partial<DrawingDimension>, label = 'Déplacer une cote du plan'): void {
    const current = this.drawingDimensions(partId);
    this.updateDrawing(partId, (d) => ({ ...d, dimensions: current.map((x) => (x.id === id ? { ...x, ...change } : x)) }), label);
  }

  removeDrawingDimension(partId: Id, id: Id): void {
    const current = this.drawingDimensions(partId);
    this.updateDrawing(partId, (d) => ({ ...d, dimensions: current.filter((x) => x.id !== id) }), 'Supprimer une cote du plan');
  }

  /** Texte du cartouche (vide : la valeur par défaut revient). */
  setDrawingTitle(partId: Id, key: keyof DrawingTitle, value: string): void {
    const before = this.drawingSettings(partId)?.title?.[key] ?? '';
    const text = value.trim();
    if (text === before) return;
    this.updateDrawing(
      partId,
      (d) => {
        const { [key]: _old, ...rest } = d.title ?? {};
        const title = text ? { ...rest, [key]: text } : rest;
        const { title: _title, ...drawing } = d;
        return Object.keys(title).length ? { ...drawing, title } : drawing;
      },
      'Modifier le cartouche',
    );
  }

  /** Revient à la mise en plan automatique (vues, échelle, cotes d'encombrement) ; le cartouche est gardé. */
  resetDrawing(partId: Id): void {
    const d = this.drawingSettings(partId);
    if (!d) return;
    this.updateFabrication((f) => {
      const others = (f.drawings ?? []).filter((x) => x.partId !== partId);
      const drawings = d.title ? [...others, { partId, title: d.title }] : others;
      const { drawings: _old, ...rest } = f;
      return drawings.length ? { ...rest, drawings } : rest;
    }, 'Mise en plan automatique');
  }

  /** Mise en plan : PDF de toutes les pièces (une page chacune) ou SVG de la pièce affichée. */
  async exportDrawing(format: 'pdf' | 'svg' | 'dxf'): Promise<void> {
    const s = this.state;
    const ids = format === 'pdf' ? s.doc.parts.filter((p) => this.hasSolid(p.id)).map((p) => p.id) : [this.docsPart()].filter((id): id is Id => !!id);
    // Les fichiers exportés portent les traits cachés exacts.
    await Promise.all(ids.map((id) => this.ensureExactViews(id)));
    const pages = ids.map((id) => this.drawingOf(id)?.page).filter((p): p is DrawingPage => !!p);
    if (pages.length === 0) return this.explain('Aucune pièce avec un volume à mettre en plan.');
    const name = format === 'pdf' ? `${s.doc.name} - mise en plan` : `${findPart(s.doc, ids[0]!)?.name ?? s.doc.name} - mise en plan`;
    const blob =
      format === 'pdf'
        ? new Blob([drawingsToPdf(pages, `Mise en plan — ${s.doc.name}`) as Uint8Array<ArrayBuffer>], { type: 'application/pdf' })
        : format === 'dxf'
          ? new Blob([drawingToDxf(pages[0]!)], { type: 'application/dxf' })
          : new Blob([drawingToSvg(pages[0]!, name)], { type: 'image/svg+xml' });
    const done = format === 'dxf' ? 'Mise en plan téléchargée (DXF, en mm).' : `Mise en plan téléchargée (${pages.length} page${pages.length > 1 ? 's' : ''}) : imprimez-la en « taille réelle ».`;
    await this.download(blob, name, format, done);
  }

  /** Gabarits papier 1:1 de toutes les pièces (PDF, une page par pièce). */
  async exportTemplate(): Promise<void> {
    const s = this.state;
    const laser = this.fabrication().laser.items;
    const res = templatePages(
      s.doc.parts.filter((p) => this.hasSolid(p.id)),
      (id) => s.display[id]?.mesh,
      (id, mesh) => {
        const item = laser.find((i) => i.partId === id);
        return item?.face ? findPlanarFace(mesh, item.face, item.faceNormal) : -1;
      },
    );
    for (const w of res.warnings) this.toast('info', w);
    if (res.pages.length === 0) return;
    const formats = [...new Set(res.formats)].join(' et ');
    await this.download(
      new Blob([drawingsToPdf(res.pages, `Gabarits — ${s.doc.name}`) as Uint8Array<ArrayBuffer>], { type: 'application/pdf' }),
      `${s.doc.name} - gabarit`,
      'pdf',
      `Gabarit téléchargé (${res.pages.length} page${res.pages.length > 1 ? 's' : ''} ${formats}) : imprimez en « taille réelle » et vérifiez le trait de 50 mm.`,
    );
  }

  /** Nomenclature : pièces de l'assemblage et quantités (ou une de chaque pièce). */
  billOfMaterials(): Bom {
    const s = this.state;
    return billOfMaterials(
      s.doc,
      (id) => this.hasSolid(id),
      (id) => s.display[id]?.mesh,
      (id) => s.display[id]?.result.analysis?.volume,
    );
  }

  async exportBom(): Promise<void> {
    const bom = this.billOfMaterials();
    if (bom.rows.length === 0) return this.explain('Aucune pièce avec un volume : la nomenclature est vide.');
    await this.download(new Blob([bomCsv(bom)], { type: 'text/csv' }), `${this.state.doc.name} - nomenclature`, 'csv', 'Nomenclature téléchargée (CSV) : elle s’ouvre dans un tableur.');
  }

  private async download(blob: Blob, baseName: string, extension: 'pdf' | 'svg' | 'csv' | 'json' | 'dxf' | 'h' | 'mp4' | 'png', message: string): Promise<void> {
    const descriptions = { pdf: 'Document PDF', svg: 'Fichier SVG', csv: 'Tableau CSV', json: 'Fichier JSON', dxf: 'Dessin DXF', h: 'En-tête C', mp4: 'Vidéo MP4', png: 'Image PNG' };
    try {
      const target = await saveFile(blob, safeFileName(baseName, `.${extension}`), { description: descriptions[extension], mime: blob.type, extension: `.${extension}`, download: true });
      if (target) this.toast('success', `« ${target.name} » — ${message}`);
    } catch (err) {
      this.toast('error', 'L’export a échoué.', { detail: (err as Error).message });
    }
  }

  /** Disposition actuelle du plateau d'impression. */
  printLayout(): PrintLayout {
    const s = this.state;
    return printLayout(this.platePrint(), s.doc.parts, (id) => s.display[id]?.mesh, (id) => s.display[id]?.result.analysis, (id, series, value) => s.printVariants[variantKey(id, series, value)]);
  }

  // ----- Séries d'essais (versions d'une pièce selon un paramètre)

  private variantTimer: ReturnType<typeof setTimeout> | null = null;
  private variantRunning = false;
  private variantAgain = false;

  /** Versions d'essai que le plateau attend : une par valeur de chaque série. */
  private wantedVariants(): { key: string; partId: Id; parameter: string; value: number; mark?: VariantMark; zone?: VariantZone }[] {
    const params = new Set((this.state.doc.parameters ?? []).map((p) => p.name.toLowerCase()));
    return this.currentPlate().items.flatMap((i) => {
      const series = i.series;
      if (!series || i.copies <= 0 || !params.has(series.parameter.toLowerCase())) return [];
      return seriesValues(series).values.map((value) => {
        const mark = this.markOf(i.partId, series, value);
        return { key: variantKey(i.partId, series, value), partId: i.partId, parameter: series.parameter, value, ...(mark ? { mark } : {}), ...(series.zone ? { zone: series.zone } : {}) };
      });
    });
  }

  /** Marquage d'une version d'essai (texte centré sur la face choisie), absent si impossible. */
  private markOf(partId: Id, series: PrintSeries, value: number): VariantMark | undefined {
    const m = seriesMark(this.state.display[partId]?.mesh, series, value);
    if (!m) return undefined;
    const { tooSmall: _t, ...mark } = m;
    return mark;
  }

  /** Calcul des versions d'essai manquantes, peu après le dernier changement (onglet Impression 3D). */
  private schedulePrintVariants(): void {
    const s = this.state;
    if (s.workspace !== 'fabrication' || s.fabricationTab !== 'print') return;
    if (!this.currentPlate().items.some((i) => i.series)) return;
    if (this.variantTimer) clearTimeout(this.variantTimer);
    this.variantTimer = setTimeout(() => {
      this.variantTimer = null;
      void this.computePrintVariants();
    }, 150);
  }

  /**
   * Calcule une à une les versions d'essai manquantes, après le recalcul du projet ouvert. Une
   * modification du modèle en cours de route interrompt la série, qui reprend sur le nouveau modèle.
   */
  private async computePrintVariants(): Promise<void> {
    if (this.variantRunning) {
      this.variantAgain = true;
      return;
    }
    this.variantRunning = true;
    try {
      const wanted = this.wantedVariants();
      const keys = new Set(wanted.map((w) => w.key));
      const kept = this.state.printVariants;
      // Versions qui ne servent plus (valeur ou paramètre changés) : libérées.
      if (Object.keys(kept).some((k) => !keys.has(k))) this.set({ printVariants: Object.fromEntries(Object.entries(kept).filter(([k]) => keys.has(k))) });
      for (const w of wanted) {
        if (this.state.printVariants[w.key]) continue;
        while (this.deps.client.busy) await new Promise((r) => setTimeout(r, 60));
        const doc = this.state.doc;
        if (this.state.workspace !== 'fabrication') break;
        let r: Awaited<ReturnType<GeometryClient['variant']>>;
        try {
          r = await this.deps.client.variant(doc, w.partId, w.parameter, w.value, w.mark, w.zone);
        } catch {
          r = { meshKey: null, mesh: null, analysis: null, failed: null };
        }
        // Modèle changé pendant le calcul : ce résultat ne vaut plus.
        if (this.state.doc.parts !== doc.parts || this.state.doc.parameters !== doc.parameters) {
          this.variantAgain = true;
          break;
        }
        this.set({ printVariants: { ...this.state.printVariants, [w.key]: { mesh: r.mesh, meshKey: r.meshKey, analysis: r.analysis, ...(r.failed ? { failed: r.failed } : {}), ...(r.zone ? { zone: r.zone } : {}) } } });
      }
    } finally {
      this.variantRunning = false;
      if (this.variantAgain) {
        this.variantAgain = false;
        this.schedulePrintVariants();
      }
    }
  }

  /** Versions d'essai : calculées sur le nombre attendu (avancement affiché sous la série). */
  printVariantProgress(partId: Id): { done: number; total: number } {
    const wanted = this.wantedVariants().filter((w) => w.partId === partId);
    return { done: wanted.filter((w) => this.state.printVariants[w.key]).length, total: wanted.length };
  }

  /** Version d'essai à exporter : paramètre, valeur et marquage de la série de la pièce. */
  private exportVariant(partId: Id, value: number): NonNullable<ExportPlacement['variant']> {
    const series = this.currentPlate().items.find((i) => i.partId === partId)?.series;
    const mark = series ? this.markOf(partId, series, value) : undefined;
    return { parameter: series?.parameter ?? '', value, ...(mark ? { mark } : {}), ...(series?.zone ? { zone: series.zone } : {}) };
  }

  /** Imprime la pièce en série d'essais (ou l'arrête) ; au départ : ± 0,2 autour de la valeur actuelle. */
  setPrintSeries(partId: Id, series: PrintSeries | null): void {
    const part = findPart(this.state.doc, partId);
    if (!part) return;
    this.updatePlate(
      (p) => ({ ...p, items: p.items.map((i) => (i.partId !== partId ? i : series ? { ...i, series } : (({ series: _s, ...rest }) => rest)(i))) }),
      series ? `Série d’essais de « ${part.name} »` : `Fin de la série d’essais de « ${part.name} »`,
    );
  }

  /** Série d'essais par défaut : le premier paramètre, ± 0,2 par pas de 0,1 autour de sa valeur. */
  defaultPrintSeries(): PrintSeries | null {
    const params = this.state.doc.parameters ?? [];
    const { values, texts } = resolveParameters(params);
    const first = params.find((p) => !texts.has(p.name.toLowerCase()));
    if (!first) return null;
    const center = values.get(first.name.toLowerCase()) ?? 0;
    return { parameter: first.name, mode: 'around', center, delta: 0.2, step: 0.1 };
  }

  /**
   * Retient la valeur d'essai choisie : le paramètre prend cette valeur (les cotes qui en dépendent
   * suivent) et la pièce revient à une impression simple. Une seule étape d'annulation.
   */
  keepSeriesValue(partId: Id, value: number): void {
    const item = this.currentPlate().items.find((i) => i.partId === partId);
    const series = item?.series;
    if (!series) return;
    const params = this.state.doc.parameters ?? [];
    const index = params.findIndex((p) => p.name.toLowerCase() === series.parameter.toLowerCase());
    if (index < 0) return this.explain(`Le paramètre « ${series.parameter} » n’existe plus.`);
    const f = this.fabrication();
    const plateId = this.currentPlate().id;
    const plates = (f.print.plates ?? []).map((p) => (p.id !== plateId ? p : { ...p, items: p.items.map((i) => (i.partId === partId ? (({ series: _s, ...rest }) => rest)(i) : i)) }));
    const fabrication = { ...f, print: { ...f.print, plates } };
    const parameters = params.map((p, k) => (k === index ? { ...p, expression: String(value) } : p));
    this.commit(applyParameters({ ...this.state.doc, parameters, fabrication }), `Paramètre « ${params[index]!.name} » = ${formatSeriesValue(value)}`);
  }

  private fabricationPick(pick: ModelPick | null): void {
    const mode = this.state.mode;
    if (this.state.brush && this.state.fabricationTab === 'materials' && mode.kind === 'model') return this.paintPick(pick);
    if (mode.kind !== 'pick-fab-face' && this.state.fabricationTab === 'docs') {
      if (pick?.kind === 'face') this.setFabricationPart(pick.partId.split(':')[1] ?? pick.partId);
      return;
    }
    if (mode.kind !== 'pick-fab-face' && this.state.fabricationTab === 'print') {
      // Plateau : un clic sur une pièce ouvre ses réglages, un clic dans le vide ceux du plateau.
      return this.selectPrintItem(pick ? (pick.partId.split(':')[1] ?? pick.partId) : null);
    }
    if (mode.kind !== 'pick-fab-face' || !pick || pick.kind !== 'face') return;
    const partId = pick.partId.split(':')[1] ?? pick.partId;
    if (partId !== mode.partId) return this.explain('Cliquez une face de la pièce choisie.');
    const part = findPart(this.state.doc, partId);
    // Plateau : la face cliquée est celle du maillage affiché (une version d'essai a ses propres faces).
    const copy = Number(pick.partId.split(':')[2] ?? 0);
    const shown = this.state.fabricationTab === 'print' ? this.printLayout().placements.find((p) => p.partId === partId && p.copy === copy)?.mesh : undefined;
    const faces = (shown ?? this.state.display[partId]?.mesh)?.faces;
    const face = faces?.[pick.index];
    if (!part || !faces || !face) return;
    if (!face.plane && mode.purpose !== 'zone') return this.explain('Choisissez une face plate.');
    // Une étiquette qui ne désigne que des faces de ce sens : la pièce se pose bien sur la face cliquée.
    const ref = pickPlanarFaceReference(faces, pick.index, part);
    if (!ref) return;
    if (mode.purpose === 'print') this.updatePrintItem(partId, { downFace: ref, downNormal: face.plane ? { ...face.plane.normal } : undefined }, `Poser « ${part.name} » sur une autre face`);
    else if (mode.purpose === 'mark') {
      const series = this.currentPlate().items.find((i) => i.partId === partId)?.series;
      if (series) this.setPrintSeries(partId, { ...series, mark: { height: series.mark?.height ?? 5, depth: series.mark?.depth ?? 0.4, face: ref } });
    } else if (mode.purpose === 'zone') {
      const series = this.currentPlate().items.find((i) => i.partId === partId)?.series;
      if (series) this.setPrintSeries(partId, { ...series, zone: { face: ref, margin: series.zone?.margin ?? 3 } });
    } else
      this.updateFabrication(
        (f) => ({ ...f, laser: { ...f.laser, items: f.laser.items.map((i) => (i.partId === partId ? { ...i, face: ref, ...(face.plane ? { faceNormal: { ...face.plane.normal } } : {}) } : i)) } }),
        `Contour de découpe de « ${part.name} »`,
      );
    this.set({ mode: model });
  }

  /** Placement actuel des pièces de l'assemblage. */
  assemblyPlacement(): AssemblyPlacement | null {
    const assembly = this.state.doc.assembly;
    if (!assembly) return null;
    return solveAssembly(assembly, (partId) => this.state.display[partId]?.mesh, this.solveOptions());
  }

  /** Options du solveur : esquisses des pièces (repères sur un point) et contenu des sous-assemblages. */
  solveOptions(): SolveOptions {
    return {
      sketchesOf: this.sketchesOf,
      subassemblyOf: (id) => subassemblyContent(this.state.doc, id),
      subassemblyNameOf: (id) => subassemblyList(this.state.doc).find((x) => x.id === id)?.name,
    };
  }

  /** Pièces placées de l'assemblage, sous-assemblages dépliés (vue, exports, collisions, simulation). */
  assemblyLeaves(placement = this.assemblyPlacement()): PlacedLeaf[] {
    const assembly = this.state.doc.assembly;
    if (!assembly || !placement) return [];
    return flattenAssembly(assembly, placement, (partId) => this.state.display[partId]?.mesh, this.solveOptions());
  }

  selectInAssembly(selection: AppState['assemblySelection']): void {
    if (this.animation && !(selection?.kind === 'joint' && selection.id === this.animation.jointId)) this.stopJointAnimation();
    this.set({ assemblySelection: selection });
  }

  insertInstance(partId: Id): void {
    const s = this.state;
    const part = findPart(s.doc, partId);
    if (!part) return;
    if ((s.display[partId]?.result.analysis?.solidCount ?? 0) === 0) return this.explain(`« ${part.name} » n’a pas encore de volume : construisez-la d’abord en mode Modéliser.`);
    // Posée à droite des pièces déjà insérées (sans se chevaucher), en attendant une liaison.
    const placement = this.assemblyPlacement();
    let x = 0;
    for (const inst of s.doc.assembly?.instances ?? []) {
      const bbox = s.display[inst.partId]?.result.analysis?.bbox;
      const m = placement?.matrices.get(inst.id);
      if (bbox && m) x = Math.max(x, m[12]! + bbox.max.x + 20);
    }
    const first = !(s.doc.assembly?.instances.length);
    const bbox = s.display[partId]?.result.analysis?.bbox;
    const position = first ? { x: 0, y: 0, z: 0 } : { x: x - (bbox?.min.x ?? 0), y: 0, z: 0 };
    const r = addInstance(s.doc, partId, position);
    this.commit(r.doc, `Insérer « ${part.name} » dans l’assemblage`, {
      assemblySelection: { kind: 'instance', id: r.instanceId },
      fitRequest: s.fitRequest + 1,
    });
    if (first) this.toast('info', `« ${part.name} » est la pièce fixe de l’assemblage (punaise). Insérez une autre pièce, puis reliez-les avec « Liaison ».`);
  }

  // ----- Sous-assemblages

  /** Crée un sous-assemblage vide et l'ouvre pour le construire ; rend son identifiant. */
  createSubassembly(): Id | null {
    if (!this.can('assembly:subassemblies')) return null;
    const r = addSubassembly(closedDocument(this.state.doc));
    this.commit(openSubassembly(r.doc, r.id), 'Créer un sous-assemblage', { assemblySelection: null, mode: model, explode: 0, fitRequest: this.state.fitRequest + 1 });
    return r.id;
  }

  /** Ouvre un sous-assemblage pour le modifier, ou revient à l'assemblage principal (`null`). */
  editSubassembly(id: Id | null, fromTab = false): void {
    if (this.animation) this.stopJointAnimation();
    const doc = id ? openSubassembly(this.state.doc, id) : closedDocument(this.state.doc);
    // L'ensemble ouvert a son onglet (le principal : l'onglet du projet entier).
    const tabs = !fromTab && id && !this.state.ensembleTabs.includes(id) ? { ensembleTabs: [...this.state.ensembleTabs, id] } : {};
    const tab = fromTab ? {} : { ensembleTab: id, isolatedEnsembleId: null };
    if (doc === this.state.doc) return this.set({ ...tabs, ...tab });
    // Simple changement de vue : ni action dans l'historique, ni modification du projet.
    this.set({ doc, assemblySelection: null, mode: model, explode: 0, collisions: null, fitRequest: this.state.fitRequest + 1, ...tabs, ...tab });
  }

  renameSubassemblyTo(id: Id, name: string): void {
    const clean = name.trim();
    if (!clean) return;
    this.commit(renameSubassembly(this.state.doc, id, clean), 'Renommer un sous-assemblage');
  }

  /** Supprime un sous-assemblage, s'il n'est inséré nulle part. */
  deleteSubassembly(id: Id): void {
    const uses = subassemblyUses(this.state.doc, id);
    const name = subassemblyList(this.state.doc).find((s) => s.id === id)?.name ?? 'Ce sous-assemblage';
    if (uses.length) return this.explain(`« ${name} » est inséré dans ${uses.join(', ')} : retirez-le d’abord de ${uses.length > 1 ? 'ces assemblages' : 'cet assemblage'}.`);
    this.commit(removeSubassembly(this.state.doc, id), `Supprimer le sous-assemblage « ${name} »`, { assemblySelection: null, explode: 0 });
  }

  /**
   * Importe un autre projet `.vibecad` comme sous-assemblage : ses pièces rejoignent le projet,
   * son assemblage devient un bloc à insérer (« Insérer ▾ »).
   */
  async importSubassemblyFile(): Promise<void> {
    if (!this.can('assembly:subassemblies')) return;
    if (this.state.mode.kind !== 'model') return this.explain('Terminez d’abord l’opération en cours.');
    const file = await pickFile(`${NATIVE_EXTENSION},application/json`);
    if (!file) return;
    const r = importProjectAsSubassembly(this.state.doc, await file.text(), file.name);
    if (!r.ok) return this.set({ dialog: { kind: 'problem', title: 'Import impossible', message: r.error, details: [] } });
    this.commit(r.doc, `Importer « ${r.name} » comme sous-assemblage`);
    this.toast('success', `« ${r.name} » est maintenant un sous-assemblage (${r.parts} pièce${r.parts > 1 ? 's' : ''} ajoutée${r.parts > 1 ? 's' : ''}) : insérez-le avec « Insérer ▾ ».`, r.warnings.length ? { detail: r.warnings.join('\n') } : {});
  }

  /**
   * Importe un autre projet `.vibecad` dans celui-ci (menu Fichier) : une pièce seule arrive comme
   * une pièce ; plusieurs pièces forment un ensemble au nom du projet, posé dans l'assemblage.
   */
  async importProjectFile(): Promise<void> {
    if (this.state.mode.kind !== 'model') return this.explain('Terminez d’abord l’opération en cours.');
    const file = await pickFile(`${NATIVE_EXTENSION},application/json`);
    if (!file) return;
    // Projet tout neuf : sa pièce vide de départ laisse la place au projet importé.
    let base = this.state.doc;
    const lone = base.parts.length === 1 ? base.parts[0]! : null;
    if (lone && lone.features.length === 0 && !base.assembly?.instances.length && !base.subassemblies?.length) base = { ...base, parts: [] };
    const r = importProject(base, await file.text(), file.name);
    if (!r.ok) return this.set({ dialog: { kind: 'problem', title: 'Import impossible', message: r.error, details: [] } });
    const detail = r.warnings.length ? { detail: r.warnings.join('\n') } : {};
    // Une pièce seule : posée d'office dans l'assemblage une fois calculée, là où elle a été dessinée.
    if (r.kind === 'part') {
      this.fitPending = true;
      this.commit(r.doc, `Importer « ${r.name} »`, { activePartId: r.partId, selection: { kind: 'part', partId: r.partId } });
      return this.toast('success', `« ${r.name} » ajouté au projet.`, detail);
    }
    // Ensemble : à l'origine dans un assemblage vide, sinon à droite de ce qui est déjà posé.
    const first = !r.doc.assembly?.instances.length;
    const placed = addSubassemblyInstance(r.doc, r.subassemblyId, first ? { x: 0, y: 0, z: 0 } : { x: this.freeAssemblyX(), y: 0, z: 0 });
    const firstPart = r.doc.parts[r.doc.parts.length - r.parts]!.id;
    this.fitPending = true;
    this.commit(placed.doc, `Importer « ${r.name} »`, { activePartId: firstPart, selection: null });
    this.toast('success', `« ${r.name} » importé comme ensemble (${r.parts} pièce${r.parts > 1 ? 's' : ''}).`, detail);
  }

  /** Abscisse libre à droite des pièces déjà posées dans l'assemblage ouvert. */
  private freeAssemblyX(): number {
    let x = 0;
    for (const leaf of this.assemblyLeaves()) {
      const bbox = this.state.display[leaf.partId]?.result.analysis?.bbox;
      if (bbox) x = Math.max(x, leaf.matrix[12]! + bbox.max.x + 20);
    }
    return x;
  }

  /** Insère un sous-assemblage comme un bloc rigide dans l'assemblage ouvert. */
  insertSubassembly(id: Id): void {
    const s = this.state;
    const editing = s.doc.editingSubassembly;
    if (editing && subassemblyContains(s.doc, id, editing)) return this.explain('Un sous-assemblage ne peut pas s’insérer dans lui-même, ni dans un bloc qu’il contient.');
    const content = subassemblyContent(s.doc, id);
    if (!content?.instances.length) return this.explain('Ce sous-assemblage est vide : ouvrez-le et insérez-y des pièces d’abord.');
    // Posé à droite de ce qui est déjà inséré, en attendant une liaison.
    const x = this.freeAssemblyX();
    const first = !s.doc.assembly?.instances.length;
    const r = addSubassemblyInstance(s.doc, id, first ? { x: 0, y: 0, z: 0 } : { x, y: 0, z: 0 });
    const name = r.doc.assembly!.instances.find((i) => i.id === r.instanceId)!.name;
    this.commit(r.doc, `Insérer « ${name} » dans l’assemblage`, { assemblySelection: { kind: 'instance', id: r.instanceId }, fitRequest: s.fitRequest + 1 });
  }

  removeInstance(instanceId: Id): void {
    const inst = this.state.doc.assembly?.instances.find((i) => i.id === instanceId);
    if (!inst) return;
    // Une pièce est toujours posée : son dernier exemplaire ne se retire pas, c'est la pièce qu'on supprime.
    const part = inst.subassemblyId ? undefined : findPart(this.state.doc, inst.partId);
    if (part && !this.state.tutorial) {
      const closed = closedDocument(this.state.doc);
      const copies = [closed.assembly, ...(closed.subassemblies ?? [])].flatMap((a) => a?.instances ?? []).filter((i) => i.partId === part.id && !i.subassemblyId).length;
      if (copies <= 1) {
        return this.toast('info', `« ${part.name} » n’a que cet exemplaire : pour l’enlever, supprimez la pièce.`, { actionLabel: 'Supprimer la pièce', action: () => this.deletePart(part.id) });
      }
    }
    this.commit(removeInstance(this.state.doc, instanceId), `Retirer « ${inst.name} » de l’assemblage`, { assemblySelection: null });
  }

  moveInstance(instanceId: Id, position: { x: number; y: number; z: number }): void {
    this.commit(updateInstance(this.state.doc, instanceId, (i) => ({ ...i, position })), 'Déplacer une pièce de l’assemblage');
  }

  startJoint(): void {
    if ((this.state.doc.assembly?.instances.length ?? 0) < 2) return this.explain('Insérez d’abord deux pièces : une liaison relie une pièce mobile à une pièce de référence.');
    this.set({ mode: { kind: 'joint', moving: null }, assemblySelection: null });
  }

  cancelJoint(): void {
    if (this.state.mode.kind === 'joint') this.set({ mode: model });
  }

  /** Esquisses calculées d'une pièce (repères d'assemblage posés sur un point d'esquisse). */
  private sketchesOf = (partId: Id) => this.state.display[partId]?.result.sketches;

  private assemblyPick(pick: ModelPick | null, double = false): void {
    const s = this.state;
    const mode = s.mode;
    if (mode.kind === 'fastener') return this.fastenerPick(pick, mode.fastenerKind);
    // Double-clic sur une pièce : on passe en Modéliser, sur cet exemplaire, à sa place.
    if (mode.kind === 'model' && double && pick && !pick.partId.startsWith('fs:')) {
      if (pick.partId.includes('/')) return this.explain('Pièce d’un ensemble : choisissez-la dans la liste (son ensemble s’ouvre), puis double-cliquez-la.');
      return this.editInAssembly(pick.partId);
    }
    if (mode.kind !== 'joint') {
      // Une pièce (ou une vis) d'un sous-assemblage désigne le bloc entier (clé « bloc/… »).
      const fastener = pick?.partId.startsWith('fs:') ? pick.partId.slice(3) : null;
      if (fastener && !fastener.includes('/')) return this.set({ assemblySelection: { kind: 'fasteners', ids: [fastener] } });
      const key = fastener ?? pick?.partId;
      this.set({ assemblySelection: key ? { kind: 'instance', id: key.split('/')[0]! } : null });
      return;
    }
    if (pick?.partId.startsWith('fs:')) return this.explain('Choisissez un repère sur une pièce, pas sur une vis.');
    if (!pick) return;
    const leaf = this.assemblyLeaves().find((l) => l.key === pick.partId);
    const part = leaf && findPart(s.doc, leaf.partId);
    const mesh = leaf && s.display[leaf.partId]?.mesh;
    if (!leaf || !part || !mesh) return;
    // Un sommet est désigné dans le monde : on le ramène dans les coordonnées de la pièce.
    const local = pick.kind === 'vertex' ? transformPoint4(invertRigid4(leaf.matrix), pick.point) : pick.point;
    const r = lcsFromPick(mesh, pick.kind, pick.index, part, local);
    if ('reason' in r) return this.explain(r.reason);
    this.jointEndChosen({ instanceId: leaf.instanceId, ...(leaf.member.length ? { member: leaf.member } : {}), lcs: r.ref }, { kind: pick.kind === 'vertex' ? 'face' : pick.kind, index: pick.index });
  }

  /** Clic sur un point seul d'esquisse pendant la création d'une liaison : il devient le repère. */
  pickJointPoint(leafKey: string, sketchId: Id, pointId: string): void {
    if (this.state.mode.kind !== 'joint') return;
    const leaf = this.assemblyLeaves().find((l) => l.key === leafKey);
    if (!leaf) return;
    this.jointEndChosen({ instanceId: leaf.instanceId, ...(leaf.member.length ? { member: leaf.member } : {}), lcs: { kind: 'point', sketchId, pointId } });
  }

  /** Repère choisi pendant la création d'une liaison : premier (pièce qui bouge) ou second (référence). */
  private jointEndChosen(end: JointEnd, movingPick?: { kind: 'face' | 'edge'; index: number }): void {
    const s = this.state;
    const mode = s.mode;
    if (mode.kind !== 'joint') return;
    const inst = s.doc.assembly?.instances.find((i) => i.id === end.instanceId);
    if (!inst) return;
    if (!mode.moving) {
      this.set({ mode: { kind: 'joint', moving: end, ...(movingPick ? { movingPick } : {}), lockedFace: null } });
      return;
    }
    if (mode.moving.instanceId === inst.id) {
      return this.explain(inst.subassemblyId ? 'Ce sous-assemblage est un seul bloc : choisissez un repère sur une autre pièce ou un autre bloc.' : 'Choisissez un repère sur une autre pièce : la pièce de référence.');
    }
    // La pièce fixe ne bouge jamais : si elle a été choisie en premier, les rôles sont échangés.
    const fixedId = fixedInstanceId(s.doc.assembly);
    // Pièces déjà tenues (la fixe, et celles placées par une liaison, dans un sens ou dans
    // l'autre). Si la pièce choisie en premier l'est déjà et pas l'autre, les rôles sont échangés ;
    // si les deux le sont, la nouvelle liaison referme une boucle (quadrilatère articulé…).
    const held = new Set<Id>([...(fixedId ? [fixedId] : []), ...(this.assemblyPlacement()?.placedBy.keys() ?? [])]);
    const swap = mode.moving.instanceId === fixedId || (held.has(mode.moving.instanceId) && !held.has(end.instanceId));
    const [moving, base] = swap ? [end, mode.moving] : [mode.moving, end];
    const closesLoop = held.has(moving.instanceId);
    const meshOf = (end: JointEnd) => {
      const part = endPart(s.doc.assembly!, end, (partId) => s.display[partId]?.mesh, this.solveOptions());
      return part ? s.display[part.partId]?.mesh : undefined;
    };
    const sphere = [moving, base].some((e) => {
      const m = meshOf(e);
      return !!m && isSphereLcs(m, e.lcs);
    });
    // Une sphère donne une rotule ; deux bords circulaires, un pivot ; sinon une liaison fixe.
    const kind: JointKind = sphere ? 'spherical' : moving.lcs.kind === 'circle' && base.lcs.kind === 'circle' ? 'revolute' : 'fixed';
    const added = addJoint(s.doc, { kind, moving, base, flip: false, angle: 0, offset: 0 });
    this.commit(this.settleLoops(added.doc), 'Créer une liaison', { mode: model, assemblySelection: { kind: 'joint', id: added.jointId } });
    if (closesLoop) {
      const issue = this.assemblyPlacement()?.issues.get(added.jointId);
      this.toast(issue ? 'error' : 'success', issue ? JOINT_ISSUE_MESSAGES[issue] : 'Boucle refermée : faites tourner une pièce de la boucle, les autres suivent.');
    }
  }

  // ----- Visserie

  /** Poser de la visserie : chaque clic sur un trou pose un élément (Échap termine). */
  startFastener(kind: FastenerKind): void {
    if (!(this.state.doc.assembly?.instances.length ?? 0)) return this.explain('Insérez d’abord une pièce percée dans l’assemblage.');
    this.toggleAssemblyHand(false);
    this.set({ mode: { kind: 'fastener', fastenerKind: kind }, assemblySelection: null });
  }

  cancelFastener(): void {
    if (this.state.mode.kind === 'fastener') this.set({ mode: model });
  }

  private fastenerPick(pick: ModelPick | null, kind: FastenerKind): void {
    if (!pick || pick.kind === 'vertex') return;
    const s = this.state;
    // Clic sur un élément déjà posé : le nouveau se pose sur le même trou (rondelle sous une vis…).
    const onto = pick.partId.startsWith('fs:') ? s.doc.assembly?.fasteners?.find((f) => f.id === pick.partId.slice(3)) : undefined;
    if (onto) {
      const inst = s.doc.assembly!.instances.find((i) => i.id === onto.at.instanceId);
      const mesh = inst && s.display[inst.partId]?.mesh;
      const found = mesh ? holeOf(mesh, onto.at.edge) : null;
      if (!found) return this.explain('Le trou de cet élément a disparu : cliquez un autre trou.');
      const spec = fastenerForHole(kind, { edge: onto.at.edge, ...found });
      if ('reason' in spec) return this.explain(spec.reason);
      const added = addFastener(s.doc, { ...spec, at: onto.at, ...(onto.flip ? { flip: true } : {}) });
      this.commit(added.doc, `Poser ${designation(spec.kind, spec.size, spec.length)}`, { assemblySelection: { kind: 'fasteners', ids: [added.fastenerId] } });
      if (spec.forced) this.explainForced(spec.size, found.diameter);
      return;
    }
    if (pick.partId.startsWith('fs:')) return;
    if (pick.partId.includes('/')) return this.explain('Cette pièce fait partie d’un sous-assemblage : ouvrez-le (en haut du panneau de gauche) pour y poser de la visserie.');
    const inst = s.doc.assembly?.instances.find((i) => i.id === pick.partId);
    const part = inst && findPart(s.doc, inst.partId);
    const mesh = inst && s.display[inst.partId]?.mesh;
    if (!inst || !part || !mesh) return;
    const placed = this.assemblyPlacement()?.matrices.get(inst.id);
    const local = placed ? transformPoint4(invertRigid4(placed), pick.point) : pick.point;
    const hole = holeFromPick(mesh, part, pick.kind, pick.index, local);
    if ('reason' in hole) return this.explain(hole.reason);
    const spec = fastenerForHole(kind, hole);
    if ('reason' in spec) return this.explain(spec.reason);
    const added = addFastener(s.doc, { ...spec, at: { instanceId: inst.id, edge: hole.edge } });
    const name = designation(spec.kind, spec.size, spec.length);
    this.commit(added.doc, `Poser ${name}`, { assemblySelection: { kind: 'fasteners', ids: [added.fastenerId] } });
    if (spec.forced) this.explainForced(spec.size, hole.diameter);
  }

  private explainForced(size: string, diameter: number): void {
    this.explain(`Aucune taille normalisée ne correspond à ce trou (Ø ${formatLength(diameter)}) : ${size} est posée, la plus proche. Changez-la au besoin dans le panneau.`);
  }

  /** Trou où est posé un élément de visserie (null s'il a disparu). */
  private fastenerHoleDiameter(f: AssemblyFastener): number | null {
    const inst = this.state.doc.assembly?.instances.find((i) => i.id === f.at.instanceId);
    const mesh = inst && this.state.display[inst.partId]?.mesh;
    return mesh ? (holeOf(mesh, f.at.edge)?.diameter ?? null) : null;
  }

  /** Modifie des éléments (un groupe identique) ; la longueur est ramenée à une longueur normalisée. */
  updateFasteners(ids: readonly Id[], patch: Partial<Pick<AssemblyFastener, 'kind' | 'size' | 'length' | 'flip' | 'offset'>>, label: string): void {
    let doc = this.state.doc;
    for (const id of ids) {
      doc = updateFastener(doc, id, (f) => {
        let next: AssemblyFastener = { ...f, ...patch };
        if (next.offset === 0 || next.offset === undefined) {
          const { offset: _o, ...rest } = next;
          next = rest;
        }
        // Taille ou type changés : la taille est « forcée » si elle ne va pas dans le trou.
        if (patch.kind !== undefined || patch.size !== undefined) {
          const d = this.fastenerHoleDiameter(f);
          const { forced: _f, ...rest } = next;
          next = d !== null && !sizeFitsHole(next.kind, next.size, d) ? { ...rest, forced: true } : rest;
        }
        const lengths = lengthsOf(next.kind, next.size);
        if (lengths.length === 0) {
          const { length: _l, ...rest } = next;
          return rest;
        }
        const wanted = next.length ?? lengths[0]!;
        return { ...next, length: lengths.reduce((best, l) => (Math.abs(l - wanted) < Math.abs(best - wanted) ? l : best), lengths[0]!) };
      });
    }
    this.commit(doc, label);
  }

  removeFasteners(ids: readonly Id[]): void {
    if (ids.length === 0) return;
    this.commit(removeFasteners(this.state.doc, ids), ids.length > 1 ? `Supprimer ${ids.length} éléments de visserie` : 'Supprimer un élément de visserie', { assemblySelection: null });
  }

  /** Placement de la visserie dans l'assemblage. */
  fastenerPlacement(): FastenerPlacement | null {
    const assembly = this.state.doc.assembly;
    if (!assembly?.fasteners?.length) return null;
    const placement = this.assemblyPlacement();
    return placeFasteners(assembly, (partId) => this.state.display[partId]?.mesh, (id) => placement?.matrices.get(id));
  }

  /**
   * Touche Maj pendant la création d'une liaison : maintenue sur une face plane, elle la verrouille
   * pour viser un de ses sommets ; relâchée, on revient au choix normal.
   */
  lockJointFace(on: boolean): void {
    const mode = this.state.mode;
    if (mode.kind !== 'joint') return;
    if (!on) {
      if (mode.lockedFace) this.set({ mode: { ...mode, lockedFace: null } });
      return;
    }
    if (mode.lockedFace) return;
    const h = this.state.hover;
    const inst = h && this.state.doc.assembly?.instances.find((i) => i.id === h.partId);
    const face = inst && h.kind === 'face' ? this.state.display[inst.partId]?.mesh?.faces[h.index] : undefined;
    if (!h || !face?.plane) return this.explain('Survolez d’abord une face plane, puis maintenez Maj pour viser un de ses sommets.');
    this.set({ mode: { ...mode, lockedFace: { instanceId: h.partId, index: h.index } } });
  }

  /**
   * Vue éclatée : écarte les pièces de l'assemblage pour voir comment elles s'emboîtent (affichage
   * seulement, le projet ne change pas). La main et la création de liaison sont alors coupées.
   */
  setExplode(value: number): void {
    const explode = Math.max(0, Math.min(2, value));
    if (explode > 0 && this.state.mode.kind === 'joint') this.set({ mode: model });
    // Entrée et sortie de la vue éclatée : la vue recadre l'ensemble.
    const toggled = explode > 0 !== this.state.explode > 0;
    this.set({ explode, ...(explode > 0 ? { assemblyHand: false } : {}), ...(toggled ? { fitRequest: this.state.fitRequest + 1 } : {}) });
  }

  /** Outil Main : attraper les pièces de l'assemblage à la souris (ou seulement tourner la vue). */
  toggleAssemblyHand(on?: boolean): void {
    const hand = on ?? !this.state.assemblyHand;
    if (hand && this.state.explode > 0) this.set({ explode: 0 });
    if (hand && this.state.mode.kind === 'joint') this.set({ mode: model });
    this.set({ assemblyHand: hand });
  }

  /**
   * Boucles fermées : reporte dans le document les réglages que le solveur a dû changer pour que
   * chaque boucle se referme (la liaison `driver`, celle que l'on manipule, garde sa valeur).
   * Sans ce report, la position affichée et les réglages enregistrés divergeraient.
   */
  private settleLoops(doc: CadDocument, driver?: Id): CadDocument {
    if (!doc.assembly?.joints.length) return doc;
    const placement = solveAssembly(doc.assembly, (partId) => this.state.display[partId]?.mesh, { ...this.solveOptions(), subassemblyOf: (id) => subassemblyContent(doc, id), ...(driver ? { driver } : {}) });
    let out = doc;
    for (const [id, v] of placement.solvedValues) {
      out = updateJoint(out, id, (j) => ({ ...j, angle: v.angle, offset: v.offset, ...(j.kind === 'spherical' ? { tilt: v.tilt, tiltDirection: v.tiltDirection } : {}), ...(j.kind === 'planar' ? { slideX: v.slideX, slideY: v.slideY } : {}) }));
    }
    return out;
  }

  // ----- Animation d'un mécanisme

  /** Animation en cours : la liaison qui mène, le document de départ (rétabli à l'arrêt). */
  private animation: { jointId: Id; start: CadDocument; param: 'angle' | 'offset'; dir: 1 | -1; last: number; frame: number; origin: number } | null = null;

  /**
   * Fait tourner (ou glisser) une liaison en continu ; les pièces qui en dépendent suivent, y compris
   * dans une boucle fermée. Entre des limites, ou quand la boucle ne peut pas aller plus loin
   * (balancier), le mouvement repart dans l'autre sens. Un second appel arrête et revient au départ.
   */
  toggleJointAnimation(jointId: Id): void {
    if (this.animation) return this.stopJointAnimation();
    const joint = this.state.doc.assembly?.joints.find((j) => j.id === jointId);
    if (!joint) return;
    const free = jointFreedoms(joint.kind);
    const param = free.angle && joint.kind !== 'spherical' ? 'angle' : free.offset ? 'offset' : null;
    if (!param) return this.explain('Cette liaison ne permet ni de tourner ni de glisser : rien à animer.');
    if (this.assemblyPlacement()?.issues.get(jointId)) return this.explain('Corrigez d’abord le souci de cette liaison.');
    this.animation = { jointId, start: this.state.doc, param, dir: 1, last: performance.now(), frame: 0, origin: joint[param] };
    this.animation.frame = requestAnimationFrame(this.animationStep);
    this.set({ jointAnimation: jointId });
  }

  /** Arrête l'animation ; `restore` revient à la position de départ (sinon on garde la position atteinte). */
  stopJointAnimation(restore = true): void {
    const a = this.animation;
    if (!a) return;
    cancelAnimationFrame(a.frame);
    this.animation = null;
    this.set({ jointAnimation: null, ...(restore ? { doc: a.start } : {}) });
  }

  private animationStep = (now: number): void => {
    const a = this.animation;
    if (!a) return;
    const dt = Math.min(0.1, (now - a.last) / 1000);
    a.last = now;
    const assembly = this.state.doc.assembly;
    const joint = assembly?.joints.find((j) => j.id === a.jointId);
    if (!assembly || !joint) return this.stopJointAnimation(false);
    // 90 °/s pour tourner, 15 mm/s pour glisser.
    const speed = a.param === 'angle' ? 90 : 15;
    const limits = a.param === 'angle' ? joint.angleLimits : joint.offsetLimits;
    const range = limits ? [Math.min(...limits), Math.max(...limits)] : a.param === 'offset' ? [a.origin - 20, a.origin + 20] : null;
    let value = joint[a.param] + a.dir * speed * dt;
    if (range) {
      if (value >= range[1]!) {
        value = range[1]!;
        a.dir = -1;
      } else if (value <= range[0]!) {
        value = range[0]!;
        a.dir = 1;
      }
    } else if (value > 180) value -= 360;
    else if (value < -180) value += 360;
    const moved = updateJoint(this.state.doc, joint.id, (j) => ({ ...j, [a.param]: value }));
    const placement = solveAssembly(moved.assembly!, (partId) => this.state.display[partId]?.mesh, { ...this.solveOptions(), driver: joint.id });
    if ([...placement.issues.values()].includes('LOOP_UNSOLVED')) {
      // La boucle ne peut pas aller plus loin (position extrême d'un balancier) : demi-tour.
      a.dir = a.dir > 0 ? -1 : 1;
    } else {
      let doc = moved;
      for (const [id, v] of placement.solvedValues) {
        doc = updateJoint(doc, id, (j) => ({ ...j, angle: v.angle, offset: v.offset, ...(j.kind === 'spherical' ? { tilt: v.tilt, tiltDirection: v.tiltDirection } : {}), ...(j.kind === 'planar' ? { slideX: v.slideX, slideY: v.slideY } : {}) }));
      }
      this.set({ doc });
    }
    a.frame = requestAnimationFrame(this.animationStep);
  };

  /** Change une liaison (type, retournement, limites…) : une action annulable. */
  setJoint(jointId: Id, patch: Partial<AssemblyJoint>, label = 'Modifier une liaison'): void {
    this.commit(this.settleLoops(updateJoint(this.state.doc, jointId, (j) => ({ ...j, ...patch })), jointId), label);
  }

  /**
   * Définit la position courante d'une liaison comme son zéro : les réglages libres (angle, décalage,
   * glissements) passent dans `zero` et repartent de 0. Rien ne bouge ; limites, calage des
   * engrenages et étude du mécanisme sont décalés d'autant.
   */
  setJointZero(jointId: Id): void {
    const joint = this.state.doc.assembly?.joints.find((j) => j.id === jointId);
    if (!joint) return;
    const out = jointZeroed(this.state.doc, jointId);
    if (!out) return this.explain(`« ${joint.name} » est déjà à zéro.`);
    this.commit(out, `Zéro de « ${joint.name} »`);
  }

  /** La pose du moment devient le zéro de toutes les liaisons : la position de référence de l'onglet Pièces. */
  setAllJointsZero(): void {
    const doc = this.state.doc;
    let out = doc;
    for (const j of doc.assembly?.joints ?? []) out = jointZeroed(out, j.id) ?? out;
    if (out === doc) return this.explain('Les liaisons sont déjà à zéro : la pose actuelle est la position de référence.');
    this.commit(out, 'Prendre la pose actuelle comme zéro');
  }

  /** Remet toutes les liaisons à leur zéro (mouvements libres seulement, dans leurs limites). */
  resetJoints(): void {
    const doc = this.state.doc;
    const joints = doc.assembly?.joints ?? [];
    if (joints.length === 0) return;
    let out = doc;
    for (const joint of joints) {
      const free = jointFreedoms(joint.kind);
      out = updateJoint(out, joint.id, (j) => ({
        ...j,
        ...(free.angle ? { angle: clampToLimits(0, j.angleLimits) } : {}),
        ...(free.offset ? { offset: clampToLimits(0, j.offsetLimits) } : {}),
        ...(free.tilt ? { tilt: 0, tiltDirection: 0 } : {}),
        ...(free.slide ? { slideX: 0, slideY: 0 } : {}),
      }));
    }
    if (out === doc) return;
    this.commit(this.settleLoops(out), 'Remettre les liaisons à zéro');
  }

  /**
   * Masque ou affiche des exemplaires dans la vue de l'assemblage, quel que soit leur niveau
   * (assemblage principal ou ensemble, ouvert ou non).
   */
  setInstancesHidden(instanceIds: Id[], hidden: boolean): void {
    const doc0 = this.state.doc;
    const ids = new Set(instanceIds);
    const changed: string[] = [];
    const apply = (list: AssemblyInstance[]) =>
      list.map((i) => {
        if (!ids.has(i.id) || !!i.hidden === hidden) return i;
        changed.push(i.name);
        if (hidden) return { ...i, hidden: true };
        const { hidden: _h, ...rest } = i;
        return rest;
      });
    const doc: CadDocument = {
      ...doc0,
      ...(doc0.assembly ? { assembly: { ...doc0.assembly, instances: apply(doc0.assembly.instances) } } : {}),
      ...(doc0.subassemblies ? { subassemblies: doc0.subassemblies.map((s) => ({ ...s, instances: apply(s.instances) })) } : {}),
    };
    if (changed.length === 0) return;
    const what = changed.length === 1 ? `« ${changed[0]} »` : `${changed.length} exemplaires`;
    this.commit(doc, `${hidden ? 'Masquer' : 'Afficher'} ${what}`);
  }

  /**
   * Choisit un exemplaire dans l'onglet Assemblage, en ouvrant son niveau (assemblage principal :
   * `null`, ou l'ensemble qui le contient) s'il ne l'est pas déjà.
   */
  selectAssemblyInstance(level: Id | null, instanceId: Id): void {
    if (this.state.workspace !== 'assembly') return;
    if ((this.state.doc.editingSubassembly ?? null) !== level) {
      if (this.state.mode.kind !== 'model') return this.explain('Terminez d’abord l’opération en cours.');
      this.editSubassembly(level);
    }
    this.selectInAssembly({ kind: 'instance', id: instanceId });
  }

  /** Ouvre une liaison dans l'atelier Assembler, à son niveau (assemblage principal ou ensemble). */
  openJoint(level: Id | null, jointId: Id): void {
    if (this.state.mode.kind !== 'model') return this.explain('Terminez d’abord l’opération en cours.');
    this.setWorkspace('assembly');
    if ((this.state.doc.editingSubassembly ?? null) !== level) this.editSubassembly(level);
    this.set({ rightPanelHidden: false });
    this.selectInAssembly({ kind: 'joint', id: jointId });
  }

  /** Bloc souple (ou rigide à nouveau) : ses liaisons internes deviennent réglables à cette insertion. */
  setBlockFlexible(instanceId: Id, on: boolean): void {
    this.commit(
      updateInstance(this.state.doc, instanceId, (i) => {
        if (on) return { ...i, flexible: true };
        const { flexible: _f, jointValues: _v, ...rest } = i;
        return rest;
      }),
      on ? 'Rendre un bloc souple' : 'Rendre un bloc rigide',
    );
  }

  /** Réglage d'une liaison interne d'un bloc souple, à cette insertion ; `live` : pendant un glisser. */
  setBlockJoint(instanceId: Id, jointId: Id, patch: Partial<{ angle: number; offset: number }>, live = false): void {
    const inst = this.state.doc.assembly?.instances.find((i) => i.id === instanceId);
    const joint = inst?.subassemblyId ? subassemblyContent(this.state.doc, inst.subassemblyId)?.joints.find((j) => j.id === jointId) : undefined;
    if (!inst || !joint) return;
    const current = inst.jointValues?.[jointId] ?? { angle: joint.angle, offset: joint.offset };
    const doc = updateInstance(this.state.doc, instanceId, (i) => ({ ...i, flexible: true, jointValues: { ...i.jointValues, [jointId]: { ...current, ...patch } } }));
    if (live) {
      if (!this.liveStart) this.liveStart = this.state.doc;
      this.set({ doc });
    } else this.commit(doc, `Régler « ${joint.name} » dans « ${inst.name} »`);
  }

  /** Réglage en continu (curseur, glisser) : le modèle suit sans remplir l'historique. */
  setJointLive(jointId: Id, patch: Partial<Pick<AssemblyJoint, 'angle' | 'offset' | 'tilt' | 'tiltDirection' | 'slideX' | 'slideY'>>): void {
    if (!this.liveStart) this.liveStart = this.state.doc;
    this.set({ doc: this.settleLoops(updateJoint(this.state.doc, jointId, (j) => ({ ...j, ...patch })), jointId) });
  }

  /** Fin d'un réglage en continu : une seule action dans l'historique. */
  commitLive(label: string): void {
    const start = this.liveStart;
    this.liveStart = null;
    if (!start || start === this.state.doc) return;
    const s = this.state;
    this.set({ history: recordAction(s.history, start, label), revision: s.revision + 1 });
    this.autosave?.schedule(this.state.doc, this.state.project.savedAt);
    if (this.state.collisionCheck) void this.refreshCollisions();
  }

  // ----- Manipulateur (déplacer et tourner à la souris)

  /** État au début d'un glisser du manipulateur. */
  private gizmoStart:
    | { kind: 'instance'; id: Id; name: string; matrix: Mat4; center: Vec3 }
    | { kind: 'move'; feature: Feature }
    | null = null;

  /**
   * Glisser d'une poignée du manipulateur : une pièce insérée libre (onglet Assemblage) ou l'étape
   * « Déplacer » en cours. Pas aimantés : 1 mm et 15° (Maj : 0,1 mm et 1°).
   */
  gizmoDrag(e: { phase: 'start' | 'move' | 'end'; handle: { kind: 'move' | 'rotate'; axis: 'x' | 'y' | 'z' }; value: number; shift: boolean }): void {
    const step = e.handle.kind === 'move' ? (e.shift ? 0.1 : 1) : e.shift ? 1 : 15;
    const value = Math.round(e.value / step) * step + 0;
    const axis = e.handle.axis;
    const dir = { x: axis === 'x' ? 1 : 0, y: axis === 'y' ? 1 : 0, z: axis === 'z' ? 1 : 0 };
    const label = e.handle.kind === 'move' ? `${axis.toUpperCase()} ${value > 0 ? '+' : ''}${formatNumber(value, e.shift ? 1 : 0)} mm` : `${formatNumber(value, 0)}° autour de ${axis.toUpperCase()}`;
    if (e.phase === 'start') {
      const s = this.state;
      const sel = s.assemblySelection;
      if (s.workspace === 'assembly' && sel?.kind === 'instance') {
        const inst = s.doc.assembly?.instances.find((i) => i.id === sel.id);
        const center = this.instanceCenter(sel.id);
        if (!inst || !center) return;
        this.gizmoStart = { kind: 'instance', id: inst.id, name: inst.name, matrix: instanceMatrix(inst), center };
        this.liveStart = s.doc;
      } else if (s.mode.kind === 'feature' && s.mode.draft.feature.type === 'move') {
        this.gizmoStart = { kind: 'move', feature: s.mode.draft.feature };
      }
      this.set({ gizmoReadout: label });
      return;
    }
    const start = this.gizmoStart;
    if (!start) return;
    if (start.kind === 'instance') {
      const r = (value * Math.PI) / 180;
      const rot = axis === 'x' ? rotationX4(r) : axis === 'y' ? rotationY4(r) : rotationZ4(r);
      const c = start.center;
      const m =
        e.handle.kind === 'move'
          ? multiply4(translation4(scale3(dir, value)), start.matrix)
          : multiply4(translation4(c), multiply4(rot, multiply4(translation4({ x: -c.x, y: -c.y, z: -c.z }), start.matrix)));
      const round = (v: number) => Math.round(v * 1e6) / 1e6 + 0;
      const e3 = eulerXYZ(m);
      const position = { x: round(m[12]!), y: round(m[13]!), z: round(m[14]!) };
      const rotation = { x: round(e3.x), y: round(e3.y), z: round(e3.z) };
      // Sans rotation, le champ est retiré (fichier inchangé pour une pièce seulement déplacée).
      const turned = rotation.x || rotation.y || rotation.z;
      const doc = updateInstance(this.state.doc, start.id, ({ rotation: _r, ...i }) => ({ ...i, position, ...(turned ? { rotation } : {}) }));
      this.set({ doc, gizmoReadout: e.phase === 'end' ? null : label });
      if (e.phase === 'end') {
        this.gizmoStart = null;
        this.commitLive(e.handle.kind === 'move' ? `Déplacer « ${start.name} »` : `Tourner « ${start.name} »`);
      }
      return;
    }
    // Étape « Déplacer » : translation, ou angle autour d'un axe (une étape tourne autour d'un seul axe).
    const p0 = (start.feature as MoveFeature).params;
    const AXIS = axis.toUpperCase() as 'X' | 'Y' | 'Z';
    const params =
      e.handle.kind === 'move'
        ? { ...p0, translation: { x: p0.translation.x + dir.x * value, y: p0.translation.y + dir.y * value, z: p0.translation.z + dir.z * value } }
        : { ...p0, axis: AXIS, angle: (p0.axis === AXIS ? p0.angle : 0) + value };
    const feature = { ...start.feature, params } as MoveFeature;
    this.updateDraft(() => feature);
    const mode = this.state.mode;
    if (mode.kind === 'feature') this.set({ mode: { kind: 'feature', draft: { ...mode.draft, fields: { ...mode.draft.fields, ...moveDefinition.tool!.initialFields(feature) }, errors: {} } } });
    this.set({ gizmoReadout: e.phase === 'end' ? null : label });
    if (e.phase === 'end') this.gizmoStart = null;
  }

  /** Centre (monde) d'une pièce insérée : milieu de la boîte englobante de ses pièces placées. */
  instanceCenter(instanceId: Id): Vec3 | null {
    const leaves = this.assemblyLeaves().filter((l) => l.instanceId === instanceId);
    const pts: Vec3[] = [];
    for (const leaf of leaves) {
      const b = this.state.display[leaf.partId]?.result.analysis?.bbox;
      if (!b) continue;
      for (const x of [b.min.x, b.max.x]) for (const y of [b.min.y, b.max.y]) for (const z of [b.min.z, b.max.z]) pts.push(transformPoint4(leaf.matrix, { x, y, z }));
    }
    if (!pts.length) return null;
    const mid = (k: 'x' | 'y' | 'z') => (Math.min(...pts.map((p) => p[k])) + Math.max(...pts.map((p) => p[k]))) / 2;
    return { x: mid('x'), y: mid('y'), z: mid('z') };
  }

  renameJoint(jointId: Id, name: string): void {
    const joint = this.state.doc.assembly?.joints.find((j) => j.id === jointId);
    const t = name.trim();
    if (!joint || !t || t === joint.name) return;
    this.commit(updateJoint(this.state.doc, jointId, (j) => ({ ...j, name: t })), `Renommer la liaison « ${joint.name} »`);
  }

  /** Orientation d'une pièce insérée (degrés autour de X, Y, Z), saisie dans le panneau. */
  rotateInstance(instanceId: Id, rotation: { x: number; y: number; z: number }): void {
    const inst = this.state.doc.assembly?.instances.find((i) => i.id === instanceId);
    if (!inst) return;
    const keep = rotation.x || rotation.y || rotation.z;
    // Comme avec les anneaux du manipulateur : la pièce tourne sur elle-même, son centre reste en place.
    const center = this.instanceCenter(instanceId);
    let position = inst.position;
    if (center) {
      const local = transformPoint4(invertRigid4(instanceMatrix(inst)), center);
      const turned = transformPoint4(instanceMatrix({ position: { x: 0, y: 0, z: 0 }, rotation }), local);
      const round = (v: number) => Math.round(v * 1e6) / 1e6 + 0;
      position = { x: round(center.x - turned.x), y: round(center.y - turned.y), z: round(center.z - turned.z) };
    }
    this.commit(updateInstance(this.state.doc, instanceId, ({ rotation: _r, ...i }) => ({ ...i, position, ...(keep ? { rotation } : {}) })), 'Tourner une pièce de l’assemblage');
  }

  // ----- Engrenages et crémaillères entre liaisons

  /**
   * Couple deux liaisons : la première pivot mène, la suivante (pivot : engrenage ; glissière :
   * crémaillère) suit. Le calage est pris pour que rien ne bouge à la création.
   */
  addCoupling(): void {
    const assembly = this.state.doc.assembly;
    const joints = assembly?.joints ?? [];
    const driver = joints.find((j) => j.kind === 'revolute' || j.kind === 'cylindrical');
    const driven = joints.find((j) => j !== driver && j.kind !== 'fixed' && j.kind !== 'spherical');
    if (!assembly || !driver || !driven) return this.explain('Il faut deux liaisons, dont un pivot, pour faire un engrenage : créez-les d’abord.');
    const kind = driven.kind === 'slider' ? 'rack' : 'gear';
    const count = (assembly.couplings ?? []).filter((c) => c.kind === kind).length + 1;
    const base = { name: `${kind === 'rack' ? 'Crémaillère' : 'Engrenage'} ${count}`, kind, driver: driver.id, driven: driven.id, teeth: [20, 20] as [number, number], pitchDiameter: 20, reversed: false, phase: 0 } as const;
    const phase = couplingPhase(assembly, { ...base, id: '' });
    const { doc, couplingId } = addCoupling(this.state.doc, { ...base, phase });
    this.commit(this.settleLoops(doc), 'Ajouter un engrenage', { assemblySelection: { kind: 'coupling', id: couplingId } });
  }

  /**
   * Change un couplage. Changer les liaisons, le rapport ou le sens recale la menée là où elle est
   * (rien ne saute) ; seul le calage (`phase`) la fait tourner ou glisser.
   */
  updateCoupling(id: Id, patch: Partial<JointCoupling>): void {
    const assembly = this.state.doc.assembly;
    const old = assembly?.couplings?.find((c) => c.id === id);
    if (!assembly || !old) return;
    let next = { ...old, ...patch };
    if (patch.driven !== undefined && patch.kind === undefined) {
      const driven = assembly.joints.find((j) => j.id === patch.driven);
      if (driven) next.kind = driven.kind === 'slider' ? 'rack' : 'gear';
    }
    if (patch.phase === undefined) next = { ...next, phase: couplingPhase(assembly, next) };
    this.commit(this.settleLoops(updateCoupling(this.state.doc, id, () => next)), 'Modifier un engrenage');
  }

  removeCoupling(id: Id): void {
    this.commit(removeCoupling(this.state.doc, id), 'Supprimer un engrenage', { assemblySelection: null });
  }

  /** Choisit la pièce fixe de l'assemblage ouvert, ou aucune (`null`). */
  setFixedInstance(instanceId: Id | null): void {
    const a = this.state.doc.assembly;
    if (!a || fixedInstanceId(a) === instanceId) return;
    const name = instanceId ? a.instances.find((i) => i.id === instanceId)?.name : null;
    if (instanceId && !name) return;
    this.commit(this.settleLoops(setFixedInstance(this.state.doc, instanceId)), name ? `Rendre « ${name} » fixe` : 'Aucune pièce fixe');
  }

  removeJoint(jointId: Id): void {
    this.commit(removeJoint(this.state.doc, jointId), 'Supprimer une liaison', { assemblySelection: null });
  }

  /** Glisser une pièce : elle ne suit que le mouvement permis par sa liaison. */
  assemblyDrag(event: AssemblyDragEvent): void {
    const s = this.state;
    if (event.phase === 'start') {
      // Liaison qui place la pièce attrapée, dans un sens ou dans l'autre.
      const instanceId = event.key.split('/')[0]!;
      const placement = this.assemblyPlacement();
      const by = placement?.placedBy.get(instanceId);
      const joint = by && s.doc.assembly?.joints.find((j) => j.id === by.jointId);
      const frames = joint && placement?.jointFrames.get(joint.id);
      if (!joint || !frames) return;
      const sign: 1 | -1 = by.reversed ? -1 : 1;
      const free = jointFreedoms(joint.kind);
      // Rotule attrapée par sa pièce de référence : pas de manipulation directe (réglages du panneau).
      if (free.tilt && by.reversed) return this.set({ assemblySelection: { kind: 'joint', id: joint.id } });
      if (free.tilt && event.point) {
        // Rotule : le point attrapé suit la souris sur une sphère centrée sur la rotule.
        const center = frames.base.origin;
        const g = sub3(event.point, center);
        const radius = Math.max(Math.hypot(g.x, g.y, g.z), 5);
        this.drag = {
          jointId: joint.id,
          rotate: false,
          origin: center,
          axis: frames.base.normal,
          startAngle: joint.angle,
          startOffset: joint.offset,
          ref: null,
          s0: 0,
          lastDelta: 0,
          ball: { center, grab: g, radius, axis0: frames.moving.normal, flip: joint.flip, base: { x: frames.base.xAxis, y: frames.base.yAxis, z: frames.base.normal } },
          sign,
          instanceId,
        };
        this.set({ assemblySelection: { kind: 'joint', id: joint.id } });
        return;
      }
      const origin = frames.base.origin;
      const axis = frames.base.normal;
      // Appui plan : glisser fait glisser la pièce sur le plan ; avec Maj, elle tourne sur place.
      const grab = free.slide && !event.shift ? rayPlane(event.ray, origin, axis) : null;
      if (grab) {
        this.drag = { jointId: joint.id, rotate: false, origin, axis, startAngle: joint.angle, startOffset: joint.offset, ref: null, s0: 0, lastDelta: 0, slide: { p0: grab, x0: joint.slideX ?? 0, y0: joint.slideY ?? 0, x: frames.base.xAxis, y: frames.base.yAxis }, sign, instanceId };
        this.set({ assemblySelection: { kind: 'joint', id: joint.id } });
        return;
      }
      const rotate = free.angle && (!free.offset || !event.shift);
      const p = rotate ? rayPlane(event.ray, origin, axis) : null;
      const s0 = rotate ? 0 : rayAxisParam(event.ray, origin, axis);
      this.drag = { jointId: joint.id, rotate, origin, axis, startAngle: joint.angle, startOffset: joint.offset, ref: p ? sub3(p, origin) : null, s0: s0 ?? 0, lastDelta: 0, sign, instanceId };
      this.set({ assemblySelection: { kind: 'joint', id: joint.id } });
      return;
    }
    const drag = this.drag;
    if (!drag) return;
    const joint = s.doc.assembly?.joints.find((j) => j.id === drag.jointId);
    if (!joint) return;
    if (event.phase === 'move') {
      if (drag.ball) {
        const b = drag.ball;
        const target = raySphere(event.ray, b.center, b.radius);
        const u0 = normalize3(b.grab);
        const u1 = normalize3(sub3(target, b.center));
        // Rotation qui amène le point attrapé sous la souris, appliquée à l'axe de la pièce.
        const a1 = rotateAlong(b.axis0, u0, u1);
        // Axe de la pièce → inclinaison et direction dans le repère de référence (voir jointMatrix).
        const s1 = b.flip ? a1 : scale3(a1, -1);
        const bz = Math.max(-1, Math.min(1, dot3(s1, b.base.z)));
        let tilt = (Math.acos(bz) * 180) / Math.PI;
        tilt = Math.min(tilt, joint.tiltLimit ?? 180);
        const dir = tilt < 1e-6 ? (joint.tiltDirection ?? 0) : (Math.atan2(dot3(s1, b.base.y), dot3(s1, b.base.x)) * 180) / Math.PI;
        this.setJointLive(joint.id, { tilt: Math.round(tilt * 10) / 10, tiltDirection: Math.round(dir * 10) / 10 });
        return;
      }
      if (drag.slide) {
        const p = rayPlane(event.ray, drag.origin, drag.axis);
        if (!p) return;
        const d = sub3(p, drag.slide.p0);
        this.setJointLive(joint.id, { slideX: Math.round((drag.slide.x0 + drag.sign * dot3(d, drag.slide.x)) * 100) / 100, slideY: Math.round((drag.slide.y0 + drag.sign * dot3(d, drag.slide.y)) * 100) / 100 });
        return;
      }
      if (drag.rotate) {
        const p = rayPlane(event.ray, drag.origin, drag.axis);
        if (!p || !drag.ref) return;
        const v = sub3(p, drag.origin);
        let delta = (Math.atan2(dot3(cross3(drag.ref, v), drag.axis), dot3(drag.ref, v)) * 180) / Math.PI;
        // Rotation continue au-delà d'un demi-tour.
        while (delta - drag.lastDelta > 180) delta -= 360;
        while (delta - drag.lastDelta < -180) delta += 360;
        drag.lastDelta = delta;
        const angle = Math.round(clampToLimits(drag.startAngle + drag.sign * delta, joint.angleLimits) * 10) / 10;
        this.setJointLive(joint.id, { angle });
      } else {
        const t = rayAxisParam(event.ray, drag.origin, drag.axis);
        if (t === null) return;
        const offset = Math.round(clampToLimits(drag.startOffset + drag.sign * (t - drag.s0), joint.offsetLimits) * 100) / 100;
        this.setJointLive(joint.id, { offset });
      }
      return;
    }
    this.drag = null;
    const inst = s.doc.assembly?.instances.find((i) => i.id === drag.instanceId);
    this.commitLive(`Déplacer « ${inst?.name ?? 'la pièce'} »`);
  }

  // =========================================================================
  // Chat assistant

  /** Change l'affichage du chat ; masqué / réduit sont retenus sur cet appareil. */
  setMascot(patch: Partial<AppState['mascot']>): void {
    const mascot = { ...this.state.mascot, ...patch };
    this.set({ mascot });
    if ('hidden' in patch || 'collapsed' in patch) {
      void this.deps.projects?.setSetting('mascot', { hidden: mascot.hidden, collapsed: mascot.collapsed }).catch(() => undefined);
    }
    if (patch.hidden === true) this.toast('info', 'Java, le chat, est masqué. Pour le faire revenir : Aide → « Afficher le chat ».');
  }

  /** Action proposée par un conseil du chat (toujours déclenchée par un clic de l'utilisateur). */
  runAdviceAction(action: AdviceAction): void {
    switch (action.kind) {
      case 'edit-feature':
        return this.editFeature(action.featureId);
      case 'repair-support':
        return this.repairSketch(action.featureId);
      case 'start-sketch':
        return this.startSketch();
      case 'rollback-end':
        return this.rollbackToEnd(action.partId);
      case 'update-app':
        return applyUpdate();
    }
  }

  /** Ouvre le panneau des parcours guidés (sans `id` : choix du parcours). */
  startTutorial(id: TutorialId | null = null): void {
    this.set({ tutorial: { id, step: 0 }, helpOpen: false });
  }

  setTutorialStep(step: number): void {
    const t = this.state.tutorial;
    if (t) this.set({ tutorial: { ...t, step } });
  }

  closeTutorial(): void {
    this.set({ tutorial: null });
  }

  explain(text: string): void {
    this.toast('info', text);
  }

  toast(kind: Toast['kind'], text: string, opts: { detail?: string; actionLabel?: string; action?: () => void } = {}): void {
    const id = this.toastId++;
    const toast: Toast = { id, kind, text, ...opts };
    this.set({ toasts: [...this.state.toasts.filter((t) => t.text !== text), toast].slice(-4) });
    setTimeout(() => this.dismissToast(id), kind === 'error' ? 12000 : opts.action ? 9000 : 6500);
  }

  dismissToast(id: number): void {
    if (this.state.toasts.some((t) => t.id === id)) this.set({ toasts: this.state.toasts.filter((t) => t.id !== id) });
  }
}

/** Point d'une sphère visé par un rayon (le plus proche de l'observateur), ou le point de la sphère le plus proche du rayon. */
function raySphere(ray: { origin: Vec3; direction: Vec3 }, center: Vec3, radius: number): Vec3 {
  const d = normalize3(ray.direction);
  const oc = sub3(ray.origin, center);
  const b = dot3(oc, d);
  const c = dot3(oc, oc) - radius * radius;
  const disc = b * b - c;
  if (disc >= 0) {
    const t = -b - Math.sqrt(disc);
    return { x: ray.origin.x + d.x * t, y: ray.origin.y + d.y * t, z: ray.origin.z + d.z * t };
  }
  const t = -b;
  const closest = { x: ray.origin.x + d.x * t, y: ray.origin.y + d.y * t, z: ray.origin.z + d.z * t };
  const v = normalize3(sub3(closest, center));
  return { x: center.x + v.x * radius, y: center.y + v.y * radius, z: center.z + v.z * radius };
}

/** Vecteur `v` tourné de la rotation qui amène la direction `from` sur `to` (Rodrigues). */
function rotateAlong(v: Vec3, from: Vec3, to: Vec3): Vec3 {
  const k = cross3(from, to);
  const sin = Math.hypot(k.x, k.y, k.z);
  const cos = dot3(from, to);
  if (sin < 1e-9) return v;
  const axis = scale3(k, 1 / sin);
  const kv = cross3(axis, v);
  const kd = dot3(axis, v);
  return {
    x: v.x * cos + kv.x * sin + axis.x * kd * (1 - cos),
    y: v.y * cos + kv.y * sin + axis.y * kd * (1 - cos),
    z: v.z * cos + kv.z * sin + axis.z * kd * (1 - cos),
  };
}

/** Face d'un maillage la plus proche d'un point (distance aux triangles). */
function nearestFace(mesh: { positions: Float32Array; indices: Uint32Array; faces: { start: number; count: number }[] }, p: Vec3): number {
  let best = -1;
  let bestD = Infinity;
  const v = (i: number): Vec3 => ({ x: mesh.positions[i * 3]!, y: mesh.positions[i * 3 + 1]!, z: mesh.positions[i * 3 + 2]! });
  mesh.faces.forEach((f, fi) => {
    for (let k = f.start; k < f.start + f.count; k += 3) {
      const d = pointTriangleDistance(p, v(mesh.indices[k]!), v(mesh.indices[k + 1]!), v(mesh.indices[k + 2]!));
      if (d < bestD) {
        bestD = d;
        best = fi;
      }
    }
  });
  return best;
}

/** Distance d'un point à un triangle (projection sur le plan, sinon aux côtés). */
function pointTriangleDistance(p: Vec3, a: Vec3, b: Vec3, c: Vec3): number {
  const ab = sub3(b, a);
  const ac = sub3(c, a);
  const n = cross3(ab, ac);
  const len = Math.hypot(n.x, n.y, n.z);
  if (len > 1e-12) {
    const nn = scale3(n, 1 / len);
    const d = dot3(sub3(p, a), nn);
    const q = sub3(p, scale3(nn, d));
    const inside = [
      [a, b],
      [b, c],
      [c, a],
    ].every(([u, w]) => dot3(cross3(sub3(w!, u!), sub3(q, u!)), nn) >= -1e-9);
    if (inside) return Math.abs(d);
  }
  const seg = (u: Vec3, w: Vec3) => {
    const uw = sub3(w, u);
    const t = Math.max(0, Math.min(1, dot3(sub3(p, u), uw) / Math.max(dot3(uw, uw), 1e-18)));
    const q = { x: u.x + uw.x * t, y: u.y + uw.y * t, z: u.z + uw.z * t };
    return Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z);
  };
  return Math.min(seg(a, b), seg(b, c), seg(c, a));
}

/** Vrai si la pièce `a` reprend (directement ou par d'autres pièces) la pièce `b`. */
export function partDependsOn(doc: CadDocument, a: Id, b: Id): boolean {
  const seen = new Set<Id>();
  const stack = [a];
  while (stack.length) {
    const id = stack.pop()!;
    if (id === b) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const f of findPart(doc, id)?.features ?? []) stack.push(...externalParts(f));
  }
  return false;
}

/**
 * Position courante de la liaison `jointId` reportée dans son zéro : les réglages libres (angle,
 * décalage, glissements) repartent de 0 sans que rien ne bouge ; limites, calage des engrenages et
 * étude du mécanisme sont décalés d'autant. Null si elle est déjà à zéro.
 */
function jointZeroed(doc: CadDocument, jointId: Id): CadDocument | null {
  const joint = doc.assembly?.joints.find((j) => j.id === jointId);
  if (!joint) return null;
    const free = jointFreedoms(joint.kind);
    const da = free.angle ? joint.angle : 0;
    const dd = free.offset ? joint.offset : 0;
    const dx = free.slide ? (joint.slideX ?? 0) : 0;
    const dy = free.slide ? (joint.slideY ?? 0) : 0;
    if (!da && !dd && !dx && !dy) return null;
    const shift = (l: [number, number] | undefined, d: number): [number, number] | undefined => (l && d ? [l[0] - d, l[1] - d] : l);
    const z = joint.zero;
    const zero = {
      angle: (z?.angle ?? 0) + da,
      offset: (z?.offset ?? 0) + dd,
      ...(free.slide || z?.slideX || z?.slideY ? { slideX: (z?.slideX ?? 0) + dx, slideY: (z?.slideY ?? 0) + dy } : {}),
    };
    let out = updateJoint(doc, jointId, (j) => ({
      ...j,
      zero,
      angle: j.angle - da,
      offset: j.offset - dd,
      ...(free.slide ? { slideX: (j.slideX ?? 0) - dx, slideY: (j.slideY ?? 0) - dy } : {}),
      angleLimits: shift(j.angleLimits, da),
      offsetLimits: shift(j.offsetLimits, dd),
    }));
    const assembly = out.assembly!;
    for (const cp of assembly.couplings ?? []) {
      if (cp.driver === jointId || cp.driven === jointId) out = updateCoupling(out, cp.id, (x) => ({ ...x, phase: couplingPhase(out.assembly!, x) }));
    }
    const study = out.simulation?.mechanism;
    if (study?.jointId === jointId) {
      const d = free.angle && joint.kind !== 'spherical' ? da : dd;
      if (d) out = { ...out, simulation: { ...out.simulation!, mechanism: { ...study, from: study.from - d, to: study.to - d } } };
    }
    return out;
}

/** Lit puis retire de l'adresse le paramètre ?open= (une actualisation ne rouvre pas le fichier). */
function takeOpenParam(): string | null {
  const loc = globalThis.location;
  if (!loc) return null;
  const params = new URLSearchParams(loc.search);
  const value = params.get(OPEN_PARAM);
  if (!value) return null;
  params.delete(OPEN_PARAM);
  const rest = params.toString();
  globalThis.history?.replaceState(globalThis.history.state, '', `${loc.pathname}${rest ? `?${rest}` : ''}${loc.hash}`);
  return value;
}

