/** État global de l'application (interface). Le document en est la seule partie enregistrée. */
import { partInScope } from './ensemble-scope';
import type { SvgImportResult } from '../io/svg-import';
import type { GrayImage } from '../io/trace-bitmap';
import { DEFAULT_LIBRARIES, type LibraryCatalog } from './library';
import type { MechanismResult, MotionResult } from './mechanism';
import type { StepResource } from '../domain/model';
import type { TutorialId } from '../tutorials';
import type { Level } from './levels';
import type { EvaluationStep, SectionPlane } from '../geometry/protocol';
import type { RollbackState } from './rollback';
import type { PrintVariant } from './fabrication';
import type { ControlLaw } from './control-law';

/** Calcul de la loi de pilotage d'un scénario (le résultat n'est pas enregistré dans le projet). */
export interface ControlLawRun {
  scenarioId: Id;
  /** Réglages et assemblage du calcul : le résultat ne vaut plus s'ils ont changé. */
  specKey: string;
  assembly: unknown;
  status: 'running' | 'done';
  done: number;
  total: number;
  law?: ControlLaw;
  /** Écart maximal vérifié, par position voulue (null : aucun point de contrôle). */
  maxError?: number[] | null;
}

/**
 * Poses pré-calculées de la timeline d'un scénario (non enregistrées) : une image par instant
 * régulier, l'assemblage aux réglages trouvés, les relevés des pilotées et le blocage.
 */
export interface TimelineBake {
  scenarioId: Id;
  /** Timeline, rôles et assemblage du calcul : les images ne valent plus s'ils ont changé. */
  key: string;
  assembly: unknown;
  display: unknown;
  status: 'running' | 'done';
  duration: number;
  total: number;
  frames: TimelineFrame[];
}

export interface TimelineFrame {
  t: number;
  settled: Assembly;
  readings: { jointId: Id; dof: MotionDof; value: number | null }[];
  blocked: boolean;
}
import { emptyHistory, type UndoHistory } from '../commands/history';
import { createDocument } from '../domain/document';
import type { Assembly, CadDocument, Id, JointEnd, MotionDof, SketchParams } from '../domain/model';
import type { MaterialSheet } from '../domain/material-sheets';
import type { FastenerKind } from '../domain/fasteners';
import type { FeatureDraft } from '../features/panel-types';
import type { MeshData } from '../geometry/kernel';
import type { PartResult, StepInspection } from '../geometry/protocol';
import type { Vec3 } from '../math/vec';
import type { AutosaveStatus } from '../persistence/autosave';
import type { AutosaveRecord, ProjectSummary } from '../persistence/db';
import type { SaveTarget } from '../persistence/files';
import type { VersionHistory } from '../io/version-store';
import type { MergeConflict, VersionDiff } from '../io/versions';
import type { SketchSession } from '../sketch/session';
import type { Projection } from '../viewport/camera-rig';
import type { DisplayStyle } from '../viewport/part-meshes';
import type { ModelPick } from '../viewport/viewport';
import type { StudyOutput } from '../sim/study';
import type { TopologyOutput, TopologySurface } from '../sim/topology';
import type { ResultDisplay } from './simulation';

export interface MeasureInfo {
  title: string;
  lines: string[];
  segment?: { a: Vec3; b: Vec3; label: string };
}

export type Mode =
  | { kind: 'model' }
  /** `paste` : la nouvelle esquisse reprend le dessin copié (`sketchClipboard`). */
  | { kind: 'pick-support'; partId: Id; repairFeatureId: Id | null; paste?: boolean }
  | { kind: 'sketch'; session: SketchSession }
  | { kind: 'feature'; draft: FeatureDraft }
  | { kind: 'measure'; picks: ModelPick[]; info: MeasureInfo | null; busy: boolean }
  /** Création d'une liaison d'assemblage : repère de la pièce mobile, puis de la pièce de référence. */
  /** Création d'une liaison : repère déjà choisi sur la pièce qui bouge (et l'élément cliqué). */
  | {
      kind: 'joint';
      moving: JointEnd | null;
      movingPick?: { kind: 'face' | 'edge'; index: number };
      /** Face verrouillée (touche Maj maintenue) : on vise alors un de ses sommets. */
      lockedFace?: { instanceId: Id; index: number } | null;
    }
  /** Fabrication : choisir à la souris la face posée sur le plateau (impression) ou la face à découper (laser). */
  | { kind: 'pick-fab-face'; purpose: 'print' | 'laser' | 'mark' | 'zone'; partId: Id }
  /** Assemblage : poser de la visserie dans les trous (chaque clic sur un trou en pose un élément). */
  | { kind: 'fastener'; fastenerKind: FastenerKind }
  /** Simulation : cliquer les faces fixées ou chargées (un clic ajoute ou retire une face). */
  | { kind: 'pick-sim-face'; role: 'fixed' | 'load' | 'keep'; partId: Id };

/**
 * Atelier Versions : la version regardée (`null` : l'état actuel du projet), la pièce suivie, ce
 * que la version change (couleurs de la vue), et le projet tel qu'il était, recalculé (`scene` ;
 * `null` : c'est l'état actuel, ou le calcul est en cours).
 */
export interface VersionView {
  commitId: string | null;
  partId: Id | null;
  diff: VersionDiff | null;
  scene: { doc: CadDocument; display: Record<Id, PartDisplay> } | null;
  loading: boolean;
  /**
   * Pièces que la version a supprimées, telles qu'elles étaient juste avant (projet d'avant,
   * recalculé) : la vue les montre à leur ancienne place.
   */
  removed?: { doc: CadDocument; display: Record<Id, PartDisplay> } | null;
  /** Fusion en attente de la version regardée : les conflits à trancher. */
  merge?: { theirs: string; label: string; conflicts: MergeConflict[] } | null;
}

export const EMPTY_VERSION_VIEW: VersionView = { commitId: null, partId: null, diff: null, scene: null, loading: false };

/** Onglet de travail : modélisation des pièces, ou assemblage. */
export type Workspace = 'parts' | 'assembly' | 'fabrication' | 'simulation' | 'render' | 'versions';

/** Calcul de simulation : en cours, terminé ou en échec, pour une signature (`studyKey`). */
export interface SimulationRun {
  partId: Id;
  key: string;
  status: 'running' | 'done' | 'error';
  progress: number;
  /** Taille (diagonale, mm) de ce qui est étudié : règle l'exagération de la déformée. */
  size: number;
  result?: StudyOutput;
  error?: string;
}

/**
 * Optimisation topologique (« Alléger la pièce ») de la pièce étudiée : densités calculées, et la
 * forme obtenue au seuil choisi. Affichage seulement : rien n'est enregistré dans le projet.
 */
export interface TopologyRun {
  partId: Id;
  key: string;
  status: 'running' | 'done' | 'error';
  progress: number;
  /** Part de la matière gardée demandée. */
  volumeFraction: number;
  result?: TopologyOutput;
  /** Seuil de densité (0,2 à 0,8) et forme obtenue à ce seuil. */
  threshold: number;
  surface?: TopologySurface;
  error?: string;
}

/** Sous-onglet de Fabrication. */
export type FabricationTab = 'materials' | 'print' | 'laser' | 'docs';

/** Couleurs des pièces : celles de conception, ou celles de leur fiche matière (rendu réel). */
export type ColorMode = 'design' | 'materials';

/** Visserie : un ou plusieurs éléments (un groupe d'éléments identiques de la liste). */
export type AssemblySelection = { kind: 'instance'; id: Id } | { kind: 'joint'; id: Id } | { kind: 'fasteners'; ids: Id[] } | { kind: 'coupling'; id: Id } | null;

export type Selection =
  | { kind: 'part'; partId: Id }
  | { kind: 'feature'; partId: Id; featureId: Id }
  | { kind: 'face'; partId: Id; index: number }
  | { kind: 'edge'; partId: Id; index: number }
  | null;

export interface PartDisplay {
  /** Résultat du dernier recalcul (statuts, esquisses résolues…). */
  result: PartResult;
  /** Maillage affiché : le dernier valide si l'historique contient une erreur. */
  mesh: MeshData | null;
  meshKey: string | null;
  /** La géométrie affichée n'est plus à jour (une étape est en erreur). */
  stale: boolean;
  /** Dernière durée de calcul connue de chaque étape (ms), gardée quand l'étape vient du cache. */
  stepMs?: Record<Id, number>;
}

export interface Toast {
  id: number;
  kind: 'info' | 'success' | 'error';
  text: string;
  detail?: string;
  actionLabel?: string;
  action?: () => void;
}

export type ThemeChoice = 'auto' | 'light' | 'dark';

export type Dialog =
  | { kind: 'preferences' }
  /**
   * Bibliothèques de composants : `inserting` = composant en cours de chargement (source|id) ;
   * `replacing` = pièce à remplacer par le composant choisi.
   */
  | { kind: 'components'; inserting: string | null; replacing?: Id }
  | { kind: 'open'; projects: ProjectSummary[]; drafts: Omit<AutosaveRecord, 'text'>[]; loading: boolean }
  | { kind: 'export'; format: ExportFormat; partIds: Id[]; busy: boolean; assembly?: boolean; /** Export d'un plateau d'impression (son rang) ou de tous. */ plate?: number | 'all' }
  | {
      kind: 'import-step';
      fileName: string;
      /** Format du fichier : STEP (formes exactes) ou STL (triangles). */
      format: 'step' | 'stl';
      bytes: Uint8Array;
      inspection: StepInspection | null;
      error: string | null;
      target: 'new-part' | 'active-part';
      busy: boolean;
    }
  | { kind: 'recovery'; autosave: Omit<AutosaveRecord, 'text'>; savedAt: string | null }
  | { kind: 'unsaved'; action: 'new' | 'open-project' | 'open-file' | 'open-draft' | 'open-link'; payload?: string }
  /** Lien d'ouverture d'un projet en ligne (dépôt GitHub) : création et ouverture. */
  | { kind: 'open-link' }
  | { kind: 'about' }
  /** Comment faire ouvrir le 3MF envoyé par le navigateur. */
  | { kind: 'slicer-help' }
  /**
   * Import d'un dessin en forme de tampon. `image` : le dessin à vectoriser (null si un SVG n'a pas
   * pu être dessiné). `exact` : pour un SVG, ce que donne la lecture directe de son tracé.
   */
  | { kind: 'trace-stamp'; name: string; image: GrayImage | null; exact: SvgImportResult | null }
  | { kind: 'problem'; title: string; message: string; details: string[] }
  | { kind: 'confirm-leave-sketch' }
  /** Première ouverture : choix du niveau de l'interface. */
  | { kind: 'choose-level' };

export type OfflineState =
  | { status: 'dev' }
  | { status: 'unsupported' }
  | { status: 'preparing'; done: number; total: number }
  | { status: 'ready'; version: string }
  | { status: 'update-ready' }
  | { status: 'error'; message: string };

export interface ProjectMeta {
  /** Date du dernier enregistrement explicite (null : jamais enregistré). */
  savedAt: string | null;
  /** Révision du document au dernier enregistrement. */
  savedRevision: number | null;
  file: SaveTarget | null;
  autosave: AutosaveStatus;
  storageAvailable: boolean;
}

export type ExportFormat = 'step' | 'stl' | '3mf' | 'glb' | 'freecad' | 'fcstd';

export interface AppState {
  doc: CadDocument;
  history: UndoHistory;
  /** Incrémentée à chaque modification du document. */
  revision: number;
  activePartId: Id;
  mode: Mode;
  selection: Selection;
  hover: ModelPick | null;
  display: Record<Id, PartDisplay>;
  evaluating: boolean;
  /** Étape en cours de calcul (seulement si le calcul dure : rien pour un recalcul bref). */
  calcStep: EvaluationStep | null;
  /** Recalcul arrêté à la demande : pièce et étape où il en était, durée écoulée. */
  calcStopped: { partId: Id; featureId: Id | null; ms: number } | null;
  /** Aperçu arrêté à la demande : il ne repart qu'à la prochaine modification, ou sur demande. */
  previewStopped: boolean;
  /** Projet en cours d'ouverture : nom et avancement du premier calcul (0 à 1). */
  opening: { name: string; progress: number } | null;
  lastEvaluation: { durationMs: number; memoryBytes: number } | null;
  /**
   * Chat assistant : masqué (préférence de l'appareil), réduit (bulle repliée), et dernier
   * conseil refermé par l'utilisateur (il ne se rouvre que si le conseil change).
   */
  mascot: { hidden: boolean; collapsed: boolean; dismissed: string | null };
  /** L'explication de l'envoi au slicer a déjà été montrée sur cet appareil. */
  slicerHelpSeen: boolean;
  /** Niveau de l'interface (outils montrés), retenu sur l'appareil. */
  level: Level;
  /** Bulles d'explication présentées par le chat au survol (sinon info-bulles simples). */
  tips: boolean;
  /** Thème de l'interface : celui du système, ou clair / sombre imposé (retenu sur l'appareil). */
  theme: ThemeChoice;
  /** Aimantation à la grille au début de chaque esquisse (retenu sur l'appareil). */
  sketchGrid: boolean;
  /** Vue en coupe (affichage seulement) et pièces coupées reçues du moteur. */
  section: SectionPlane | null;
  /** Assemblage : recherche des collisions activée, et dernier résultat. */
  collisionCheck: boolean;
  collisions: { key: string; items: { a: Id; b: Id; volume: number; mesh: MeshData }[] } | null;
  /** Repère du centre de gravité de la pièce active dans la vue. */
  showCentroid: boolean;
  /** Découpe laser : matériau dont les plaques sont affichées (null : le premier qui a des pièces). */
  laserPage: Id | null;
  /** Pièce survolée dans la liste : les autres s'estompent dans la vue, pour la repérer. */
  hoverPart: Id | null;
  /**
   * Liaison survolée dans une liste (assemblage, scénario) : montrée sur l'assemblage par ses
   * repères ; `parts` : ses deux pièces sont aussi surlignées (choix d'une liaison).
   */
  hoverJoint: { id: Id; parts: boolean } | null;
  /**
   * Esquisse existante en cours de modification : la pièce telle qu'elle est juste avant elle dans
   * l'historique (affichée à la place de la pièce terminée, et source des arêtes à projeter).
   */
  sketchBase: { partId: Id; featureId: Id; features: unknown; mesh: MeshData | null; meshKey: string | null } | null;
  /** Image en cours d'ajout (calque) : sa ressource n'entre dans le projet qu'à la validation. */
  pendingImage: StepResource | null;
  /** Incrémenté quand une image finit de se charger (nouveau rendu de la vue). */
  imageVersion: number;
  /** Tôlerie : les pièces pliées sont montrées à plat (développé), avec leurs lignes de pli. */
  unfolded: boolean;
  /**
   * Pièce isolée (onglet Pièces) : elle seule est affichée, quelle que soit la visibilité enregistrée
   * des pièces, qui reste intacte ; un second clic revient exactement à l'affichage d'avant.
   */
  isolatedPartId: Id | null;
  /** Ensemble isolé (onglet Pièces) : ses pièces seules sont affichées, comme `isolatedPartId`. */
  isolatedEnsembleId: Id | null;
  /** Ensembles ouverts dans des onglets du projet, dans l'ordre d'ouverture. */
  ensembleTabs: Id[];
  /** Onglet du projet affiché : un ensemble de `ensembleTabs`, ou null pour le projet entier. */
  ensembleTab: Id | null;
  /** Incrémenté à l'arrivée des traits cachés exacts d'une mise en plan (l'affichage se refait). */
  drawingRevision: number;
  sectionParts: { key: string; parts: Record<Id, { mesh: MeshData | null; cutFaces: number[] }> } | null;
  workspace: Workspace;
  fabricationTab: FabricationTab;
  /** Pièce dont on prépare la mise en plan (onglet Fabrication › Documents). */
  fabricationPart: Id | null;
  /** Plateau d'impression choisi dans la liste (null : le premier). */
  printPlateId: Id | null;
  /** Pièce du plateau dont on règle l'impression (panneau de droite) ; null : réglages du plateau. */
  printItem: Id | null;
  /** Impression affichée quand les pièces du plateau ne tiennent pas en une fois (0, 1, 2…). */
  printPlate: number;
  /** Versions d'essai calculées (séries d'essais), par `variantKey` ; vidé quand le modèle change. */
  printVariants: Record<string, PrintVariant>;
  /** Pièce étudiée dans l'onglet Simulation. */
  simulationPart: Id | null;
  /** Scénario de mouvement ouvert, et réglages des pilotantes pendant le glissement d'un curseur. */
  scenarioId: Id | null;
  scenarioLive: Record<string, number>;
  /** Timeline du scénario : instant montré (s), lecture en cours, poses pré-calculées. */
  scenarioTime: number;
  scenarioPlaying: boolean;
  /** Atelier Rendu : la scène montre le scénario ouvert (sa timeline), sinon l'assemblage tel quel. */
  renderScenario: boolean;
  timelineBake: TimelineBake | null;
  /** Loi de pilotage du scénario ouvert : calcul en cours (avancement) ou résultat. */
  controlLaw: ControlLawRun | null;
  simulationRun: SimulationRun | null;
  /** Couleurs du résultat : contrainte ou déplacement ; pièce montrée déformée (exagérée). */
  simulationDisplay: ResultDisplay;
  simulationDeformed: boolean;
  /** Déformée animée (aller-retour), sauf si le système demande moins d'animations. */
  simulationAnimate: boolean;
  /** Optimisation topologique en cours ou affichée ; part de matière gardée choisie. */
  topologyRun: TopologyRun | null;
  topologyFraction: number;
  /** Forme symétrique imposée : axe normal au plan de symétrie (0 : x, 1 : y, 2 : z), ou null. */
  topologySymmetry: 0 | 1 | 2 | null;
  assemblySelection: AssemblySelection;
  /** Outil Main de l'assemblage : glisser attrape les pièces (sinon glisser tourne la vue). */
  assemblyHand: boolean;
  /** Vue éclatée de l'assemblage : écartement des pièces (0 : assemblées). Affichage seulement. */
  explode: number;
  /** Liaison qui mène l'animation du mécanisme en cours. */
  jointAnimation: Id | null;
  /** Barre de retour en arrière, par pièce (voir `rollback.ts`). */
  rollback: RollbackState;
  /** Demande de cadrage : incrémentée quand la vue doit cadrer le modèle affiché (premier solide, projet ouvert). */
  fitRequest: number;
  preview: { parts: Record<Id, PartResult>; tool: { partId: Id; key: string; mesh: MeshData; kind: 'add' | 'cut' } | null } | null;
  kernel: { status: 'loading' | 'ready' | 'error'; message?: string; initMs?: number };
  project: ProjectMeta;
  /** Historique des versions du projet (hors annuler / rétablir) ; `null` : aucune version. */
  versions: VersionHistory | null;
  /** Atelier Versions : ce qui est regardé. */
  versionView: VersionView;
  offline: OfflineState;
  projection: Projection;
  /** Mode d'affichage des pièces (préférence de l'appareil). */
  displayStyle: DisplayStyle;
  /** Couleurs de conception ou matières réelles, dans tous les ateliers (retenu sur l'appareil). */
  colorMode: ColorMode;
  /** Catalogue personnel de fiches matière (retenu sur l'appareil). */
  materialCatalogue: MaterialSheet[];
  /** Fiche du projet ouverte dans Fabrication › Matières. */
  openSheet: Id | null;
  /** Pinceau (Fabrication › Matières) : fiche posée sur les faces touchées, gomme, ou rien. */
  brush: MaterialSheet | 'erase' | null;
  /** Épaisseur des arêtes des pièces, en pixels (préférence de l'appareil). */
  edgeWidth: number;
  /** Vitesse du zoom à la molette (1 : normale), retenue sur l'appareil. */
  zoomSpeed: number;
  /** Esquisses affichées dans la vue 3D (hors esquisse en cours, sélectionnée ou en erreur). */
  showSketches: boolean;
  /** Esquisse copiée (Ctrl+C), à coller dans la pièce active (Ctrl+V). */
  sketchClipboard: { name: string; partId: Id; params: SketchParams } | null;
  /** Plans et axes de construction affichés dans la vue 3D. */
  showDatums: boolean;
  /** Choix des arêtes d'un congé ou d'un chanfrein : arêtes cachées montrées, cliquables (retenu sur l'appareil). */
  blendXray: boolean;
  /**
   * Arête mise en avant dans la liste des arêtes choisies (congé, chanfrein) : celle cliquée
   * (`picked`) et celle survolée (`hover`), par rang dans la liste ; valable pour l'étape `draftId`.
   */
  edgeFocus: { draftId: Id; picked: number | null; hover: number | null } | null;
  dialog: Dialog | null;
  helpOpen: boolean;
  /** Écran étroit : panneau des pièces ouvert par-dessus la vue (tiroir). */
  leftPanelOpen: boolean;
  /** Écran large : panneau des pièces masqué pour agrandir la vue. */
  leftPanelHidden: boolean;
  /** Écran large : panneau de droite replié contre le bord (une languette le rouvre). */
  rightPanelHidden: boolean;
  /** Panneau Propriétés de la pièce active ouvert (matière, volume, masse, encombrement). */
  propertiesOpen: boolean;
  /**
   * Conception en contexte d'assemblage : la pièce de l'insertion `instanceId` se modifie dans
   * l'onglet Pièces, entourée des autres pièces de l'assemblage à leur place.
   */
  /** `auto` : contexte pris d'un clic sur une voisine dans l'onglet Pièces (pas de bandeau de retour). */
  assemblyContext: { instanceId: Id; auto?: boolean } | null;
  /**
   * Étude « Mécanisme » : dernier calcul (`key` : étude et formes utilisées) et position survolée
   * sur la courbe (l'assemblage y est montré).
   */
  mechanismRun: { key: string; result: MechanismResult | null; motion?: MotionResult | null; busy: boolean; error?: string } | null;
  /** Lecture du mouvement : instant montré (s), et lecture en cours. */
  mechanismTime: number | null;
  mechanismPlaying: boolean;
  /** Collisions cherchées le long de la course : paires de pièces et positions de la liaison où elles se touchent. */
  mechanismCollisions: { key: string; busy: boolean; progress: number; items: { a: string; b: string; from: number; to: number }[] } | null;
  mechanismHover: number | null;
  /** Valeur affichée pendant un glisser du manipulateur (« X +12 mm », « 45° autour de Z »). */
  gizmoReadout: string | null;
  /** Bibliothèques de composants (adresses des dépôts), retenues sur l'appareil. */
  libraries: string[];
  /** Catalogues chargés, dans l'ordre des bibliothèques. */
  libraryCatalogs: LibraryCatalog[];
  toasts: Toast[];
  /** Parcours guidé : `id` null tant que l'utilisateur n'a pas choisi le parcours. */
  tutorial: { id: TutorialId | null; step: number } | null;
}

export function initialState(): AppState {
  const doc = createDocument();
  return {
    doc,
    history: emptyHistory(),
    revision: 0,
    activePartId: doc.parts[0]!.id,
    mode: { kind: 'model' },
    selection: null,
    hover: null,
    display: {},
    evaluating: false,
    calcStep: null,
    calcStopped: null,
    previewStopped: false,
    opening: null,
    lastEvaluation: null,
    fitRequest: 0,
    rollback: {},
    level: 'expert',
    tips: true,
    theme: 'auto',
    sketchGrid: true,
    section: null,
    showCentroid: false,
    unfolded: false,
    pendingImage: null,
    laserPage: null,
    hoverPart: null,
    hoverJoint: null,
    sketchBase: null,
    imageVersion: 0,
    isolatedPartId: null,
    isolatedEnsembleId: null,
    ensembleTabs: [],
    ensembleTab: null,
    drawingRevision: 0,
    collisionCheck: false,
    collisions: null,
    sectionParts: null,
    workspace: 'parts',
    fabricationTab: 'materials',
    assemblyHand: false,
    explode: 0,
    jointAnimation: null,
    fabricationPart: null,
    printPlateId: null,
    printItem: null,
    printPlate: 0,
    printVariants: {},
    simulationPart: null,
    scenarioId: null,
    scenarioLive: {},
    scenarioTime: 0,
    scenarioPlaying: false,
    renderScenario: false,
    timelineBake: null,
    controlLaw: null,
    simulationRun: null,
    simulationDisplay: 'stress',
    simulationDeformed: true,
    simulationAnimate: true,
    topologyRun: null,
    topologyFraction: 0.4,
    topologySymmetry: null,
    assemblySelection: null,
    // Le chat (Java) est un réglage de l'environnement des jeunes : masqué tant qu'on ne l'a pas coché.
    mascot: { hidden: true, collapsed: false, dismissed: null },
    slicerHelpSeen: false,
    preview: null,
    kernel: { status: 'loading' },
    project: { savedAt: null, savedRevision: null, file: null, autosave: { kind: 'idle' }, storageAvailable: true },
    versions: null,
    versionView: EMPTY_VERSION_VIEW,
    offline: { status: 'dev' },
    projection: 'perspective',
    displayStyle: 'shaded-edges',
    colorMode: 'materials',
    materialCatalogue: [],
    openSheet: null,
    brush: null,
    edgeWidth: 1,
    zoomSpeed: 1,
    showSketches: true,
    sketchClipboard: null,
    showDatums: true,
    blendXray: true,
    edgeFocus: null,
    dialog: null,
    helpOpen: false,
    leftPanelOpen: false,
    leftPanelHidden: false,
    rightPanelHidden: false,
    propertiesOpen: false,
    assemblyContext: null,
    mechanismRun: null,
    mechanismTime: null,
    mechanismPlaying: false,
    mechanismCollisions: null,
    mechanismHover: null,
    gizmoReadout: null,
    libraries: [...DEFAULT_LIBRARIES],
    libraryCatalogs: [],
    toasts: [],
    tutorial: null,
  };
}

export const isDirty = (s: AppState) => s.project.savedRevision !== s.revision && (s.revision > 0 || s.project.savedRevision !== null);

/**
 * Pièce affichée dans l'onglet Pièces : la pièce isolée seule, sinon selon sa visibilité, et
 * seulement celles de l'ensemble isolé ou ouvert dans un onglet.
 */
export function partShown(s: Pick<AppState, 'isolatedPartId' | 'doc' | 'isolatedEnsembleId' | 'ensembleTab'>, part: { id: Id; visible: boolean }): boolean {
  const isolated = s.isolatedPartId && s.doc.parts.some((p) => p.id === s.isolatedPartId) ? s.isolatedPartId : null;
  if (isolated) return part.id === isolated;
  return part.visible && partInScope(s, part.id);
}
