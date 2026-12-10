/**
 * Import d'un autre projet `.vibecad` dans le projet ouvert. Ses pièces rejoignent le projet ; son
 * assemblage devient un sous-assemblage (ses propres sous-assemblages aussi). Un projet sans
 * assemblage, ou dont des pièces ne sont pas insérées, donne un bloc où ces pièces gardent leur
 * place de dessin. Les identifiants importés (pièces, étapes, ressources, sous-assemblages) sont
 * renommés pour ne pas entrer en collision ; les équations sont figées à leur valeur (les
 * paramètres du projet importé ne sont pas repris).
 */
import { createId } from '../domain/ids';
import type { CadDocument, Feature, Id, Part, Resource, SubAssembly, Assembly, AssemblyInstance } from '../domain/model';
import { importSheetsFor } from '../domain/material-sheets';
import { closedDocument } from '../domain/subassemblies';
import { parseNativeFile } from './native-format';

export type SubassemblyImport =
  | { ok: true; doc: CadDocument; subassemblyId: Id; name: string; parts: number; warnings: string[] }
  | { ok: false; error: string };

/** Projet importé : une pièce seule, ou un ensemble (sous-assemblage à insérer). */
export type ProjectImport =
  | { ok: true; kind: 'part'; doc: CadDocument; partId: Id; name: string; warnings: string[] }
  | { ok: true; kind: 'ensemble'; doc: CadDocument; subassemblyId: Id; name: string; parts: number; warnings: string[] }
  | { ok: false; error: string };

/**
 * Étape sans équation (la valeur calculée est déjà dans ses paramètres) ; ses textes gardent leurs
 * lettres mais ne suivent plus de paramètre texte (sinon ils se relieraient à un homonyme du projet).
 */
function frozen(f: Feature): Feature {
  const { expressions: _e, ...rest } = f;
  if (rest.type !== 'sketch') return rest as Feature;
  return {
    ...rest,
    params: {
      ...rest.params,
      constraints: rest.params.constraints.map((c) => ('expression' in c ? (({ expression: _x, ...k }) => k)(c) : c)),
      entities: rest.params.entities.map((e) => (e.type === 'text' && e.parameter ? (({ parameter: _p, ...k }) => k)(e) : e)),
    },
  } as Feature;
}

const prefixOf = (id: string) => (id.includes('-') ? id.slice(0, id.indexOf('-')) : 'id');
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Assemblage du projet importé, complété : les pièces insérées nulle part (projet sans
 * assemblage, ou pièces restées dans le cadre de dessin commun) y sont posées à leur place de dessin.
 */
function completeAssembly(src: CadDocument): Assembly {
  const assembly: Assembly = src.assembly ?? { instances: [], joints: [] };
  const placed = new Set([...assembly.instances, ...(src.subassemblies ?? []).flatMap((s) => s.instances)].map((i) => i.partId));
  const taken = new Set(assembly.instances.map((i) => i.id));
  const added: AssemblyInstance[] = src.parts
    .filter((p) => !placed.has(p.id))
    .map((p) => {
      const id = createId('in', taken);
      taken.add(id);
      return { id, partId: p.id, name: p.name, position: { x: 0, y: 0, z: 0 }, ...(p.visible ? {} : { hidden: true }) };
    });
  return added.length ? { ...assembly, instances: [...assembly.instances, ...added] } : assembly;
}

type Merged = { doc: CadDocument; src: CadDocument; partIds: Id[]; assembly: Assembly; warnings: string[] };

/** Pièces, ressources et sous-assemblages du projet importé, renommés et ajoutés au projet. */
function merge(doc: CadDocument, text: string, fileName: string): Merged | { error: string } {
  const parsed = parseNativeFile(text);
  if (!parsed.ok) return { error: `« ${fileName} » ne peut pas être lu : ${parsed.error}` };
  const opened = closedDocument(parsed.doc);
  // Pièces vides insérées nulle part (pièce de départ jamais utilisée) : laissées de côté.
  const used = new Set([...(opened.assembly?.instances ?? []), ...(opened.subassemblies ?? []).flatMap((s) => s.instances)].map((i) => i.partId));
  const src = { ...opened, parts: opened.parts.filter((p) => p.features.length || used.has(p.id)) };
  if (!src.parts.some((p) => p.features.length)) return { error: `« ${src.name} » ne contient aucune pièce modélisée.` };
  // Identifiants déjà pris dans le projet (ouvert ou non sur un sous-assemblage).
  const taken = new Set<string>([doc.id, ...doc.parts.flatMap((p) => [p.id, ...p.features.map((f) => f.id)]), ...Object.keys(doc.resources), ...(doc.subassemblies ?? []).map((s) => s.id)]);
  const mapping = new Map<string, string>();
  const rename = (old: string) => {
    if (mapping.has(old)) return;
    const next = createId(prefixOf(old), taken);
    taken.add(next);
    mapping.set(old, next);
  };
  for (const p of src.parts) {
    rename(p.id);
    for (const f of p.features) rename(f.id);
  }
  for (const r of Object.keys(src.resources)) rename(r);
  for (const s of src.subassemblies ?? []) rename(s.id);
  // Remplacement des identifiants dans tout le contenu importé (valeurs et clés exactes).
  let json = JSON.stringify({ parts: src.parts, resources: src.resources, assembly: completeAssembly(src), subassemblies: src.subassemblies ?? [] });
  for (const [old, next] of mapping) json = json.replace(new RegExp(`"${escape(old)}"`, 'g'), `"${next}"`);
  const imported = JSON.parse(json) as { parts: Part[]; resources: Record<Id, Resource>; assembly: Assembly; subassemblies: SubAssembly[] };
  // Pièces : équations figées, hors des dossiers du projet importé ; un nom déjà pris reçoit le nom du projet importé.
  const names = new Set(doc.parts.map((p) => p.name));
  const parts = imported.parts.map((p) => {
    const { folder: _f, ...part } = p;
    return { ...part, name: names.has(p.name) ? `${p.name} (${src.name})` : p.name, features: p.features.map(frozen) };
  });
  let out: CadDocument = { ...doc, parts: [...doc.parts, ...parts], resources: { ...doc.resources, ...imported.resources }, subassemblies: [...(doc.subassemblies ?? []), ...imported.subassemblies] };
  // Fiches matière utilisées par les pièces importées.
  for (const p of parts) out = importSheetsFor(out, p.id, src.materials);
  const warnings = [...parsed.warnings];
  if (src.parameters?.length) warnings.push('Les paramètres du projet importé ne sont pas repris : ses cotes et champs gardent leur valeur actuelle.');
  return { doc: out, src, partIds: parts.map((p) => p.id), assembly: imported.assembly, warnings };
}

/** Ajoute l'assemblage importé comme sous-assemblage au nom du projet (numéroté s'il existe déjà). */
function asSubassembly(m: Merged): { doc: CadDocument; subassemblyId: Id; name: string } {
  const subs = m.doc.subassemblies ?? [];
  const subNames = new Set(subs.map((s) => s.name));
  let name = m.src.name;
  for (let n = 2; subNames.has(name); n++) name = `${m.src.name} (${n})`;
  const subassemblyId = createId('sa', new Set([...subs.map((s) => s.id), ...m.doc.parts.map((p) => p.id)]));
  const sub: SubAssembly = { ...m.assembly, id: subassemblyId, name };
  return { doc: { ...m.doc, subassemblies: [...subs, sub] }, subassemblyId, name };
}

export function importProjectAsSubassembly(docIn: CadDocument, text: string, fileName: string): SubassemblyImport {
  const m = merge(docIn, text, fileName);
  if ('error' in m) return { ok: false, error: m.error };
  const r = asSubassembly(m);
  return { ok: true, ...r, parts: m.partIds.length, warnings: m.warnings };
}

/**
 * Importe un projet : une pièce seule (sans liaison ni sous-assemblage) arrive comme une pièce ;
 * sinon, ses pièces forment un ensemble au nom du projet, à insérer dans l'assemblage.
 */
export function importProject(docIn: CadDocument, text: string, fileName: string): ProjectImport {
  const m = merge(docIn, text, fileName);
  if ('error' in m) return { ok: false, error: m.error };
  const single = m.partIds.length === 1 && !m.src.subassemblies?.length && !m.assembly.joints.length && m.assembly.instances.length <= 1;
  if (single) {
    const partId = m.partIds[0]!;
    return { ok: true, kind: 'part', doc: m.doc, partId, name: m.doc.parts.find((p) => p.id === partId)!.name, warnings: m.warnings };
  }
  const r = asSubassembly(m);
  return { ok: true, kind: 'ensemble', ...r, parts: m.partIds.length, warnings: m.warnings };
}
