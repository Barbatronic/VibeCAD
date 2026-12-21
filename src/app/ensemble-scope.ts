/**
 * Ensemble ouvert dans un onglet du projet, ou isolé : la liste et la vue de l'onglet Pièces ne
 * montrent que lui (ses pièces, et dans la conception en contexte, un seul de ses exemplaires,
 * placé comme dans le projet). Dans l'onglet Assemblage, l'onglet ouvre l'ensemble lui-même
 * (`editSubassembly`).
 */
import { ensembleParts } from '../domain/ensembles';
import { closedDocument } from '../domain/subassemblies';
import type { CadDocument, Id } from '../domain/model';
import type { AppState } from './state';

/** Ensemble qui borne l'onglet Pièces : l'ensemble isolé, sinon celui de l'onglet ouvert. */
export function scopeEnsemble(s: Pick<AppState, 'doc' | 'isolatedEnsembleId' | 'ensembleTab'>): Id | null {
  const id = s.isolatedEnsembleId ?? s.ensembleTab;
  return id && closedDocument(s.doc).subassemblies?.some((e) => e.id === id) ? id : null;
}

const partSets = new WeakMap<CadDocument, Map<Id, Set<Id>>>();

/** Pièces d'un ensemble, ensembles imbriqués compris (mémorisé par document). */
export function ensemblePartSet(doc: CadDocument, id: Id): Set<Id> {
  let byId = partSets.get(doc);
  if (!byId) partSets.set(doc, (byId = new Map()));
  let set = byId.get(id);
  if (!set) byId.set(id, (set = ensembleParts(doc, id)));
  return set;
}

/** Pièce affichée dans le périmètre de l'ensemble (aucun ensemble : toutes). */
export function partInScope(s: Pick<AppState, 'doc' | 'isolatedEnsembleId' | 'ensembleTab'>, partId: Id): boolean {
  const id = scopeEnsemble(s);
  return !id || ensemblePartSet(s.doc, id).has(partId);
}

/**
 * Exemplaire de l'ensemble montré : préfixe de clé (« in-a/in-b ») de l'insertion de l'ensemble qui
 * contient la pièce `ownKey`, sinon de la première insertion rencontrée. Null si l'ensemble n'est
 * inséré nulle part.
 */
export function scopePrefix(doc: CadDocument, ensembleId: Id, keys: readonly string[], ownKey: string | null): string | null {
  const closed = closedDocument(doc);
  const subOf = new Map<Id, Id | undefined>();
  for (const a of [closed.assembly, ...(closed.subassemblies ?? [])]) for (const i of a?.instances ?? []) subOf.set(i.id, i.subassemblyId);
  const prefixOf = (key: string): string | null => {
    const chain = key.split('/');
    const k = chain.findIndex((id) => subOf.get(id) === ensembleId);
    return k < 0 ? null : chain.slice(0, k + 1).join('/');
  };
  const own = ownKey ? prefixOf(ownKey) : null;
  if (own) return own;
  for (const key of keys) {
    const p = prefixOf(key);
    if (p) return p;
  }
  return null;
}

/** Filtre des pièces placées (clés de dépliage) : celles de l'exemplaire montré de l'ensemble. */
export function leafFilter(s: Pick<AppState, 'doc' | 'isolatedEnsembleId' | 'ensembleTab'>, keys: readonly string[], ownKey: string | null): (key: string) => boolean {
  const id = scopeEnsemble(s);
  if (!id) return () => true;
  const prefix = scopePrefix(s.doc, id, keys, ownKey);
  return (key) => !!prefix && key.startsWith(`${prefix}/`);
}
