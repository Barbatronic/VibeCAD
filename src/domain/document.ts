/**
 * Opérations pures sur le document (aucune mutation). Les dépendances entre fonctions sont
 * fournies par un résolveur injecté (`DependencyResolver`), pour que le domaine ne dépende pas
 * du registre des fonctions.
 */
import { pruneSheets } from './material-sheets';
import { createId } from './ids';
import { DEFAULT_SHEET_MATERIAL, defaultBendRadius, sheetMaterial } from './sheet-metal';
import type {
  EngraveFeature,
  JointCoupling,
  VolumeOperation,
  SweepFeature,
  LoftFeature,
  ShellFeature,
  PrimitiveFeature,
  PrimitiveShape,
  MirrorFeature,
  MirrorParams,
  MirrorPlane,
  SplitFeature,
  DraftFeature,
  ThickenFeature,
  SheetFeature,
  ImageFeature,
  FlangeFeature,
  FoldFeature,
  GearFeature,
  BeamFeature,
  MoveFeature,
  HoleFeature,
  ServoFeature,
  HingeFeature,
  ServoTarget,
  PlaneFeature,
  AxisFeature,
  GearKind,
  PatternFeature,
  PatternParams,
  RevolveAxis,
  RevolveFeature,
  Assembly,
  AssemblyFastener,
  AssemblyInstance,
  AssemblyJoint,
  JointKind,
  CadDocument,
  ChamferFeature,
  EdgeRef,
  ExtentDirection,
  ExtrudeFeature,
  FaceRef,
  Feature,
  FeatureType,
  FilletFeature,
  Id,
  ImportedSolidFeature,
  Part,
  PocketExtent,
  PocketFeature,
  Resource,
  SketchFeature,
  SketchSupport,
} from './model';

export type DependencyResolver = (feature: Feature) => Id[];

export const PART_COLORS = ['#4f86c6', '#e08a3c', '#57a35b', '#a676c2', '#d05c5c', '#3fa7a3'] as const;

const FEATURE_PREFIX: Record<FeatureType, string> = {
  sketch: 'Esquisse',
  extrude: 'Extrusion',
  pocket: 'Poche',
  engrave: 'Gravure',
  revolve: 'Révolution',
  'imported-solid': 'Solide importé',
  fillet: 'Congé',
  chamfer: 'Chanfrein',
  pattern: 'Répétition',
  mirror: 'Symétrie',
  primitive: 'Forme',
  shell: 'Coque',
  loft: 'Lissage',
  sweep: 'Balayage',
  split: 'Découpe',
  draft: 'Dépouille',
  thicken: 'Épaisseur',
  gear: 'Engrenage',
  beam: 'Profilé',
  move: 'Déplacement',
  hole: 'Perçage',
  servo: 'Cannelure servo',
  hinge: 'Charnière',
  plane: 'Plan',
  axis: 'Axe',
  sheet: 'Tôle',
  flange: 'Bord plié',
  fold: 'Pli',
  image: 'Image',
};

export function nowIso(): string {
  return new Date().toISOString();
}

function allIds(doc: CadDocument): Set<string> {
  const ids = new Set<string>([doc.id]);
  for (const p of doc.parts) {
    ids.add(p.id);
    for (const f of p.features) ids.add(f.id);
  }
  for (const r of Object.keys(doc.resources)) ids.add(r);
  for (const m of doc.materials ?? []) ids.add(m.id);
  return ids;
}

/** Identifiant d'une nouvelle fiche matière du projet. */
export function newMaterialId(doc: CadDocument): Id {
  return createId('mat', allIds(doc));
}

export function createDocument(name = 'Projet sans titre'): CadDocument {
  const now = nowIso();
  const doc: CadDocument = {
    id: createId('doc'),
    name,
    units: 'mm',
    parts: [],
    resources: {},
    createdAt: now,
    modifiedAt: now,
  };
  return addPart(doc).doc;
}

export function nextPartName(doc: CadDocument): string {
  let n = doc.parts.length + 1;
  const names = new Set(doc.parts.map((p) => p.name));
  while (names.has(`Pièce ${n}`)) n++;
  return `Pièce ${n}`;
}

export function addPart(doc: CadDocument, name?: string): { doc: CadDocument; partId: Id } {
  const partId = createId('part', allIds(doc));
  const part: Part = {
    id: partId,
    name: name ?? nextPartName(doc),
    color: PART_COLORS[doc.parts.length % PART_COLORS.length]!,
    visible: true,
    features: [],
  };
  return { doc: { ...doc, parts: [...doc.parts, part] }, partId };
}

export function findPart(doc: CadDocument, partId: Id): Part | undefined {
  return doc.parts.find((p) => p.id === partId);
}

export function findFeature(doc: CadDocument, featureId: Id): { part: Part; feature: Feature; index: number } | undefined {
  for (const part of doc.parts) {
    const index = part.features.findIndex((f) => f.id === featureId);
    if (index >= 0) return { part, feature: part.features[index]!, index };
  }
  return undefined;
}

export function updatePart(doc: CadDocument, partId: Id, update: (part: Part) => Part): CadDocument {
  return { ...doc, parts: doc.parts.map((p) => (p.id === partId ? update(p) : p)) };
}

/**
 * Renomme une pièce, et ses insertions dans l'assemblage (et dans les ensembles) qui portaient
 * encore son nom (« Nom », « Nom (2) ») ; une insertion renommée autrement garde son nom.
 */
export function renamePart(doc: CadDocument, partId: Id, name: string): CadDocument {
  const old = findPart(doc, partId)?.name;
  const next = updatePart(doc, partId, (p) => ({ ...p, name }));
  if (old === undefined || old === name) return next;
  const rename = (i: AssemblyInstance): AssemblyInstance => {
    if (i.partId !== partId || i.subassemblyId) return i;
    if (i.name === old) return { ...i, name };
    const suffix = i.name.startsWith(old) && /^ \(\d+\)$/.test(i.name.slice(old.length)) ? i.name.slice(old.length) : null;
    return suffix ? { ...i, name: `${name}${suffix}` } : i;
  };
  return {
    ...next,
    ...(next.assembly ? { assembly: { ...next.assembly, instances: next.assembly.instances.map(rename) } } : {}),
    ...(next.subassemblies ? { subassemblies: next.subassemblies.map((sub) => ({ ...sub, instances: sub.instances.map(rename) })) } : {}),
  };
}

export function setPartVisible(doc: CadDocument, partId: Id, visible: boolean): CadDocument {
  return updatePart(doc, partId, (p) => ({ ...p, visible }));
}

export function setPartColor(doc: CadDocument, partId: Id, color: string): CadDocument {
  return updatePart(doc, partId, (p) => ({ ...p, color }));
}

export function setPartMaterial(doc: CadDocument, partId: Id, material: string): CadDocument {
  return updatePart(doc, partId, (p) => ({ ...p, material }));
}

export function removePart(doc: CadDocument, partId: Id): CadDocument {
  // Une matière que seule cette pièce utilisait quitte aussi le projet.
  let next: CadDocument = pruneSheets({ ...doc, parts: doc.parts.filter((p) => p.id !== partId) });
  // Les insertions de cette pièce dans l'assemblage (et leurs liaisons) disparaissent avec elle.
  const gone = (doc.assembly?.instances ?? []).filter((i) => i.partId === partId).map((i) => i.id);
  for (const id of gone) next = removeInstance(next, id);
  // De même dans les sous-assemblages (une liaison qui visait cette pièce dans un bloc est signalée).
  if (next.subassemblies) {
    next = {
      ...next,
      subassemblies: next.subassemblies.map((sub) => {
        let inner: CadDocument = { ...next, assembly: sub };
        for (const i of sub.instances) if (i.partId === partId && !i.subassemblyId) inner = removeInstance(inner, i.id);
        return { ...inner.assembly!, id: sub.id, name: sub.name };
      }),
    };
  }
  return collectUnusedResources(next);
}

// ---------------------------------------------------------------------------
// Assemblage

export function emptyAssembly(): Assembly {
  return { instances: [], joints: [] };
}

/** Insère une pièce dans l'assemblage, posée à côté des autres (la première est fixe, à l'origine). */
export function addInstance(doc: CadDocument, partId: Id, position: { x: number; y: number; z: number }): { doc: CadDocument; instanceId: Id } {
  const assembly = doc.assembly ?? emptyAssembly();
  const part = findPart(doc, partId);
  const taken = new Set(assembly.instances.map((i) => i.id));
  const id = createId('in', taken);
  const count = assembly.instances.filter((i) => i.partId === partId).length;
  const name = `${part?.name ?? 'Pièce'}${count > 0 ? ` (${count + 1})` : ''}`;
  const instance: AssemblyInstance = { id, partId, name, position };
  return { doc: { ...doc, assembly: { ...assembly, instances: [...assembly.instances, instance] } }, instanceId: id };
}

/** Retire une pièce insérée et les liaisons qui la concernent. */
/** Pièce fixe d'un assemblage : celle choisie, sinon la première insérée ; null s'il n'y en a aucune. */
export function fixedInstanceId(assembly: Assembly | undefined): Id | null {
  if (!assembly) return null;
  if (assembly.fixed === null) return null;
  if (assembly.fixed && assembly.instances.some((i) => i.id === assembly.fixed)) return assembly.fixed;
  return assembly.instances[0]?.id ?? null;
}

/** Choisit la pièce fixe de l'assemblage ouvert (`null` : aucune). */
export function setFixedInstance(doc: CadDocument, instanceId: Id | null): CadDocument {
  const assembly = doc.assembly;
  if (!assembly || (instanceId !== null && !assembly.instances.some((i) => i.id === instanceId))) return doc;
  return { ...doc, assembly: { ...assembly, fixed: instanceId } };
}

export function removeInstance(doc: CadDocument, instanceId: Id): CadDocument {
  const assembly = doc.assembly;
  if (!assembly) return doc;
  const { fixed: _f, ...rest } = assembly;
  // La pièce fixe retirée : la première restante le devient (comme sans choix).
  const kept = assembly.fixed === instanceId ? rest : assembly;
  return {
    ...doc,
    assembly: {
      ...kept,
      instances: assembly.instances.filter((i) => i.id !== instanceId),
      joints: assembly.joints.filter((j) => j.moving.instanceId !== instanceId && j.base.instanceId !== instanceId),
      ...(assembly.couplings
        ? {
            couplings: assembly.couplings.filter((c) =>
              [c.driver, c.driven].every((id) => assembly.joints.some((j) => j.id === id && j.moving.instanceId !== instanceId && j.base.instanceId !== instanceId)),
            ),
          }
        : {}),
      ...(assembly.fasteners ? { fasteners: assembly.fasteners.filter((f) => f.at.instanceId !== instanceId) } : {}),
    },
  };
}

export const JOINT_LABELS: Record<JointKind, string> = { fixed: 'Fixe', revolute: 'Pivot', slider: 'Glissière', cylindrical: 'Pivot glissant', spherical: 'Rotule', planar: 'Appui plan' };

/** Ce que fait chaque liaison, avec un exemple de la vie courante. */
export const JOINT_EXPLANATIONS: Record<JointKind, string> = {
  fixed: 'Les deux pièces sont collées : rien ne bouge, comme une étagère vissée au mur.',
  revolute: 'La pièce tourne autour d’un axe, comme une roue, une porte ou l’aiguille d’une montre.',
  slider: 'La pièce glisse le long d’un axe sans tourner, comme un tiroir.',
  cylindrical: 'La pièce tourne et glisse le long d’un axe, comme un piston ou le siège d’un tabouret à vis.',
  spherical: 'La pièce tourne dans tous les sens autour d’un point, comme l’épaule, une lampe de bureau ou une manette de jeu.',
  planar: 'La pièce glisse et tourne sur un plan sans le quitter, comme un verre posé sur une table.',
};

export function addJoint(doc: CadDocument, joint: Omit<AssemblyJoint, 'id' | 'name'>): { doc: CadDocument; jointId: Id } {
  const assembly = doc.assembly ?? emptyAssembly();
  const id = createId('jt', new Set(assembly.joints.map((j) => j.id)));
  const names = new Set(assembly.joints.map((j) => j.name));
  let n = assembly.joints.length + 1;
  while (names.has(`Liaison ${n}`)) n++;
  const full: AssemblyJoint = { ...joint, id, name: `Liaison ${n}` };
  return { doc: { ...doc, assembly: { ...assembly, joints: [...assembly.joints, full] } }, jointId: id };
}

export function updateJoint(doc: CadDocument, jointId: Id, update: (j: AssemblyJoint) => AssemblyJoint): CadDocument {
  const assembly = doc.assembly;
  if (!assembly) return doc;
  return { ...doc, assembly: { ...assembly, joints: assembly.joints.map((j) => (j.id === jointId ? update(j) : j)) } };
}

export function removeJoint(doc: CadDocument, jointId: Id): CadDocument {
  const assembly = doc.assembly;
  if (!assembly) return doc;
  const couplings = assembly.couplings?.filter((c) => c.driver !== jointId && c.driven !== jointId);
  return { ...doc, assembly: { ...assembly, joints: assembly.joints.filter((j) => j.id !== jointId), ...(couplings ? { couplings } : {}) } };
}

/** Ajoute un couplage (engrenage, crémaillère) entre deux liaisons. */
export function addCoupling(doc: CadDocument, coupling: Omit<JointCoupling, 'id'>): { doc: CadDocument; couplingId: Id } {
  const assembly = doc.assembly ?? emptyAssembly();
  const list = assembly.couplings ?? [];
  const id = createId('cp', new Set(list.map((c) => c.id)));
  return { doc: { ...doc, assembly: { ...assembly, couplings: [...list, { ...coupling, id }] } }, couplingId: id };
}

export function updateCoupling(doc: CadDocument, id: Id, change: (c: JointCoupling) => JointCoupling): CadDocument {
  const assembly = doc.assembly;
  if (!assembly?.couplings) return doc;
  return { ...doc, assembly: { ...assembly, couplings: assembly.couplings.map((c) => (c.id === id ? change(c) : c)) } };
}

export function removeCoupling(doc: CadDocument, id: Id): CadDocument {
  const assembly = doc.assembly;
  if (!assembly?.couplings) return doc;
  return { ...doc, assembly: { ...assembly, couplings: assembly.couplings.filter((c) => c.id !== id) } };
}

/** Ajoute un élément de visserie (nommé par sa désignation, pas de nom propre). */
export function addFastener(doc: CadDocument, fastener: Omit<AssemblyFastener, 'id'>): { doc: CadDocument; fastenerId: Id } {
  const assembly = doc.assembly ?? emptyAssembly();
  const list = assembly.fasteners ?? [];
  const id = createId('fs', new Set(list.map((f) => f.id)));
  return { doc: { ...doc, assembly: { ...assembly, fasteners: [...list, { ...fastener, id }] } }, fastenerId: id };
}

export function updateFastener(doc: CadDocument, fastenerId: Id, update: (f: AssemblyFastener) => AssemblyFastener): CadDocument {
  const assembly = doc.assembly;
  if (!assembly?.fasteners) return doc;
  return { ...doc, assembly: { ...assembly, fasteners: assembly.fasteners.map((f) => (f.id === fastenerId ? update(f) : f)) } };
}

export function removeFasteners(doc: CadDocument, ids: readonly Id[]): CadDocument {
  const assembly = doc.assembly;
  if (!assembly?.fasteners) return doc;
  const fasteners = assembly.fasteners.filter((f) => !ids.includes(f.id));
  const { fasteners: _old, ...rest } = assembly;
  return { ...doc, assembly: fasteners.length ? { ...rest, fasteners } : rest };
}

export function updateInstance(doc: CadDocument, instanceId: Id, update: (i: AssemblyInstance) => AssemblyInstance): CadDocument {
  const assembly = doc.assembly;
  if (!assembly) return doc;
  return { ...doc, assembly: { ...assembly, instances: assembly.instances.map((i) => (i.id === instanceId ? update(i) : i)) } };
}

export function nextFeatureName(part: Part, type: FeatureType): string {
  const prefix = FEATURE_PREFIX[type];
  const names = new Set(part.features.map((f) => f.name));
  let n = part.features.filter((f) => f.type === type).length + 1;
  while (names.has(`${prefix} ${n}`)) n++;
  return `${prefix} ${n}`;
}

export function newFeatureId(doc: CadDocument, type: FeatureType): Id {
  const prefix = { sketch: 'sk', extrude: 'ex', pocket: 'po', engrave: 'gr', revolve: 're', 'imported-solid': 'im', fillet: 'fi', chamfer: 'ch', pattern: 'pa', mirror: 'mi', primitive: 'pr', shell: 'sh', loft: 'lo', sweep: 'sw', split: 'sp', draft: 'dp', thicken: 'th', gear: 'ge', beam: 'bm', move: 'mv', hole: 'ho', servo: 'sv', hinge: 'hg', plane: 'pl', axis: 'ax', sheet: 'st', flange: 'fl', fold: 'fo', image: 'img' }[type];
  return createId(prefix, allIds(doc));
}

export function makeSketchFeature(doc: CadDocument, part: Part, support: SketchSupport): SketchFeature {
  return {
    id: newFeatureId(doc, 'sketch'),
    type: 'sketch',
    name: nextFeatureName(part, 'sketch'),
    visible: true,
    params: { support, entities: [], constraints: [] },
  };
}

export function makeExtrudeFeature(
  doc: CadDocument,
  part: Part,
  sketchId: Id,
  distance: number,
  direction: ExtentDirection = 'default',
): ExtrudeFeature {
  return {
    id: newFeatureId(doc, 'extrude'),
    type: 'extrude',
    name: nextFeatureName(part, 'extrude'),
    params: { sketchId, distance, direction },
  };
}

export function makeRevolveFeature(doc: CadDocument, part: Part, sketchId: Id, axis: RevolveAxis, angle = 360, reversed = false): RevolveFeature {
  return { id: newFeatureId(doc, 'revolve'), type: 'revolve', name: nextFeatureName(part, 'revolve'), params: { sketchId, axis, angle, startAngle: 0, reversed, operation: 'add' } };
}

/** Étapes qu'une répétition peut copier : celles qui ajoutent ou retirent un volume dessiné. */
export const PATTERN_SOURCE_TYPES: readonly FeatureType[] = ['extrude', 'pocket', 'revolve', 'primitive', 'loft', 'sweep'];

/** Étapes répétées par une répétition : la première, puis les autres. */
export function patternSources(params: PatternParams): Id[] {
  return [params.sourceId, ...(params.extraSourceIds ?? [])].filter(Boolean);
}

export function makePatternFeature(doc: CadDocument, part: Part, sourceId: Id, kind: PatternParams['kind'] = 'linear'): PatternFeature {
  return {
    id: newFeatureId(doc, 'pattern'),
    type: 'pattern',
    name: nextFeatureName(part, 'pattern'),
    params: { sourceId, kind, axis: { kind: 'axis', axis: kind === 'linear' ? 'X' : 'Z' }, count: kind === 'linear' ? 3 : 6, spacing: 10, angle: 360, reversed: false },
  };
}

/** Étapes reflétées par une symétrie (aucune : toute la pièce). */
export function mirrorSources(params: MirrorParams): Id[] {
  return params.source.kind === 'feature' ? [params.source.featureId, ...(params.source.extraFeatureIds ?? [])].filter(Boolean) : [];
}

export function makeMirrorFeature(doc: CadDocument, part: Part, source: MirrorParams['source'] = { kind: 'part' }, plane: MirrorPlane = { kind: 'plane', plane: 'YZ' }): MirrorFeature {
  return { id: newFeatureId(doc, 'mirror'), type: 'mirror', name: nextFeatureName(part, 'mirror'), params: { source, plane } };
}

export function makeSheetFeature(doc: CadDocument, part: Part, sketchId: Id, materialId = DEFAULT_SHEET_MATERIAL): SheetFeature {
  const material = sheetMaterial(materialId);
  const thickness = material.thicknesses.includes(1) ? 1 : material.thicknesses[0]!;
  return { id: newFeatureId(doc, 'sheet'), type: 'sheet', name: nextFeatureName(part, 'sheet'), params: { sketchId, thickness, materialId: material.id, radius: defaultBendRadius(material, thickness), reversed: false } };
}

export function makeFlangeFeature(doc: CadDocument, part: Part, edges: EdgeRef[] = []): FlangeFeature {
  return { id: newFeatureId(doc, 'flange'), type: 'flange', name: nextFeatureName(part, 'flange'), params: { edges, length: 20, angle: 90, direction: 'up' } };
}

export function makeFoldFeature(doc: CadDocument, part: Part, sketchId: Id): FoldFeature {
  return { id: newFeatureId(doc, 'fold'), type: 'fold', name: nextFeatureName(part, 'fold'), params: { sketchId, angle: 90, direction: 'up', side: 'right' } };
}

export function makeImageFeature(doc: CadDocument, part: Part, resourceId: Id, pixels: { w: number; h: number }, support: SketchSupport, width = 100): ImageFeature {
  return {
    id: newFeatureId(doc, 'image'),
    type: 'image',
    name: nextFeatureName(part, 'image'),
    visible: true,
    params: { resourceId, pixels, support, center: { x: 0, y: 0 }, width, rotation: 0, mirror: false, opacity: 0.6 },
  };
}

export function makeThickenFeature(doc: CadDocument, part: Part, distance = 0.2): ThickenFeature {
  return { id: newFeatureId(doc, 'thicken'), type: 'thicken', name: nextFeatureName(part, 'thicken'), params: { distance, corners: 'round' } };
}

export function makeDraftFeature(doc: CadDocument, part: Part, faces: FaceRef[] = []): DraftFeature {
  return { id: newFeatureId(doc, 'draft'), type: 'draft', name: nextFeatureName(part, 'draft'), params: { faces, angle: 5, neutral: { kind: 'plane', plane: 'XY' }, reversed: false } };
}

export function makeSplitFeature(doc: CadDocument, part: Part, offset = 0): SplitFeature {
  return { id: newFeatureId(doc, 'split'), type: 'split', name: nextFeatureName(part, 'split'), params: { plane: { kind: 'plane', plane: 'XY' }, offset, keep: 'below', gap: 10 } };
}

export function makePrimitiveFeature(doc: CadDocument, part: Part, shape: PrimitiveShape = 'box', operation: VolumeOperation = 'add'): PrimitiveFeature {
  return {
    id: newFeatureId(doc, 'primitive'),
    type: 'primitive',
    name: nextFeatureName(part, 'primitive'),
    params: { shape, position: { x: 0, y: 0, z: 0 }, width: 20, depth: 20, height: 20, diameter: 20, thickness: 6, topDiameter: 0, operation },
  };
}

/** Nom par défaut d'un générateur, selon ce qu'il fabrique (« Roue dentée 1 », « Poulie 2 »…). */
export const GEAR_NAMES: Record<GearKind, string> = { spur: 'Roue dentée', rack: 'Crémaillère', pulley: 'Poulie', belt: 'Courroie' };

/** Premier nom libre « Roue dentée n », « Poulie n »… (`exceptId` : l'étape renommée elle-même). */
export function gearName(part: Part, kind: GearKind, exceptId?: Id): string {
  const prefix = GEAR_NAMES[kind];
  const names = new Set(part.features.filter((f) => f.id !== exceptId).map((f) => f.name));
  let n = 1;
  while (names.has(`${prefix} ${n}`)) n++;
  return `${prefix} ${n}`;
}

/** Vrai si le nom est encore un nom automatique (l'utilisateur ne l'a pas renommé). */
export function isDefaultGearName(name: string): boolean {
  return Object.values(GEAR_NAMES).some((prefix) => new RegExp(`^${prefix} \\d+$`).test(name));
}

export function makeGearFeature(doc: CadDocument, part: Part, kind: GearKind = 'spur'): GearFeature {
  return {
    id: newFeatureId(doc, 'gear'),
    type: 'gear',
    name: gearName(part, kind),
    params: { kind, module: 1.5, pressureAngle: 20, teeth: 20, belt: 'GT2-2', thickness: 8, bore: 5, rackHeight: 5, flanges: true, position: { x: 0, y: 0, z: 0 }, operation: 'add' },
  };
}

export function makeBeamFeature(doc: CadDocument, part: Part): BeamFeature {
  return {
    id: newFeatureId(doc, 'beam'),
    type: 'beam',
    name: nextFeatureName(part, 'beam'),
    params: { system: 'vslot', size: '2020', length: 200, axis: 'Z', position: { x: 0, y: 0, z: 0 }, operation: 'add' },
  };
}

export function makeMoveFeature(doc: CadDocument, part: Part): MoveFeature {
  return {
    id: newFeatureId(doc, 'move'),
    type: 'move',
    name: nextFeatureName(part, 'move'),
    params: { translation: { x: 10, y: 0, z: 0 }, axis: 'Z', angle: 0, center: { x: 0, y: 0, z: 0 }, copy: false },
  };
}

export function makeHoleFeature(doc: CadDocument, part: Part, sketchId: Id, reversed = false): HoleFeature {
  return {
    id: newFeatureId(doc, 'hole'),
    type: 'hole',
    name: nextFeatureName(part, 'hole'),
    params: { sketchId, kind: 'clearance', size: 'M3', fit: 'medium', through: true, depth: 10, reversed, headDiameter: 6.5, headDepth: 3.4 },
  };
}

/** Cannelure de servo réglée pour un MG90S (21 dents), centrée sur `target` s'il est donné. */
export function makeServoFeature(doc: CadDocument, part: Part, target?: ServoTarget): ServoFeature {
  return {
    id: newFeatureId(doc, 'servo'),
    type: 'servo',
    name: nextFeatureName(part, 'servo'),
    params: { standard: 'mg90s', teeth: 21, tipDiameter: 5.25, rootDiameter: 4.4, depth: 3, screwDiameter: 2.8, reversed: false, ...(target ? { target } : {}) },
  };
}

/** Charnière à 5 charnons Ø 6, jeu 0,4, trou Ø 2 pour un axe en filament de 1,75 mm. */
export function makeHingeFeature(doc: CadDocument, part: Part, params: Partial<HingeFeature['params']> = {}): HingeFeature {
  return {
    id: newFeatureId(doc, 'hinge'),
    type: 'hinge',
    name: nextFeatureName(part, 'hinge'),
    params: { knuckles: 5, diameter: 6, clearance: 0.4, pinDiameter: 2, side: 'odd', ...params },
  };
}

export function makePlaneFeature(doc: CadDocument, part: Part): PlaneFeature {
  return {
    id: newFeatureId(doc, 'plane'),
    type: 'plane',
    name: nextFeatureName(part, 'plane'),
    params: { base: { kind: 'plane', plane: 'XY' }, offset: 10, angle: 0, hinge: { kind: 'axis', axis: 'X' } },
  };
}

export function makeAxisFeature(doc: CadDocument, part: Part): AxisFeature {
  return { id: newFeatureId(doc, 'axis'), type: 'axis', name: nextFeatureName(part, 'axis'), params: { kind: 'line', position: { x: 0, y: 0, z: 0 }, direction: 'Z' } };
}

export function makeShellFeature(doc: CadDocument, part: Part, open: FaceRef[] = [], thickness = 2): ShellFeature {
  return { id: newFeatureId(doc, 'shell'), type: 'shell', name: nextFeatureName(part, 'shell'), params: { open, thickness, outward: false } };
}

export function makeLoftFeature(doc: CadDocument, part: Part, sketchIds: Id[]): LoftFeature {
  return { id: newFeatureId(doc, 'loft'), type: 'loft', name: nextFeatureName(part, 'loft'), params: { sketchIds, ruled: false, operation: 'add' } };
}

export function makeSweepFeature(doc: CadDocument, part: Part, profileId: Id, pathId: Id): SweepFeature {
  return { id: newFeatureId(doc, 'sweep'), type: 'sweep', name: nextFeatureName(part, 'sweep'), params: { profileId, pathId, operation: 'add' } };
}

/** Gravure du dessin d'une esquisse : marquage de surface par défaut. */
export function makeEngraveFeature(doc: CadDocument, part: Part, sketchId: Id, depth = 0): EngraveFeature {
  return { id: newFeatureId(doc, 'engrave'), type: 'engrave', name: nextFeatureName(part, 'engrave'), params: { sketchId, depth, mode: 'fill' } };
}

export function makePocketFeature(
  doc: CadDocument,
  part: Part,
  sketchId: Id,
  extent: PocketExtent,
  direction: ExtentDirection = 'default',
): PocketFeature {
  return {
    id: newFeatureId(doc, 'pocket'),
    type: 'pocket',
    name: nextFeatureName(part, 'pocket'),
    params: { sketchId, extent, direction },
  };
}

export function makeImportedSolidFeature(
  doc: CadDocument,
  part: Part,
  resourceId: Id,
  solidIndex: number,
  name?: string,
): ImportedSolidFeature {
  return {
    id: newFeatureId(doc, 'imported-solid'),
    type: 'imported-solid',
    name: name ?? nextFeatureName(part, 'imported-solid'),
    params: { resourceId, solidIndex },
  };
}

export function makeFilletFeature(doc: CadDocument, part: Part, edges: EdgeRef[], radius: number): FilletFeature {
  return { id: newFeatureId(doc, 'fillet'), type: 'fillet', name: nextFeatureName(part, 'fillet'), params: { edges, radius } };
}

export function makeChamferFeature(doc: CadDocument, part: Part, edges: EdgeRef[], distance: number): ChamferFeature {
  return { id: newFeatureId(doc, 'chamfer'), type: 'chamfer', name: nextFeatureName(part, 'chamfer'), params: { edges, distance } };
}

/** Égalité de deux références d'arête (l'ordre des deux faces est indifférent). */
export function sameEdgeRef(a: EdgeRef, b: EdgeRef): boolean {
  const same = (x: FaceRef, y: FaceRef) =>
    x.featureId === y.featureId && x.role === y.role && (x.entityId ?? null) === (y.entityId ?? null) && (x.index ?? null) === (y.index ?? null);
  return (same(a.faces[0], b.faces[0]) && same(a.faces[1], b.faces[1])) || (same(a.faces[0], b.faces[1]) && same(a.faces[1], b.faces[0]));
}

export function addFeature(doc: CadDocument, partId: Id, feature: Feature): CadDocument {
  return updatePart(doc, partId, (p) => ({ ...p, features: [...p.features, feature] }));
}

/** Insère une fonction juste après `afterId` (null : en tête de l'historique de la pièce). */
export function insertFeatureAfter(doc: CadDocument, partId: Id, afterId: Id | null, feature: Feature): CadDocument {
  return updatePart(doc, partId, (p) => {
    const index = afterId === null ? 0 : p.features.findIndex((f) => f.id === afterId) + 1;
    if (afterId !== null && index === 0) return { ...p, features: [...p.features, feature] };
    return { ...p, features: [...p.features.slice(0, index), feature, ...p.features.slice(index)] };
  });
}

export function replaceFeature(doc: CadDocument, feature: Feature): CadDocument {
  return {
    ...doc,
    parts: doc.parts.map((p) =>
      p.features.some((f) => f.id === feature.id) ? { ...p, features: p.features.map((f) => (f.id === feature.id ? feature : f)) } : p,
    ),
  };
}

export function updateFeature<F extends Feature>(doc: CadDocument, featureId: Id, update: (feature: F) => F): CadDocument {
  const found = findFeature(doc, featureId);
  if (!found) return doc;
  return replaceFeature(doc, update(found.feature as F));
}

export function renameFeature(doc: CadDocument, featureId: Id, name: string): CadDocument {
  return updateFeature(doc, featureId, (f) => ({ ...f, name }));
}

/** Fonctions de la pièce qui dépendent (directement ou non) des fonctions données. */
export function dependentsOf(part: Part, featureIds: Iterable<Id>, dependenciesOf: DependencyResolver): Id[] {
  const affected = new Set(featureIds);
  const out: Id[] = [];
  let changed = true;
  while (changed) {
    changed = false;
    for (const f of part.features) {
      if (affected.has(f.id)) continue;
      if (dependenciesOf(f).some((d) => affected.has(d))) {
        affected.add(f.id);
        out.push(f.id);
        changed = true;
      }
    }
  }
  return out;
}

/** Supprime des fonctions et toutes celles qui en dépendent ; renvoie la liste supprimée. */
export function removeFeaturesCascade(
  doc: CadDocument,
  partId: Id,
  featureIds: Id[],
  dependenciesOf: DependencyResolver,
): { doc: CadDocument; removed: Id[] } {
  const part = findPart(doc, partId);
  if (!part) return { doc, removed: [] };
  const removed = [...featureIds.filter((id) => part.features.some((f) => f.id === id)), ...dependentsOf(part, featureIds, dependenciesOf)];
  const set = new Set(removed);
  const next = updatePart(doc, partId, (p) => ({ ...p, features: p.features.filter((f) => !set.has(f.id)) }));
  return { doc: collectUnusedResources(next), removed };
}

export function addResource(doc: CadDocument, resource: Resource): CadDocument {
  return { ...doc, resources: { ...doc.resources, [resource.id]: resource } };
}

export function newResourceId(doc: CadDocument): Id {
  return createId('res', allIds(doc));
}

/** Retire les ressources embarquées qui ne sont plus utilisées par aucune fonction. */
export function collectUnusedResources(doc: CadDocument): CadDocument {
  const used = new Set<Id>();
  for (const p of doc.parts) for (const f of p.features) if (f.type === 'imported-solid') used.add(f.params.resourceId);
  const ids = Object.keys(doc.resources);
  if (ids.every((id) => used.has(id))) return doc;
  const resources: Record<Id, Resource> = {};
  for (const id of ids) if (used.has(id)) resources[id] = doc.resources[id]!;
  return { ...doc, resources };
}

export function sketchesOf(part: Part): SketchFeature[] {
  return part.features.filter((f): f is SketchFeature => f.type === 'sketch');
}
