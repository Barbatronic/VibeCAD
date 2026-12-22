/**
 * Modèle métier portable du document. Il ne dépend ni du DOM, ni de Three.js, ni du noyau
 * géométrique : c'est la source de vérité, sérialisée telle quelle dans le format natif.
 * La géométrie (solides, maillages) est toujours reconstruite à partir de ce modèle.
 */
import type { RenderSettings } from './render';
import type { PlaneName } from '../math/frame';
import type { Vec3 } from '../math/vec';
import type { FastenerKind, MetricSize } from './fasteners';
import type { MaterialSheet } from './material-sheets';

export type { PlaneName } from '../math/frame';

export type Id = string;

/** Seule unité de longueur prise en charge : le millimètre. */
export type LengthUnit = 'mm';

/** Faces d'une pièce peintes dans une autre fiche matière (impression multicouleur). */
export interface PartPaint {
  faces: { ref: FaceRef; material: Id }[];
}

export interface CadDocument {
  id: Id;
  name: string;
  units: LengthUnit;
  parts: Part[];
  /** Dossiers de la liste des pièces (facultatif : rangement seul). */
  folders?: PartFolder[];
  /** Fiches matière utilisées par les pièces (voir `domain/material-sheets.ts`), copiées du catalogue. */
  materials?: MaterialSheet[];
  /** Ressources embarquées (contenu géométrique des imports), référencées par identifiant. */
  resources: Record<Id, Resource>;
  /** Assemblage des pièces (facultatif : absent tant qu'on n'utilise pas l'onglet Assemblage). */
  assembly?: Assembly;
  /** Sous-assemblages réutilisables, insérés comme un bloc rigide (facultatif). */
  subassemblies?: SubAssembly[];
  /**
   * Sous-assemblage en cours de modification (non enregistré) : son contenu est alors dans
   * `assembly` et l'assemblage principal est rangé à sa place dans `subassemblies`, pour que tous
   * les outils de l'onglet Assemblage s'appliquent à lui. Voir `domain/subassemblies.ts`.
   */
  editingSubassembly?: Id;
  /** Préparation de la fabrication (facultatif : réglages de l'onglet Fabrication). */
  fabrication?: FabricationSettings;
  /** Paramètres du projet (variables utilisables dans les cotes et les champs numériques). */
  parameters?: ProjectParameter[];
  /** Études de déformation (facultatif : réglages de l'onglet Simulation). */
  simulation?: SimulationSettings;
  /** Scène de rendu (facultatif : réglages de l'atelier Rendu ; absents, les valeurs par défaut). */
  render?: Partial<RenderSettings>;
  createdAt: string;
  modifiedAt: string;
}

// ---------------------------------------------------------------------------
// Fabrication (impression 3D, découpe laser)

/** Pièce à imprimer : nombre d'exemplaires, échelle (%), face posée sur le plateau. */
export interface PrintItem {
  partId: Id;
  /** Exemplaires (par valeur quand la pièce est imprimée en série d'essais). */
  copies: number;
  scale: number;
  downFace?: FaceRef;
  /**
   * Normale sortante de la face posée, dans le repère de la pièce, au moment du choix : départage
   * les faces opposées qui portent la même étiquette (rebords de tôlerie, symétries).
   */
  downNormal?: Vec3;
  /** Série d'essais : une version de la pièce par valeur d'un paramètre du projet. */
  series?: PrintSeries;
}

/** Plateau d'impression : un nom et les pièces qu'on a choisi d'y mettre (une ligne par pièce). */
export interface PrintPlate {
  id: Id;
  name: string;
  items: PrintItem[];
}

/**
 * Série d'essais (tolérances) : le paramètre prend chaque valeur à tour de rôle et chaque version de
 * la pièce est posée sur le plateau. `range` : de `from` à `to` en `count` valeurs ; `around` :
 * `center` ± `delta` par pas de `step` ; `list` : les valeurs `values`.
 */
export interface PrintSeries {
  parameter: string;
  mode: 'range' | 'around' | 'list';
  from?: number;
  to?: number;
  count?: number;
  center?: number;
  delta?: number;
  step?: number;
  values?: number[];
  /** Marquage : la valeur est gravée sur cette face plane de chaque version (hauteur du texte, profondeur, mm). */
  mark?: { face: FaceRef; height: number; depth: number };
  /** Zone d'essai : seule la matière à moins de `margin` mm (boîte) de cette face est imprimée. */
  zone?: { face: FaceRef; margin: number };
}

/**
 * Pièce plate à découper : nombre d'exemplaires, face qui donne le contour et matériau
 * (absent : celui dont l'épaisseur est la plus proche de celle de la pièce).
 */
export interface LaserItem {
  partId: Id;
  copies: number;
  face?: FaceRef;
  /** Normale sortante de la face du contour au moment du choix (départage les faces opposées de même étiquette). */
  faceNormal?: Vec3;
  materialId?: Id;
}

/** Matériau de découpe : une « page » de l'onglet laser, avec ses plaques (mm). */
export interface LaserMaterial {
  id: Id;
  name: string;
  thickness: number;
  sheet: { w: number; h: number };
  /** Largeur du trait de coupe (mm). */
  kerf: number;
  /**
   * Plaque d'une fiche matière (procédé laser) : nom et épaisseur viennent de la fiche ; plaque, trait
   * de coupe et rangement se règlent ici. Identifiant : celui de la fiche.
   */
  fromSheet?: boolean;
  /**
   * Placements choisis (plaques en grand, « Optimiser ») : exemplaire d'une pièce, plaque, centre
   * (mm) et angle (degrés). Absent : rangement automatique par rangées.
   */
  placements?: LaserPlacement[];
}

export interface LaserPlacement {
  partId: Id;
  /** Rang de l'exemplaire (0, 1, 2…). */
  copy: number;
  sheet: number;
  x: number;
  y: number;
  angle: number;
}

/** Vues d'une mise en plan (projection européenne). */
export type DrawingViewName = 'face' | 'dessus' | 'gauche';

/**
 * Cote d'une mise en plan, dans une vue. Les points sont dans le plan de la vue, en mm de la pièce.
 * - `overall` : encombrement de la vue selon `axis` (`x` : largeur, `y` : hauteur) ; elle suit la pièce ;
 * - `linear` : entre les points `a` et `b`, mesurée à l'horizontale (`x`), à la verticale (`y`) ou
 *   dans leur alignement (`aligned`) ;
 * - `diameter`, `radius` : cercle ou arc de centre `a` et de rayon `radius`.
 */
export interface DrawingDimension {
  id: Id;
  view: DrawingViewName;
  kind: 'overall' | 'linear' | 'diameter' | 'radius';
  axis?: 'x' | 'y' | 'aligned';
  a?: { x: number; y: number };
  b?: { x: number; y: number };
  radius?: number;
  /**
   * Place de la cote sur la feuille (mm papier). Linéaire : distance de la ligne de cote au bord
   * de ce qu'elle mesure (négative : en dessous ou à gauche). Diamètre, rayon : longueur du trait
   * de repère au-delà du cercle.
   */
  offset: number;
  /** Diamètre, rayon : direction du trait de repère (degrés). */
  angle?: number;
}

/** Cartouche : textes saisis ; absents, le titre est le nom de la pièce et la matière celle de sa fiche. */
export interface DrawingTitle {
  title?: string;
  number?: string;
  author?: string;
  date?: string;
  material?: string;
  note?: string;
}

/** Réglages de la mise en plan d'une pièce ; tout est facultatif (absent : mise en page automatique). */
export interface PartDrawing {
  partId: Id;
  /** Feuille, en paysage (absente : A4). */
  format?: 'A4' | 'A3';
  /** Échelle imposée (2 pour 2:1, 0.5 pour 1:2) ; absente : la plus grande qui tient. */
  scale?: number;
  /**
   * Décalage des vues (mm papier) par rapport à leur place automatique. La vue de dessus reste
   * sous la vue de face et la vue de gauche à sa droite : seuls `dessus.y` et `gauche.x` comptent.
   */
  views?: Partial<Record<DrawingViewName, { x: number; y: number }>>;
  /** Cotes ; absentes : les trois cotes d'encombrement. */
  dimensions?: DrawingDimension[];
  title?: DrawingTitle;
}

export interface FabricationSettings {
  /** Les pièces qui ne tiennent pas sur un plateau passent sur le suivant. */
  print: {
    bed: { x: number; y: number; z: number };
    spacing: number;
    /** Ancien format (une ligne par pièce, sans plateaux) : repris dans « Plateau 1 » à l'ouverture. */
    items: PrintItem[];
    /** Plateaux d'impression : chacun porte les pièces qu'on y a ajoutées. */
    plates?: PrintPlate[];
    /** Emplacements de l'AMS : la fiche matière chargée dans chacun (le 1er = emplacement 1). */
    ams?: Id[];
  };
  laser: { materials: LaserMaterial[]; spacing: number; engraveNames?: boolean; items: LaserItem[] };
  /** Mises en plan retouchées (facultatif) : une par pièce au plus. */
  drawings?: PartDrawing[];
}

// ---------------------------------------------------------------------------
// Paramètres du projet

/**
 * Variable du projet : un nom (lettres, chiffres, _) et sa valeur, donnée par une équation qui peut
 * utiliser d'autres paramètres (ex. `entraxe = largeur - 2*marge`). Unité : mm (ou ° pour un angle).
 * Une valeur entre guillemets (`"Léa"`) fait un paramètre texte, pour les lettres d'un texte
 * d'esquisse ; il n'entre pas dans les équations.
 */
export interface ProjectParameter {
  name: string;
  expression: string;
  comment?: string;
}

// ---------------------------------------------------------------------------
// Simulation (déformation d'une pièce)

/**
 * Sens de la charge : `push` pousse la face vers l'intérieur de la pièce ; les autres suivent un
 * axe du repère (`-z` : vers le bas, comme un poids).
 */
/**
 * Sens de la charge : `push` appuie sur la face (contre sa normale), `pull` tire dessus, un axe du
 * repère, ou `custom` : la direction `vector` de la charge.
 */
export type LoadDirection = 'push' | 'pull' | '-z' | '+z' | '-x' | '+x' | '-y' | '+y' | 'custom';

/** Étude de l'assemblage (au lieu d'une pièce) : ses pièces qui se touchent sont collées. */
export const ASSEMBLY_STUDY = '@assembly';

/** Face d'une étude ; dans l'étude de l'assemblage, `instanceId` dit sur quelle pièce insérée. */
export type StudyFace = FaceRef & { instanceId?: Id };

/** Charge : une masse posée (kg, son poids tire dans le sens choisi, vers le bas par défaut) ou une force (N). */
export interface SimulationLoad {
  faces: StudyFace[];
  kind: 'mass' | 'force';
  value: number;
  direction: LoadDirection;
  /** Direction de la charge quand `direction` vaut `custom` (pas forcément unitaire). */
  vector?: { x: number; y: number; z: number };
}

/** Étude d'une pièce (ou de l'assemblage, `ASSEMBLY_STUDY`) : matériau, faces fixées, charge, précision. */
export interface SimulationStudy {
  partId: Id;
  materialId: string;
  quality: 'coarse' | 'normal' | 'fine';
  fixed: StudyFace[];
  load: SimulationLoad;
  /** « Alléger la pièce » : faces gardées pleines (autour des perçages, des appuis…). */
  keep?: StudyFace[];
}

/**
 * Étude « Mécanisme » : couple (pivot, N·m) ou force (glissière, N) à fournir sur la liaison
 * `jointId` pour faire bouger l'assemblage de `from` à `to` (degrés ou mm). `friction` : couple ou
 * force de frottement constant ; `acceleration` : accélération voulue (rad/s² ou m/s²) ;
 * `safety` : coefficient de sécurité (≥ 1).
 */
export interface MechanismStudy {
  jointId: Id;
  from: number;
  to: number;
  friction: number;
  acceleration: number;
  safety: number;
  /** Masses portées (kg), posées au centre de gravité de la pièce `instanceKey` (clé dépliée). */
  loads?: { instanceKey: string; mass: number }[];
  /** Étude du mouvement : pièce (clé dépliée) dont le centre de gravité est suivi (trajectoire, vitesse). */
  tracked?: string;
}

/** Mouvement d'une liaison suivi par un scénario : rotation (pivot) ou translation (glissière). */
export type MotionDof = 'angle' | 'offset';

/**
 * Scénario de mouvement : des liaisons pilotantes, réglées au curseur (`value`, degrés ou mm), et
 * des liaisons pilotées, dont la position est relevée comme par un capteur. Les autres liaisons
 * suivent librement. Plusieurs scénarios permettent d'essayer différents choix de pilotage.
 */
export interface MotionScenario {
  id: Id;
  name: string;
  drivers: { jointId: Id; dof: MotionDof; value: number }[];
  sensors: { jointId: Id; dof: MotionDof }[];
  /** Loi de pilotage : réglages de la loi inverse (positions voulues → commandes). */
  law?: ControlLawSpec;
  /** Timeline : mouvement des pilotantes dans le temps (images clés). */
  timeline?: ScenarioTimeline;
}

/**
 * Timeline d'un scénario : des images clés par pilotante (instant `t` en s, `value` en degrés ou
 * mm). Entre deux clés, la valeur passe de l'une à l'autre selon `ease` de la première (adoucie
 * par défaut : départ et arrivée sans à-coup) ; avant la première et après la dernière, elle est
 * tenue. Une pilotante sans clé reste à son réglage.
 */
export interface ScenarioTimeline {
  /** Durée (s). */
  duration: number;
  keys: TimelineKey[];
  /** Lecture en boucle. */
  loop?: boolean;
}

export interface TimelineKey {
  jointId: Id;
  dof: MotionDof;
  t: number;
  value: number;
  ease?: 'linear' | 'smooth';
}

/**
 * Loi de pilotage inverse : pour des positions voulues de 1 ou 2 liaisons pilotées (`outputs`), les
 * réglages à donner à autant de pilotantes (`inputs`, balayées entre `min` et `max`). Les autres
 * pilotantes restent à leur réglage. `steps` : points par axe de la grille.
 */
export interface ControlLawSpec {
  outputs: { jointId: Id; dof: MotionDof }[];
  inputs: { jointId: Id; dof: MotionDof; min: number; max: number }[];
  steps: number;
}

export interface SimulationSettings {
  studies: SimulationStudy[];
  /** Étude « Mécanisme » de l'assemblage (facultative). */
  mechanism?: MechanismStudy;
  /** Scénarios de mouvement (facultatifs). */
  scenarios?: MotionScenario[];
}

// ---------------------------------------------------------------------------
// Assemblage

/**
 * Repère local (LCS) posé sur une pièce, désigné de façon persistante :
 * - `face` : centre d'une face plane, axe Z = normale sortante ; ou centre d'une sphère (rotule) ;
 * - `circle` : centre d'un cercle ou d'un arc (bord d'un trou…), axe Z = axe du cercle ;
 * - `edge` : milieu d'une arête droite, axe Z = direction de l'arête ;
 * - `vertex` : sommet d'une face plane, axe Z = normale de la face ;
 * - `point` : point seul d'une esquisse (outil Point), axe Z = normale de l'esquisse.
 */
export type LcsRef =
  | { kind: 'face'; face: FaceRef }
  | { kind: 'circle'; edge: EdgeRef }
  | { kind: 'edge'; edge: EdgeRef }
  /** Sommet d'une face plane : point commun à deux de ses arêtes, axe Z = normale de la face. */
  | { kind: 'vertex'; face: FaceRef; edges: [EdgeRef, EdgeRef] }
  /** Point seul d'une esquisse de la pièce (outil Point), axe Z = normale de l'esquisse. */
  | { kind: 'point'; sketchId: Id; pointId: string };

/**
 * Pièce insérée dans l'assemblage (une même pièce peut être insérée plusieurs fois), ou
 * sous-assemblage inséré (`subassemblyId` ; `partId` est alors vide) : un bloc rigide.
 */
export interface AssemblyInstance {
  id: Id;
  partId: Id;
  subassemblyId?: Id;
  /**
   * Bloc souple : ses liaisons internes prennent ici les réglages `jointValues` (par identifiant
   * de liaison du bloc) au lieu de ceux du bloc ; chaque insertion a les siens.
   */
  flexible?: boolean;
  jointValues?: Record<Id, { angle: number; offset: number }>;
  name: string;
  /** Position (mm) tant que la pièce n'est tenue par aucune liaison. */
  position: { x: number; y: number; z: number };
  /**
   * Orientation (degrés) tant que la pièce n'est tenue par aucune liaison : autour de X, puis de Y,
   * puis de Z (axes fixes), autour de l'origine de la pièce. Facultative (absente : aucune).
   */
  rotation?: { x: number; y: number; z: number };
  /** Masquée dans la vue de l'assemblage (elle reste en place et garde ses liaisons). */
  hidden?: boolean;
}

export interface JointEnd {
  instanceId: Id;
  /**
   * Sous-assemblage inséré : chemin de la pièce du bloc où s'accroche la liaison (identifiants
   * des pièces insérées, du bloc vers la pièce, un par niveau d'imbrication).
   */
  member?: Id[];
  lcs: LcsRef;
}

export type JointKind = 'fixed' | 'revolute' | 'slider' | 'cylindrical' | 'spherical' | 'planar';

/**
 * Liaison : le repère de la pièce mobile est superposé à celui de la pièce de référence (axes Z
 * opposés, `flip` les rend identiques), tourné de `angle` degrés autour de l'axe et décalé de
 * `offset` mm le long de l'axe. Les limites bornent les mouvements libres.
 * Rotule : en plus, la pièce mobile se penche de `tilt` degrés vers la direction `tiltDirection`
 * (degrés, autour de l'axe du repère de référence) ; son point d'accroche ne bouge pas.
 */
export interface AssemblyJoint {
  id: Id;
  name: string;
  kind: JointKind;
  moving: JointEnd;
  base: JointEnd;
  flip: boolean;
  angle: number;
  offset: number;
  angleLimits?: [number, number];
  offsetLimits?: [number, number];
  tilt?: number;
  tiltDirection?: number;
  /** Inclinaison maximale (degrés) d'une rotule. */
  tiltLimit?: number;
  /** Appui plan : glissement (mm) dans le plan, le long des axes X et Y du repère de référence. */
  slideX?: number;
  slideY?: number;
  /**
   * Zéro de la liaison : position de référence ajoutée aux réglages libres (angle, décalage,
   * glissements). « Définir comme zéro » y reporte la position courante, les réglages repartent de 0.
   */
  zero?: JointZero;
}

export interface JointZero {
  angle: number;
  offset: number;
  slideX?: number;
  slideY?: number;
}

/**
 * Élément de visserie normalisée (vis, écrou, rondelle) posé sur le bord circulaire d'un trou
 * d'une pièce insérée : il suit la pièce. La tête (ou l'écrou, la rondelle) est du côté de la face
 * où débouche le trou, la tige entre dans le trou. Plusieurs éléments sur le même bord s'empilent
 * dans l'ordre de la liste (rondelle puis vis…). `flip` retourne l'élément.
 */
export interface AssemblyFastener {
  id: Id;
  kind: FastenerKind;
  size: MetricSize;
  /** Longueur normalisée (vis seulement). */
  length?: number;
  at: { instanceId: Id; edge: EdgeRef };
  flip?: boolean;
  /**
   * Taille choisie à la main alors qu'elle ne correspond pas au diamètre du trou (trou imprimé un
   * peu juste, vis auto-taraudeuse…) : elle n'est pas signalée comme une erreur.
   */
  forced?: boolean;
  /**
   * Enfoncement (mm) le long de l'axe du trou : positif, l'élément entre plus loin dans le trou ;
   * négatif, il en ressort. Absent : 0 (tête ou insert posé au bord du trou).
   */
  offset?: number;
}

/**
 * Couplage entre deux liaisons : la liaison menée suit la menante.
 * - `gear` (engrenage, deux pivots) : la menée tourne de `teeth[0] / teeth[1]` fois l'angle de la
 *   menante, en sens opposé (dans le même sens si `reversed` : courroie, couronne à denture
 *   intérieure) ;
 * - `rack` (crémaillère : pivot menant, glissière menée) : un tour de la roue fait avancer la
 *   glissière de π × `pitchDiameter` mm (sens inverse si `reversed`).
 * `phase` est le réglage de la menée quand la menante est à 0 (degrés ou mm) : il est pris à la
 * création pour que rien ne bouge, puis modifiable pour caler les dents.
 */
export interface JointCoupling {
  id: Id;
  name: string;
  kind: 'gear' | 'rack';
  driver: Id;
  driven: Id;
  teeth: [number, number];
  pitchDiameter: number;
  reversed: boolean;
  phase: number;
}

/** Sous-assemblage : un assemblage nommé, inséré dans d'autres comme un bloc rigide. */
export interface SubAssembly extends Assembly {
  id: Id;
  name: string;
}

export interface Assembly {
  /** Pièces et blocs insérés (sans `fixed`, le premier est la pièce fixe). */
  instances: AssemblyInstance[];
  /**
   * Pièce fixe, qui ne bouge jamais et d'où partent les liaisons : absent, la première insérée ;
   * `null`, aucune (chaque chaîne de liaisons part de la place enregistrée d'une de ses pièces).
   */
  fixed?: Id | null;
  joints: AssemblyJoint[];
  /** Visserie (facultatif). */
  fasteners?: AssemblyFastener[];
  /** Engrenages et crémaillères entre liaisons (facultatif). */
  couplings?: JointCoupling[];
}

/** Dossier de la liste des pièces : rangement seul (voir `domain/folders.ts`). */
export interface PartFolder {
  id: Id;
  name: string;
}

export interface Part {
  id: Id;
  name: string;
  /** Couleur d'affichage et d'export STEP, au format #rrggbb. */
  color: string;
  visible: boolean;
  /**
   * Matière (identifiant de `domain/part-material.ts`) : masse de la pièce, matériau par défaut de
   * ses études de simulation. Facultatif : absente, celle de sa tôle, sinon le PLA.
   */
  material?: string;
  /**
   * Fiche matière de la pièce (identifiant dans `CadDocument.materials`) : procédé, couleur réelle.
   * Quand elle est présente, `material` vaut la base de la fiche.
   */
  make?: Id;
  /** Pièce imprimée : faces peintes dans d'autres matières (voir `domain/paint.ts`). */
  paint?: PartPaint;
  /** Dossier de la liste des pièces où elle est rangée (identifiant dans `CadDocument.folders`). */
  folder?: Id;
  /** Composant inséré depuis une bibliothèque : son historique est verrouillé tant qu'il n'est pas rendu modifiable. */
  component?: PartComponent;
  /** Historique de construction, évalué dans l'ordre. */
  features: Feature[];
}

/** Origine d'une pièce insérée depuis une bibliothèque de composants. */
export interface PartComponent {
  /** Adresse de la bibliothèque. */
  library: string;
  /** Identifiant du composant dans la bibliothèque. */
  id: string;
  /** Nom du composant dans la bibliothèque. */
  name: string;
  /** Historique rendu modifiable par l'utilisateur. */
  editable?: boolean;
}

export type Feature = SketchFeature | ExtrudeFeature | PocketFeature | EngraveFeature | RevolveFeature | ImportedSolidFeature | FilletFeature | ChamferFeature | PatternFeature | MirrorFeature | PrimitiveFeature | ShellFeature | LoftFeature | SweepFeature | SplitFeature | DraftFeature | ThickenFeature | GearFeature | BeamFeature | ThreadFeature | MoveFeature | HoleFeature | ServoFeature | PlaneFeature | AxisFeature | SheetFeature | FlangeFeature | FoldFeature | ImageFeature;
export type FeatureType = Feature['type'];

interface FeatureBase<T extends string, P> {
  id: Id;
  type: T;
  name: string;
  params: P;
  /**
   * Champs réglés par une équation qui utilise des paramètres du projet (nom du champ du panneau →
   * équation, ex. `{ distance: "epaisseur*2" }`) : recalculés quand un paramètre change.
   */
  expressions?: Record<string, string>;
}

export type SketchFeature = FeatureBase<'sketch', SketchParams> & {
  /** Affichage de l'esquisse dans la vue 3D hors édition. */
  visible: boolean;
};
export type ExtrudeFeature = FeatureBase<'extrude', ExtrudeParams>;
export type PocketFeature = FeatureBase<'pocket', PocketParams>;

/**
 * Gravure : le dessin d'une esquisse posée sur une face, marqué en surface (`depth` 0) ou creusé de
 * `depth` mm dans la matière. Sa fonction dépend du procédé de la pièce : calque de gravure en
 * découpe laser (et autre couleur en impression 3D, plus tard). Voir docs/conception-matieres.md.
 */
export interface EngraveParams {
  sketchId: Id;
  depth: number;
  /**
   * Gravure laser : `fill` balaie toute la surface du dessin, `outline` suit seulement son trait.
   * Absent : `outline` (premières gravures).
   */
  mode?: 'outline' | 'fill';
  /**
   * Impression 3D : fiche matière de la zone gravée (une autre couleur). Le fond et les parois du
   * creux la prennent : il faut donc une profondeur. Absente : la matière de la pièce.
   */
  material?: Id;
}

export type EngraveFeature = FeatureBase<'engrave', EngraveParams>;
export type RevolveFeature = FeatureBase<'revolve', RevolveParams>;
export type ImportedSolidFeature = FeatureBase<'imported-solid', ImportedSolidParams>;
export type FilletFeature = FeatureBase<'fillet', FilletParams>;
export type ChamferFeature = FeatureBase<'chamfer', ChamferParams>;
export type PatternFeature = FeatureBase<'pattern', PatternParams>;
export type MirrorFeature = FeatureBase<'mirror', MirrorParams>;
export type PrimitiveFeature = FeatureBase<'primitive', PrimitiveParams>;
export type ShellFeature = FeatureBase<'shell', ShellParams>;
export type LoftFeature = FeatureBase<'loft', LoftParams>;
export type SweepFeature = FeatureBase<'sweep', SweepParams>;
export type SplitFeature = FeatureBase<'split', SplitParams>;
export type DraftFeature = FeatureBase<'draft', DraftParams>;
export type ThickenFeature = FeatureBase<'thicken', ThickenParams>;
export type MoveFeature = FeatureBase<'move', MoveParams>;
export type HoleFeature = FeatureBase<'hole', HoleParams>;
export type ServoFeature = FeatureBase<'servo', ServoParams>;
/** Plan et axe de construction : `visible` faux, masqués dans la vue 3D (absent : affichés). */
export type PlaneFeature = FeatureBase<'plane', DatumPlaneParams> & { visible?: boolean };
export type AxisFeature = FeatureBase<'axis', DatumAxisParams> & { visible?: boolean };
export type SheetFeature = FeatureBase<'sheet', SheetParams>;
export type FlangeFeature = FeatureBase<'flange', FlangeParams>;
export type FoldFeature = FeatureBase<'fold', FoldParams>;
export type ImageFeature = FeatureBase<'image', ImageParams> & {
  /** Affichage de l'image dans la vue 3D. */
  visible: boolean;
};

// ---------------------------------------------------------------------------
// Esquisses

/**
 * Support d'une esquisse :
 * - un plan d'origine, éventuellement décalé le long de sa normale ;
 * - une face plane désignée par une référence sémantique (jamais par un numéro de face).
 */
/**
 * Conception en contexte d'assemblage : la référence vers une autre pièce passe par l'assemblage.
 * `matrix` (4 × 4, colonnes) place l'autre pièce dans le repère de la pièce de l'esquisse, d'après
 * leurs insertions `instanceId` (cette pièce) et `otherInstanceId` (l'autre), liaisons à zéro.
 * L'application la recalcule quand l'assemblage change, sauf si `frozen` (lien figé).
 */
export interface AssemblyContext {
  instanceId: Id;
  otherInstanceId: Id;
  matrix: number[];
  frozen?: boolean;
}

export type SketchSupport =
  | { kind: 'plane'; plane: PlaneName; offset: number }
  /**
   * Face plane de la pièce, ou d'une autre pièce du projet (`partId`, sa forme finale), placée
   * comme dans l'assemblage si `context`.
   */
  | { kind: 'face'; ref: FaceRef; partId?: Id; context?: AssemblyContext }
  /** Plan de construction (étape `plane` de la même pièce, placée avant). */
  | { kind: 'datum'; featureId: Id };

/**
 * Référence sémantique et persistante d'une face générée :
 * - `start` / `end` : faces de départ et d'arrivée d'une extrusion ou d'une poche ;
 * - `side` : face latérale engendrée par l'élément d'esquisse `entityId` ;
 * - `imported` : face n° `index` d'un solide importé (ordre de lecture du fichier STEP embarqué) ;
 * - `blend` : face créée par un congé ou un chanfrein sur l'arête n° `index` de ses paramètres.
 * Quand `featureId` est une répétition (ou la symétrie d'une étape), la face appartient à la
 * copie n° `index` et `role` / `entityId` sont ceux de la face d'origine. Pour la symétrie de toute
 * la pièce, `entityId` vaut « <étape d'origine>/<élément> » et `index` est celui d'origine.
 */
export interface FaceRef {
  featureId: Id;
  role: 'start' | 'end' | 'side' | 'imported' | 'blend';
  entityId?: string;
  index?: number;
}

/**
 * Référence persistante d'une arête : l'arête commune aux deux faces désignées. Elle survit aux
 * recalculs tant que ces deux faces existent et se touchent.
 */
export interface EdgeRef {
  faces: [FaceRef, FaceRef];
}

/** Identifiant réservé désignant l'origine fixe de l'esquisse (0, 0). */
export const ORIGIN_POINT_ID = 'origin';

/**
 * Axes fixes de l'esquisse : droites virtuelles par l'origine, horizontale (X) et verticale (Y),
 * qu'on vise comme un segment dans les cotes et contraintes. Chacune va de l'origine à un point
 * virtuel posé à 1 mm sur l'axe (il ne sert qu'à donner la direction).
 */
export const AXIS_X_ID = 'axis-x';
export const AXIS_Y_ID = 'axis-y';
export const AXIS_X_END_ID = 'axis-x-end';
export const AXIS_Y_END_ID = 'axis-y-end';
export const isSketchAxis = (id: string): boolean => id === AXIS_X_ID || id === AXIS_Y_ID;
/** Identifiants réservés, toujours présents dans une esquisse sans y être enregistrés. */
export const VIRTUAL_SKETCH_IDS: ReadonlySet<string> = new Set([ORIGIN_POINT_ID, AXIS_X_ID, AXIS_Y_ID, AXIS_X_END_ID, AXIS_Y_END_ID]);

export interface SketchPoint {
  id: string;
  type: 'point';
  x: number;
  y: number;
}

/**
 * Géométrie reprise de la pièce (« projetée ») : l'arête désignée de façon persistante est
 * projetée sur le plan de l'esquisse à chaque recalcul. L'élément est fixe (non résolu), sert
 * de référence aux cotes et contraintes, et ne compte pas dans le contour du volume.
 */
export interface SketchReference {
  edge: EdgeRef;
  /** Arête d'une autre pièce du projet (sa forme finale) ; absent : la pièce de l'esquisse. */
  partId?: Id;
  /** Autre pièce placée comme dans l'assemblage (conception en contexte). */
  context?: AssemblyContext;
}

/** Propriétés communes des courbes d'esquisse. */
interface CurveFlags {
  /** Élément de construction : visible et utilisable pour coter, mais ignoré pour le volume. */
  construction?: boolean;
  /**
   * Élément repris de la pièce (fixe, il suit la pièce). De construction par défaut ;
   * `construction: false` le fait compter pour le volume (contour à extruder).
   */
  reference?: SketchReference;
}

export interface SketchLine extends CurveFlags {
  id: string;
  type: 'line';
  /** Extrémités : identifiants de points de l'esquisse. */
  a: string;
  b: string;
}

export interface SketchCircle extends CurveFlags {
  id: string;
  type: 'circle';
  center: string;
  radius: number;
}

/**
 * Arc de cercle : de `start` à `end` dans le sens trigonométrique autour de `center`. Son rayon
 * est la distance du centre au point de départ ; le point d'arrivée est maintenu à la même
 * distance par le solveur.
 */
export interface SketchArc extends CurveFlags {
  id: string;
  type: 'arc';
  center: string;
  start: string;
  end: string;
}

/**
 * Ellipse : `center` et `major` (bout du grand axe : rayon et orientation) sont des points de
 * l'esquisse ; `minorRadius` est le demi-axe perpendiculaire.
 */
export interface SketchEllipse extends CurveFlags {
  id: string;
  type: 'ellipse';
  center: string;
  major: string;
  minorRadius: number;
}

/**
 * Spline : courbe lisse passant par les points `points` (au moins 2), ouverte ou fermée.
 * `handles` associe à un point de passage le point de sa poignée de tangence : la courbe y part
 * vers la poignée (direction et force de la tangente). Sans poignée, la tangente suit les points
 * voisins.
 */
export interface SketchSpline extends CurveFlags {
  id: string;
  type: 'spline';
  points: string[];
  closed: boolean;
  handles?: Record<string, string>;
}

/**
 * Texte : une ligne de lettres dont le contour devient un vrai profil (gravure, lettres en
 * relief). `anchor` est le point d'esquisse en bas à gauche de la première lettre (sur la ligne
 * de base) ; `height` est la hauteur des majuscules en mm ; `angle` l'inclinaison de la ligne en
 * degrés (sens trigonométrique, 0 : horizontale).
 */
export interface SketchText extends CurveFlags {
  id: string;
  type: 'text';
  anchor: string;
  text: string;
  height: number;
  angle?: number;
  /**
   * Position de `anchor` sur la ligne de base : début (`left`, défaut), milieu (`center`) ou fin
   * (`right`) du texte. Centré, un texte qui change de longueur reste centré sur son ancrage.
   */
  align?: TextAlign;
  /**
   * Hauteur de `anchor` : sur la ligne de base (`baseline`, défaut) ou au milieu des majuscules
   * (`middle`), qui garde le texte centré en hauteur quand il est réduit.
   */
  verticalAlign?: TextVerticalAlign;
  /** Longueur maximale (mm) : un texte plus long est réduit (hauteur diminuée) pour y tenir. */
  maxWidth?: number;
  /**
   * Paramètre texte du projet qui fournit les lettres (ex. `prenom = "Léa"`) : `text` en reçoit la
   * valeur à chaque changement des paramètres.
   */
  parameter?: string;
}

export type TextAlign = 'left' | 'center' | 'right';
export type TextVerticalAlign = 'baseline' | 'middle';

/**
 * Tampon : forme vectorielle posée en un seul élément. `anchor` est le centre de la forme, `size`
 * son plus grand côté (mm) et `angle` sa rotation (degrés, sens trigonométrique). `outline` porte
 * le contour normalisé lui-même (voir sketch/stamp.ts) : le projet ne dépend pas de la galerie.
 */
export interface SketchStamp extends CurveFlags {
  id: string;
  type: 'stamp';
  anchor: string;
  name: string;
  outline: string;
  size: number;
  angle?: number;
}

export type SketchEntity = SketchPoint | SketchLine | SketchCircle | SketchArc | SketchEllipse | SketchSpline | SketchText | SketchStamp;
export type SketchCurve = SketchLine | SketchCircle | SketchArc | SketchEllipse | SketchSpline | SketchText | SketchStamp;

interface ConstraintBase<T extends string> {
  id: string;
  type: T;
}

/** Position d'affichage d'une cote (décalage perpendiculaire en mm), sans effet géométrique. */
export interface DimensionPlacement {
  /** Équation de la cote si elle utilise des paramètres du projet (ex. « largeur/2 ») : recalculée quand un paramètre change. */
  expression?: string;
  /**
   * Placement d'affichage choisi à la souris (mm, repère de l'esquisse), sans effet géométrique :
   * longueur / distance alignée : décalage latéral de la ligne de cote ; distance horizontale ou
   * verticale : position de la ligne de cote par rapport au milieu des deux points ; diamètre /
   * rayon : longueur du repère au-delà du cercle ; angle : rayon de l'arc ; distance point-segment :
   * glissement le long du segment. Absent : placement automatique.
   */
  offset?: number;
  /** Diamètre / rayon : direction du libellé (degrés). */
  labelAngle?: number;
  /** Cote pilotée : affiche la mesure sans contraindre l'esquisse (`value` : dernière mesure). */
  driven?: boolean;
}

export type CoincidentConstraint = ConstraintBase<'coincident'> & { a: string; b: string };
export type HorizontalConstraint = ConstraintBase<'horizontal'> & { line: string };
export type VerticalConstraint = ConstraintBase<'vertical'> & { line: string };
/** Longueur d'un segment. */
export type LengthConstraint = ConstraintBase<'length'> & DimensionPlacement & { line: string; value: number };
/** Distance alignée entre deux points. */
export type DistanceConstraint = ConstraintBase<'distance'> & DimensionPlacement & { a: string; b: string; value: number };
/** Distance horizontale : x(b) − x(a) = value (value ≥ 0). */
export type DistanceXConstraint = ConstraintBase<'distanceX'> & DimensionPlacement & { a: string; b: string; value: number };
/** Distance verticale : y(b) − y(a) = value (value ≥ 0). */
export type DistanceYConstraint = ConstraintBase<'distanceY'> & DimensionPlacement & { a: string; b: string; value: number };
/** Diamètre ou rayon d'un cercle ou d'un arc (champ `circle` : identifiant de l'un ou de l'autre). */
export type DiameterConstraint = ConstraintBase<'diameter'> & DimensionPlacement & { circle: string; value: number };
export type RadiusConstraint = ConstraintBase<'radius'> & DimensionPlacement & { circle: string; value: number };
/** Deux segments `a` et `b` parallèles (même direction ou directions opposées). */
export type ParallelConstraint = ConstraintBase<'parallel'> & { a: string; b: string };
/** Deux segments `a` et `b` perpendiculaires. */
export type PerpendicularConstraint = ConstraintBase<'perpendicular'> & { a: string; b: string };
/** Deux segments `a` et `b` sur une même droite. */
export type CollinearConstraint = ConstraintBase<'collinear'> & { a: string; b: string };
/** Deux segments de même longueur, ou deux cercles de même rayon. */
export type EqualConstraint = ConstraintBase<'equal'> & { a: string; b: string };
/**
 * Tangence : `a` segment ou cercle, `b` cercle. Pour deux cercles, `internal` indique que l'un
 * est à l'intérieur de l'autre (choisi d'après le dessin au moment de l'ajout). Avec une spline
 * (en `a` ou en `b`), la tangence porte sur la poignée du point où elle touche l'autre courbe.
 */
export type TangentConstraint = ConstraintBase<'tangent'> & { a: string; b: string; internal?: boolean };
/** Point posé sur une courbe (sur la droite qui porte un segment, ou sur un cercle). */
export type PointOnConstraint = ConstraintBase<'pointOn'> & { point: string; curve: string };
/** Point au milieu d'un segment. */
export type MidpointConstraint = ConstraintBase<'midpoint'> & { point: string; line: string };
/**
 * Symétrie : les points `a` et `b` sont symétriques par rapport à `about`, un point (centre de
 * symétrie) ou un segment / axe (axe de symétrie, pris comme droite infinie).
 */
export type SymmetricConstraint = ConstraintBase<'symmetric'> & { a: string; b: string; about: string };
/**
 * Angle entre deux segments, en degrés (0 < value < 180), mesuré entre leurs directions
 * (du premier point vers le second) ; `supplementary` retourne la direction de `b`.
 */
export type AngleConstraint = ConstraintBase<'angle'> & DimensionPlacement & { a: string; b: string; value: number; supplementary?: boolean };
/** Distance d'un point à la droite qui porte un segment. */
export type PointLineDistanceConstraint = ConstraintBase<'pointLineDistance'> & DimensionPlacement & { point: string; line: string; value: number };

export type SketchConstraint =
  | CoincidentConstraint
  | HorizontalConstraint
  | VerticalConstraint
  | LengthConstraint
  | DistanceConstraint
  | DistanceXConstraint
  | DistanceYConstraint
  | DiameterConstraint
  | RadiusConstraint
  | ParallelConstraint
  | PerpendicularConstraint
  | CollinearConstraint
  | EqualConstraint
  | TangentConstraint
  | PointOnConstraint
  | MidpointConstraint
  | SymmetricConstraint
  | AngleConstraint
  | PointLineDistanceConstraint;

export type ConstraintType = SketchConstraint['type'];
export type DimensionConstraint = Extract<SketchConstraint, { value: number }>;

/** Cote pilotée : ignorée par le solveur, elle ne fait qu'afficher la mesure. */
export function isDriven(c: SketchConstraint | { driven?: boolean }): boolean {
  return 'driven' in c && c.driven === true;
}

export const DIMENSION_TYPES: readonly ConstraintType[] = [
  'length',
  'distance',
  'distanceX',
  'distanceY',
  'diameter',
  'radius',
  'angle',
  'pointLineDistance',
];

/** Entités visées par une contrainte (points, segments, cercles). */
export function constraintReferences(c: SketchConstraint): string[] {
  switch (c.type) {
    case 'coincident':
    case 'distance':
    case 'distanceX':
    case 'distanceY':
    case 'parallel':
    case 'perpendicular':
    case 'collinear':
    case 'equal':
    case 'tangent':
    case 'angle':
      return [c.a, c.b];
    case 'horizontal':
    case 'vertical':
    case 'length':
      return [c.line];
    case 'diameter':
    case 'radius':
      return [c.circle];
    case 'pointOn':
      return [c.point, c.curve];
    case 'midpoint':
    case 'pointLineDistance':
      return [c.point, c.line];
    case 'symmetric':
      return [c.a, c.b, c.about];
  }
}

/** Une courbe d'esquisse ne compte pas dans le contour du volume (construction ou reprise). */
/** Courbe ignorée pour le volume : de construction, ou reprise de la pièce sans `construction: false`. */
export function isConstructionCurve(e: SketchCurve): boolean {
  return e.reference ? e.construction !== false : !!e.construction;
}

export function isDimension(c: SketchConstraint): c is DimensionConstraint {
  return 'value' in c;
}

export interface SketchParams {
  support: SketchSupport;
  entities: SketchEntity[];
  constraints: SketchConstraint[];
}

// ---------------------------------------------------------------------------
// Fonctions volumiques

/**
 * Sens de l'opération par rapport à la normale de l'esquisse :
 * - extrusion : `default` = du côté de la normale (vers l'extérieur d'une face) ;
 * - poche : `default` = contre la normale (dans la matière sous une face) ;
 * - `reversed` inverse ce sens, `symmetric` répartit de part et d'autre du plan.
 */
/** Sens d'une extrusion ou d'une poche ; `twoSides` : deux longueurs différentes de part et d'autre du plan. */
export type ExtentDirection = 'default' | 'reversed' | 'symmetric' | 'twoSides';

/** Axe de révolution : un axe du repère de l'esquisse, ou l'un de ses segments (souvent de construction). */
/**
 * Axe d'une révolution : un axe de son esquisse, un de ses segments, ou (`axis`) un axe du repère,
 * un axe de construction ou une arête de la pièce (droite, ou l'axe d'un bord rond). Cet axe doit
 * être parallèle au plan de l'esquisse (il peut en être écarté).
 */
export type RevolveAxis = { kind: 'sketch-x' } | { kind: 'sketch-y' } | { kind: 'line'; lineId: string } | { kind: 'axis'; axis: PatternAxis };

/** Révolution d'un profil fermé autour d'un axe de son esquisse ; `angle` en degrés (0 < angle ≤ 360). */
export interface RevolveParams {
  sketchId: Id;
  axis: RevolveAxis;
  angle: number;
  /**
   * Décalage de départ (degrés) : la révolution part de cet angle autour de l'axe au lieu du plan
   * de l'esquisse (dans le sens de rotation). Absent : 0.
   */
  startAngle?: number;
  /** Tourne dans l'autre sens (utile pour une révolution partielle). */
  reversed: boolean;
  /** Ajouter le volume tourné, le creuser (gorge, cône de perçage…) ou garder la partie commune. */
  operation: VolumeOperation;
}

/** Direction ou axe d'une répétition : un axe du repère (passant par l'origine) ou une arête de la pièce. */
export type PatternAxis = { kind: 'axis'; axis: 'X' | 'Y' | 'Z' } | { kind: 'edge'; edge: EdgeRef } | { kind: 'datum'; featureId: Id };

/** Seconde direction d'une répétition linéaire (grille). */
export interface PatternDirection {
  axis: PatternAxis;
  count: number;
  spacing: number;
  reversed: boolean;
}

/**
 * Répétition d'une étape volumique (extrusion, poche, révolution) : ses exemplaires sont ajoutés
 * (ou retirés, pour une poche) le long d'une direction, en grille, autour d'un axe, ou le long
 * d'un chemin (une ou plusieurs lignes d'esquisse bout à bout).
 * `count` compte l'original ; en circulaire, `angle` (degrés) est l'angle total : 360 répartit
 * les exemplaires sur un tour complet, sinon le premier et le dernier sont séparés de `angle`.
 */
export interface PatternParams {
  sourceId: Id;
  /** Autres étapes répétées avec la première, aux mêmes emplacements (dans l'ordre de l'historique). */
  extraSourceIds?: Id[];
  kind: 'linear' | 'circular' | 'path';
  /** Linéaire : direction ; circulaire : axe de rotation (inutilisé le long d'un chemin). */
  axis: PatternAxis;
  count: number;
  /** Linéaire, ou chemin sans répartition : distance entre deux exemplaires voisins (mm). */
  spacing: number;
  /** Chemin : l'esquisse dont les lignes, arcs et courbes, mis bout à bout, forment le chemin. */
  pathId?: Id;
  /** Chemin : exemplaires répartis sur toute la longueur (sinon espacés de `spacing`). Défaut : vrai. */
  pathFit?: boolean;
  /** Chemin : les exemplaires tournent pour suivre la direction du chemin. Défaut : vrai. */
  pathAligned?: boolean;
  /** Circulaire : angle total (degrés). */
  angle: number;
  reversed: boolean;
  second?: PatternDirection;
}

/** Plan de symétrie : un plan d'origine (XY, XZ, YZ), une face plane de la pièce ou un plan de construction. */
export type MirrorPlane = { kind: 'plane'; plane: PlaneName } | { kind: 'face'; ref: FaceRef } | { kind: 'datum'; featureId: Id };

/**
 * Plan de construction : un plan d'origine, une face plane ou un autre plan de construction,
 * décalé de `offset` mm le long de sa normale, puis incliné de `angle` degrés autour de la
 * charnière `hinge` (axe X, Y ou Z passant par l'origine, ou arête droite de la pièce). Il ne
 * change pas la pièce : il sert de support d'esquisse, de plan de symétrie ou de découpe.
 */
/**
 * Axe de construction : la droite passant par `position` le long de l'axe `direction` (`kind`
 * `line`), ou reprise d'une arête de la pièce (`edge` : la droite d'une arête droite, l'axe du
 * bord d'un trou). Il ne change pas la pièce : il sert d'axe de répétition ou de charnière.
 */
export interface DatumAxisParams {
  /** `sketch` : le long d'un segment d'esquisse, ou perpendiculaire à l'esquisse par le centre d'un cercle, d'un arc ou par un point. */
  kind: 'line' | 'edge' | 'sketch';
  position: { x: number; y: number; z: number };
  direction: 'X' | 'Y' | 'Z';
  edge?: EdgeRef;
  sketch?: { sketchId: Id; entityId: string };
}

/** Point désigné pour un plan de construction : l'origine, ou un bout, le milieu ou le centre d'une arête. */
export type DatumPoint =
  | { kind: 'origin' }
  | { kind: 'edge'; edge: EdgeRef; at: 'start' | 'end' | 'mid' | 'center' }
  /** Point d'une esquisse de la pièce (placée avant). */
  | { kind: 'sketch'; sketchId: Id; entityId: string };

/**
 * Façon de construire un plan (absent : `offset`) :
 * - `offset` : `base` décalé, incliné de `angle` autour de `hinge` ;
 * - `midplane` : entre `base` et `second` (plan médian s'ils sont parallèles, bissecteur sinon) ;
 * - `threePoints` : par les trois `points` ;
 * - `normalToEdge` : perpendiculaire à `edge`, au point `along` (0 : début, 1 : fin) ;
 * - `tangent` : tangent au cylindre dont `edge` est le bord rond, à `angle` autour de son axe ;
 * - `parallelPoint` : parallèle à `base`, passant par `points[0]` ;
 * - `edgePoint` : contenant l'arête droite `edge` et passant par `points[0]` ;
 * - `sketchLine` : contenant le segment d'esquisse `sketchElement`, perpendiculaire à l'esquisse.
 * `sketchElement` remplace `edge` quand il est donné : un segment d'esquisse (perpendiculaire à
 * une arête, arête et point) ou un cercle / arc d'esquisse (tangent à un cylindre).
 * Dans tous les cas, `offset` décale ensuite le plan le long de sa normale.
 */
export type DatumPlaneMode = 'offset' | 'midplane' | 'threePoints' | 'normalToEdge' | 'tangent' | 'parallelPoint' | 'edgePoint' | 'sketchLine';

export interface DatumPlaneParams {
  mode?: DatumPlaneMode;
  base: MirrorPlane;
  offset: number;
  angle: number;
  hinge: PatternAxis;
  second?: MirrorPlane;
  points?: DatumPoint[];
  edge?: EdgeRef;
  sketchElement?: { sketchId: Id; entityId: string };
  along?: number;
}

/**
 * Symétrie (miroir) : la copie symétrique de toute la pièce, ou du volume ajouté / retiré par une
 * étape (extrusion, poche, révolution), par rapport à un plan.
 */
export interface MirrorParams {
  /**
   * Toute la pièce, ou des étapes : `featureId` puis `extraFeatureIds` (autres étapes reflétées
   * avec la première, appliquées dans l'ordre de l'historique), ou (`otherPart`) une autre pièce du
   * projet : la variante symétrique, qui suit les modifications de l'original.
   */
  source: { kind: 'part' } | { kind: 'feature'; featureId: Id; extraFeatureIds?: Id[] } | { kind: 'otherPart'; partId: Id };
  plane: MirrorPlane;
  /**
   * Toute la pièce seulement : moitié gardée, reflétée de l'autre côté à la place de la moitié
   * qui s'y trouvait — du côté où pointe la normale du plan (`normal`) ou de l'autre (`opposite`).
   * Absent : la pièce entière et son reflet sont réunis.
   */
  keep?: 'normal' | 'opposite';
}

/**
 * Épaissir : toute la pièce est décalée de `distance` mm (positif : elle grossit ; négatif : elle
 * s'amincit), par exemple pour ajouter du jeu entre deux pièces imprimées. Coins arrondis
 * (décalage exact) ou vifs.
 */
/**
 * Tôle : le contour fermé d'une esquisse, d'une épaisseur, dans un matériau pliable. La pièce
 * devient une pièce de tôlerie : bords pliés et plis s'appliquent à la tôle à plat, qui reste son
 * développé (voir `domain/sheet-metal.ts`).
 */
export interface SheetParams {
  sketchId: Id;
  /** Épaisseur (mm). */
  thickness: number;
  /** Matériau (`SHEET_MATERIALS`) : rayon minimal, angle maximal, facteur K. */
  materialId: string;
  /** Rayon intérieur des plis par défaut (mm). */
  radius: number;
  /** Vrai : la tôle est sous le plan de l'esquisse (sinon au-dessus, côté normale). */
  reversed: boolean;
}

/**
 * Image de référence (calque) posée sur un plan ou une face, pour redessiner une pièce d'après une
 * photo ou un plan scanné. Elle ne change pas la pièce. Coordonnées dans le repère du support :
 * `center` (mm), largeur `width` (mm, la hauteur suit les proportions), rotation (degrés).
 */
export interface ImageParams {
  /** Ressource de l'image (PNG, JPEG, WebP) enregistrée dans le projet. */
  resourceId: Id;
  /** Taille de l'image d'origine (pixels). */
  pixels: { w: number; h: number };
  support: SketchSupport;
  center: { x: number; y: number };
  width: number;
  rotation: number;
  mirror: boolean;
  /** Opacité (0,1 à 1). */
  opacity: number;
  /**
   * Redressement (perspective) : les 4 coins d'un rectangle connu, en fraction de l'image (0 → 1,
   * y vers le haut), dans l'ordre bas-gauche, bas-droit, haut-droit, haut-gauche, et ses
   * proportions (largeur / hauteur). L'image redressée montre ce rectangle au centre, avec une
   * marge d'une demi-largeur et d'une demi-hauteur tout autour.
   */
  perspective?: { corners: [Vec2Like, Vec2Like, Vec2Like, Vec2Like]; aspect: number };
}

export interface Vec2Like {
  x: number;
  y: number;
}

/** Côté vers lequel un pli remonte : celui de la normale de la tôle (`up`) ou l'autre. */
export type BendDirection = 'up' | 'down';

/** Bord plié : un rebord ajouté le long d'arêtes droites du contour de la tôle, puis plié. */
export interface FlangeParams {
  edges: EdgeRef[];
  /** Longueur droite du rebord après le pli (mm). */
  length: number;
  /** Angle du pli (degrés, 0 à 180). */
  angle: number;
  direction: BendDirection;
  /** Rayon intérieur (mm) ; absent : celui de la tôle. */
  radius?: number;
}

/** Pli sur une ligne : la tôle se plie le long d'un trait d'esquisse posé sur elle. */
export interface FoldParams {
  sketchId: Id;
  /** Segment de l'esquisse qui sert de ligne de pli ; absent : le premier segment. */
  lineId?: string;
  angle: number;
  direction: BendDirection;
  /** Côté du trait qui se plie (en allant du premier au second point du segment). */
  side: 'left' | 'right';
  radius?: number;
}

export interface ThickenParams {
  distance: number;
  corners: 'round' | 'sharp';
}

/**
 * Dépouille : les faces choisies (planes ou cylindriques) sont inclinées de `angle` degrés autour
 * du plan neutre, où elles ne bougent pas ; la pièce rétrécit en s'éloignant de ce plan (dans le
 * sens +X, +Y ou +Z d'un plan d'origine, vers l'intérieur de la pièce pour une face), comme une
 * pièce qui doit sortir d'un moule. `reversed` inverse ce sens.
 */
export interface DraftParams {
  faces: FaceRef[];
  angle: number;
  neutral: MirrorPlane;
  reversed: boolean;
}

/** Côté gardé par une découpe : sous le plan, au-dessus, ou les deux morceaux écartés. */
export type SplitKeep = 'below' | 'above' | 'both';

/**
 * Découpe en deux par un plan. Le plan est un plan d'origine (normale +X, +Y ou +Z) placé à la
 * coordonnée `offset`, ou une face plane décalée de `offset` le long de sa normale (négatif :
 * dans la pièce). « Au-dessus » est le côté vers lequel pointe la normale. Avec `both`, le
 * morceau du dessus est écarté de `gap` mm pour que les deux morceaux restent séparés.
 */
export interface SplitParams {
  plane: MirrorPlane;
  offset: number;
  keep: SplitKeep;
  gap: number;
}

export type PrimitiveShape = 'box' | 'cylinder' | 'sphere' | 'torus' | 'cone' | 'pyramid' | 'prism' | 'wedge';

/**
 * Ce que fait un volume dessiné avec la pièce : l'ajouter, le creuser, ou ne garder que la
 * matière commune aux deux (intersection, outil du niveau Expert).
 */
export type VolumeOperation = 'add' | 'cut' | 'common';

/**
 * Forme toute faite, ajoutée à la pièce ou creusée dedans (`cut`, comme un trou). Boîte : coin
 * en `position`, `width` (X) × `depth` (Y) × `height` (Z) ; cylindre : centre de la base,
 * `diameter` × `height` ; sphère : centre, `diameter` ; tore (anneau) : centre, `diameter` de la
 * ligne centrale et `thickness` (diamètre du tube) ; cône : centre de la base, `diameter` en bas,
 * `topDiameter` en haut (0 : pointe), `height` ; pyramide : base polygonale régulière à `sides`
 * côtés inscrite dans `diameter`, sommet de `topDiameter` (0 : pointe) ; prisme : polygone régulier
 * à `sides` côtés inscrit dans `diameter`, sur `height` ; rampe : coin en `position`, `width` (X,
 * sens de la pente) × `depth` (Y) × `height` (Z, côté haut en X = 0). Les dimensions inutiles sont
 * conservées pour pouvoir changer de forme sans tout ressaisir.
 */
export interface PrimitiveParams {
  shape: PrimitiveShape;
  position: { x: number; y: number; z: number };
  width: number;
  depth: number;
  height: number;
  diameter: number;
  thickness: number;
  /** Cône, pyramide : diamètre du haut (0 : pointe). Absent : 0. */
  topDiameter?: number;
  /** Pyramide, prisme : nombre de côtés (3 à 24). Absent : 4 (pyramide), 6 (prisme). */
  sides?: number;
  /**
   * Pyramide régulière : toutes les arêtes de même longueur (faces latérales en triangles
   * équilatéraux ; 3 côtés : tétraèdre, 4 faces identiques). La hauteur est alors calculée, le haut
   * est une pointe. Possible jusqu'à 5 côtés.
   */
  regular?: boolean;
  operation: VolumeOperation;
}

/**
 * Déplacer : toute la pièce (son volume à ce point de l'historique) tourne de `angle` degrés autour
 * de l'axe `axis` passant par `center`, puis se décale de `translation` (mm). Les faces gardent
 * leurs références. `copy` garde l'original et ajoute la copie déplacée.
 */
export interface MoveParams {
  translation: { x: number; y: number; z: number };
  axis: 'X' | 'Y' | 'Z';
  angle: number;
  center: { x: number; y: number; z: number };
  copy: boolean;
}

/** Générateur : roue dentée droite (développante), crémaillère, poulie crantée, courroie ou engrenage conique. */
export type GearKind = 'spur' | 'rack' | 'pulley' | 'belt' | 'bevel';

/** Engrenage conique : le pignon (`teeth` dents), la roue (`teeth2` dents) ou les deux en prise. */
export type BevelMember = 'pinion' | 'wheel' | 'pair';

/** Courroies crantées : GT2 (pas 2, 3, 5 mm) et T (pas 2,5, 5, 10 mm). */
export type BeltProfile = 'GT2-2' | 'GT2-3' | 'GT2-5' | 'T2.5' | 'T5' | 'T10';

/**
 * Pièce générée, extrudée selon Z sur `thickness` à partir de `position` : centre de la roue ou de
 * la poulie, ou point de la ligne primitive au début de la crémaillère (dents vers +Y). Roue et
 * crémaillère : `module` (mm) et `pressureAngle` (°) ; elles engrènent si ces deux valeurs sont
 * égales. Poulie : profil de courroie `belt` ; `flanges` ajoute deux joues (épaisseur 1 mm).
 * `bore` : alésage central (0 : aucun) ; `rackHeight` : hauteur du corps sous les dents.
 */
export interface GearParams {
  kind: GearKind;
  module: number;
  pressureAngle: number;
  teeth: number;
  belt: BeltProfile;
  thickness: number;
  bore: number;
  rackHeight: number;
  flanges: boolean;
  /**
   * Courroie fermée (kind `belt`) : dents de la seconde poulie (la première : `teeth`) et entraxe
   * (mm). La première poulie est centrée sur `position`, la seconde à `centerDistance` selon +X.
   */
  teeth2?: number;
  centerDistance?: number;
  /**
   * Engrenage conique (kind `bevel`), axes à 90° : le pignon a `teeth` dents, la roue `teeth2` ;
   * `thickness` est la largeur de denture, mesurée le long du cône. `module` : module au grand
   * bout. La pièce est posée sur sa face d'appui (centre en `position`), dents vers +Z ; en paire,
   * la roue engrène, son axe selon X passant par le sommet commun des cônes.
   * `spiralAngle` (°, 0 : dents droites) et `spiralHand` (sens de la spirale du pignon, la roue a
   * le sens opposé) ; `backlash` : jeu entre dents (mm, au grand bout) ; `hubLength` et
   * `hubDiameter` : moyeu derrière la face d'appui (0 : aucun).
   */
  bevelMember?: BevelMember;
  spiralAngle?: number;
  spiralHand?: 'left' | 'right';
  backlash?: number;
  hubLength?: number;
  hubDiameter?: number;
  position: { x: number; y: number; z: number };
  operation: VolumeOperation;
}

export type GearFeature = FeatureBase<'gear', GearParams>;

/**
 * Profilé aluminium : série 20 (rainure de 6 mm), V-slot (entrée en V) ou T-slot (entrée droite),
 * ou MakerBeam 10 × 10 (rainure de 3 mm).
 */
export type BeamSystem = 'vslot' | 'tslot' | 'makerbeam';
/** Section en mm : largeur × hauteur, par modules de 20 mm (10 mm pour le MakerBeam). */
export type BeamSize = '2020' | '2040' | '2060' | '2080' | '4040' | '4080' | '1010';

/**
 * Profilé : section normalisée (une rainure par module de 20 mm sur chaque face, un alésage Ø 4,2
 * par module), extrudée de `length` le long de `axis`, depuis `position` (centre de la section).
 */
export interface BeamParams {
  system: BeamSystem;
  size: BeamSize;
  length: number;
  axis: 'X' | 'Y' | 'Z';
  position: { x: number; y: number; z: number };
  operation: VolumeOperation;
}

export type BeamFeature = FeatureBase<'beam', BeamParams>;

/**
 * Filetage : tige filetée ISO (filet à 60°, bouts chanfreinés) de diamètre extérieur `diameter`, sur
 * `length` le long de `axis` depuis `position` (centre de la base). Ajoutée : vis ou tige filetée ;
 * creusée : taraudage (prévoir 0,3 à 0,5 mm de plus que la vis à l'impression 3D).
 */
export interface ThreadParams {
  diameter: number;
  /** Pas en mm, au plus le tiers du diamètre. Absent : pas ISO à gros filet du diamètre. */
  pitch?: number;
  length: number;
  axis: 'X' | 'Y' | 'Z';
  position: { x: number; y: number; z: number };
  operation: VolumeOperation;
}

export type ThreadFeature = FeatureBase<'thread', ThreadParams>;

/**
 * Coque : la pièce est vidée en gardant une paroi d'épaisseur `thickness` (mm). Les faces
 * `open` sont retirées (l'ouverture d'un pot, d'une boîte) ; sans face ouverte, la pièce est
 * creuse et fermée. `outward` ajoute la paroi à l'extérieur.
 */
export interface ShellParams {
  open: FaceRef[];
  thickness: number;
  outward: boolean;
}

/**
 * Lissage : un volume qui passe d'un contour à l'autre. Chaque esquisse donne un contour fermé
 * (sans trou) ; ils sont reliés dans l'ordre de l'historique. `ruled` : raccords droits.
 */
export interface LoftParams {
  sketchIds: Id[];
  ruled: boolean;
  operation: VolumeOperation;
}

/**
 * Balayage : le contour fermé de l'esquisse `profileId` suit le chemin dessiné dans l'esquisse
 * `pathId` (segments et arcs bout à bout, ouverts ou fermés). Le profil se dessine au début du
 * chemin, de préférence perpendiculaire à lui.
 */
export interface SweepParams {
  profileId: Id;
  pathId: Id;
  operation: VolumeOperation;
}

export interface ExtrudeParams {
  sketchId: Id;
  distance: number;
  direction: ExtentDirection;
  /**
   * Jusqu'à une face plane de la pièce (niveau Expert) : l'extrusion part de l'esquisse et s'arrête
   * sur le plan de cette face, du côté où elle se trouve ; `distance` et `direction` sont alors
   * ignorées. Absent : extrusion d'une longueur.
   */
  upTo?: FaceRef;
  /** Sens « deux côtés » : longueur du côté opposé à la normale (`distance` : côté normale). */
  distance2?: number;
  /**
   * Décalage du départ (mm, signé, le long de la normale de l'esquisse) : l'extrusion part d'un
   * plan parallèle à l'esquisse, décalé de cette valeur. Absent ou 0 : départ sur l'esquisse.
   */
  offset?: number;
}

export type PocketExtent = { kind: 'distance'; distance: number } | { kind: 'throughAll' };

export interface PocketParams {
  sketchId: Id;
  /** Profondeur dans le sens par défaut (dans la matière, contre la normale). */
  extent: PocketExtent;
  direction: ExtentDirection;
  /** Sens « deux côtés » : profondeur de l'autre côté du plan de l'esquisse (le long de la normale). */
  extent2?: PocketExtent;
  /** Décalage du départ, comme pour l'extrusion (`ExtrudeParams.offset`). */
  offset?: number;
}

/** Perçage : trou de passage, lamé (tête cylindrique noyée), fraisé (tête conique) ou à tarauder. */
export type HoleKind = 'clearance' | 'counterbore' | 'countersink' | 'tapped';

/**
 * Jeu d'un trou de passage : aucun (le diamètre de la vis), série fine, moyenne ou large d'ISO 273,
 * ou jeu choisi (`clearance`).
 */
export type HoleFit = 'none' | 'fine' | 'medium' | 'coarse' | 'custom';

/**
 * Perçage normalisé pour une vis métrique (`size`), ou d'un diamètre libre (`size` = `custom` :
 * `diameter` mm), à chaque point seul et à chaque centre de cercle de l'esquisse (le diamètre
 * dessiné ne compte pas). Le trou part du plan de
 * l'esquisse et entre dans la matière (`reversed` : de l'autre côté). `headDiameter` et
 * `headDepth` décrivent le lamage (diamètre, profondeur) ou la fraisure (diamètre, à 90°) ; ils
 * sont proposés par la norme et modifiables.
 */
export interface HoleParams {
  sketchId: Id;
  kind: HoleKind;
  size: MetricSize | 'custom';
  /** Diamètre du trou (mm) quand `size` vaut `custom`. */
  diameter?: number;
  /** Jeu choisi (mm, ajouté au diamètre de la vis) quand `fit` vaut `custom`. */
  clearance?: number;
  /**
   * Trou fileté (`kind` = `tapped`) : `tap` (perçage avant taraudage, ISO) ou `plastic` (la vis
   * forme elle-même son filet dans le plastique imprimé : 0,9 × diamètre de la vis).
   */
  thread?: 'tap' | 'plastic' | 'insert';
  fit: HoleFit;
  /** Vrai : traverse toute la pièce ; sinon profondeur `depth` (mm). */
  through: boolean;
  depth: number;
  reversed: boolean;
  headDiameter: number;
  headDepth: number;
  /**
   * Points de l'esquisse choisis un à un (identifiants de points ; un centre de cercle vaut le
   * cercle). Absent : tous les points seuls et tous les centres de cercles de l'esquisse.
   */
  points?: Id[];
}

/**
 * Cannelure de servomoteur : empreinte femelle de l'axe cannelé (palonnier imprimé), creusée dans
 * la pièce. `standard` : réglages tout faits (`custom` dès qu'un nombre est changé à la main).
 */
export type ServoSpline = 'mg90s' | '25t' | 'custom';

/**
 * Centre de la cannelure : le bord rond d'un bossage ou d'un trou cliqué dans la vue 3D (son axe),
 * ou un point d'esquisse ou le centre d'un cercle d'esquisse (axe perpendiculaire à l'esquisse).
 */
export type ServoTarget = { kind: 'edge'; edge: EdgeRef } | { kind: 'sketch'; sketchId: Id; entityId: string };

export interface ServoParams {
  standard: ServoSpline;
  /** Nombre de dents de l'axe du servo (21 pour un MG90S, 25 pour un MG996R). */
  teeth: number;
  /** Ø extérieur de l'empreinte en étoile : fond des creux où entrent les dents de l'axe (mm). */
  tipDiameter: number;
  /** Ø intérieur : pointes de l'empreinte, qui vont au pied des dents de l'axe (mm). */
  rootDiameter: number;
  /** Profondeur de l'empreinte cannelée (mm). */
  depth: number;
  /** Ø du trou de la vis du palonnier, à travers toute la pièce (0 : aucun). */
  screwDiameter: number;
  /** Absent tant que rien n'est choisi. */
  target?: ServoTarget;
  /** Vrai : creuse de l'autre côté (vers la normale de la face ou de l'esquisse). */
  reversed: boolean;
}

export interface ImportedSolidParams {
  resourceId: Id;
  /** Rang du solide dans le fichier embarqué (ordre de lecture déterministe). */
  solidIndex: number;
}

/** Congé : arrondi de rayon constant sur des arêtes. */
export interface FilletParams {
  edges: EdgeRef[];
  radius: number;
}

/** Chanfrein : biseau symétrique de longueur constante sur des arêtes. */
export interface ChamferParams {
  edges: EdgeRef[];
  /** Longueur du biseau ; mesurée sur la première face de chaque arête si le chanfrein n'est pas symétrique. */
  distance: number;
  /**
   * Forme du biseau : absente, la même longueur des deux côtés (45°) ; `twoDistances`, `distance`
   * sur la première face et `distance2` sur la seconde ; `distanceAngle`, `distance` sur la
   * première face et `angle` (degrés) entre cette face et le biseau.
   */
  mode?: 'twoDistances' | 'distanceAngle';
  distance2?: number;
  angle?: number;
  /** Échange les deux faces de chaque arête (la première distance passe de l'autre côté). */
  flip?: boolean;
}

// ---------------------------------------------------------------------------
// Ressources embarquées

/** Fichier importé conservé dans le projet : STEP (formes exactes) ou STL (triangles). */
export interface StepResource {
  id: Id;
  /** Fichier importé : solide STEP ou STL, ou image d'un calque (`image`). */
  kind: 'step' | 'stl' | 'image';
  /** Type MIME d'une image (image/png, image/jpeg, image/webp). */
  mime?: string;
  fileName: string;
  /** `utf8` : texte STEP tel quel ; `base64` : octets bruts encodés. */
  encoding: 'utf8' | 'base64';
  data: string;
  byteLength: number;
  sha256: string;
  importedAt: string;
}

export type Resource = StepResource;
