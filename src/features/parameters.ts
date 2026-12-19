/**
 * Paramètres du projet : calcul de leurs valeurs (dans l'ordre de leurs dépendances), puis report
 * dans les étapes et les cotes d'esquisse qui portent une équation. Un champ d'étape est désigné
 * par son nom dans le panneau (`distance`, `x`, `tx`…), traduit ici en chemin dans les paramètres.
 * Un paramètre écrit entre guillemets (`prenom = "Léa"`) est un texte : il donne les lettres des
 * textes d'esquisse qui le désignent, et ne s'utilise pas dans les équations.
 */
import type { CadDocument, Feature, ProjectParameter } from '../domain/model';
import { evaluateExpression, expressionNames } from '../domain/units';

export interface ResolvedParameters {
  /** Valeurs par nom en minuscules. */
  values: Map<string, number>;
  /** Valeurs des paramètres texte, par nom en minuscules. */
  texts: Map<string, string>;
  /** Problème de chaque paramètre fautif (par nom tel qu'écrit). */
  errors: Map<string, string>;
}

/** Lettres d'un paramètre texte (valeur entre guillemets droits, « » ou “ ”), sinon `null`. */
export function textParameterValue(expression: string): string | null {
  const m = /^\s*(?:"(.*)"|«\s*(.*?)\s*»|“(.*)”)\s*$/su.exec(expression);
  return m ? (m[1] ?? m[2] ?? m[3] ?? '') : null;
}

/** Valeurs des paramètres ; un paramètre peut utiliser ceux définis ailleurs dans la liste. */
export function resolveParameters(params: readonly ProjectParameter[]): ResolvedParameters {
  const values = new Map<string, number>();
  const texts = new Map<string, string>();
  const errors = new Map<string, string>();
  const known = new Set<string>();
  const pending: ProjectParameter[] = [];
  for (const p of params) {
    const key = p.name.toLowerCase();
    if (known.has(key)) errors.set(p.name, `Le nom « ${p.name} » est déjà utilisé par un autre paramètre.`);
    else {
      known.add(key);
      const text = textParameterValue(p.expression);
      if (text !== null) texts.set(key, text);
      else pending.push(p);
    }
  }
  let progress = true;
  while (pending.length && progress) {
    progress = false;
    for (let i = 0; i < pending.length; i++) {
      const p = pending[i]!;
      const names = expressionNames(p.expression);
      const missing = names.find((n) => !known.has(n));
      const text = names.find((n) => texts.has(n));
      if (missing || text) {
        errors.set(p.name, missing ? `« ${missing} » n’est pas un paramètre du projet.` : `« ${text} » est un texte : il ne s’utilise pas dans une équation.`);
        pending.splice(i--, 1);
        progress = true;
        continue;
      }
      if (names.some((n) => !values.has(n))) continue;
      const r = evaluateExpression(p.expression, values);
      if (r.ok) values.set(p.name.toLowerCase(), r.value);
      else errors.set(p.name, `L’équation de « ${p.name} » n’est pas valide.`);
      pending.splice(i--, 1);
      progress = true;
    }
  }
  // Ce qui reste dépend de soi-même, directement ou par d'autres paramètres.
  for (const p of pending) errors.set(p.name, `« ${p.name} » dépend de lui-même (boucle entre paramètres).`);
  return { values, texts, errors };
}

/** Chemin du réglage d'un champ du panneau (nom du champ → chemin dans `params`). */
function fieldPath(feature: Feature, field: string): string[] | null {
  const special: Partial<Record<Feature['type'], Record<string, string>>> = {
    fillet: { size: 'radius' },
    chamfer: { size: 'distance' },
    pocket: { distance: 'extent.distance', distance2: 'extent2.distance' },
    pattern: { count2: 'second.count', spacing2: 'second.spacing' },
    move: { tx: 'translation.x', ty: 'translation.y', tz: 'translation.z', cx: 'center.x', cy: 'center.y', cz: 'center.z' },
  };
  const path = special[feature.type]?.[field] ?? (['x', 'y', 'z'].includes(field) ? `position.${field}` : field);
  const parts = path.split('.');
  // Le chemin doit mener à un nombre existant.
  let o: unknown = feature.params;
  for (const k of parts) {
    if (typeof o !== 'object' || o === null || !(k in o)) return null;
    o = (o as Record<string, unknown>)[k];
  }
  return typeof o === 'number' ? parts : null;
}

function setPath(obj: Record<string, unknown>, path: readonly string[], value: number): Record<string, unknown> {
  const [k, ...rest] = path;
  if (rest.length === 0) return { ...obj, [k!]: value };
  return { ...obj, [k!]: setPath(obj[k!] as Record<string, unknown>, rest, value) };
}

/** Étape dont le champ prend la valeur donnée (épaisseur signée de « Épaissir » : le sens est gardé). */
export function applyFieldValue(feature: Feature, field: string, value: number): Feature {
  const path = fieldPath(feature, field);
  if (!path) return feature;
  let v = value;
  if (feature.type === 'thicken' && field === 'distance') v = Math.sign(feature.params.distance || 1) * Math.abs(value);
  if ((feature.type === 'pattern' && (field === 'count' || field === 'count2')) || (feature.type === 'gear' && (field === 'teeth' || field === 'teeth2')) || (feature.type === 'servo' && field === 'teeth')) v = Math.round(v);
  return { ...feature, params: setPath(feature.params as unknown as Record<string, unknown>, path, v) } as unknown as Feature;
}

/**
 * Projet dont les champs et les cotes liés à des paramètres sont recalculés. Une équation devenue
 * invalide (paramètre supprimé, boucle) laisse la dernière valeur en place.
 */
export function applyParameters(doc: CadDocument): CadDocument {
  const { values, texts } = resolveParameters(doc.parameters ?? []);
  let changed = false;
  const parts = doc.parts.map((part) => {
    let partChanged = false;
    const features = part.features.map((f) => {
      let next: Feature = f;
      for (const [field, expr] of Object.entries(f.expressions ?? {})) {
        const r = evaluateExpression(expr, values);
        if (r.ok) next = applyFieldValue(next, field, r.value);
      }
      if (next.type === 'sketch') {
        let constraintsChanged = false;
        const constraints = next.params.constraints.map((c) => {
          if (!('value' in c) || !c.expression) return c;
          const r = evaluateExpression(c.expression, values);
          if (!r.ok) return c;
          // Distance horizontale ou verticale devenue négative : le point est passé de l'autre côté,
          // la cote s'inverse (points échangés, équation de signe opposé) au lieu d'être ignorée.
          if (r.value < 0 && (c.type === 'distanceX' || c.type === 'distanceY')) {
            constraintsChanged = true;
            return { ...c, a: c.b, b: c.a, value: -r.value, expression: negateExpression(c.expression) };
          }
          if (r.value < 0 || r.value === c.value) return c;
          constraintsChanged = true;
          return { ...c, value: r.value };
        });
        if (constraintsChanged) next = { ...next, params: { ...next.params, constraints } };
        // Textes liés à un paramètre texte : ils en reprennent les lettres (un texte vide n'est pas repris).
        let textsChanged = false;
        const entities = next.params.entities.map((e) => {
          if (e.type !== 'text' || !e.parameter) return e;
          const value = texts.get(e.parameter.toLowerCase());
          if (value === undefined || value.trim() === '' || value === e.text) return e;
          textsChanged = true;
          return { ...e, text: value };
        });
        if (textsChanged) next = { ...next, params: { ...next.params, entities } };
      }
      if (next !== f && JSON.stringify(next.params) !== JSON.stringify(f.params)) {
        partChanged = true;
        return next;
      }
      return f;
    });
    if (!partChanged) return part;
    changed = true;
    return { ...part, features };
  });
  return changed ? { ...doc, parts } : doc;
}

/** Équation de signe opposé : « -(e) », ou « e » si elle s'écrivait déjà « -(e) ». */
export function negateExpression(expr: string): string {
  const t = expr.trim();
  const m = /^-\((.*)\)$/.exec(t);
  if (m) {
    // Les parenthèses ouvertes après « - » ne doivent se fermer qu'à la fin : « -(a)+(b) » ne s'enlève pas.
    let depth = 0;
    let wraps = true;
    for (let i = 1; i < t.length - 1 && wraps; i++) {
      if (t[i] === '(') depth++;
      else if (t[i] === ')' && --depth === 0) wraps = false;
    }
    if (wraps) return m[1]!;
  }
  return `-(${t})`;
}

const usesName = (expr: string, name: string) => expressionNames(expr).includes(name.toLowerCase());

/** Ce qui utilise un paramètre (« Esquisse 1 (cote) », « Extrusion 1 », autre paramètre…). */
export function parameterUses(doc: CadDocument, name: string): string[] {
  const out: string[] = [];
  for (const p of doc.parameters ?? []) if (p.name.toLowerCase() !== name.toLowerCase() && usesName(p.expression, name)) out.push(`paramètre ${p.name}`);
  for (const part of doc.parts)
    for (const f of part.features) {
      if (Object.values(f.expressions ?? {}).some((e) => usesName(e, name))) out.push(f.name);
      if (f.type === 'sketch' && f.params.constraints.some((c) => 'value' in c && c.expression && usesName(c.expression, name))) out.push(`${f.name} (cote)`);
      if (f.type === 'sketch' && f.params.entities.some((e) => e.type === 'text' && e.parameter?.toLowerCase() === name.toLowerCase())) out.push(`${f.name} (texte)`);
    }
  return out;
}

/** Remplace un nom de paramètre (mot entier, sans tenir compte des majuscules) dans une équation. */
function renameIn(expr: string, from: string, to: string): string {
  return expr.replace(new RegExp(`(^|[^\\p{L}\\p{N}_])${from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_])`, 'giu'), `$1${to}`);
}

/** Projet où le paramètre renommé l'est aussi dans toutes les équations qui l'utilisent. */
export function renameParameterUses(doc: CadDocument, from: string, to: string): CadDocument {
  const parameters = doc.parameters?.map((p) => (usesName(p.expression, from) ? { ...p, expression: renameIn(p.expression, from, to) } : p));
  const parts = doc.parts.map((part) => ({
    ...part,
    features: part.features.map((f) => {
      let next: Feature = f;
      if (f.expressions) next = { ...next, expressions: Object.fromEntries(Object.entries(f.expressions).map(([k, e]) => [k, renameIn(e, from, to)])) };
      if (next.type === 'sketch') {
        next = {
          ...next,
          params: {
            ...next.params,
            constraints: next.params.constraints.map((c) => ('value' in c && c.expression ? { ...c, expression: renameIn(c.expression, from, to) } : c)),
            entities: next.params.entities.map((e) => (e.type === 'text' && e.parameter?.toLowerCase() === from.toLowerCase() ? { ...e, parameter: to } : e)),
          },
        };
      }
      return next;
    }),
  }));
  return { ...doc, parts, ...(parameters ? { parameters } : {}) };
}

/**
 * Version du projet où le paramètre `name` vaut `value` (série d'essais) : les paramètres qui en
 * dépendent, les champs et les cotes liés sont recalculés. Le projet est rendu tel quel si le
 * paramètre n'existe pas.
 */
export function variantDocument(doc: CadDocument, name: string, value: number): CadDocument {
  const params = doc.parameters ?? [];
  const key = name.toLowerCase();
  if (!params.some((p) => p.name.toLowerCase() === key)) return doc;
  return applyParameters({ ...doc, parameters: params.map((p) => (p.name.toLowerCase() === key ? { ...p, expression: String(value) } : p)) });
}
