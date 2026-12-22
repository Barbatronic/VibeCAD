/**
 * Ensembles de la liste des pièces : un ensemble est un sous-assemblage (voir `subassemblies.ts`)
 * manié depuis la liste. Y ranger une pièce déplace ses exemplaires de l'assemblage principal vers
 * le sous-assemblage, qui est inséré comme un bloc dans l'assemblage : l'ensemble se déplace alors
 * d'un seul tenant. Toutes les fonctions travaillent sur le document refermé.
 */
import { copyPartsInto } from './part-copy';
import { removeInstance } from './document';
import { createId } from './ids';
import { eulerXYZ, identity4, invertRigid4, multiply4, rotationXYZ4, translation4, type Mat4 } from '../math/mat4';
import type { Assembly, AssemblyInstance, CadDocument, Id } from './model';
import { addSubassembly, addSubassemblyInstance, closedDocument, removeSubassembly, subassemblyContains } from './subassemblies';

type Vec = { x: number; y: number; z: number };
const ZERO: Vec = { x: 0, y: 0, z: 0 };

/** Placement d'un exemplaire libre : position puis orientation (comme `instanceMatrix` de l'assemblage). */
function poseMatrix(i: Pick<AssemblyInstance, 'position' | 'rotation'>): Mat4 {
  const r = i.rotation;
  return r && (r.x || r.y || r.z) ? multiply4(translation4(i.position), rotationXYZ4(r)) : translation4(i.position);
}

/** Position et orientation d'un placement (arrondies : pas de bruit de calcul dans le fichier). */
function poseOf(m: Mat4): Pick<AssemblyInstance, 'position' | 'rotation'> {
  const round = (v: number) => Math.round(v * 1e6) / 1e6 || 0;
  const e = eulerXYZ(m);
  const rotation = { x: round(e.x), y: round(e.y), z: round(e.z) };
  return { position: { x: round(m[12]!), y: round(m[13]!), z: round(m[14]!) }, ...(rotation.x || rotation.y || rotation.z ? { rotation } : {}) };
}

/** Exemplaire replacé par `shift` (matrice appliquée à son placement). */
function moved(inst: AssemblyInstance, shift: Mat4): Omit<AssemblyInstance, 'id'> {
  const { id: _id, position: _p, rotation: _r, ...rest } = inst;
  return { ...rest, ...poseOf(multiply4(shift, poseMatrix(inst))) };
}

/** Contenu d'un conteneur : l'assemblage principal (`null`) ou un ensemble. */
function content(doc: CadDocument, container: Id | null): Assembly {
  if (container === null) return doc.assembly ?? { instances: [], joints: [] };
  const sub = doc.subassemblies?.find((s) => s.id === container);
  if (!sub) return { instances: [], joints: [] };
  const { id: _id, name: _name, ...rest } = sub;
  return rest;
}

function setContent(doc: CadDocument, container: Id | null, assembly: Assembly): CadDocument {
  if (container === null) return { ...doc, assembly };
  return { ...doc, subassemblies: doc.subassemblies?.map((s) => (s.id === container ? { ...assembly, id: s.id, name: s.name } : s)) };
}

/** Retire un exemplaire de son conteneur, avec les liaisons et la visserie qui le concernent. */
function removeFrom(doc: CadDocument, container: Id | null, instanceId: Id): CadDocument {
  const inner = removeInstance({ ...doc, assembly: content(doc, container) }, instanceId).assembly!;
  return setContent(doc, container, inner);
}

function addTo(doc: CadDocument, container: Id | null, inst: Omit<AssemblyInstance, 'id'>): CadDocument {
  const assembly = content(doc, container);
  const id = createId('in', new Set(assembly.instances.map((i) => i.id)));
  return setContent(doc, container, { ...assembly, instances: [...assembly.instances, { ...inst, id }] });
}

/** Profondeur maximale d'imbrication suivie (garde-fou contre une boucle). */
const MAX_DEPTH = 8;

/** Toutes les insertions (blocs) de l'ensemble : dans l'assemblage principal ou dans un autre ensemble. */
export function ensembleInsertions(doc: CadDocument, subId: Id): { container: Id | null; inst: AssemblyInstance }[] {
  const out: { container: Id | null; inst: AssemblyInstance }[] = [];
  for (const i of doc.assembly?.instances ?? []) if (i.subassemblyId === subId) out.push({ container: null, inst: i });
  for (const s of doc.subassemblies ?? []) for (const i of s.instances) if (i.subassemblyId === subId) out.push({ container: s.id, inst: i });
  return out;
}

/**
 * Place de l'ensemble dans l'arborescence : sa première insertion, dans l'assemblage principal
 * d'abord, sinon dans un autre ensemble. Null s'il n'est inséré nulle part.
 */
function homeOf(doc: CadDocument, subId: Id): { container: Id | null; inst: AssemblyInstance } | null {
  return ensembleInsertions(doc, subId)[0] ?? null;
}

/** Ensemble qui contient celui-ci (son parent dans la liste), `null` s'il est posé dans l'assemblage principal ou nulle part. */
export function ensembleParent(docIn: CadDocument, subId: Id): Id | null {
  return homeOf(closedDocument(docIn), subId)?.container ?? null;
}

/** Chemin d'un ensemble depuis l'assemblage principal : ses parents, du plus haut à lui-même. */
export function ensemblePath(docIn: CadDocument, subId: Id): Id[] {
  const doc = closedDocument(docIn);
  const path: Id[] = [subId];
  for (let id = homeOf(doc, subId)?.container ?? null; id && path.length <= MAX_DEPTH && !path.includes(id); id = homeOf(doc, id)?.container ?? null) path.unshift(id);
  return path;
}

/**
 * Place d'un conteneur dans le monde : celle de son (premier) bloc, composée avec celle des
 * ensembles qui le contiennent (identité pour l'assemblage principal ou un ensemble non inséré).
 * Sert à garder une pièce ou un ensemble où il est quand il change de conteneur. Les blocs sont
 * pris là où ils sont posés, sans tenir compte d'une liaison qui les déplacerait.
 */
function blockMatrix(doc: CadDocument, subId: Id | null, depth = 0): Mat4 {
  const home = subId && depth <= MAX_DEPTH ? homeOf(doc, subId) : null;
  return home ? multiply4(blockMatrix(doc, home.container, depth + 1), poseMatrix(home.inst)) : identity4();
}

/** Conteneur vidé : ses blocs quittent l'assemblage (l'ensemble reste dans la liste, vide). */
function dropIfEmpty(doc: CadDocument, container: Id | null): CadDocument {
  if (!container || content(doc, container).instances.length > 0) return doc;
  let out = doc;
  for (const b of ensembleInsertions(doc, container)) out = removeFrom(out, b.container, b.inst.id);
  return out;
}

/** Ensemble où la pièce est rangée (le premier qui en contient un exemplaire), sinon `null`. */
export function ensembleOf(docIn: CadDocument, partId: Id): Id | null {
  const doc = closedDocument(docIn);
  return doc.subassemblies?.find((s) => s.instances.some((i) => i.partId === partId && !i.subassemblyId))?.id ?? null;
}

/** Vrai si un exemplaire de la pièce, là où elle est rangée, porte une liaison ou une vis. */
export function partIsJointed(docIn: CadDocument, partId: Id): boolean {
  const doc = closedDocument(docIn);
  const a = content(doc, ensembleOf(doc, partId));
  const ids = new Set(a.instances.filter((i) => i.partId === partId && !i.subassemblyId).map((i) => i.id));
  return a.joints.some((j) => ids.has(j.base.instanceId) || ids.has(j.moving.instanceId)) || !!a.fasteners?.some((f) => ids.has(f.at.instanceId));
}

/** Range une pièce dans un ensemble, ou la remet dans l'assemblage principal (`null`), sans la déplacer. */
export function movePartToEnsemble(docIn: CadDocument, partId: Id, subId: Id | null): CadDocument {
  let doc = closedDocument(docIn);
  const part = doc.parts.find((p) => p.id === partId);
  const from = ensembleOf(doc, partId);
  if (!part || from === subId || (subId !== null && !doc.subassemblies?.some((s) => s.id === subId))) return docIn;
  const mine = content(doc, from).instances.filter((i) => i.partId === partId && !i.subassemblyId);
  // Pièce encore nulle part dans l'assemblage : elle y entre à sa place de dessin.
  const list: AssemblyInstance[] = mine.length ? mine : [{ id: '', partId, name: part.name, position: ZERO }];
  // Du conteneur de départ vers le monde, puis du monde vers le conteneur d'arrivée.
  const shift = multiply4(invertRigid4(blockMatrix(doc, subId)), blockMatrix(doc, from));
  for (const inst of list) {
    if (inst.id) doc = removeFrom(doc, from, inst.id);
    doc = addTo(doc, subId, moved(inst, shift));
  }
  if (subId && !homeOf(doc, subId)) doc = addSubassemblyInstance(doc, subId, ZERO).doc;
  return dropIfEmpty(doc, from);
}

/** Vrai si un bloc de l'ensemble, là où il est posé, porte une liaison ou une vis. */
export function ensembleIsJointed(docIn: CadDocument, subId: Id): boolean {
  const doc = closedDocument(docIn);
  const home = homeOf(doc, subId);
  if (!home) return false;
  const a = content(doc, home.container);
  const ids = new Set(a.instances.filter((i) => i.subassemblyId === subId).map((i) => i.id));
  return a.joints.some((j) => ids.has(j.base.instanceId) || ids.has(j.moving.instanceId)) || !!a.fasteners?.some((f) => ids.has(f.at.instanceId));
}

/**
 * Range un ensemble dans un autre, ou le remet dans l'assemblage principal (`null`), sans le
 * déplacer : ses blocs changent de conteneur. Refusé (document inchangé) si la cible est
 * l'ensemble lui-même ou un ensemble qu'il contient.
 */
export function moveEnsembleTo(docIn: CadDocument, subId: Id, target: Id | null): CadDocument {
  let doc = closedDocument(docIn);
  if (!doc.subassemblies?.some((s) => s.id === subId)) return docIn;
  if (target !== null && (!doc.subassemblies.some((s) => s.id === target) || subassemblyContains(doc, subId, target))) return docIn;
  const home = homeOf(doc, subId);
  const from = home?.container ?? null;
  if (home && from === target) return docIn;
  if (!home) {
    doc = addTo(doc, target, { partId: '', subassemblyId: subId, name: doc.subassemblies.find((s) => s.id === subId)!.name, position: ZERO });
  } else {
    // Du conteneur de départ vers le monde, puis du monde vers le conteneur d'arrivée.
    const shift = multiply4(invertRigid4(blockMatrix(doc, target)), blockMatrix(doc, from));
    for (const b of content(doc, from).instances.filter((i) => i.subassemblyId === subId)) {
      doc = removeFrom(doc, from, b.id);
      doc = addTo(doc, target, moved(b, shift));
    }
  }
  if (target && !homeOf(doc, target)) doc = addSubassemblyInstance(doc, target, ZERO).doc;
  return dropIfEmpty(doc, from);
}

/** Pièces d'un ensemble, y compris celles des ensembles qu'il contient. */
export function ensembleParts(docIn: CadDocument, subId: Id): Set<Id> {
  const doc = closedDocument(docIn);
  const out = new Set<Id>();
  const walk = (id: Id, depth: number) => {
    if (depth > MAX_DEPTH) return;
    for (const i of content(doc, id).instances) {
      if (i.subassemblyId) walk(i.subassemblyId, depth + 1);
      else out.add(i.partId);
    }
  };
  walk(subId, 0);
  return out;
}

/** Nouvel ensemble (« Ensemble n ») contenant la pièce donnée. */
export function createEnsemble(docIn: CadDocument, partId: Id): { doc: CadDocument; id: Id } {
  const doc = closedDocument(docIn);
  const names = new Set((doc.subassemblies ?? []).map((s) => s.name));
  let n = 1;
  while (names.has(`Ensemble ${n}`)) n++;
  const r = addSubassembly(doc, `Ensemble ${n}`);
  // Pièce rangée dans un ensemble : le nouveau s'y imbrique, à la place de son repère.
  const container = ensembleOf(doc, partId);
  const placed = container ? addTo(r.doc, container, { partId: '', subassemblyId: r.id, name: `Ensemble ${n}`, position: ZERO }) : r.doc;
  return { doc: movePartToEnsemble(placed, partId, r.id), id: r.id };
}

/** Nouvel ensemble (« Ensemble n ») qui contient l'ensemble donné, posé à sa place. */
export function wrapEnsemble(docIn: CadDocument, subId: Id): { doc: CadDocument; id: Id } {
  const doc = closedDocument(docIn);
  const names = new Set((doc.subassemblies ?? []).map((s) => s.name));
  let n = 1;
  while (names.has(`Ensemble ${n}`)) n++;
  const r = addSubassembly(doc, `Ensemble ${n}`);
  const container = homeOf(doc, subId)?.container ?? null;
  const placed = addTo(r.doc, container, { partId: '', subassemblyId: r.id, name: `Ensemble ${n}`, position: ZERO });
  return { doc: moveEnsembleTo(placed, subId, r.id), id: r.id };
}

/**
 * Défait un ensemble : son contenu revient là où il était posé (l'assemblage principal ou
 * l'ensemble qui le contient), ses liaisons internes sont perdues.
 */
export function dissolveEnsemble(docIn: CadDocument, subId: Id): CadDocument {
  let doc = closedDocument(docIn);
  if (!doc.subassemblies?.some((s) => s.id === subId)) return docIn;
  const home = homeOf(doc, subId);
  const parent = home?.container ?? null;
  const shift = home ? poseMatrix(home.inst) : identity4();
  const inside = content(doc, subId).instances;
  for (const b of ensembleInsertions(doc, subId)) doc = removeFrom(doc, b.container, b.inst.id);
  for (const inst of inside) doc = addTo(doc, parent, moved(inst, shift));
  return removeSubassembly(doc, subId);
}

/**
 * Copie liée d'une pièce : un exemplaire de plus, là où elle est rangée, décalé de `dx` mm du
 * dernier. Tous les exemplaires partagent la forme de la pièce.
 */
export function addLinkedCopy(docIn: CadDocument, partId: Id, dx: number): CadDocument {
  let doc = closedDocument(docIn);
  const part = doc.parts.find((p) => p.id === partId);
  if (!part) return docIn;
  const container = ensembleOf(doc, partId);
  let mine = content(doc, container).instances.filter((i) => i.partId === partId && !i.subassemblyId);
  if (mine.length === 0) {
    doc = addTo(doc, container, { partId, name: part.name, position: ZERO });
    mine = content(doc, container).instances.filter((i) => i.partId === partId && !i.subassemblyId);
  }
  const last = mine[mine.length - 1]!;
  const { id: _id, jointValues: _v, flexible: _f, ...rest } = last;
  return addTo(doc, container, { ...rest, name: `${part.name} (${mine.length + 1})`, position: { x: last.position.x + dx, y: last.position.y, z: last.position.z } });
}

/**
 * Copie indépendante d'une pièce : une nouvelle pièce avec son propre historique (identifiants
 * renouvelés), que l'on modifie sans toucher à l'original. Elle est posée à côté du dernier
 * exemplaire de l'original, dans le même ensemble. Un composant de bibliothèque copié devient
 * modifiable : c'est le but de la copie.
 */
export function addIndependentCopy(docIn: CadDocument, partId: Id, dx: number): { doc: CadDocument; partId: Id } | null {
  const closed = closedDocument(docIn);
  const part = closed.parts.find((p) => p.id === partId);
  if (!part) return null;
  const copied = copyPartsInto(closed, closed, [partId], { shareResources: true });
  const newId = copied.partIds[0]!;
  const taken = new Set(closed.parts.map((p) => p.name));
  let name = `${part.name} (copie)`;
  for (let n = 2; taken.has(name); n++) name = `${part.name} (copie ${n})`;
  let doc: CadDocument = {
    ...copied.doc,
    parts: copied.doc.parts.map((p) => (p.id === newId ? { ...p, name, ...(p.component ? { component: { ...p.component, editable: true } } : {}) } : p)),
  };
  const container = ensembleOf(doc, partId);
  const mine = content(doc, container).instances.filter((i) => i.partId === partId && !i.subassemblyId);
  const last = mine[mine.length - 1];
  if (last) {
    const { id: _id, jointValues: _v, flexible: _f, ...rest } = last;
    doc = addTo(doc, container, { ...rest, partId: newId, name, position: { x: last.position.x + dx, y: last.position.y, z: last.position.z } });
  } else {
    doc = addTo(doc, container, { partId: newId, name, position: { x: dx, y: 0, z: 0 } });
  }
  return { doc, partId: newId };
}

/** Renomme un ensemble, et ses blocs insérés qui portaient encore son nom (« Nom », « Nom (2) »). */
export function renameEnsemble(docIn: CadDocument, subId: Id, name: string): CadDocument {
  const doc = closedDocument(docIn);
  const old = doc.subassemblies?.find((s) => s.id === subId)?.name;
  if (old === undefined || old === name) return docIn;
  const rename = (i: AssemblyInstance): AssemblyInstance => {
    if (i.subassemblyId !== subId) return i;
    if (i.name === old) return { ...i, name };
    const suffix = /^ \(\d+\)$/.test(i.name.slice(old.length)) && i.name.startsWith(old) ? i.name.slice(old.length) : null;
    return suffix ? { ...i, name: `${name}${suffix}` } : i;
  };
  return {
    ...doc,
    ...(doc.assembly ? { assembly: { ...doc.assembly, instances: doc.assembly.instances.map(rename) } } : {}),
    subassemblies: doc.subassemblies!.map((s) => ({ ...s, ...(s.id === subId ? { name } : {}), instances: s.instances.map(rename) })),
  };
}

/** Nombre d'exemplaires de chaque pièce dans le projet assemblé (un ensemble inséré deux fois compte double). */
export function partCounts(doc: CadDocument): Map<Id, number> {
  const closed = closedDocument(doc);
  const counts = new Map<Id, number>();
  const visit = (container: Id | null, path: readonly Id[]): void => {
    for (const inst of content(closed, container).instances) {
      if (inst.subassemblyId) {
        if (!path.includes(inst.subassemblyId)) visit(inst.subassemblyId, [...path, inst.subassemblyId]);
      } else counts.set(inst.partId, (counts.get(inst.partId) ?? 0) + 1);
    }
  };
  visit(null, []);
  return counts;
}

/** Liaisons des exemplaires d'une pièce, avec le niveau où elles sont et la pièce ou l'ensemble d'en face. */
export function partJoints(doc: CadDocument, partId: Id): { level: Id | null; id: Id; name: string; kind: string; other: string }[] {
  const closed = closedDocument(doc);
  return [null, ...(closed.subassemblies ?? []).map((s) => s.id)].flatMap((level) => {
    const { instances, joints } = content(closed, level);
    const mine = new Set(instances.filter((i) => i.partId === partId && !i.subassemblyId).map((i) => i.id));
    return joints
      .filter((j) => mine.has(j.moving.instanceId) || mine.has(j.base.instanceId))
      .map((j) => ({ level, id: j.id, name: j.name, kind: j.kind, other: instances.find((i) => i.id === (mine.has(j.moving.instanceId) ? j.base : j.moving).instanceId)?.name ?? '?' }));
  });
}
