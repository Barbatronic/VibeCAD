import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020';
import { describe, expect, it } from 'vitest';
import type { CadDocument, SketchText } from '../../src/domain/model';
import { applyParameters, parameterUses, renameParameterUses, resolveParameters, textParameterValue } from '../../src/features/parameters';
import { parseNativeFile, serializeDocument } from '../../src/io/native-format';
import { importProject } from '../../src/io/import-subassembly';
import { addText, emptySketch, updateText } from '../../src/sketch/model';
import { textContours, textFrame, textSize, textWidth } from '../../src/sketch/text';
import { buildPlateDocument } from '../helpers/plate';

const XY = { kind: 'plane', plane: 'XY', offset: 0 } as const;

/** Plaque dont la 1re esquisse porte en plus un texte (réglages `extra`), avec ces paramètres. */
function withText(extra: Partial<SketchText>, parameters: CadDocument['parameters']): { doc: CadDocument; textId: string; sketchId: string } {
  const { doc, ids } = buildPlateDocument();
  const part = doc.parts[0]!;
  let textId = '';
  const features = part.features.map((f) => {
    if (f.id !== ids.sketch1 || f.type !== 'sketch') return f;
    const r = addText(f.params, { x: 30, y: 15 }, 'Léa', 8);
    textId = r.textId;
    return { ...f, params: updateText(r.sketch, r.textId, extra) };
  });
  return { doc: { ...doc, parts: [{ ...part, features }], ...(parameters ? { parameters } : {}) }, textId, sketchId: ids.sketch1 };
}

const textOf = (doc: CadDocument, sketchId: string, textId: string) => {
  const sk = doc.parts[0]!.features.find((f) => f.id === sketchId);
  return sk?.type === 'sketch' ? (sk.params.entities.find((e) => e.id === textId) as SketchText) : undefined;
};

describe('paramètres texte', () => {
  it('une valeur entre guillemets est un texte', () => {
    expect(textParameterValue('"Léa"')).toBe('Léa');
    expect(textParameterValue(' « Marie-Hélène » ')).toBe('Marie-Hélène');
    expect(textParameterValue('“Bob”')).toBe('Bob');
    expect(textParameterValue('""')).toBe('');
    expect(textParameterValue('largeur/2')).toBeNull();
    expect(textParameterValue('12')).toBeNull();
  });

  it('ne compte pas dans les équations, avec un message clair', () => {
    const r = resolveParameters([
      { name: 'prenom', expression: '"Léa"' },
      { name: 'largeur', expression: '60' },
      { name: 'faux', expression: 'prenom * 2' },
    ]);
    expect(r.texts.get('prenom')).toBe('Léa');
    expect(r.values.has('prenom')).toBe(false);
    expect(r.values.get('largeur')).toBe(60);
    expect(r.errors.get('faux')).toMatch(/« prenom » est un texte/);
  });

  it('donne ses lettres au texte d’esquisse qui le désigne', () => {
    const { doc, textId, sketchId } = withText({ parameter: 'prenom' }, [{ name: 'prenom', expression: '"Hugo"' }]);
    const out = applyParameters(doc);
    expect(textOf(out, sketchId, textId)?.text).toBe('Hugo');
    expect(applyParameters(out)).toBe(out);
    // Valeur vide : le texte garde ses lettres (un texte vide n'a pas de volume).
    const empty = applyParameters({ ...out, parameters: [{ name: 'prenom', expression: '""' }] });
    expect(textOf(empty, sketchId, textId)?.text).toBe('Hugo');
  });

  it('suit le renommage du paramètre et empêche sa suppression', () => {
    const { doc, textId, sketchId } = withText({ parameter: 'prenom' }, [{ name: 'prenom', expression: '"Léa"' }]);
    expect(parameterUses(doc, 'Prenom')).toEqual([expect.stringMatching(/\(texte\)$/)]);
    const renamed = renameParameterUses(doc, 'prenom', 'nom');
    expect(textOf(renamed, sketchId, textId)?.parameter).toBe('nom');
  });

  it('se garde dans le fichier (schéma respecté)', () => {
    const { doc } = withText({ parameter: 'prenom', align: 'center', verticalAlign: 'middle', maxWidth: 40 }, [{ name: 'prenom', expression: '"Léa"' }]);
    const text = serializeDocument(doc);
    const parsed = parseNativeFile(text);
    expect(parsed.ok && parsed.doc.parts).toEqual(doc.parts);
    expect(parsed.ok && parsed.doc.parameters).toEqual(doc.parameters);
    const validate = new Ajv2020({ allErrors: true, strict: false }).compile(JSON.parse(readFileSync('docs/vibecad.schema.json', 'utf8')));
    expect(validate(JSON.parse(text)), JSON.stringify(validate.errors)).toBe(true);
  });
});

describe('texte centré et longueur maximale', () => {
  const xs = (pts: { x: number }[]) => pts.map((p) => p.x);

  it('centré : le cadre est centré sur l’ancrage, quelle que soit la longueur', () => {
    for (const word of ['Léa', 'Marie-Hélène']) {
      const r = addText(emptySketch(XY), { x: 10, y: 0 }, word, 10);
      const sk = updateText(r.sketch, r.textId, { align: 'center' });
      const e = sk.entities.find((x) => x.id === r.textId) as SketchText;
      const f = textFrame(sk, e)!;
      expect((Math.min(...xs(f)) + Math.max(...xs(f))) / 2).toBeCloseTo(10, 9);
      expect(Math.max(...xs(f)) - Math.min(...xs(f))).toBeCloseTo(textWidth(word, 10), 9);
    }
  });

  it('à droite : le texte finit sur l’ancrage', () => {
    const r = addText(emptySketch(XY), { x: 0, y: 0 }, 'AB', 10);
    const sk = updateText(r.sketch, r.textId, { align: 'right' });
    const f = textFrame(sk, sk.entities.find((x) => x.id === r.textId) as SketchText)!;
    expect(Math.max(...xs(f))).toBeCloseTo(0, 9);
  });

  it('un texte trop long est réduit pour tenir dans la longueur maximale', () => {
    const r = addText(emptySketch(XY), { x: 0, y: 0 }, 'Marie-Hélène', 11);
    const sk = updateText(r.sketch, r.textId, { maxWidth: 40, align: 'center' });
    const e = sk.entities.find((x) => x.id === r.textId) as SketchText;
    const size = textSize(e);
    expect(size.width).toBeCloseTo(40, 9);
    expect(size.height).toBeLessThan(11);
    const pts = textContours(sk, e).flatMap((c) => c.pieces.flatMap((p) => (p.kind === 'line' ? [p.start, p.end] : p.bezier)));
    expect(Math.max(...xs(pts)) - Math.min(...xs(pts))).toBeLessThanOrEqual(40 + 1e-6);
    // Un texte court garde sa hauteur.
    expect(textSize({ ...e, text: 'Léa' }).height).toBe(11);
  });

  it('ancrage au milieu : les majuscules sont centrées sur l’ancrage, même réduites', () => {
    const r = addText(emptySketch(XY), { x: 0, y: 4 }, 'Marie-Hélène', 11);
    const sk = updateText(r.sketch, r.textId, { verticalAlign: 'middle', maxWidth: 40 });
    const e = sk.entities.find((x) => x.id === r.textId) as SketchText;
    const h = textSize(e).height;
    const f = textFrame(sk, e)!;
    // Cadre : de −0,3 h à 1,05 h autour de la ligne de base, qui est à 4 − h/2.
    expect(Math.min(...f.map((p) => p.y))).toBeCloseTo(4 - h / 2 - 0.3 * h, 9);
    expect(Math.max(...f.map((p) => p.y))).toBeCloseTo(4 - h / 2 + 1.05 * h, 9);
  });

  it('importé dans un autre projet, un texte garde ses lettres mais plus son lien', () => {
    const { doc } = withText({ parameter: 'prenom' }, [{ name: 'prenom', expression: '"Léa"' }]);
    const host = { ...buildPlateDocument().doc, parameters: [{ name: 'prenom', expression: '"Hugo"' }] };
    const r = importProject(host, serializeDocument(applyParameters(doc)), 'porte-cles.vibecad');
    expect(r.ok).toBe(true);
    const texts = r.ok ? r.doc.parts.flatMap((p) => p.features.flatMap((f) => (f.type === 'sketch' ? f.params.entities.filter((e): e is SketchText => e.type === 'text') : []))) : [];
    expect(texts.map((t) => [t.text, t.parameter])).toEqual([['Léa', undefined]]);
    // Le paramètre « prenom » du projet d'accueil ne le change pas.
    const after = r.ok ? applyParameters(r.doc) : host;
    const again = after.parts.flatMap((p) => p.features.flatMap((f) => (f.type === 'sketch' ? f.params.entities.filter((e): e is SketchText => e.type === 'text') : [])));
    expect(again.map((t) => t.text)).toEqual(['Léa']);
  });

  it('les réglages par défaut ne sont pas écrits', () => {
    const r = addText(emptySketch(XY), { x: 0, y: 0 }, 'A', 10);
    const sk = updateText(updateText(r.sketch, r.textId, { align: 'center', verticalAlign: 'middle', maxWidth: 30, parameter: 'p' }), r.textId, { align: 'left', verticalAlign: 'baseline', maxWidth: 0, parameter: '' });
    const e = sk.entities.find((x) => x.id === r.textId)!;
    expect(Object.keys(e).sort()).toEqual(['anchor', 'height', 'id', 'text', 'type']);
  });
});
