/**
 * Vue 3D principale (Three.js). Elle affiche une représentation d'affichage fournie par
 * l'application (maillages, esquisses résolues) et remonte les interactions sous forme
 * d'événements ; elle ne modifie jamais le document.
 */
import {
  AmbientLight,
  Box3,
  BufferGeometry,
  DirectionalLight,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  HemisphereLight,
  LineBasicMaterial,
  LineDashedMaterial,
  LineSegments,
  MOUSE,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  OrthographicCamera,
  PerspectiveCamera,
  PlaneGeometry,
  Plane,
  Raycaster,
  Scene,
  TOUCH,
  Sphere,
  Vector2,
  Vector3,
  WebGLRenderer,
  type Material,
  type Object3D,
  MathUtils,
  Matrix4,
  SRGBColorSpace,
  Texture,
} from 'three';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { CSS2DObject, CSS2DRenderer } from 'three/addons/renderers/CSS2DRenderer.js';
import type { Id, PlaneName } from '../domain/model';
import { formatLength } from '../domain/units';
import type { MeshData } from '../geometry/kernel';
import { frameToWorld, originPlaneFrame, worldToFrame, type Frame3D } from '../math/frame';
import type { Vec2, Vec3 } from '../math/vec';
import { CameraRig, type Projection, type StandardView } from './camera-rig';
import { readPalette, type ViewportPalette } from './colors';
import { AxesView, frameMatrix, PlaneGrid } from './grid';
import { markingsKey, type PartMarkings, fatLineMaterial, hatchMaterial, PartObject, type DisplayStyle, type PartAppearance } from './part-meshes';
import { buildBvh, raycastBvh, type TriangleBvh } from './bvh';
import { SketchView, type SketchRenderInput } from './sketch-render';
import { gridStepFor } from '../sketch/snapping';
import { ViewCube, viewUp, type ViewCubePiece } from './view-cube';
import { AXIS_VECTORS, Gizmo, type GizmoHandle } from './gizmo';
import type { Studio, StudioBackground } from './studio';
import { DEFAULT_RENDER, type RenderSettings } from '../domain/render';

/** Durée d'un aller-retour de la déformée animée (ms). */
const RESULT_PERIOD_MS = 1600;

export type ViewportMode = 'model' | 'pick-support' | 'sketch' | 'feature' | 'measure';

export interface ViewPartInput {
  partId: Id;
  color: string;
  visible: boolean;
  meshKey: string | null;
  mesh: MeshData | null;
  appearance: PartAppearance;
  /** Placement (matrice 4 × 4 par colonnes) : pièces d'un assemblage. */
  matrix?: number[];
  /** Opacité (< 1 : matière translucide, comme un acrylique transparent). */
  opacity?: number;
  /** Aspect de surface de la matière (rendu « matières réelles »). */
  finish?: 'matte' | 'satin' | 'glossy' | 'metal';
  /** Couleur de chaque face du maillage (chants brûlés, couleurs d'impression). */
  faceColors?: string[];
  /** Hauteur de couche (mm) d'une pièce imprimée en 3D : stries d'impression sur les flancs. */
  layers?: number;
  /** Sens d'empilement des couches (repère de la pièce) : le haut du plateau d'impression ; absent : +Z. */
  layerAxis?: [number, number, number];
  /** Arêtes cachées montrées en pointillés, et cliquables à travers la matière. */
  xray?: boolean;
  /** Une opération attend des arêtes de cette pièce : arêtes plus marquées. */
  pickEdges?: boolean;
  /** Aperçu translucide (opération qui retire de la matière : la poche se voit dans la pièce). */
  seeThrough?: boolean;
  /** Marquages de surface (gravures sans profondeur), en coordonnées de la pièce : traits et surfaces. */
  markings?: PartMarkings;
}

/** Repère affiché dans la vue (liaison d'assemblage) : origine et axe Z. */
export interface ViewMarker {
  origin: Vec3;
  axis: Vec3;
  role: 'base' | 'moving';
  /** Aperçu (repère sous la souris pendant la création d'une liaison) : trait plus fin. */
  preview?: boolean;
  /** Étiquette affichée au bout de l'axe. */
  label?: string;
}

export interface ViewToolInput {
  key: string;
  mesh: MeshData;
  kind: 'add' | 'cut';
}

export interface ViewSelection {
  partId: Id;
  kind: 'face' | 'edge';
  index: number;
}

export interface ViewportInput {
  mode: ViewportMode;
  parts: ViewPartInput[];
  tool: ViewToolInput | null;
  sketches: (SketchRenderInput & { key: string })[];
  session: SketchRenderInput | null;
  selection: ViewSelection[];
  measure: { a: Vec3; b: Vec3; label: string } | null;
  /** Trajectoire d'un point (étude de mouvement) : ligne brisée, et position à l'instant montré. */
  trace?: { points: Vec3[]; at: Vec3 | null } | null;
  /** Pendant l'édition d'une opération : la vue accepte les clics sur arêtes et faces (congé…). */
  featurePicking?: boolean;
  /**
   * Choix d'arêtes : `only`, l'opération demande des arêtes (portée large, arêtes utilisables
   * seulement) ; `also`, une arête ou une face (mesure, plan, axe…).
   */
  edgePicking?: 'only' | 'also' | null;
  /** Compteur de demandes de cadrage : la vue cadre le contenu quand il change. */
  fitRequest?: number;
  /**
   * Place, dans l'assemblage, du repère où la scène est exprimée (4 × 4, colonnes). Quand elle
   * change, la caméra suit : l'assemblage reste immobile à l'écran.
   */
  frame?: readonly number[];
  /** Repères des liaisons à montrer (assemblage). */
  markers?: ViewMarker[];
  /** Volumes à signaler (collisions d'un assemblage), en rouge, visibles à travers les pièces. */
  highlightMeshes?: { key: string; mesh: MeshData }[];
  /** Pièce mise en évidence (survol de sa ligne dans une liste) : silhouette vive, au premier plan. */
  spotlight?: string | null;
  /** Points remarquables (centre de gravité), avec une étiquette. */
  points?: { at: Vec3; label: string }[];
  /** Mode d'affichage des pièces (ombré, arêtes cachées, fil de fer…). */
  displayStyle?: DisplayStyle;
  /** Scène de rendu (style Rendu, captures) ; absente : réglages par défaut. */
  render?: RenderSettings;
  /** Vue nette (atelier Rendu) : sans axes de l'origine, comme une image exportée. */
  bare?: boolean;
  /** Épaisseur des arêtes des pièces (pixels). */
  edgeWidth?: number;
  /** Vitesse du zoom à la molette (1 : normale). */
  zoomSpeed?: number;
  /** Points d'accroche cliquables (points seuls des esquisses, pendant la création d'une liaison). */
  anchors?: { key: string; at: Vec3; title: string; active?: boolean }[];
  /** Vue en coupe : faces de coupe, hachurées. */
  sectionFaces?: ViewSelection[];
  /** Face verrouillée (touche Maj maintenue) : le survol et le clic désignent le sommet le plus proche. */
  lockedFace?: { partId: Id; index: number } | null;
  /** Clés des pièces qu'on peut faire glisser à la souris (pièces mobiles d'une liaison). */
  dragTargets?: string[];
  /** Manipulateur (flèches de déplacement, anneaux de rotation si `rings`) posé en `origin`. */
  gizmo?: { origin: Vec3; rings: boolean } | null;
  /** Plateau d'impression (mm) dessiné à z = 0 à partir de l'origine. */
  bed?: { x: number; y: number } | null;
  /** Simulation : faces fixées (bleu) et chargées (orange), hachurées. */
  markedFaces?: { partId: Id; index: number; role: 'fixed' | 'load' | 'keep' }[];
  /**
   * Simulation : pièce déformée, une couleur par sommet (rouge, vert, bleu entre 0 et 1).
   * `animation` : la pièce va et vient entre sa forme d'origine (`base`) et la déformée
   * (`base + scale × displacement`).
   */
  /** Plans de construction à montrer (rectangle translucide nommé), `active` : celui en cours de modification. */
  datumPlanes?: { key: string; frame: Frame3D; label: string; active?: boolean }[];
  /** Axes de construction à montrer (trait mixte nommé), `active` : celui en cours de modification. */
  datumAxes?: { key: string; point: Vec3; dir: Vec3; label: string; active?: boolean }[];
  /** Images de référence (calques) : rectangle texturé sur le plan de leur support. */
  images?: { key: string; frame: Frame3D; center: Vec2; width: number; height: number; rotation: number; mirror: boolean; opacity: number; source: CanvasImageSource }[];
  /** Arêtes choisies par l'opération en cours (congé, chanfrein, bord plié) : surlignées. */
  chosenEdges?: { a: Vec3; b: Vec3 }[];
  /** Arête choisie repérée depuis la liste du panneau : plus épaisse, couleur de survol. */
  focusedEdges?: { a: Vec3; b: Vec3 }[];
  /** Tôlerie dépliée : lignes de pli (tirets) et leur étiquette (angle). */
  bendLines?: { a: Vec3; b: Vec3; label?: string }[];
  resultMesh?: {
    key: string;
    positions: Float32Array;
    colors: Float32Array;
    indices: Uint32Array;
    animation?: { base: Float32Array; displacement: Float32Array; scale: number };
  } | null;
}

export interface AssemblyDragEvent {
  phase: 'start' | 'move' | 'end';
  key: string;
  ray: { origin: Vec3; direction: Vec3 };
  shift: boolean;
  /** Au départ : point de la pièce attrapé (monde). */
  point?: Vec3;
}

export interface ModelPick {
  partId: Id;
  /** `vertex` : sommet d'une face verrouillée (`index` = rang de la face, `point` = le sommet). */
  kind: 'face' | 'edge' | 'vertex';
  index: number;
  point: Vec3;
}

export interface ViewportEvents {
  onPick(pick: ModelPick | null, info: { shift: boolean; double: boolean }): void;
  onHover(pick: ModelPick | null): void;
  /** Effet d'un clic sur l'élément survolé pendant le choix d'arêtes (null : surlignage ordinaire). */
  edgeHint?(pick: ModelPick): { action: 'add' | 'remove' | 'invalid'; label: string; edges: number[] } | null;
  onPlanePick(plane: PlaneName): void;
  onSketchPointer(type: 'move' | 'down' | 'up' | 'leave', p: Vec2, mods: { shift: boolean; alt: boolean; double?: boolean }): void;
  onSketchLabel(constraintId: string, action: 'select' | 'edit', additive: boolean): void;
  /** Clic sur un point d'accroche (points d'esquisse proposés pendant la création d'une liaison). */
  onAnchorPick?(key: string): void;
  /** Glisser du libellé d'une cote (position en coordonnées d'esquisse). */
  onSketchLabelDrag?(constraintId: string, phase: 'move' | 'end', p: Vec2 | null): void;
  onSketchScale(pixelSize: number): void;
  onViewChange(): void;
  onContextLost(): void;
  /** Glisser d'une pièce d'assemblage (le mouvement est contraint par sa liaison). */
  onAssemblyDrag?(event: AssemblyDragEvent): void;
  /**
   * Glisser d'une poignée du manipulateur : `value` = déplacement (mm) le long de l'axe ou angle
   * (degrés, sens direct autour de l'axe) depuis le début du glisser.
   */
  onGizmo?(event: { phase: 'start' | 'move' | 'end'; handle: GizmoHandle; value: number; shift: boolean }): void;
}

/** Portée de sélection d'une arête (px écran), à la souris et au doigt, selon ce que l'outil attend. */
const EDGE_REACH = { mouse: { default: 6, also: 8, only: 12 }, touch: { default: 12, also: 16, only: 22 } };
/** Deux arêtes à moins de cet écart (px) sont confondues à l'écran : la plus proche de l'œil l'emporte. */
const EDGE_TIE_PX = 2;
/** L'arête survolée reste désignée tant qu'une autre n'est pas plus proche de cet écart (px). */
const EDGE_STICK_PX = 3;
/** Arête cachée cliquable à travers la pièce : elle cède la place à une arête visible jusqu'à cet écart (px). */
const EDGE_HIDDEN_PENALTY_PX = 8;
/** Contour sombre des surlignages d'arête : lisible sur une pièce claire comme sur une pièce foncée. */
const EDGE_CASING = '#10161f';
/** Cube de navigation : côté (px) et marge depuis le coin inférieur gauche. */
const VIEW_CUBE_SIZE = 176;
const VIEW_CUBE_MARGIN = 0;
const CLICK_MOVE_PX = 5;
/** Déplacement d'un doigt (px) au-delà duquel un appui devient un glisser. */
const TOUCH_DRAG_PX = 8;

function emptyInput(): ViewportInput {
  return { mode: 'model', parts: [], tool: null, sketches: [], session: null, selection: [], measure: null };
}

/** Arbres de sélection, un par maillage (les exemplaires d'une même pièce le partagent). */
const bvhCache = new WeakMap<MeshData, TriangleBvh>();
const edgeSphereCache = new WeakMap<MeshData, Float32Array>();

/** Sphère englobante de chaque arête d'un maillage (centre x, y, z puis rayon), dans son repère. */
function edgeSpheres(data: MeshData): Float32Array {
  let out = edgeSphereCache.get(data);
  if (out) return out;
  out = new Float32Array(4 * data.edges.length);
  const p = data.edgePositions;
  data.edges.forEach((edge, i) => {
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (let k = 3 * edge.start; k < 3 * (edge.start + edge.count); k++) {
      const v = p[k]!;
      if (v < lo[k % 3]!) lo[k % 3] = v;
      if (v > hi[k % 3]!) hi[k % 3] = v;
    }
    out![4 * i] = (lo[0]! + hi[0]!) / 2;
    out![4 * i + 1] = (lo[1]! + hi[1]!) / 2;
    out![4 * i + 2] = (lo[2]! + hi[2]!) / 2;
    out![4 * i + 3] = Math.hypot(hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!) / 2;
  });
  edgeSphereCache.set(data, out);
  return out;
}

export class Viewport {
  private readonly renderer: WebGLRenderer;
  private readonly labelRenderer: CSS2DRenderer;
  private readonly scene = new Scene();
  private readonly rig: CameraRig;
  private palette: ViewportPalette;
  private readonly grid: PlaneGrid;
  private readonly axes: AxesView;
  private readonly headlight = new DirectionalLight(0xffffff, 2.1);
  private readonly hemisphere = new HemisphereLight(0xffffff, 0x8899aa, 1.25);
  private readonly ambient = new AmbientLight(0xffffff, 0.25);
  private readonly partsGroup = new Group();
  private readonly overlayGroup = new Group();
  private readonly gizmo = new Gizmo();
  /** Glisser en cours d'une poignée du manipulateur. */
  private gizmoDrag: { handle: GizmoHandle; origin: Vector3; start: number; last: number; turns: number } | null = null;
  private readonly planesGroup = new Group();
  private readonly parts = new Map<Id, PartObject>();
  private tool: { key: string; object: PartObject } | null = null;
  private readonly sketchViews = new Map<string, { view: SketchView; signature: string }>();
  private readonly sessionView: SketchView;
  private sessionFrame: Frame3D | null = null;
  private sessionEntityCount = 0;
  private input: ViewportInput = emptyInput();
  private hoverOverlay: Object3D | null = null;
  /** Élément actuellement surligné au survol (« pièce:type:rang ») : inutile de le recréer. */
  private hoverOverlayKey: string | null = null;
  private selectionOverlays: Object3D[] = [];
  private measureObjects: Object3D[] = [];
  private traceObjects: Object3D[] = [];
  private traceKey = '';
  private markerObjects: Object3D[] = [];
  private bedObjects: Object3D[] = [];
  private bedKey = '';
  private assemblyDrag: { key: string; moved: boolean } | null = null;
  private planeMeshes: { plane: PlaneName; mesh: Mesh; label: CSS2DObject }[] = [];
  private hoverPlane: PlaneName | null = null;
  private readonly raycaster = new Raycaster();
  private needsRender = true;
  private frameHandle = 0;
  private width = 1;
  private height = 1;
  private down: { x: number; y: number; button: number; time: number } | null = null;
  /** Doigts posés sur la vue. */
  private readonly touchIds = new Set<number>();
  /** Plusieurs doigts posés depuis le dernier lever complet : c'est un geste de vue, pas un clic. */
  private multiTouch = false;
  /**
   * Esquisse au doigt : l'appui n'est transmis qu'une fois sûr qu'il ne s'agit pas d'un geste à deux
   * doigts (zoom, déplacement) : au lever pour un toucher, ou dès que le doigt glisse.
   */
  private touchPending: { id: number; start: PointerEvent; started: boolean } | null = null;
  private lastClick: { x: number; y: number; time: number } | null = null;
  private hoverPending: PointerEvent | null = null;
  /** Dernier survol à la souris : refait quand la pièce affichée change sous un pointeur immobile. */
  private lastHover: PointerEvent | null = null;
  /** Arête survolée (elle garde la main sur ses voisines : le clic prend celle qui est surlignée). */
  private hoverEdge: { partId: Id; index: number } | null = null;
  private pickTip: HTMLDivElement | null = null;
  private lastPixelSize = 0;
  private lastFitRequest = 0;
  private lastFrame: readonly number[] | null = null;
  private savedCamera: { position: Vector3; target: Vector3; up: Vector3; projection: Projection } | null = null;
  private readonly viewCube: ViewCube;
  /** Morceau du cube de navigation appuyé (clic en cours). */
  private cubeDown: ViewCubePiece | null = null;
  private readonly resizeObserver: ResizeObserver;
  private disposed = false;
  /** Éclairage « Rendu » (chargé à sa première utilisation) et son état dans la scène. */
  private studio: Studio | null = null;
  private studioLoading: Promise<Studio> | null = null;
  private studioAttached = false;
  /** Rendu hors écran en cours (export vidéo) : la boucle de rendu et le redimensionnement attendent. */
  private capture: { width: number; height: number; studio: boolean; background: StudioBackground; hidden: Object3D[]; camera: PerspectiveCamera | OrthographicCamera } | null = null;

  constructor(
    private readonly container: HTMLElement,
    private readonly events: ViewportEvents,
  ) {
    this.palette = readPalette(container);
    this.renderer = new WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: false });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.domElement.className = 'vp-canvas';
    this.renderer.domElement.setAttribute('role', 'img');
    this.renderer.domElement.setAttribute('aria-label', 'Vue 3D du modèle');
    container.appendChild(this.renderer.domElement);

    this.labelRenderer = new CSS2DRenderer();
    this.labelRenderer.domElement.className = 'vp-labels';
    this.labelRenderer.domElement.style.position = 'absolute';
    this.labelRenderer.domElement.style.inset = '0';
    this.labelRenderer.domElement.style.pointerEvents = 'none';
    container.appendChild(this.labelRenderer.domElement);

    this.rig = new CameraRig(this.renderer.domElement, () => this.onCameraChange());
    this.grid = new PlaneGrid(this.palette);
    this.axes = new AxesView(this.palette);
    this.sessionView = new SketchView(this.palette);

    this.scene.add(this.hemisphere, this.ambient);
    this.scene.add(this.headlight, this.headlight.target);
    this.scene.add(this.grid.group, this.axes.group, this.partsGroup, this.planesGroup, this.overlayGroup, this.sessionView.group, this.gizmo.group);
    this.buildOriginPlanes();
    this.viewCube = new ViewCube(this.palette);

    this.bindEvents();
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();
    this.rig.setStandardView('iso', null, false);
    this.loop();
  }

  // -------------------------------------------------------------------------
  // Boucle de rendu (à la demande)

  requestRender(): void {
    this.needsRender = true;
  }

  private loop = (): void => {
    if (this.disposed) return;
    this.frameHandle = requestAnimationFrame(this.loop);
    if (this.capture) return;
    const now = performance.now();
    const animating = this.rig.tick(now);
    this.stepResultAnimation(now);
    if (this.hoverPending) {
      const e = this.hoverPending;
      this.hoverPending = null;
      this.lastHover = e;
      this.updateHover(e);
    }
    if (!this.needsRender && !animating) return;
    this.needsRender = false;
    this.render();
    if (animating) this.events.onViewChange();
  };

  // ----- Mesures pour le moniteur de charge (voir app/perf.ts)

  /** Images récentes : instant et durée côté processeur (ms). */
  private frames: { at: number; ms: number }[] = [];
  private frameInfo = { triangles: 0, calls: 0 };
  /** Temps de la carte graphique (extension WebGL facultative) : requête en attente et dernier résultat. */
  private gpuQuery: { ext: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number }; pending: WebGLQuery | null; ms: number | null } | null | undefined;
  /** Vrai tant que le moniteur est ouvert : la mesure GPU n'est faite qu'à ce moment. */
  measureGpu = false;

  private gpuTimer(): NonNullable<Viewport['gpuQuery']> | null {
    if (this.gpuQuery === undefined) {
      const gl = this.renderer.getContext();
      const ext = 'createQuery' in gl ? (gl.getExtension('EXT_disjoint_timer_query_webgl2') as { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null) : null;
      this.gpuQuery = ext ? { ext, pending: null, ms: null } : null;
    }
    return this.gpuQuery;
  }

  /** Résultat d'une mesure GPU terminée (lu au tour suivant, sans attendre la carte). */
  private pollGpuTimer(): void {
    const t = this.gpuQuery;
    if (!t?.pending) return;
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    if (!gl.getQueryParameter(t.pending, gl.QUERY_RESULT_AVAILABLE)) return;
    if (!gl.getParameter(t.ext.GPU_DISJOINT_EXT)) t.ms = (gl.getQueryParameter(t.pending, gl.QUERY_RESULT) as number) / 1e6;
    gl.deleteQuery(t.pending);
    t.pending = null;
  }

  /** Mesures de la vue : images, triangles, appels de dessin, mémoire des maillages, temps GPU. */
  stats(): { lastFrameMs: number; maxFrameMs: number; framesLastSecond: number; triangles: number; drawCalls: number; gpuBytes: number; gpuMs: number | null } {
    const now = performance.now();
    this.frames = this.frames.filter((f) => now - f.at < 5000);
    // Géométries partagées comptées une fois.
    const seen = new Set<string>();
    let gpuBytes = 0;
    this.scene.traverse((o) => {
      const g = (o as { geometry?: { uuid: string; attributes: Record<string, { array: ArrayLike<number> & { byteLength: number } }>; index: { array: { byteLength: number } } | null } }).geometry;
      if (!g || seen.has(g.uuid)) return;
      seen.add(g.uuid);
      for (const a of Object.values(g.attributes)) gpuBytes += a.array.byteLength;
      if (g.index) gpuBytes += g.index.array.byteLength;
    });
    return {
      lastFrameMs: this.frames.at(-1)?.ms ?? 0,
      maxFrameMs: this.frames.reduce((m, f) => Math.max(m, f.ms), 0),
      framesLastSecond: this.frames.filter((f) => now - f.at < 1000).length,
      triangles: this.frameInfo.triangles,
      drawCalls: this.frameInfo.calls,
      gpuBytes,
      gpuMs: this.gpuQuery?.ms ?? null,
    };
  }

  private render(): void {
    const t0 = performance.now();
    const camera = this.rig.camera;
    if (this.input.gizmo) this.placeGizmo();
    this.headlight.position.copy(camera.position);
    this.headlight.target.position.copy(this.rig.target);
    this.updateGrid();
    this.renderer.setViewport(0, 0, this.width, this.height);
    this.renderer.setScissorTest(false);
    this.pollGpuTimer();
    const timer = this.measureGpu ? this.gpuTimer() : null;
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const query = timer && !timer.pending ? gl.createQuery() : null;
    if (timer && query) gl.beginQuery(timer.ext.TIME_ELAPSED_EXT, query);
    const studio = this.useStudio(this.input.displayStyle === 'render');
    // Vue nette (atelier Rendu) : ni axes ni leurs lettres.
    this.axes.group.visible = !(studio && this.input.bare);
    if (studio) {
      // Rendu : la grille laisse la place au sol qui reçoit les ombres.
      const grid = this.grid.group.visible;
      this.grid.group.visible = false;
      const size = this.renderer.getDrawingBufferSize(new Vector2());
      studio.configure(this.input.render ?? DEFAULT_RENDER);
      studio.render(camera, this.partsBounds(), size.x, size.y, this.sceneBackground());
      this.grid.group.visible = grid;
    } else this.renderer.render(this.scene, camera);
    if (timer && query) {
      gl.endQuery(timer.ext.TIME_ELAPSED_EXT);
      timer.pending = query;
    }
    this.frameInfo = { triangles: this.renderer.info.render.triangles, calls: this.renderer.info.render.calls };
    // Cube de navigation dans le coin inférieur gauche.
    const size = VIEW_CUBE_SIZE;
    this.viewCube.sync(camera.position.clone().sub(this.rig.target), camera.up);
    this.renderer.setScissorTest(true);
    this.renderer.setScissor(this.cubeLeft(), VIEW_CUBE_MARGIN, size, size);
    this.renderer.setViewport(this.cubeLeft(), VIEW_CUBE_MARGIN, size, size);
    this.renderer.clearDepth();
    // Sans effacer la couleur : le cube se dessine par-dessus la vue (transparent autour).
    const autoClear = this.renderer.autoClear;
    this.renderer.autoClear = false;
    this.renderer.render(this.viewCube.scene, this.viewCube.camera);
    this.renderer.autoClear = autoClear;
    this.renderer.setScissorTest(false);
    this.renderer.setViewport(0, 0, this.width, this.height);
    this.labelRenderer.render(this.scene, camera);
    this.frames.push({ at: performance.now(), ms: performance.now() - t0 });
    if (this.frames.length > 600) this.frames.splice(0, this.frames.length - 600);
  }

  private onCameraChange(): void {
    this.needsRender = true;
    const px = this.rig.pixelSize();
    if (this.input.mode === 'sketch' && Math.abs(px - this.lastPixelSize) > this.lastPixelSize * 0.02) {
      this.lastPixelSize = px;
      this.events.onSketchScale(px);
    }
    this.axes.setLength(Math.max(10, px * 90));
    this.events.onViewChange();
  }

  private updateGrid(): void {
    const px = this.rig.pixelSize();
    const frame = this.input.mode === 'sketch' && this.sessionFrame ? this.sessionFrame : originPlaneFrame('XY');
    const step = gridStepFor(px, this.input.mode === 'sketch' ? 14 : 18);
    const target = this.rig.target;
    const center = worldToFrame(frame, { x: target.x, y: target.y, z: target.z });
    // La grille est placée un demi-pixel derrière son plan : pas de conflit de profondeur avec
    // une face posée sur ce plan (ex. le dessous d'une plaque sur XY).
    const n = frame.normal;
    const back = px * 0.6;
    this.grid.update({ ...frame, origin: { x: frame.origin.x - n.x * back, y: frame.origin.y - n.y * back, z: frame.origin.z - n.z * back } }, step, center);
  }

  private resize(): void {
    if (this.capture) return;
    const rect = this.container.getBoundingClientRect();
    this.width = Math.max(1, Math.floor(rect.width));
    this.height = Math.max(1, Math.floor(rect.height));
    this.renderer.setSize(this.width, this.height, false);
    this.renderer.domElement.style.width = `${this.width}px`;
    this.renderer.domElement.style.height = `${this.height}px`;
    this.labelRenderer.setSize(this.width, this.height);
    this.rig.resize(this.width, this.height);
    const res = { width: this.width, height: this.height };
    this.sessionView.setResolution(res.width, res.height);
    for (const { view } of this.sketchViews.values()) view.setResolution(res.width, res.height);
    for (const part of this.parts.values()) part.setResolution(res.width, res.height);
    this.tool?.object.setResolution(res.width, res.height);
    for (const o of [...this.selectionOverlays, ...this.measureObjects, this.hoverOverlay]) {
      if (o instanceof LineSegments2) (o.material as { resolution: Vector2 }).resolution.set(res.width, res.height);
    }
    this.requestRender();
  }

  // -------------------------------------------------------------------------
  // Objets fixes

  private buildOriginPlanes(): void {
    // Couleur de chaque plan = couleur de l'axe qui lui est perpendiculaire (XY ↔ Z bleu…).
    const planes: { plane: PlaneName; text: string; color: string }[] = [
      { plane: 'XY', text: 'XY · dessus', color: this.palette.axisZ },
      { plane: 'XZ', text: 'XZ · face', color: this.palette.axisY },
      { plane: 'YZ', text: 'YZ · droite', color: this.palette.axisX },
    ];
    for (const { plane, text, color } of planes) {
      const frame = originPlaneFrame(plane);
      const mesh = new Mesh(
        new PlaneGeometry(1, 1),
        new MeshBasicMaterial({ color, transparent: true, opacity: 0.14, side: DoubleSide, depthWrite: false }),
      );
      mesh.matrixAutoUpdate = false;
      mesh.userData = { plane, frame };
      const outline = new LineSegments(
        new BufferGeometry().setAttribute(
          'position',
          new Float32BufferAttribute([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0, -0.5, 0.5, 0, -0.5, -0.5, 0], 3),
        ),
        new LineBasicMaterial({ color, transparent: true, opacity: 0.8 }),
      );
      mesh.add(outline);
      const el = document.createElement('span');
      el.className = 'vp-tag vp-tag-plane';
      el.textContent = text;
      el.style.color = color;
      el.style.borderColor = color;
      const label = new CSS2DObject(el);
      this.planesGroup.add(mesh, label);
      this.planeMeshes.push({ plane, mesh, label });
    }
    this.planesGroup.visible = false;
  }

  private layoutOriginPlanes(): void {
    const box = this.contentBounds();
    const size = box ? Math.max(30, box.getSize(new Vector3()).length() * 0.7) : 40;
    for (const { plane, mesh, label } of this.planeMeshes) {
      const frame = originPlaneFrame(plane);
      const m = frameMatrix(frame);
      m.scale(new Vector3(size, size, 1));
      // Les plans occupent le quart positif de chaque plan pour ne pas se masquer mutuellement.
      const offset = frameToWorld(frame, { x: size / 2, y: size / 2 });
      m.setPosition(offset.x, offset.y, offset.z);
      mesh.matrix.copy(m);
      mesh.matrixWorldNeedsUpdate = true;
      const at = frameToWorld(frame, { x: size * 0.5, y: size * 0.5 });
      label.position.set(at.x, at.y, at.z);
    }
  }

  // -------------------------------------------------------------------------
  // État affiché

  /** Curseur hors poignée ou pièce survolée : la croix en esquisse, la flèche ailleurs. */
  private baseCursor(): string {
    return this.input.mode === 'sketch' ? 'crosshair' : '';
  }

  setInput(input: ViewportInput): void {
    const prevMode = this.input.mode;
    this.input = input;
    // Entrée ou sortie d'esquisse : le curseur suit tout de suite (pas de main restée d'un survol).
    if (prevMode !== input.mode) this.renderer.domElement.style.cursor = this.baseCursor();
    this.rig.controls.zoomSpeed = input.zoomSpeed ?? 1;
    if (!this.gizmoDrag) this.placeGizmo();
    this.syncParts(input.parts);
    this.syncTool(input.tool);
    this.syncSketches(input.mode === 'sketch' ? [] : input.sketches);
    this.syncSession(input.session);
    this.syncSelection(input.selection);
    this.syncSpotlight(input.spotlight ?? null);
    this.syncSectionFaces(input.sectionFaces ?? []);
    this.syncMarkedFaces(input.markedFaces ?? []);
    this.syncResultMesh(input.resultMesh ?? null);
    this.syncPoints(input.points ?? []);
    this.syncAnchors(input.anchors ?? []);
    this.syncDatumPlanes(input.datumPlanes ?? [], input.datumAxes ?? []);
    this.syncBendLines(input.bendLines ?? []);
    this.syncImages(input.images ?? []);
    this.syncChosenEdges(input.chosenEdges ?? [], input.focusedEdges ?? []);
    this.syncHighlightMeshes(input.highlightMeshes ?? []);
    this.syncMeasure(input.measure);
    this.syncTrace(input.trace ?? null);
    this.syncMarkers(input.markers ?? []);
    this.syncBed(input.bed ?? null);
    if (input.mode !== prevMode) this.onModeChange(prevMode, input.mode);
    if (input.frame && this.lastFrame && input.frame.some((v, i) => Math.abs(v - this.lastFrame![i]!) > 1e-9)) {
      this.rig.reframe(new Matrix4().fromArray(input.frame as number[]).invert().multiply(new Matrix4().fromArray(this.lastFrame as number[])));
    }
    this.lastFrame = input.frame ?? null;
    if (input.fitRequest !== undefined && input.fitRequest !== this.lastFitRequest) {
      this.lastFitRequest = input.fitRequest;
      const bounds = this.contentBounds();
      if (bounds && input.mode !== 'sketch') this.rig.fit(bounds);
    }
    this.planesGroup.visible = input.mode === 'pick-support';
    if (this.planesGroup.visible) this.layoutOriginPlanes();
    this.requestRender();
  }

  private onModeChange(prev: ViewportMode, next: ViewportMode): void {
    const controls = this.rig.controls;
    if (next === 'sketch') {
      controls.enableRotate = false;
      controls.mouseButtons = { LEFT: null as unknown as MOUSE, MIDDLE: MOUSE.PAN, RIGHT: MOUSE.PAN };
      controls.touches = { ONE: null as unknown as TOUCH, TWO: TOUCH.DOLLY_PAN };
    } else {
      controls.enableRotate = true;
      controls.mouseButtons = { LEFT: MOUSE.ROTATE, MIDDLE: MOUSE.DOLLY, RIGHT: MOUSE.PAN };
      controls.touches = { ONE: TOUCH.ROTATE, TWO: TOUCH.DOLLY_PAN };
    }
    if (prev === 'sketch' && next !== 'sketch') this.restoreCamera();
    this.clearHover();
  }

  private syncParts(parts: ViewPartInput[]): void {
    const seen = new Set<Id>();
    for (const p of parts) {
      seen.add(p.partId);
      const existing = this.parts.get(p.partId);
      const style = this.input.displayStyle ?? 'shaded-edges';
      const edgeWidth = this.input.edgeWidth ?? 1;
      const signature = `${p.meshKey}|${p.color}|${p.opacity ?? 1}|${p.finish ?? ''}|${p.layers ?? ''}|${p.layerAxis?.join(',') ?? ''}|${p.appearance}|${style}|${edgeWidth}|${p.faceColors?.join(',') ?? ''}|${p.markings ? markingsKey(p.markings) : ''}|${p.xray ? 'x' : ''}|${p.seeThrough ? 't' : ''}|${p.pickEdges ? 'e' : ''}`;
      if (!p.mesh || !p.meshKey) {
        if (existing) {
          this.partsGroup.remove(existing.group);
          existing.dispose();
          this.parts.delete(p.partId);
        }
        continue;
      }
      if (!existing || existing.group.userData.signature !== signature) {
        if (existing) {
          this.partsGroup.remove(existing.group);
          existing.dispose();
        }
        const obj = new PartObject(p.partId, p.meshKey, p.mesh, p.color, p.appearance, this.palette, style, edgeWidth, p.opacity ?? 1, p.faceColors, p.markings, p.finish, p.layers, p.layerAxis, !!p.xray, !!p.seeThrough, !!p.pickEdges);
        obj.setResolution(this.width, this.height);
        // Pièce reconstruite : sa surbrillance de survol sera refaite au prochain mouvement.
        if (this.hoverOverlayKey?.startsWith(`${p.partId}:`)) {
          this.hoverOverlayKey = null;
          this.hoverEdge = null;
          // Choix d'arêtes : refaite tout de suite, les rangs des arêtes ont changé sous le pointeur.
          if (this.input.edgePicking === 'only') this.hoverPending ??= this.lastHover;
        }
        obj.group.userData.signature = signature;
        this.parts.set(p.partId, obj);
        this.partsGroup.add(obj.group);
      }
      const obj = this.parts.get(p.partId)!;
      obj.setVisible(p.visible);
      if (p.matrix) {
        obj.group.matrixAutoUpdate = false;
        obj.group.matrix.fromArray(p.matrix);
        obj.group.matrixWorldNeedsUpdate = true;
      } else if (!obj.group.matrixAutoUpdate) {
        obj.group.matrixAutoUpdate = true;
        obj.group.matrix.identity();
        obj.group.position.set(0, 0, 0);
        obj.group.matrixWorldNeedsUpdate = true;
      }
    }
    for (const [id, obj] of this.parts) {
      if (!seen.has(id)) {
        this.partsGroup.remove(obj.group);
        obj.dispose();
        this.parts.delete(id);
      }
    }
  }

  private syncTool(tool: ViewToolInput | null): void {
    if (this.tool && (!tool || tool.key !== this.tool.key)) {
      this.overlayGroup.remove(this.tool.object.group);
      this.tool.object.dispose();
      this.tool = null;
    }
    if (tool && !this.tool) {
      const object = new PartObject('tool', tool.key, tool.mesh, '#ffffff', tool.kind === 'add' ? 'tool-add' : 'tool-cut', this.palette, 'shaded-edges', this.input.edgeWidth ?? 1);
      object.setResolution(this.width, this.height);
      this.overlayGroup.add(object.group);
      this.tool = { key: tool.key, object };
    }
  }

  private syncSketches(sketches: (SketchRenderInput & { key: string })[]): void {
    const seen = new Set<string>();
    const px = this.rig.pixelSize();
    for (const s of sketches) {
      seen.add(s.key);
      const signature = JSON.stringify([s.frame, s.sketch.entities, s.highlightPoints, s.emphasis]);
      const existing = this.sketchViews.get(s.key);
      if (existing && existing.signature === signature) continue;
      const view = existing?.view ?? new SketchView(this.palette);
      if (!existing) this.scene.add(view.group);
      view.update(s, px, { width: this.width, height: this.height });
      this.sketchViews.set(s.key, { view, signature });
    }
    for (const [key, { view }] of this.sketchViews) {
      if (!seen.has(key)) {
        this.scene.remove(view.group);
        view.dispose();
        this.sketchViews.delete(key);
      }
    }
  }

  private syncSession(session: SketchRenderInput | null): void {
    if (!session) {
      this.sessionView.clear();
      this.sessionFrame = null;
      this.sessionEntityCount = 0;
      return;
    }
    const enteringSketch = !this.sessionFrame;
    this.sessionFrame = session.frame;
    if (enteringSketch) this.alignToSketch(session);
    else if (session.sketch.entities.length > this.sessionEntityCount) this.fitSketchIfOutside(session);
    this.sessionEntityCount = session.sketch.entities.length;
    const focused = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.constraint : undefined;
    this.sessionView.update(session, this.rig.pixelSize(), { width: this.width, height: this.height });
    if (focused) {
      const el = this.labelRenderer.domElement.querySelector<HTMLElement>(`[data-constraint="${focused}"]`);
      el?.focus({ preventScroll: true });
    }
  }

  /** Vue normale au plan de l'esquisse, en projection orthographique. */
  private alignToSketch(session: SketchRenderInput): void {
    const cam = this.rig.camera;
    this.savedCamera = {
      position: cam.position.clone(),
      target: this.rig.target.clone(),
      up: cam.up.clone(),
      projection: this.rig.projection,
    };
    this.rig.setProjection('orthographic');
    const f = session.frame;
    // Zone à montrer (« cadrer tout ») : le dessin et la pièce vue de face dans le plan de l'esquisse,
    // avec une marge ; sans rien à montrer, l'origine et la place pour dessiner à sa droite. Elle tient
    // dans la zone libre, qu'elle soit large ou haute.
    let lo: Vec2;
    let hi: Vec2;
    const seen: Vec2[] = session.sketch.entities.flatMap((e) => (e.type === 'point' ? [{ x: e.x, y: e.y }] : []));
    const box = this.contentBounds();
    if (box) {
      for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) seen.push(worldToFrame(f, { x, y, z }));
    }
    if (seen.length > 0) {
      const xs = seen.map((p) => p.x);
      const ys = seen.map((p) => p.y);
      const margin = Math.max(10, 0.15 * Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)));
      lo = { x: Math.min(...xs) - margin, y: Math.min(...ys) - margin };
      hi = { x: Math.max(...xs) + margin, y: Math.max(...ys) + margin };
    } else {
      const r = 55;
      lo = { x: -0.25 * r, y: -0.25 * r };
      hi = { x: 1.35 * r, y: 0.85 * r };
    }
    const center = { x: (lo.x + hi.x) / 2, y: (lo.y + hi.y) / 2 };
    const target = frameToWorld(f, center);
    const distance = this.rig.distanceToShow(hi.x - lo.x, hi.y - lo.y);
    this.rig.look(new Vector3(f.normal.x, f.normal.y, f.normal.z), new Vector3(f.yAxis.x, f.yAxis.y, f.yAxis.z), new Vector3(target.x, target.y, target.z), distance, true);
    this.lastPixelSize = 0;
  }

  /** Recadre l'esquisse si un nouvel élément sort de la vue (ex. rectangle tapé au clavier). */
  private fitSketchIfOutside(session: SketchRenderInput): void {
    const margin = 40;
    const outside = session.sketch.entities.some((e) => {
      if (e.type !== 'point') return false;
      const p = this.projectSketchPoint(session.frame, e);
      return p.x < margin || p.y < margin || p.x > this.width - margin || p.y > this.height - margin;
    });
    if (!outside) return;
    const saved = this.savedCamera;
    this.alignToSketch(session);
    this.savedCamera = saved;
  }

  /** Revient à la vue normale de l'esquisse en cours (bouton « Vue normale »). */
  lookAtSketch(): void {
    if (!this.sessionFrame || this.input.mode !== 'sketch' || !this.input.session) return;
    const saved = this.savedCamera;
    this.alignToSketch(this.input.session);
    this.savedCamera = saved;
  }

  private restoreCamera(): void {
    const saved = this.savedCamera;
    this.savedCamera = null;
    if (!saved) return;
    this.rig.setProjection(saved.projection);
    const dir = saved.position.clone().sub(saved.target);
    this.rig.look(dir, saved.up, saved.target, dir.length(), true);
  }

  /** Sélection affichée : sa clé, les pièces qu'elle touche, et la pièce de chaque surlignage. */
  private selectionKey = '';
  private selectionParts: (PartObject | undefined)[] = [];
  private selectionMaterials: Material[] = [];
  private overlayPart = new Map<Object3D, PartObject>();

  /**
   * Surlignage de la sélection. Une pièce choisie entière désigne toutes ses arêtes : elles forment
   * un seul trait par pièce, avec une seule matière pour toute la sélection (et non un objet et une
   * matière par arête, qui coûtaient cher à chaque clic sur un assemblage). Même sélection sur les
   * mêmes pièces : rien n'est reconstruit, les surlignages suivent seulement la place des pièces.
   */
  private syncSelection(selection: ViewSelection[]): void {
    const key = `${this.palette.selection}#${selection.map((s) => `${s.partId}:${s.kind}:${s.index}`).join('|')}`;
    const ids = [...new Set(selection.map((s) => s.partId))];
    const parts = ids.map((id) => this.parts.get(id));
    if (key === this.selectionKey && parts.length === this.selectionParts.length && parts.every((p, i) => p === this.selectionParts[i])) {
      for (const o of this.selectionOverlays) {
        const part = this.overlayPart.get(o);
        if (part) this.placeOverlay(o, part);
      }
      return;
    }
    for (const o of this.selectionOverlays) {
      o.parent?.remove(o);
      // La géométrie d'une face partage les attributs du maillage de la pièce : seul le trait a la sienne.
      if (o instanceof LineSegments2) o.geometry.dispose();
    }
    for (const m of this.selectionMaterials) m.dispose();
    this.selectionOverlays = [];
    this.selectionMaterials = [];
    this.overlayPart.clear();
    this.selectionKey = key;
    this.selectionParts = parts;
    if (selection.length === 0) return;
    const hatch = hatchMaterial(this.palette.selection, 0.8);
    const line = this.resolved(fatLineMaterial(this.palette.selection, 4, { depthTest: false }));
    this.selectionMaterials = [hatch, line];
    ids.forEach((id, i) => {
      const part = parts[i];
      if (!part) return;
      const mine = selection.filter((s) => s.partId === id);
      const overlays = [
        ...mine.filter((s) => s.kind === 'face').map((s) => part.faceOverlay(s.index, hatch)),
        part.edgesOverlay(
          mine.filter((s) => s.kind === 'edge').map((s) => s.index),
          line,
        ),
      ];
      for (const overlay of overlays) {
        if (!overlay) continue;
        this.placeOverlay(overlay, part);
        this.overlayGroup.add(overlay);
        this.selectionOverlays.push(overlay);
        this.overlayPart.set(overlay, part);
      }
    });
  }

  private spotlightPart: PartObject | null = null;
  private spotlightObjects: (Mesh | LineSegments2)[] = [];

  /**
   * Silhouette de la pièce survolée : ses faces en teinte vive translucide et ses arêtes épaisses,
   * dessinées par-dessus tout (sans test de profondeur). Elles réutilisent la géométrie de la pièce :
   * rien n'est recalculé, seules deux matières sont créées.
   */
  private syncSpotlight(partId: string | null): void {
    const part = partId ? (this.parts.get(partId) ?? null) : null;
    if (part === this.spotlightPart) return;
    for (const o of this.spotlightObjects) {
      o.parent?.remove(o);
      (o.material as Material).dispose();
    }
    this.spotlightObjects = [];
    this.spotlightPart = part;
    if (!part || !part.group.visible) return;
    const fill = new Mesh(part.faces.geometry, new MeshBasicMaterial({ color: this.palette.hover, transparent: true, opacity: 0.35, depthTest: false, depthWrite: false }));
    fill.renderOrder = 30;
    const outline = new LineSegments2(part.edges.geometry, this.resolved(fatLineMaterial(this.palette.hover, 2.5, { depthTest: false })));
    outline.renderOrder = 31;
    for (const o of [fill, outline]) {
      this.placeOverlay(o, part);
      this.overlayGroup.add(o);
      this.spotlightObjects.push(o);
    }
  }

  private highlightObjects: Object3D[] = [];
  private highlightKey = '';

  private syncHighlightMeshes(items: { key: string; mesh: MeshData }[]): void {
    const key = items.map((i) => i.key).join('|');
    if (key === this.highlightKey) return;
    this.highlightKey = key;
    for (const o of this.highlightObjects) {
      o.parent?.remove(o);
      if (o instanceof Mesh) {
        o.geometry.dispose();
        (o.material as Material).dispose();
      }
    }
    this.highlightObjects = [];
    for (const item of items) {
      const geometry = new BufferGeometry();
      geometry.setAttribute('position', new Float32BufferAttribute(item.mesh.positions, 3));
      geometry.setIndex(Array.from(item.mesh.indices));
      const material = new MeshBasicMaterial({ color: this.palette.previewCut, transparent: true, opacity: 0.6, depthTest: false, side: DoubleSide });
      const mesh = new Mesh(geometry, material);
      mesh.renderOrder = 45;
      this.overlayGroup.add(mesh);
      this.highlightObjects.push(mesh);
    }
    this.requestRender();
  }

  private pointObjects: Object3D[] = [];
  private pointsKey = '';

  /** Symbole du centre de gravité : cercle à quartiers, visible à travers la pièce. */
  private anchorObjects: Object3D[] = [];
  private anchorsKey = '';

  /** Pastilles cliquables posées sur les points d'accroche (au-dessus des pièces). */
  private syncAnchors(anchors: NonNullable<ViewportInput['anchors']>): void {
    const key = JSON.stringify(anchors);
    if (key === this.anchorsKey) return;
    this.anchorsKey = key;
    for (const o of this.anchorObjects) this.disposeOverlay(o);
    this.anchorObjects = [];
    for (const a of anchors) {
      const el = document.createElement('button');
      el.type = 'button';
      el.className = a.active ? 'vp-joint-anchor is-active' : 'vp-joint-anchor';
      el.dataset.anchor = a.key;
      el.title = a.title;
      el.setAttribute('aria-label', a.title);
      const o = new CSS2DObject(el);
      o.position.set(a.at.x, a.at.y, a.at.z);
      this.overlayGroup.add(o);
      this.anchorObjects.push(o);
    }
    this.requestRender();
  }

  private syncPoints(points: { at: Vec3; label: string }[]): void {
    const key = JSON.stringify(points);
    if (key === this.pointsKey) return;
    this.pointsKey = key;
    for (const o of this.pointObjects) this.disposeOverlay(o);
    this.pointObjects = [];
    for (const p of points) {
      const el = document.createElement('span');
      el.className = 'vp-centroid';
      el.setAttribute('aria-hidden', 'true');
      const tag = document.createElement('span');
      tag.className = 'vp-tag vp-tag-centroid';
      tag.textContent = p.label;
      const symbol = new CSS2DObject(el);
      symbol.position.set(p.at.x, p.at.y, p.at.z);
      const label = new CSS2DObject(tag);
      label.position.set(p.at.x, p.at.y, p.at.z);
      this.overlayGroup.add(symbol, label);
      this.pointObjects.push(symbol, label);
    }
    this.requestRender();
  }

  private datumObjects: Object3D[] = [];
  private datumKey = '';
  private imageObjects = new Map<string, { mesh: Mesh; source: CanvasImageSource }>();

  /** Images de référence : un rectangle texturé, translucide, sous les esquisses. */
  private syncImages(images: NonNullable<ViewportInput['images']>): void {
    const wanted = new Set(images.map((i) => i.key));
    for (const [key, entry] of this.imageObjects) {
      if (wanted.has(key)) continue;
      entry.mesh.parent?.remove(entry.mesh);
      entry.mesh.geometry.dispose();
      const m = entry.mesh.material as MeshBasicMaterial;
      m.map?.dispose();
      m.dispose();
      this.imageObjects.delete(key);
      this.needsRender = true;
    }
    for (const img of images) {
      const known = this.imageObjects.get(img.key);
      if (known && known.source === img.source) continue;
      if (known) {
        known.mesh.parent?.remove(known.mesh);
        known.mesh.geometry.dispose();
        const m = known.mesh.material as MeshBasicMaterial;
        m.map?.dispose();
        m.dispose();
      }
      const texture = new Texture(img.source as TexImageSource);
      texture.colorSpace = SRGBColorSpace;
      texture.needsUpdate = true;
      const mesh = new Mesh(
        new PlaneGeometry(1, 1),
        new MeshBasicMaterial({ map: texture, transparent: true, opacity: img.opacity, side: DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }),
      );
      mesh.matrixAutoUpdate = false;
      const a = (img.rotation * Math.PI) / 180;
      const local = new Matrix4()
        .makeTranslation(img.center.x, img.center.y, 0)
        .multiply(new Matrix4().makeRotationZ(a))
        .multiply(new Matrix4().makeScale(img.width * (img.mirror ? -1 : 1), img.height, 1));
      mesh.matrix.copy(frameMatrix(img.frame).multiply(local));
      mesh.matrixWorldNeedsUpdate = true;
      mesh.renderOrder = -1;
      this.overlayGroup.add(mesh);
      this.imageObjects.set(img.key, { mesh, source: img.source });
      this.needsRender = true;
    }
  }

  private bendObjects: Object3D[] = [];
  private bendKey = '';

  /** Lignes de pli d'une tôle dépliée : tirets verts, angle du pli en étiquette. */
  private syncBendLines(lines: NonNullable<ViewportInput['bendLines']>): void {
    const key = JSON.stringify(lines);
    if (key === this.bendKey) return;
    this.bendKey = key;
    for (const o of this.bendObjects) {
      o.parent?.remove(o);
      if (o instanceof LineSegments) {
        o.geometry.dispose();
        (o.material as Material).dispose();
      }
    }
    this.bendObjects = [];
    for (const l of lines) {
      const len = Math.hypot(l.b.x - l.a.x, l.b.y - l.a.y, l.b.z - l.a.z);
      const line = new LineSegments(
        new BufferGeometry().setAttribute('position', new Float32BufferAttribute([l.a.x, l.a.y, l.a.z, l.b.x, l.b.y, l.b.z], 3)),
        new LineDashedMaterial({ color: this.palette.axisY, dashSize: Math.max(0.8, len / 30), gapSize: Math.max(0.5, len / 60), depthTest: false }),
      );
      line.computeLineDistances();
      line.renderOrder = 4;
      this.overlayGroup.add(line);
      this.bendObjects.push(line);
      if (l.label) {
        const el = document.createElement('span');
        el.className = 'vp-tag vp-tag-bend';
        el.textContent = l.label;
        const tag = new CSS2DObject(el);
        tag.position.set((l.a.x + l.b.x) / 2, (l.a.y + l.b.y) / 2, (l.a.z + l.b.z) / 2);
        this.overlayGroup.add(tag);
        this.bendObjects.push(tag);
      }
    }
    this.needsRender = true;
  }

  /**
   * Plans de construction : un carré translucide centré sur la projection du milieu de la pièce,
   * à la taille de la pièce, avec son nom.
   */
  private syncDatumPlanes(planes: NonNullable<ViewportInput['datumPlanes']>, axes: NonNullable<ViewportInput['datumAxes']>): void {
    const box = this.partsBounds();
    const center = box ? box.getCenter(new Vector3()) : new Vector3();
    const size = box ? Math.max(30, box.getSize(new Vector3()).length() * 0.8) : 40;
    const key = JSON.stringify([planes, axes, center.toArray().map((v) => Math.round(v)), Math.round(size)]);
    if (key === this.datumKey) return;
    this.datumKey = key;
    for (const o of this.datumObjects) {
      o.parent?.remove(o);
      o.traverse((x) => {
        if (x instanceof Mesh || x instanceof LineSegments) {
          x.geometry.dispose();
          (x.material as Material).dispose();
        }
      });
    }
    this.datumObjects = [];
    for (const p of planes) {
      const color = p.active ? this.palette.selection : this.palette.axisZ;
      const mesh = new Mesh(new PlaneGeometry(1, 1), new MeshBasicMaterial({ color, transparent: true, opacity: p.active ? 0.22 : 0.1, side: DoubleSide, depthWrite: false }));
      mesh.matrixAutoUpdate = false;
      const outline = new LineSegments(
        new BufferGeometry().setAttribute(
          'position',
          new Float32BufferAttribute([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0, -0.5, 0.5, 0, -0.5, -0.5, 0], 3),
        ),
        new LineBasicMaterial({ color, transparent: true, opacity: 0.9 }),
      );
      mesh.add(outline);
      // Centre : le milieu de la pièce ramené sur le plan.
      const local = worldToFrame(p.frame, { x: center.x, y: center.y, z: center.z });
      const at = frameToWorld(p.frame, local);
      const m = frameMatrix(p.frame);
      m.scale(new Vector3(size, size, 1));
      m.setPosition(at.x, at.y, at.z);
      mesh.matrix.copy(m);
      mesh.matrixWorldNeedsUpdate = true;
      mesh.renderOrder = 2;
      const el = document.createElement('span');
      el.className = 'vp-tag vp-tag-plane vp-tag-datum';
      el.textContent = p.label;
      el.style.color = color;
      el.style.borderColor = color;
      const label = new CSS2DObject(el);
      const corner = frameToWorld(p.frame, { x: local.x + size / 2, y: local.y + size / 2 });
      label.position.set(corner.x, corner.y, corner.z);
      this.overlayGroup.add(mesh, label);
      this.datumObjects.push(mesh, label);
    }
    for (const a of axes) {
      const color = a.active ? this.palette.selection : this.palette.axisZ;
      // Segment centré sur le point de l'axe le plus proche du milieu de la pièce.
      const t = (center.x - a.point.x) * a.dir.x + (center.y - a.point.y) * a.dir.y + (center.z - a.point.z) * a.dir.z;
      const mid = new Vector3(a.point.x + a.dir.x * t, a.point.y + a.dir.y * t, a.point.z + a.dir.z * t);
      const d = new Vector3(a.dir.x, a.dir.y, a.dir.z).multiplyScalar(size * 0.6);
      const p1 = mid.clone().sub(d);
      const p2 = mid.clone().add(d);
      const line = new LineSegments(
        new BufferGeometry().setAttribute('position', new Float32BufferAttribute([p1.x, p1.y, p1.z, p2.x, p2.y, p2.z], 3)),
        new LineDashedMaterial({ color, dashSize: size * 0.06, gapSize: size * 0.025, transparent: true, opacity: 0.95 }),
      );
      line.computeLineDistances();
      line.renderOrder = 3;
      const el = document.createElement('span');
      el.className = 'vp-tag vp-tag-plane vp-tag-datum';
      el.textContent = a.label;
      el.style.color = color;
      el.style.borderColor = color;
      const label = new CSS2DObject(el);
      label.position.copy(p2);
      this.overlayGroup.add(line, label);
      this.datumObjects.push(line, label);
    }
    this.requestRender();
  }

  private sectionOverlays: Object3D[] = [];
  private sectionKey = '';

  /** Faces de coupe de la vue en coupe, hachurées comme sur un dessin technique. */
  private syncSectionFaces(faces: ViewSelection[]): void {
    const key = faces.map((f) => `${f.partId}:${f.index}`).join('|') + `|${Array.from(this.parts.values()).map((p) => p.meshKey).join(',')}`;
    if (key === this.sectionKey) return;
    this.sectionKey = key;
    for (const o of this.sectionOverlays) this.disposeOverlay(o);
    this.sectionOverlays = [];
    for (const f of faces) {
      const part = this.parts.get(f.partId);
      const overlay = part?.faceOverlay(f.index, hatchMaterial(this.palette.previewCut, 0.75));
      if (overlay && part) {
        this.placeOverlay(overlay, part);
        this.overlayGroup.add(overlay);
        this.sectionOverlays.push(overlay);
      }
    }
  }

  private markedOverlays: Object3D[] = [];
  private markedKey = '';

  private syncMarkedFaces(faces: NonNullable<ViewportInput['markedFaces']>): void {
    const key = faces.map((f) => `${f.partId}:${f.index}:${f.role}`).join('|') + `|${Array.from(this.parts.values()).map((p) => p.meshKey).join(',')}`;
    if (key === this.markedKey) return;
    this.markedKey = key;
    for (const o of this.markedOverlays) this.disposeOverlay(o);
    this.markedOverlays = [];
    for (const f of faces) {
      const part = this.parts.get(f.partId);
      const overlay = part?.faceOverlay(f.index, hatchMaterial(f.role === 'fixed' ? this.palette.axisZ : f.role === 'keep' ? this.palette.axisY : this.palette.selection, 0.8));
      if (overlay && part) {
        this.placeOverlay(overlay, part);
        this.overlayGroup.add(overlay);
        this.markedOverlays.push(overlay);
      }
    }
  }

  private resultObject: Mesh | null = null;
  private resultKey = '';

  /** Résultat de simulation : maillage coloré par sommet (non cliquable). */
  private syncResultMesh(result: ViewportInput['resultMesh'] | null): void {
    const key = result?.key ?? '';
    if (key === this.resultKey) return;
    this.resultKey = key;
    this.resultAnimation = null;
    if (this.resultObject) {
      this.resultObject.parent?.remove(this.resultObject);
      this.resultObject.geometry.dispose();
      (this.resultObject.material as Material).dispose();
      this.resultObject = null;
    }
    if (!result) return;
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(result.positions, 3));
    geometry.setAttribute('color', new Float32BufferAttribute(result.colors, 3));
    geometry.setIndex(Array.from(result.indices));
    geometry.computeVertexNormals();
    const mesh = new Mesh(geometry, new MeshStandardMaterial({ vertexColors: true, roughness: 0.7, metalness: 0, side: DoubleSide }));
    mesh.renderOrder = 2;
    this.overlayGroup.add(mesh);
    this.resultObject = mesh;
    // Les normales restent celles de la déformée complète : les recalculer à chaque image coûterait
    // cher pour une différence à peine visible.
    if (result.animation) this.resultAnimation = { ...result.animation, start: performance.now() };
  }

  /** Animation de la déformée (aller-retour). */
  private resultAnimation: { base: Float32Array; displacement: Float32Array; scale: number; start: number } | null = null;

  private stepResultAnimation(now: number): void {
    const anim = this.resultAnimation;
    const attr = this.resultObject?.geometry.getAttribute('position');
    if (!anim || !attr) return;
    const f = (anim.scale * (1 - Math.cos(((now - anim.start) / RESULT_PERIOD_MS) * 2 * Math.PI))) / 2;
    const out = attr.array as Float32Array;
    for (let k = 0; k < out.length; k++) out[k] = anim.base[k]! + f * anim.displacement[k]!;
    attr.needsUpdate = true;
    this.needsRender = true;
  }

  /** Contour du plateau d'impression (et un quadrillage tous les 10 mm). */
  private syncBed(bed: { x: number; y: number } | null): void {
    const key = bed ? `${bed.x}x${bed.y}` : '';
    if (key === this.bedKey) return;
    this.bedKey = key;
    for (const o of this.bedObjects) this.disposeOverlay(o);
    this.bedObjects = [];
    if (!bed) return;
    const outline = [0, 0, 0, bed.x, 0, 0, bed.x, 0, 0, bed.x, bed.y, 0, bed.x, bed.y, 0, 0, bed.y, 0, 0, bed.y, 0, 0, 0, 0];
    const grid: number[] = [];
    for (let x = 10; x < bed.x; x += 10) grid.push(x, 0, 0, x, bed.y, 0);
    for (let y = 10; y < bed.y; y += 10) grid.push(0, y, 0, bed.x, y, 0);
    for (const [pts, color, width] of [
      [grid, this.palette.gridMajor, 1],
      [outline, this.palette.selection, 3],
    ] as const) {
      const geometry = new LineSegmentsGeometry();
      geometry.setPositions(pts as number[]);
      const line = new LineSegments2(geometry, this.resolved(fatLineMaterial(color, width)));
      line.renderOrder = 5;
      this.overlayGroup.add(line);
      this.bedObjects.push(line);
    }
  }

  /** Repères de liaison : axe (flèche) et petit anneau autour de l'origine. */
  private syncMarkers(markers: ViewMarker[]): void {
    for (const o of this.markerObjects) this.disposeOverlay(o);
    this.markerObjects = [];
    for (const m of markers) {
      const z = new Vector3(m.axis.x, m.axis.y, m.axis.z).normalize();
      const o = new Vector3(m.origin.x, m.origin.y, m.origin.z);
      const tip = o.clone().addScaledVector(z, 18);
      const ref = Math.abs(z.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
      const u = new Vector3().crossVectors(z, ref).normalize();
      const v = new Vector3().crossVectors(z, u);
      const pts: number[] = [o.x, o.y, o.z, tip.x, tip.y, tip.z];
      // Pointe de flèche.
      for (const side of [u, v]) {
        for (const sgn of [1, -1]) {
          const b = tip.clone().addScaledVector(z, -4).addScaledVector(side, 2 * sgn);
          pts.push(tip.x, tip.y, tip.z, b.x, b.y, b.z);
        }
      }
      // Anneau de rayon 4 mm.
      const n = 24;
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2;
        const b = ((i + 1) / n) * Math.PI * 2;
        const p1 = o.clone().addScaledVector(u, 4 * Math.cos(a)).addScaledVector(v, 4 * Math.sin(a));
        const p2 = o.clone().addScaledVector(u, 4 * Math.cos(b)).addScaledVector(v, 4 * Math.sin(b));
        pts.push(p1.x, p1.y, p1.z, p2.x, p2.y, p2.z);
      }
      const geometry = new LineSegmentsGeometry();
      geometry.setPositions(pts);
      const color = m.role === 'base' ? this.palette.selection : this.palette.hover;
      const line = new LineSegments2(geometry, this.resolved(fatLineMaterial(color, m.preview ? 2 : 3, { depthTest: false })));
      line.renderOrder = 41;
      this.overlayGroup.add(line);
      this.markerObjects.push(line);
      if (m.label) {
        const el = document.createElement('span');
        el.className = `vp-tag vp-tag-marker${m.role === 'base' ? ' is-base' : ''}`;
        el.textContent = m.label;
        const label = new CSS2DObject(el);
        label.position.copy(tip);
        this.overlayGroup.add(label);
        this.markerObjects.push(label);
      }
    }
  }

  private chosenEdgeObject: LineSegments2 | null = null;
  private focusedEdgeObject: LineSegments2 | null = null;
  private chosenEdgeKey = '';

  /**
   * Arêtes choisies de l'opération en cours, en épais, couleur de sélection, toujours visibles ;
   * celle repérée depuis le panneau par-dessus, plus épaisse, couleur de survol.
   */
  private syncChosenEdges(edges: NonNullable<ViewportInput['chosenEdges']>, focused: NonNullable<ViewportInput['focusedEdges']>): void {
    const key = JSON.stringify([edges, focused]);
    if (key === this.chosenEdgeKey) return;
    this.chosenEdgeKey = key;
    // Arête ajoutée ou retirée sous un pointeur immobile : le surlignage dit tout de suite l'effet du clic suivant.
    if (this.lastHover && !this.hoverPending) this.hoverPending = this.lastHover;
    for (const o of [this.chosenEdgeObject, this.focusedEdgeObject]) if (o) this.disposeOverlay(o);
    this.chosenEdgeObject = null;
    this.focusedEdgeObject = null;
    const draw = (segments: { a: Vec3; b: Vec3 }[], color: string, width: number, order: number): LineSegments2 | null => {
      if (!segments.length) return null;
      const geometry = new LineSegmentsGeometry();
      geometry.setPositions(segments.flatMap((e) => [e.a.x, e.a.y, e.a.z, e.b.x, e.b.y, e.b.z]));
      const material = this.resolved(fatLineMaterial(color, width, { depthTest: false }));
      // Passe transparente : l'aperçu de l'opération (translucide) est dessiné dans cette passe,
      // après les objets opaques ; sans cela il recouvre les arêtes qui passent devant la pièce.
      material.transparent = true;
      const line = new LineSegments2(geometry, material);
      line.renderOrder = order;
      this.overlayGroup.add(line);
      return line;
    };
    this.chosenEdgeObject = draw(edges, this.palette.selection, 5, 39);
    this.focusedEdgeObject = draw(focused, this.palette.hover, 8, 40);
    this.needsRender = true;
  }

  private syncMeasure(measure: ViewportInput['measure']): void {
    for (const o of this.measureObjects) this.disposeOverlay(o);
    this.measureObjects = [];
    if (!measure) return;
    const geometry = new LineSegmentsGeometry();
    geometry.setPositions([measure.a.x, measure.a.y, measure.a.z, measure.b.x, measure.b.y, measure.b.z]);
    const line = new LineSegments2(geometry, this.resolved(fatLineMaterial(this.palette.selection, 3, { depthTest: false })));
    line.renderOrder = 40;
    const el = document.createElement('span');
    el.className = 'vp-tag vp-tag-measure';
    el.textContent = measure.label;
    const label = new CSS2DObject(el);
    label.position.set((measure.a.x + measure.b.x) / 2, (measure.a.y + measure.b.y) / 2, (measure.a.z + measure.b.z) / 2);
    this.overlayGroup.add(line, label);
    this.measureObjects.push(line, label);
  }

  private syncTrace(trace: ViewportInput['trace']): void {
    const key = trace ? `${trace.points.length}|${trace.points[0]?.x},${trace.points[0]?.y},${trace.points[trace.points.length - 1]?.x},${trace.points[trace.points.length - 1]?.z}|${trace.at?.x},${trace.at?.y},${trace.at?.z}` : '';
    if (key === this.traceKey) return;
    this.traceKey = key;
    for (const o of this.traceObjects) this.disposeOverlay(o);
    this.traceObjects = [];
    if (!trace || trace.points.length < 2) return;
    const positions: number[] = [];
    for (let i = 0; i + 1 < trace.points.length; i++) {
      const a = trace.points[i]!;
      const b = trace.points[i + 1]!;
      positions.push(a.x, a.y, a.z, b.x, b.y, b.z);
    }
    const geometry = new LineSegmentsGeometry();
    geometry.setPositions(positions);
    const line = new LineSegments2(geometry, this.resolved(fatLineMaterial(this.palette.selection, 2.5, { depthTest: false })));
    line.renderOrder = 39;
    this.overlayGroup.add(line);
    this.traceObjects.push(line);
    if (trace.at) {
      const el = document.createElement('span');
      el.className = 'vp-trace-dot';
      const dot = new CSS2DObject(el);
      dot.position.set(trace.at.x, trace.at.y, trace.at.z);
      this.overlayGroup.add(dot);
      this.traceObjects.push(dot);
    }
    this.requestRender();
  }

  private resolved<T extends { resolution: Vector2 }>(m: T): T {
    m.resolution.set(this.width, this.height);
    return m;
  }

  private disposeOverlay(o: Object3D): void {
    o.parent?.remove(o);
    if (o instanceof Mesh || o instanceof LineSegments2) {
      // La géométrie d'une face partage les attributs du maillage de la pièce : seul l'index est propre.
      if (o instanceof LineSegments2) o.geometry.dispose();
      (o.material as Material).dispose();
      // Bord sombre d'un surlignage d'arête : même géométrie, son propre matériau.
      for (const child of o.children) if (child instanceof LineSegments2) child.material.dispose();
    }
  }

  // -------------------------------------------------------------------------
  // ----- Éclairage « Rendu »

  /** Éclairage studio voulu : chargé à la demande (null tant qu'il ne l'est pas), mis ou retiré de la scène. */
  private useStudio(on: boolean): Studio | null {
    if (on && !this.studio) {
      void this.loadStudio().then(() => this.requestRender());
      return null;
    }
    if (this.studio && on !== this.studioAttached) this.attachStudio(on);
    return on ? this.studio : null;
  }

  /** Fond de la scène de rendu : celui de la vue, une couleur ou un dégradé. */
  sceneBackground(): StudioBackground {
    const r = this.input.render ?? DEFAULT_RENDER;
    if (r.background === 'color') return r.backgroundColor;
    if (r.background === 'gradient') return { top: r.backgroundColor, bottom: r.backgroundBottom };
    return { top: this.palette.background, bottom: this.palette.backgroundBottom };
  }

  /** Éclairage studio mis en place (ou retiré) ; l'éclairage habituel s'efface devant l'environnement. */
  private attachStudio(on: boolean): void {
    this.studio?.attach(on);
    this.studioAttached = on;
    this.hemisphere.intensity = on ? 0.4 : 1.25;
    this.ambient.intensity = on ? 0 : 0.25;
    this.headlight.intensity = on ? 0.6 : 2.1;
  }

  /** Boîte des pièces visibles, telles que placées par la dernière entrée. */
  modelBounds(): { min: Vec3; max: Vec3 } | null {
    const box = this.partsBounds();
    return box ? { min: { x: box.min.x, y: box.min.y, z: box.min.z }, max: { x: box.max.x, y: box.max.y, z: box.max.z } } : null;
  }

  private loadStudio(): Promise<Studio> {
    this.studioLoading ??= import('./studio').then((m) => {
      if (!this.studio) this.studio = new m.Studio(this.renderer, this.scene, this.rig.camera);
      return this.studio;
    });
    return this.studioLoading;
  }

  // ----- Rendu hors écran (export vidéo)

  /**
   * Prépare des rendus de `width` × `height` pixels, cadrés comme la vue (caméra copiée, sans le
   * décalage des panneaux), sans grille, axes, repères, sélection ni cube. La vue à l'écran est
   * figée jusqu'à `endCapture`.
   */
  async beginCapture(options: { width: number; height: number; studio: boolean; background: StudioBackground; fit?: { min: Vec3; max: Vec3; sphere: boolean } | null }): Promise<void> {
    await this.loadStudio();
    const source = this.rig.camera;
    const camera = source.clone();
    camera.clearViewOffset();
    const aspect = options.width / options.height;
    if ((camera as PerspectiveCamera).isPerspectiveCamera) (camera as PerspectiveCamera).aspect = aspect;
    else {
      const o = camera as OrthographicCamera;
      const half = (o.top - o.bottom) / 2 / o.zoom;
      Object.assign(o, { top: half, bottom: -half, left: -half * aspect, right: half * aspect, zoom: 1 });
    }
    camera.updateProjectionMatrix();
    camera.userData.orbit = { position: source.position.clone(), up: source.up.clone(), target: this.rig.target.clone() };
    const hidden = [this.grid.group, this.axes.group, this.planesGroup, this.overlayGroup, this.sessionView.group, this.gizmo.group, ...[...this.sketchViews.values()].map((v) => v.view.group)].filter((g) => g.visible);
    for (const g of hidden) g.visible = false;
    this.capture = { ...options, hidden, camera };
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(options.width, options.height, false);
    this.renderer.setScissorTest(false);
    this.renderer.setViewport(0, 0, options.width, options.height);
    for (const part of this.parts.values()) part.setResolution(options.width, options.height);
    this.attachStudio(options.studio);
    this.studio!.configure(this.input.render ?? DEFAULT_RENDER);
    if (options.fit) this.fitCaptureCamera(camera, options.fit, options.width / options.height);
  }

  /**
   * Cadre la caméra de capture dans la direction de la vue. `sphere` : sur la sphère qui contient
   * la boîte (le mécanisme reste dans l'image quand la caméra tourne autour) ; sinon au plus près
   * de la boîte vue de face.
   */
  private fitCaptureCamera(camera: PerspectiveCamera | OrthographicCamera, fit: { min: Vec3; max: Vec3; sphere: boolean }, aspect: number): void {
    const o = camera.userData.orbit as { position: Vector3; up: Vector3; target: Vector3 };
    const box = new Box3(new Vector3(fit.min.x, fit.min.y, fit.min.z), new Vector3(fit.max.x, fit.max.y, fit.max.z));
    let center = box.getCenter(new Vector3());
    const dir = o.position.clone().sub(o.target).normalize();
    const right = new Vector3().crossVectors(o.up, dir).normalize();
    const up = new Vector3().crossVectors(dir, right);
    const margin = 1.1;
    // Coins de la boîte dans le repère de la caméra (x à droite, y en haut, z vers la caméra).
    const sphereR = box.getSize(new Vector3()).length() / 2;
    let corners: Vector3[];
    if (fit.sphere) corners = [new Vector3(-sphereR, -sphereR, sphereR), new Vector3(sphereR, sphereR, -sphereR)];
    else {
      corners = [];
      for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) {
        const d = new Vector3(x, y, z).sub(center);
        corners.push(new Vector3(d.dot(right), d.dot(up), d.dot(dir)));
      }
      // Recentré sur l'image de la boîte.
      const xs = corners.map((c) => c.x);
      const ys = corners.map((c) => c.y);
      const sx = (Math.min(...xs) + Math.max(...xs)) / 2;
      const sy = (Math.min(...ys) + Math.max(...ys)) / 2;
      center = center.clone().addScaledVector(right, sx).addScaledVector(up, sy);
      for (const c of corners) {
        c.x -= sx;
        c.y -= sy;
      }
    }
    if ((camera as PerspectiveCamera).isPerspectiveCamera) {
      const p = camera as PerspectiveCamera;
      const tanV = Math.tan(MathUtils.degToRad(p.fov / 2));
      const tanH = tanV * aspect;
      const distance = Math.max(...corners.map((c) => c.z + Math.max(Math.abs(c.x) / tanH, Math.abs(c.y) / tanV))) * margin;
      o.position.copy(center).addScaledVector(dir, distance);
      p.near = Math.max(distance - sphereR * 2, distance / 1000);
      p.far = distance + sphereR * 4;
    } else {
      const c = camera as OrthographicCamera;
      const halfV = Math.max(...corners.map((k) => Math.max(Math.abs(k.y), Math.abs(k.x) / aspect))) * margin;
      Object.assign(c, { top: halfV, bottom: -halfV, left: -halfV * aspect, right: halfV * aspect, zoom: 1 });
      o.position.copy(center).addScaledVector(dir, o.position.distanceTo(o.target));
    }
    o.target.copy(center);
    camera.updateProjectionMatrix();
  }

  /** Rendu d'une image (la scène telle que la dernière entrée l'a placée), caméra tournée de `orbit` degrés autour de la verticale. Renvoie le canevas. */
  captureFrame(orbit = 0): HTMLCanvasElement {
    const cap = this.capture;
    if (!cap) throw new Error('Capture non commencée.');
    const { camera } = cap;
    const o = camera.userData.orbit as { position: Vector3; up: Vector3; target: Vector3 };
    const turn = new Matrix4().makeRotationZ(MathUtils.degToRad(orbit));
    camera.position.copy(o.position).sub(o.target).applyMatrix4(turn).add(o.target);
    camera.up.copy(o.up).applyMatrix4(turn);
    camera.lookAt(o.target);
    camera.updateMatrixWorld();
    this.headlight.position.copy(camera.position);
    this.headlight.target.position.copy(o.target);
    for (const g of cap.hidden) g.visible = false;
    if (cap.studio) {
      this.studio!.configure(this.input.render ?? DEFAULT_RENDER);
      this.studio!.render(camera, this.partsBounds(), cap.width, cap.height, cap.background);
    }
    else {
      this.studio!.setBackground(cap.background);
      this.renderer.render(this.scene, camera);
      this.scene.background = null;
    }
    return this.renderer.domElement;
  }

  /** Fin des rendus hors écran : la vue reprend sa taille et son affichage. */
  endCapture(): void {
    const cap = this.capture;
    if (!cap) return;
    for (const g of cap.hidden) g.visible = true;
    this.capture = null;
    this.attachStudio(false);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.resize();
  }

  /** Dernière entrée reçue (pour la rétablir après un rendu hors écran). */
  get currentInput(): ViewportInput {
    return this.input;
  }

  // Commandes de vue

  setStandardView(view: StandardView): void {
    this.rig.setStandardView(view, this.contentBounds());
  }

  fitAll(): void {
    this.rig.fit(this.contentBounds());
  }

  /**
   * Image carrée du modèle seul (PNG, fond transparent), en vue isométrique cadrée sur les pièces :
   * sans grille, axes, esquisses, repères ni cube. Sert aux vignettes des bibliothèques de composants.
   */
  snapshot(size = 512): string {
    const box = this.contentBounds();
    const center = box && !box.isEmpty() ? box.getCenter(new Vector3()) : new Vector3();
    const radius = box && !box.isEmpty() ? Math.max(box.getSize(new Vector3()).length() / 2, 1) : 10;
    const fov = 30;
    const camera = new PerspectiveCamera(fov, 1, radius / 100, radius * 100);
    camera.up.set(0, 0, 1);
    camera.position.copy(center).addScaledVector(new Vector3(1, -1, 0.85).normalize(), (radius / Math.sin(MathUtils.degToRad(fov / 2))) * 1.04);
    camera.lookAt(center);
    camera.updateProjectionMatrix();
    const hidden = [this.grid.group, this.axes.group, this.planesGroup, this.overlayGroup, this.sessionView.group, ...[...this.sketchViews.values()].map((v) => v.view.group)].filter((g) => g.visible);
    for (const g of hidden) g.visible = false;
    const ratio = this.renderer.getPixelRatio();
    this.headlight.position.copy(camera.position);
    this.headlight.target.position.copy(center);
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(size, size, false);
    this.renderer.setScissorTest(false);
    this.renderer.setViewport(0, 0, size, size);
    this.renderer.clear();
    this.renderer.render(this.scene, camera);
    const url = this.renderer.domElement.toDataURL('image/png');
    for (const g of hidden) g.visible = true;
    this.renderer.setPixelRatio(ratio);
    this.resize();
    this.needsRender = true;
    return url;
  }

  setProjection(projection: Projection): void {
    this.rig.setProjection(projection);
    this.requestRender();
  }

  get projection(): Projection {
    return this.rig.projection;
  }

  /** Boîte des pièces visibles seulement (taille des plans de construction). */
  private partsBounds(): Box3 | null {
    const box = new Box3();
    this.partsGroup.updateMatrixWorld(true);
    for (const p of this.parts.values()) if (p.group.visible) box.expandByObject(p.faces);
    return box.isEmpty() ? null : box;
  }

  private contentBounds(): Box3 | null {
    const box = new Box3();
    // Les placements (pièces d'un assemblage) viennent peut-être de changer : sans cette mise à
    // jour, le cadrage utiliserait la position de l'image précédente.
    this.partsGroup.updateMatrixWorld(true);
    for (const p of this.parts.values()) if (p.group.visible) box.expandByObject(p.faces);
    for (const { view } of this.sketchViews.values()) box.expandByObject(view.group);
    // Plateau d'impression : il fait partie de ce qu'on veut voir en entier.
    const bed = this.input.bed;
    if (bed) box.expandByPoint(new Vector3(0, 0, 0)).expandByPoint(new Vector3(bed.x, bed.y, 0));
    return box.isEmpty() ? null : box;
  }

  /** Projette un point d'esquisse en coordonnées écran (pixels, relatives à la vue). */
  projectSketchPoint(frame: Frame3D, p: Vec2): { x: number; y: number } {
    const w = frameToWorld(frame, p);
    const v = new Vector3(w.x, w.y, w.z).project(this.rig.camera);
    return { x: ((v.x + 1) / 2) * this.width, y: ((1 - v.y) / 2) * this.height };
  }

  pixelSize(): number {
    return this.rig.pixelSize();
  }

  get size(): { width: number; height: number } {
    return { width: this.width, height: this.height };
  }

  // -------------------------------------------------------------------------
  // Entrées

  /** Rayon de la souris dans le monde (pour le glisser d'assemblage). */
  private worldRay(e: PointerEvent): AssemblyDragEvent['ray'] {
    this.raycaster.setFromCamera(this.ndc(e), this.rig.camera);
    const r = this.raycaster.ray;
    return { origin: { x: r.origin.x, y: r.origin.y, z: r.origin.z }, direction: { x: r.direction.x, y: r.direction.y, z: r.direction.z } };
  }

  /** Taille du manipulateur : environ 110 px à l'écran, à la profondeur de son centre. */
  private placeGizmo(): void {
    const g = this.input.gizmo;
    if (!g) return this.gizmo.show(null, 1, false);
    const camera = this.rig.camera;
    const target = this.rig.target;
    const toTarget = camera.position.distanceTo(target) || 1;
    const toOrigin = camera.position.distanceTo(new Vector3(g.origin.x, g.origin.y, g.origin.z)) || toTarget;
    const px = this.rig.pixelSize() * (this.rig.projection === 'perspective' ? toOrigin / toTarget : 1);
    this.gizmo.show(g.origin, px * 110, g.rings);
  }

  /** Valeur d'un glisser : position le long de l'axe (mm) ou angle autour de l'axe (degrés). */
  private gizmoValue(e: PointerEvent, handle: GizmoHandle, origin: Vector3): number | null {
    this.raycaster.setFromCamera(this.ndc(e), this.rig.camera);
    const { origin: ro, direction: rd } = this.raycaster.ray;
    const a = new Vector3(AXIS_VECTORS[handle.axis].x, AXIS_VECTORS[handle.axis].y, AXIS_VECTORS[handle.axis].z);
    if (handle.kind === 'move') {
      // Point de l'axe le plus proche du rayon de la souris.
      const w0 = origin.clone().sub(ro);
      const b = a.dot(rd);
      const denom = 1 - b * b;
      if (denom < 1e-6) return null;
      return (b * rd.dot(w0) - a.dot(w0)) / denom;
    }
    // Angle du point visé dans le plan perpendiculaire à l'axe.
    const dn = rd.dot(a);
    if (Math.abs(dn) < 1e-6) return null;
    const t = origin.clone().sub(ro).dot(a) / dn;
    const q = ro.clone().addScaledVector(rd, t).sub(origin);
    const u = new Vector3(a.y, a.z, a.x);
    const v = a.clone().cross(u);
    return (Math.atan2(q.dot(v), q.dot(u)) * 180) / Math.PI;
  }

  private bindGizmo(): void {
    const canvas = this.renderer.domElement;
    this.container.addEventListener(
      'pointerdown',
      (e) => {
        if (e.button !== 0 || e.target !== canvas || !this.input.gizmo) return;
        this.raycaster.setFromCamera(this.ndc(e), this.rig.camera);
        const handle = this.gizmo.pick(this.raycaster);
        if (!handle) return;
        e.stopPropagation();
        e.preventDefault();
        const origin = this.gizmo.origin.clone();
        const start = this.gizmoValue(e, handle, origin);
        if (start === null) return;
        this.gizmoDrag = { handle, origin, start, last: start, turns: 0 };
        this.rig.controls.enabled = false;
        canvas.style.cursor = 'grabbing';
        this.events.onGizmo?.({ phase: 'start', handle, value: 0, shift: e.shiftKey });
      },
      { capture: true },
    );
    const valueOf = (e: PointerEvent): number | null => {
      const drag = this.gizmoDrag!;
      const v = this.gizmoValue(e, drag.handle, drag.origin);
      if (v === null) return null;
      if (drag.handle.kind === 'move') return v - drag.start;
      // Angle continu : on compte les tours quand on passe ±180°.
      if (v - drag.last > 180) drag.turns -= 1;
      else if (drag.last - v > 180) drag.turns += 1;
      drag.last = v;
      return v + drag.turns * 360 - drag.start;
    };
    window.addEventListener('pointermove', (e) => {
      const drag = this.gizmoDrag;
      if (drag) {
        const value = valueOf(e);
        if (value !== null) this.events.onGizmo?.({ phase: 'move', handle: drag.handle, value, shift: e.shiftKey });
        return;
      }
      // Survol : la poignée visée s'allume.
      if (!this.input.gizmo || e.target !== canvas) return;
      this.raycaster.setFromCamera(this.ndc(e), this.rig.camera);
      const handle = this.gizmo.pick(this.raycaster);
      if (this.gizmo.highlight(handle)) this.requestRender();
      canvas.style.cursor = handle ? 'grab' : this.baseCursor();
    });
    const finish = (e: PointerEvent) => {
      const drag = this.gizmoDrag;
      if (!drag) return;
      const value = valueOf(e) ?? 0;
      this.gizmoDrag = null;
      this.rig.controls.enabled = true;
      canvas.style.cursor = this.baseCursor();
      this.events.onGizmo?.({ phase: 'end', handle: drag.handle, value, shift: e.shiftKey });
      this.placeGizmo();
    };
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  }

  /**
   * Point écran d'une poignée du manipulateur (tests) : un point où un clic l'attrape vraiment
   * (pour un anneau, celui qui n'est pas caché par un autre anneau à l'écran).
   */
  gizmoClientPoint(handle: GizmoHandle): { x: number; y: number } | null {
    if (!this.gizmo.group.visible) return null;
    const a = AXIS_VECTORS[handle.axis];
    const s = this.gizmo.group.scale.x;
    const o = this.gizmo.origin;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const toClient = (p: Vector3) => {
      const q = p.clone().project(this.rig.camera);
      return { x: rect.left + ((q.x + 1) / 2) * this.width, y: rect.top + ((1 - q.y) / 2) * this.height };
    };
    const grabs = (c: { x: number; y: number }) => {
      this.raycaster.setFromCamera(this.ndc({ clientX: c.x, clientY: c.y } as PointerEvent), this.rig.camera);
      const h = this.gizmo.pick(this.raycaster);
      return h?.kind === handle.kind && h.axis === handle.axis;
    };
    const candidates: Vector3[] = [];
    if (handle.kind === 'move') {
      for (const t of [0.8, 0.6, 0.95, 0.4]) candidates.push(new Vector3(o.x + a.x * t * s, o.y + a.y * t * s, o.z + a.z * t * s));
    } else {
      const u = new Vector3(a.y, a.z, a.x);
      const v = new Vector3(a.x, a.y, a.z).cross(u);
      for (let k = 0; k < 24; k++) {
        const ang = ((k + 0.5) / 24) * Math.PI * 2;
        candidates.push(o.clone().addScaledVector(u, Math.cos(ang) * 0.62 * s).addScaledVector(v, Math.sin(ang) * 0.62 * s));
      }
    }
    for (const p of candidates) {
      const c = toClient(p);
      if (grabs(c)) return c;
    }
    return null;
  }

  private bindAssemblyDrag(): void {
    // Écouteur en phase de capture : il passe avant la rotation de la vue (OrbitControls).
    this.container.addEventListener(
      'pointerdown',
      (e) => {
        const targets = this.input.dragTargets;
        if (!targets?.length || e.button !== 0 || this.input.mode !== 'model' || e.target !== this.renderer.domElement) return;
        const pick = this.pickModel(e);
        if (!pick || !targets.includes(pick.partId)) return;
        this.assemblyDrag = { key: pick.partId, moved: false };
        this.rig.controls.enabled = false;
        this.renderer.domElement.style.cursor = 'grabbing';
        this.events.onAssemblyDrag?.({ phase: 'start', key: pick.partId, ray: this.worldRay(e), shift: e.shiftKey, point: pick.point });
      },
      { capture: true },
    );
    const finish = (e: PointerEvent) => {
      const drag = this.assemblyDrag;
      if (!drag) return;
      this.assemblyDrag = null;
      this.rig.controls.enabled = true;
      this.renderer.domElement.style.cursor = this.baseCursor();
      this.events.onAssemblyDrag?.({ phase: 'end', key: drag.key, ray: this.worldRay(e), shift: e.shiftKey });
    };
    window.addEventListener('pointermove', (e) => {
      const drag = this.assemblyDrag;
      if (!drag) return;
      drag.moved = true;
      this.events.onAssemblyDrag?.({ phase: 'move', key: drag.key, ray: this.worldRay(e), shift: e.shiftKey });
    });
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  }

  /** Place couverte par les panneaux flottants (gauche, droite) et la barre du haut (px). */
  private insets = { left: 0, right: 0, top: 0 };

  /** Panneaux et barre posés sur la vue : centre de la vue, cadrage et cube de navigation suivent la zone libre. */
  setInsets(left: number, right: number, top = 0): void {
    if (left === this.insets.left && right === this.insets.right && top === this.insets.top) return;
    this.insets = { left, right, top };
    this.rig.setInsets(left, right, top);
    this.needsRender = true;
  }

  /** Bord gauche du cube de navigation (px depuis le bord de la vue). */
  private cubeLeft(): number {
    return VIEW_CUBE_MARGIN + this.insets.left;
  }

  /** Position d'un événement dans le carré du cube de navigation (−1 → 1), ou null en dehors. */
  private cubePoint(e: { clientX: number; clientY: number }): { x: number; y: number } | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const x = e.clientX - rect.left - this.cubeLeft();
    const y = rect.height - (e.clientY - rect.top) - VIEW_CUBE_MARGIN;
    if (x < 0 || y < 0 || x > VIEW_CUBE_SIZE || y > VIEW_CUBE_SIZE) return null;
    return { x: (2 * x) / VIEW_CUBE_SIZE - 1, y: (2 * y) / VIEW_CUBE_SIZE - 1 };
  }

  /** Cube de navigation : survol (surligné), clic (oriente la vue). Passe avant la rotation de la vue. */
  private bindViewCube(): void {
    this.container.addEventListener(
      'pointerdown',
      (e) => {
        if (e.button !== 0 || e.target !== this.renderer.domElement) return;
        const at = this.cubePoint(e);
        const piece = at ? this.viewCube.pick(at) : null;
        if (!piece) return;
        e.stopPropagation();
        e.preventDefault();
        this.cubeDown = piece;
      },
      { capture: true },
    );
    window.addEventListener('pointerup', (e) => {
      const down = this.cubeDown;
      if (!down) return;
      this.cubeDown = null;
      const at = this.cubePoint(e);
      if (at && this.viewCube.pick(at) === down) this.orientTo(down.dir);
    });
  }

  /** Oriente la vue selon une direction du cube de navigation (face, arête ou coin). */
  orientTo(dir: [number, number, number]): void {
    this.rig.setViewDirection(new Vector3(...dir).normalize(), viewUp(dir), this.contentBounds());
    this.needsRender = true;
  }

  /** Coordonnées écran du centre d'un morceau du cube de navigation (tests). */
  viewCubeClientPoint(dir: [number, number, number]): { x: number; y: number } {
    const p = this.viewCube.project(dir);
    const rect = this.renderer.domElement.getBoundingClientRect();
    return { x: rect.left + this.cubeLeft() + ((p.x + 1) / 2) * VIEW_CUBE_SIZE, y: rect.top + rect.height - VIEW_CUBE_MARGIN - ((p.y + 1) / 2) * VIEW_CUBE_SIZE };
  }

  private bindEvents(): void {
    this.bindGizmo();
    this.bindAssemblyDrag();
    this.bindViewCube();
    const canvas = this.renderer.domElement;
    canvas.addEventListener('pointerdown', this.onPointerDown);
    canvas.addEventListener('pointermove', this.onPointerMove);
    canvas.addEventListener('pointerup', this.onPointerUp);
    canvas.addEventListener('pointerleave', this.onPointerLeave);
    window.addEventListener('pointerup', this.releaseTouch);
    window.addEventListener('pointercancel', this.releaseTouch);
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.events.onContextLost();
    });
    const labels = this.labelRenderer.domElement;
    // Les libellés sont reconstruits à chaque mise à jour : le double-clic est donc détecté ici
    // (deux appuis sur la même cote en moins de 400 ms) plutôt qu'avec l'événement dblclick.
    let lastLabelDown: { id: string; time: number } | null = null;
    labels.addEventListener('pointerdown', (e) => {
      const anchor = (e.target as HTMLElement).closest<HTMLElement>('[data-anchor]');
      if (anchor) {
        e.stopPropagation();
        e.preventDefault();
        this.events.onAnchorPick?.(anchor.dataset.anchor!);
        return;
      }
      const el = (e.target as HTMLElement).closest<HTMLElement>('[data-constraint]');
      if (!el) return;
      e.stopPropagation();
      e.preventDefault();
      const id = el.dataset.constraint!;
      const now = performance.now();
      const isDouble = !!lastLabelDown && lastLabelDown.id === id && now - lastLabelDown.time < 400;
      lastLabelDown = isDouble ? null : { id, time: now };
      this.events.onSketchLabel(id, isDouble ? 'edit' : 'select', e.shiftKey);
      // Une cote (pas un symbole) peut être déplacée en glissant son libellé.
      if (!isDouble && e.button === 0 && el.classList.contains('vp-dim')) labelDrag = { id, x: e.clientX, y: e.clientY, moved: false };
    });
    let labelDrag: { id: string; x: number; y: number; moved: boolean } | null = null;
    window.addEventListener('pointermove', (e) => {
      if (!labelDrag) return;
      if (!labelDrag.moved && Math.hypot(e.clientX - labelDrag.x, e.clientY - labelDrag.y) < 4) return;
      labelDrag.moved = true;
      lastLabelDown = null;
      this.events.onSketchLabelDrag?.(labelDrag.id, 'move', this.sketchPoint(e));
    });
    const endLabelDrag = () => {
      if (labelDrag?.moved) this.events.onSketchLabelDrag?.(labelDrag.id, 'end', null);
      labelDrag = null;
    };
    window.addEventListener('pointerup', endLabelDrag);
    window.addEventListener('pointercancel', endLabelDrag);
    labels.addEventListener('keydown', (e) => {
      const el = (e.target as HTMLElement).closest<HTMLElement>('[data-constraint]');
      if (!el) return;
      if (e.key === 'Enter' || e.key === 'F2') {
        e.preventDefault();
        e.stopPropagation();
        this.events.onSketchLabel(el.dataset.constraint!, 'edit', false);
      } else if (e.key === ' ') {
        e.preventDefault();
        this.events.onSketchLabel(el.dataset.constraint!, 'select', e.shiftKey);
      }
    });
  }

  private ndc(e: PointerEvent): Vector2 {
    const rect = this.renderer.domElement.getBoundingClientRect();
    return new Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
  }

  private sketchPoint(e: PointerEvent): Vec2 | null {
    const frame = this.sessionFrame;
    if (!frame) return null;
    this.raycaster.setFromCamera(this.ndc(e), this.rig.camera);
    const plane = new Plane().setFromNormalAndCoplanarPoint(
      new Vector3(frame.normal.x, frame.normal.y, frame.normal.z),
      new Vector3(frame.origin.x, frame.origin.y, frame.origin.z),
    );
    const hit = this.raycaster.ray.intersectPlane(plane, new Vector3());
    return hit ? worldToFrame(frame, { x: hit.x, y: hit.y, z: hit.z }) : null;
  }

  /** Dernier appui dans l'esquisse, pour reconnaître un double-clic (deux appuis proches). */
  private lastSketchDown: { x: number; y: number; time: number } | null = null;

  private onPointerDown = (e: PointerEvent): void => {
    const now = performance.now();
    this.down = { x: e.clientX, y: e.clientY, button: e.button, time: now };
    if (e.pointerType === 'touch') {
      // Premier doigt d'un nouveau contact : un lever perdu ne doit pas bloquer les touchers suivants.
      if (e.isPrimary) {
        this.touchIds.clear();
        this.multiTouch = false;
      }
      this.touchIds.add(e.pointerId);
      if (this.touchIds.size > 1) {
        this.multiTouch = true;
        // Un glisser commencé par le premier doigt s'arrête là ; un simple appui est oublié.
        const pending = this.touchPending;
        if (pending?.started) this.sketchPointer('up', e);
        this.touchPending = null;
        return;
      }
      if (this.input.mode === 'sketch' && !this.multiTouch) {
        this.touchPending = { id: e.pointerId, start: e, started: false };
        return;
      }
    }
    if (this.input.mode === 'sketch' && e.button === 0) this.sketchDown(e);
  };

  /** Appui dans l'esquisse, avec reconnaissance du double-clic (deux appuis proches). */
  private sketchDown(e: PointerEvent): void {
    const now = performance.now();
    const last = this.lastSketchDown;
    const double = !!last && now - last.time < 400 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < (e.pointerType === 'touch' ? 24 : 6);
    this.lastSketchDown = double ? null : { x: e.clientX, y: e.clientY, time: now };
    const p = this.sketchPoint(e);
    if (p) this.events.onSketchPointer('down', p, { shift: e.shiftKey, alt: e.altKey, double });
  }

  private sketchPointer(type: 'move' | 'up', e: PointerEvent): void {
    const p = this.sketchPoint(e);
    if (p) this.events.onSketchPointer(type, p, { shift: e.shiftKey, alt: e.altKey });
  }

  /** Doigt levé ou perdu : la fin d'un geste à plusieurs doigts est attendue avant tout nouveau clic. */
  private releaseTouch = (e: PointerEvent): void => {
    if (e.pointerType !== 'touch') return;
    this.touchIds.delete(e.pointerId);
    if (e.type === 'pointercancel' && this.touchPending?.id === e.pointerId) {
      // Glisser interrompu par le navigateur : il se termine là où le doigt était.
      if (this.touchPending.started) this.sketchPointer('up', e);
      this.touchPending = null;
    }
    if (this.touchIds.size === 0) queueMicrotask(() => (this.multiTouch = false));
  };

  private onPointerMove = (e: PointerEvent): void => {
    // Survol du cube de navigation (hors glisser) : morceau surligné, nom de la vue en infobulle.
    if (e.buttons === 0) {
      const at = this.cubePoint(e);
      const piece = at ? this.viewCube.pick(at) : null;
      if (this.viewCube.hover(piece)) this.needsRender = true;
      const canvas = this.renderer.domElement;
      if (piece) {
        canvas.title = `Orienter la vue : ${piece.label}`;
        canvas.style.cursor = 'pointer';
        return;
      }
      if (canvas.title) {
        canvas.title = '';
        canvas.style.cursor = this.baseCursor();
      }
    }
    if (this.input.mode === 'sketch') {
      // Esquisse : toujours la croix (une main laissée par un survol d'avant masquerait le repère d'accrochage).
      if (this.renderer.domElement.style.cursor !== 'crosshair') this.renderer.domElement.style.cursor = 'crosshair';
      if (e.pointerType === 'touch') {
        const pending = this.touchPending;
        if (!pending || pending.id !== e.pointerId || this.multiTouch) return;
        if (!pending.started) {
          if (Math.hypot(e.clientX - pending.start.clientX, e.clientY - pending.start.clientY) < TOUCH_DRAG_PX) return;
          // Le doigt glisse : c'est un glisser, qui part de l'endroit où il s'est posé.
          pending.started = true;
          this.sketchPointer('move', pending.start);
          this.sketchDown(pending.start);
        }
        this.sketchPointer('move', e);
        return;
      }
      if (e.buttons !== 0 && e.buttons !== 1) return;
      const p = this.sketchPoint(e);
      if (p) this.events.onSketchPointer('move', p, { shift: e.shiftKey, alt: e.altKey });
      return;
    }
    if (e.buttons === 0) this.hoverPending = e;
    else this.showPickTip(null, null);
  };

  private onPointerUp = (e: PointerEvent): void => {
    const down = this.down;
    this.down = null;
    if (e.pointerType === 'touch') {
      const pending = this.touchPending;
      const gesture = this.multiTouch;
      this.releaseTouch(e);
      // Un geste à plusieurs doigts ne clique rien en se terminant.
      if (gesture) return;
      if (this.input.mode === 'sketch') {
        if (!pending || pending.id !== e.pointerId) return;
        this.touchPending = null;
        if (!pending.started) {
          // Toucher bref : la position d'abord (accrochages), puis l'appui et le lever.
          this.sketchPointer('move', pending.start);
          this.sketchDown(pending.start);
        }
        this.sketchPointer('up', e);
        return;
      }
    }
    if (this.input.mode === 'sketch') {
      // Un relâchement sans appui sur la vue (appui sur un libellé de cote) est ignoré.
      if (e.button === 0 && down) {
        const p = this.sketchPoint(e);
        if (p) this.events.onSketchPointer('up', p, { shift: e.shiftKey, alt: e.altKey });
      }
      return;
    }
    if (!down || down.button !== 0) return;
    // Un doigt bouge plus qu'une souris : tolérances plus larges pour un toucher et un double toucher.
    const touch = e.pointerType === 'touch';
    if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > (touch ? TOUCH_DRAG_PX : CLICK_MOVE_PX)) return;
    const now = performance.now();
    const double = !!this.lastClick && now - this.lastClick.time < (touch ? 450 : 380) && Math.hypot(e.clientX - this.lastClick.x, e.clientY - this.lastClick.y) < (touch ? 24 : 8);
    this.lastClick = double ? null : { x: e.clientX, y: e.clientY, time: now };
    if (this.input.mode === 'pick-support') {
      const plane = this.pickOriginPlane(e);
      const pick = this.pickModel(e);
      // Une face sous la souris l'emporte sur les grands plans d'origine qui la traverseraient.
      if (pick && pick.kind === 'face') {
        this.events.onPick(pick, { shift: e.shiftKey, double });
        return;
      }
      if (plane) this.events.onPlanePick(plane.plane);
      return;
    }
    this.events.onPick(this.lockedVertexPick(e) ?? this.pickModel(e), { shift: e.shiftKey, double });
  };

  private onPointerLeave = (): void => {
    this.lastHover = null;
    this.hoverPending = null;
    if (this.input.mode === 'sketch') this.events.onSketchPointer('leave', { x: 0, y: 0 }, { shift: false, alt: false });
    this.clearHover();
    this.events.onHover(null);
  };

  private pickOriginPlane(e: PointerEvent): { plane: PlaneName; distance: number } | null {
    this.raycaster.setFromCamera(this.ndc(e), this.rig.camera);
    const hits = this.raycaster.intersectObjects(this.planeMeshes.map((p) => p.mesh), false);
    const hit = hits[0];
    return hit ? { plane: hit.object.userData.plane as PlaneName, distance: hit.distance } : null;
  }

  /**
   * Premier triangle des pièces touché par le rayon de la souris. Chaque pièce a son arbre de
   * boîtes (construit à la première sélection qui atteint sa sphère) : le coût ne dépend plus du
   * nombre de triangles de la pièce survolée.
   */
  private raycastParts(objects: PartObject[]): { part: PartObject; triangle: number; point: Vector3; distance: number } | null {
    const ray = this.raycaster.ray;
    const inverse = new Matrix4();
    const o = new Vector3();
    const d = new Vector3();
    let best: { part: PartObject; triangle: number; distance: number } | null = null;
    for (const part of objects) {
      const bs = part.faces.geometry.boundingSphere;
      inverse.copy(part.faces.matrixWorld).invert();
      // Rayon dans le repère de la pièce (placements rigides : les distances sont conservées).
      o.copy(ray.origin).applyMatrix4(inverse);
      d.copy(ray.direction).transformDirection(inverse);
      if (bs) {
        const toCenter = bs.center.clone().sub(o);
        const along = toCenter.dot(d);
        if (toCenter.lengthSq() - along * along > bs.radius * bs.radius) continue;
      }
      let bvh = bvhCache.get(part.data);
      if (!bvh) bvhCache.set(part.data, (bvh = buildBvh(part.data.positions, part.data.indices)));
      const hit = raycastBvh(bvh, part.data.positions, part.data.indices, [o.x, o.y, o.z], [d.x, d.y, d.z], best?.distance ?? Infinity);
      if (hit) best = { part, triangle: hit.triangle, distance: hit.t };
    }
    return best ? { ...best, point: ray.origin.clone().addScaledVector(ray.direction, best.distance) } : null;
  }

  /** Face ou arête sous le curseur (une arête proche à l'écran est prioritaire). */
  private pickModel(e: PointerEvent): (ModelPick & { distance: number }) | null {
    const ndc = this.ndc(e);
    this.raycaster.setFromCamera(ndc, this.rig.camera);
    // Les pièces « fantômes » (autres pièces pendant une opération) laissent passer les clics.
    const objects = Array.from(this.parts.values()).filter((p) => p.group.visible && p.appearance !== 'ghost');
    const hit = this.raycastParts(objects);
    const facePick: (ModelPick & { distance: number }) | null = hit
      ? { partId: hit.part.partId, kind: 'face', index: hit.part.faceOfTriangle(hit.triangle), point: { x: hit.point.x, y: hit.point.y, z: hit.point.z }, distance: hit.distance }
      : null;
    // Arêtes : distance à l'écran, en ignorant celles cachées derrière la face touchée.
    const rect = this.renderer.domElement.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const camera = this.rig.camera;
    const need = this.input.edgePicking ?? 'default';
    const reachPx = EDGE_REACH[e.pointerType === 'touch' ? 'touch' : 'mouse'][need];
    /** Point le plus proche de chaque arête à portée. */
    const near: { part: PartObject; index: number; px: number; point: Vector3; depth: number }[] = [];
    const a = new Vector3();
    const b = new Vector3();
    const wa = new Vector3();
    const wb = new Vector3();
    const onRay = new Vector3();
    const onSegment = new Vector3();
    const edgeCenter = new Vector3();
    const ray = this.raycaster.ray;
    // Tri rapide : une pièce dont la sphère englobante passe loin du rayon de la souris (au-delà
    // de la tolérance de sélection) n'a aucune arête à portée ; ses arêtes ne sont pas projetées.
    const sphere = new Sphere();
    const pxAtTarget = this.rig.pixelSize();
    const targetDistance = Math.max(1e-6, camera.position.distanceTo(this.rig.target));
    for (const part of objects) {
      const bs = part.faces.geometry.boundingSphere;
      if (bs) {
        sphere.copy(bs).applyMatrix4(part.group.matrixWorld);
        const depth = camera.position.distanceTo(sphere.center);
        const margin = reachPx * 2 * pxAtTarget * Math.max(1, depth / targetDistance);
        if (ray.distanceToPoint(sphere.center) > sphere.radius + margin) continue;
      }
      const pos = part.data.edgePositions;
      // Tri par arête : celle dont la sphère englobante passe loin du rayon n'est pas projetée.
      const spheres = edgeSpheres(part.data);
      const placed = !part.group.matrixAutoUpdate;
      const reach = reachPx * 2 * pxAtTarget * Math.max(1, (bs ? camera.position.distanceTo(sphere.center) + sphere.radius : targetDistance) / targetDistance);
      part.data.edges.forEach((edge, edgeIndex) => {
        // Raccord d'une surface courbe : ce n'est pas une arête entre deux faces.
        if (need === 'only' && edge.faces.length < 2) return;
        let bestPx = reachPx;
        let found: (typeof near)[number] | null = null;
        edgeCenter.set(spheres[4 * edgeIndex]!, spheres[4 * edgeIndex + 1]!, spheres[4 * edgeIndex + 2]!);
        if (placed) edgeCenter.applyMatrix4(part.group.matrix);
        if (ray.distanceToPoint(edgeCenter) > spheres[4 * edgeIndex + 3]! + reach) return;
        for (let k = edge.start; k < edge.start + edge.count; k += 2) {
          wa.set(pos[k * 3]!, pos[k * 3 + 1]!, pos[k * 3 + 2]!);
          wb.set(pos[k * 3 + 3]!, pos[k * 3 + 4]!, pos[k * 3 + 5]!);
          if (!part.group.matrixAutoUpdate) {
            wa.applyMatrix4(part.group.matrix);
            wb.applyMatrix4(part.group.matrix);
          }
          a.copy(wa);
          b.copy(wb);
          a.project(camera);
          b.project(camera);
          const ax = ((a.x + 1) / 2) * this.width;
          const ay = ((1 - a.y) / 2) * this.height;
          const bx = ((b.x + 1) / 2) * this.width;
          const by = ((1 - b.y) / 2) * this.height;
          const dx = bx - ax;
          const dy = by - ay;
          const l2 = dx * dx + dy * dy;
          const t = l2 > 0 ? Math.max(0, Math.min(1, ((sx - ax) * dx + (sy - ay) * dy) / l2)) : 0;
          const d = Math.hypot(sx - (ax + t * dx), sy - (ay + t * dy));
          if (d >= bestPx) continue;
          // Profondeur réelle : point de l'arête le plus proche du rayon (l'interpolation à
          // l'écran n'est pas linéaire en 3D avec la perspective).
          ray.distanceSqToSegment(wa, wb, onRay, onSegment);
          const depth = onRay.distanceTo(ray.origin);
          bestPx = d;
          found = { part, index: edgeIndex, px: d, point: onSegment.clone(), depth };
        }
        if (found) near.push(found);
      });
    }
    const chosen = this.chooseEdge(near, objects);
    this.raycaster.setFromCamera(ndc, camera);
    if (!chosen) return facePick;
    return { partId: chosen.part.partId, kind: 'edge', index: chosen.index, point: { x: chosen.point.x, y: chosen.point.y, z: chosen.point.z }, distance: chosen.depth };
  }

  /**
   * Arête désignée parmi celles à portée du pointeur : la plus proche à l'écran, la plus proche de
   * l'œil si elles se confondent. Une arête derrière la matière est écartée, ou passe après les
   * visibles quand les arêtes cachées sont cliquables.
   */
  private chooseEdge<T extends { part: PartObject; index: number; px: number; point: Vector3; depth: number }>(near: T[], objects: PartObject[]): T | null {
    const at = new Vector3();
    const hidden = (c: T): boolean => {
      // Rayon vers l'arête elle-même : sur une face fuyante, celui du pointeur touche bien plus près.
      at.copy(c.point).project(this.rig.camera);
      this.raycaster.setFromCamera(new Vector2(at.x, at.y), this.rig.camera);
      const depth = c.point.distanceTo(this.raycaster.ray.origin);
      const hit = this.raycastParts(objects);
      return !!hit && depth > hit.distance + Math.max(0.5, hit.distance * 0.002);
    };
    near.sort((a, b) => a.px - b.px);
    const kept: { c: T; score: number }[] = [];
    for (const c of near) {
      const best = kept.length ? Math.min(...kept.map((k) => k.score)) : Infinity;
      // Triées par distance : plus loin, rien ne peut encore l'emporter.
      if (c.px > best + EDGE_STICK_PX) break;
      const covered = hidden(c);
      if (covered && !c.part.xray) continue;
      kept.push({ c, score: c.px + (covered ? EDGE_HIDDEN_PENALTY_PX : 0) });
    }
    if (!kept.length) return null;
    const best = Math.min(...kept.map((k) => k.score));
    const held = kept.find((k) => this.hoverEdge?.partId === k.c.part.partId && this.hoverEdge.index === k.c.index);
    if (held && held.score <= best + EDGE_STICK_PX) return held.c;
    const front = Math.min(...kept.filter((k) => k.score <= best + EDGE_TIE_PX).map((k) => k.c.depth));
    // À profondeur égale (arêtes d'un même coin), la plus proche du pointeur.
    return kept.filter((k) => k.score <= best + EDGE_TIE_PX && k.c.depth <= front * 1.01).sort((a, b) => a.score - b.score)[0]!.c;
  }

  private clearHover(): void {
    this.hoverEdge = null;
    this.showPickTip(null, null);
    if (this.hoverOverlay) {
      this.disposeOverlay(this.hoverOverlay);
      this.hoverOverlay = null;
      this.hoverOverlayKey = null;
      this.requestRender();
    }
    if (this.hoverPlane) {
      this.setPlaneHover(null);
    }
  }

  private setPlaneHover(plane: PlaneName | null): void {
    this.hoverPlane = plane;
    for (const p of this.planeMeshes) {
      (p.mesh.material as MeshBasicMaterial).opacity = p.plane === plane ? 0.36 : 0.14;
      p.label.element.classList.toggle('is-hover', p.plane === plane);
    }
    this.requestRender();
  }

  /** Sommet de la face verrouillée le plus proche du curseur (à l'écran). */
  private lockedVertexPick(e: PointerEvent): (ModelPick & { distance: number }) | null {
    const lock = this.input.lockedFace;
    const part = lock ? this.parts.get(lock.partId) : undefined;
    if (!lock || !part) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const pos = part.data.edgePositions;
    const w = new Vector3();
    const q = new Vector3();
    let best: { point: Vector3; px: number } | null = null;
    for (const edge of part.data.edges) {
      if (!edge.faces.includes(lock.index) || edge.count < 2) continue;
      for (const k of [edge.start, edge.start + edge.count - 1]) {
        w.set(pos[k * 3]!, pos[k * 3 + 1]!, pos[k * 3 + 2]!);
        if (!part.group.matrixAutoUpdate) w.applyMatrix4(part.group.matrix);
        q.copy(w).project(this.rig.camera);
        const px = Math.hypot(((q.x + 1) / 2) * this.width - sx, ((1 - q.y) / 2) * this.height - sy);
        if (!best || px < best.px) best = { point: w.clone(), px };
      }
    }
    if (!best) return null;
    return { partId: lock.partId, kind: 'vertex', index: lock.index, point: { x: best.point.x, y: best.point.y, z: best.point.z }, distance: 0 };
  }

  private updateHover(e: PointerEvent): void {
    if (this.input.mode === 'sketch' || (this.input.mode === 'feature' && !this.input.featurePicking)) return;
    const pick = this.lockedVertexPick(e) ?? this.pickModel(e);
    if (this.input.mode === 'pick-support') {
      const plane = this.pickOriginPlane(e);
      const usePlane = plane && (!pick || pick.kind !== 'face') ? plane.plane : null;
      if (usePlane !== this.hoverPlane) this.setPlaneHover(usePlane);
      if (usePlane) {
        if (this.hoverOverlay) this.clearHoverOverlayOnly();
        this.events.onHover(null);
        return;
      }
    }
    const hint = pick && pick.kind !== 'vertex' ? (this.events.edgeHint?.(pick) ?? null) : null;
    this.hoverEdge = pick?.kind === 'edge' ? { partId: pick.partId, index: pick.index } : null;
    this.showPickTip(e, hint);
    // Même élément que la dernière fois : la surbrillance reste (la recréer à chaque mouvement de
    // souris jetait un matériau neuf et forçait la recompilation de son shader).
    const key = pick ? `${pick.partId}:${pick.kind}:${pick.index}:${hint?.action ?? ''}` : null;
    if (key && key === this.hoverOverlayKey && this.hoverOverlay) {
      this.events.onHover(pick);
      return;
    }
    if (this.hoverOverlay) this.clearHoverOverlayOnly();
    if (pick) {
      const part = this.parts.get(pick.partId);
      const edges = hint ? hint.edges : pick.kind === 'edge' ? [pick.index] : null;
      const color = !hint ? this.palette.hover : hint.action === 'add' ? this.palette.sketchHover : hint.action === 'remove' ? this.palette.error : this.palette.stale;
      const overlay = edges ? this.edgeHighlight(part, edges, color) : part?.faceOverlay(pick.index, hatchMaterial(this.palette.hover, 0.35));
      if (overlay && part) {
        this.placeOverlay(overlay, part);
        this.overlayGroup.add(overlay);
        this.hoverOverlay = overlay;
        this.hoverOverlayKey = key;
      }
    }
    // Outil Main : une pièce qu'on peut attraper montre la main.
    this.renderer.domElement.style.cursor = pick ? (this.input.dragTargets?.includes(pick.partId) ? 'grab' : 'pointer') : this.baseCursor();
    this.events.onHover(pick);
    this.requestRender();
  }

  /** Surlignage d'arêtes : trait vif bordé de sombre, par-dessus l'aperçu translucide de l'opération. */
  private edgeHighlight(part: PartObject | undefined, edges: readonly number[], color: string): LineSegments2 | null {
    const material = this.resolved(fatLineMaterial(color, 4.5, { depthTest: false }));
    const line = part?.edgesOverlay(edges, material) ?? null;
    if (!line) {
      material.dispose();
      return null;
    }
    material.transparent = true;
    line.renderOrder = 42;
    const casing = this.resolved(fatLineMaterial(EDGE_CASING, 8, { depthTest: false }));
    casing.transparent = true;
    const border = new LineSegments2(line.geometry, casing);
    border.renderOrder = 41;
    line.add(border);
    return line;
  }

  /** Étiquette près du pointeur : ce que fera le clic (à la souris). */
  private showPickTip(e: PointerEvent | null, hint: { action: string; label: string } | null): void {
    if (!e || !hint || e.pointerType === 'touch') {
      if (this.pickTip) this.pickTip.hidden = true;
      return;
    }
    if (!this.pickTip) {
      this.pickTip = document.createElement('div');
      this.pickTip.className = 'vp-pick-tip';
      this.pickTip.setAttribute('aria-hidden', 'true');
      this.container.appendChild(this.pickTip);
    }
    const rect = this.container.getBoundingClientRect();
    this.pickTip.hidden = false;
    this.pickTip.dataset.action = hint.action;
    this.pickTip.textContent = hint.label;
    this.pickTip.style.transform = `translate(${Math.round(e.clientX - rect.left + 16)}px, ${Math.round(e.clientY - rect.top + 18)}px)`;
  }

  /** Les surlignages suivent le placement de la pièce (assemblage). */
  private placeOverlay(overlay: Object3D, part: PartObject): void {
    if (part.group.matrixAutoUpdate) return;
    overlay.matrixAutoUpdate = false;
    overlay.matrix.copy(part.group.matrix);
    overlay.matrixWorldNeedsUpdate = true;
  }

  private clearHoverOverlayOnly(): void {
    if (this.hoverOverlay) this.disposeOverlay(this.hoverOverlay);
    this.hoverOverlay = null;
    this.hoverOverlayKey = null;
  }

  setPalette(): void {
    this.palette = readPalette(this.container);
    this.viewCube.setPalette(this.palette);
    this.grid.setPalette(this.palette);
    this.axes.setPalette(this.palette);
    this.sessionView.setPalette(this.palette);
    for (const p of this.parts.values()) p.group.userData.signature = '';
    this.setInput(this.input);
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.frameHandle);
    this.studio?.dispose();
    this.resizeObserver.disconnect();
    for (const p of this.parts.values()) p.dispose();
    this.tool?.object.dispose();
    for (const { view } of this.sketchViews.values()) view.dispose();
    this.sessionView.dispose();
    this.grid.dispose();
    this.gizmo.dispose();
    this.axes.dispose();
    this.rig.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
    this.labelRenderer.domElement.remove();
  }
}

export function measureLabel(distance: number): string {
  return formatLength(distance);
}
