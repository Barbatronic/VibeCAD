import Ajv2020 from 'ajv/dist/2020';
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { addFeature, addPart, createDocument, findPart, makeExtrudeFeature, makeFilletFeature, makeMirrorFeature, makePocketFeature, makeSketchFeature } from '../../src/domain/document';
import { copyPartsInto } from '../../src/domain/part-copy';
import type { EdgeRef } from '../../src/domain/model';
import type { CadDocument, Id, MirrorParams, SketchFeature } from '../../src/domain/model';
import { RecomputeEngine } from '../../src/features/engine';
import type { GeometryKernel } from '../../src/geometry/kernel';
import { parseNativeFile, serializeDocument } from '../../src/io/native-format';
import { addCircle, addRectangle } from '../../src/sketch/model';
import { solveSketch } from '../../src/sketch/solver';
import { getKernel } from '../helpers/kernel';
import { buildPlateDocument, setDimension, topFrontEdge } from '../helpers/plate';

let kernel: GeometryKernel;
beforeAll(async () => {
  kernel = await getKernel();
});

const HOLE = Math.PI * 9 * 5;
const PLATE = 9000 - HOLE;

function withMirror(doc: CadDocument, partId: Id, params: MirrorParams): CadDocument {
  const base = makeMirrorFeature(doc, findPart(doc, partId)!);
  return addFeature(doc, partId, { ...base, params });
}

function evaluate(doc: CadDocument) {
  const engine = new RecomputeEngine(kernel, { get: () => undefined });
  const [res] = engine.evaluateDocument(doc);
  return { res: res!, engine };
}

/** Plaque 60 × 30 × 5 centrée sur l'origine, percée d'un trou Ø 6 en (15, 5). */
function centeredPlate(): { doc: CadDocument; partId: Id; pocketId: Id } {
  let doc = createDocument('Plaque centrée');
  const partId = doc.parts[0]!.id;
  const sk = makeSketchFeature(doc, findPart(doc, partId)!, { kind: 'plane', plane: 'XY', offset: 0 });
  doc = addFeature(doc, partId, { ...sk, params: solveSketch(addRectangle(sk.params, { x: -30, y: -15 }, { x: 30, y: 15 }).sketch).sketch });
  doc = addFeature(doc, partId, makeExtrudeFeature(doc, findPart(doc, partId)!, sk.id, 5));
  const sk2 = makeSketchFeature(doc, findPart(doc, partId)!, { kind: 'plane', plane: 'XY', offset: 0 });
  doc = addFeature(doc, partId, { ...sk2, params: solveSketch(addCircle(sk2.params, { x: 15, y: 5 }, 3).sketch).sketch });
  const po = makePocketFeature(doc, findPart(doc, partId)!, sk2.id, { kind: 'throughAll' }, 'symmetric');
  doc = addFeature(doc, partId, po);
  return { doc, partId, pocketId: po.id };
}

describe('symétrie', () => {
  it('toute la pièce par rapport au plan YZ : pièce doublée d’un seul tenant', () => {
    const { doc, ids } = buildPlateDocument();
    const { res, engine } = evaluate(withMirror(doc, ids.partId, { source: { kind: 'part' }, plane: { kind: 'plane', plane: 'YZ' } }));
    expect(res.statuses.at(-1)!.state).toBe('ok');
    expect(res.analysis!.valid).toBe(true);
    expect(res.analysis!.solidCount).toBe(1);
    expect(res.analysis!.volume).toBeCloseTo(2 * PLATE, 3);
    expect(res.analysis!.bbox!.min.x).toBeCloseTo(-60, 6);
    // Faces de la copie : étiquetées au nom de la symétrie, avec l'étape d'origine dans l'élément.
    const mesh = engine.meshOf(res, { linearDeflection: 0.05, angularDeflection: 0.3 })!;
    const mirrored = mesh.faces.filter((f) => f.tags.some((t) => t.featureId === res.statuses.at(-1)!.featureId));
    expect(mirrored.length).toBeGreaterThan(4);
    expect(mirrored.some((f) => f.tags.some((t) => t.role === 'end' && t.entityId === `${ids.extrude}/`))).toBe(true);
  });

  it('par rapport à une face de la pièce (côté droit) : la pièce se prolonge', () => {
    const { doc, ids } = buildPlateDocument();
    const sketch = findPart(doc, ids.partId)!.features.find((f) => f.id === ids.sketch1) as SketchFeature;
    const right = sketch.params.entities.filter((e) => e.type === 'line')[1]!.id;
    const d2 = withMirror(doc, ids.partId, { source: { kind: 'part' }, plane: { kind: 'face', ref: { featureId: ids.extrude, role: 'side', entityId: right } } });
    const { res } = evaluate(d2);
    expect(res.statuses.at(-1)!.state).toBe('ok');
    expect(res.analysis!.volume).toBeCloseTo(2 * PLATE, 3);
    expect(res.analysis!.bbox!.max.x).toBeCloseTo(120, 6);
  });

  it('symétrie d’une étape : le trou reproduit de l’autre côté', () => {
    const { doc, partId, pocketId } = centeredPlate();
    const { res } = evaluate(withMirror(doc, partId, { source: { kind: 'feature', featureId: pocketId }, plane: { kind: 'plane', plane: 'YZ' } }));
    expect(res.statuses.at(-1)!.state).toBe('ok');
    expect(res.analysis!.volume).toBeCloseTo(9000 - 2 * HOLE, 3);
  });

  it('pièce déjà symétrique : avertissement, rien ne change', () => {
    const { doc, partId } = centeredPlate();
    // Sans le trou (étape 2 seule) : la plaque centrée est sa propre image par YZ.
    const plain = { ...doc, parts: doc.parts.map((p) => ({ ...p, features: p.features.slice(0, 2) })) };
    const { res } = evaluate(withMirror(plain, partId, { source: { kind: 'part' }, plane: { kind: 'plane', plane: 'YZ' } }));
    expect(res.statuses.at(-1)).toMatchObject({ state: 'warning', code: 'MIRROR_NOTHING_ADDED' });
    expect(res.analysis!.volume).toBeCloseTo(9000, 3);
  });

  it('face disparue : erreur expliquée', () => {
    const { doc, ids } = buildPlateDocument();
    const d2 = withMirror(doc, ids.partId, { source: { kind: 'part' }, plane: { kind: 'face', ref: { featureId: ids.extrude, role: 'side', entityId: 'absent' } } });
    expect(evaluate(d2).res.statuses.at(-1)).toMatchObject({ state: 'error', code: 'MIRROR_PLANE_LOST' });
  });

  it('aller-retour du format natif et schéma JSON', () => {
    const { doc, partId, pocketId } = centeredPlate();
    const d2 = withMirror(doc, partId, { source: { kind: 'feature', featureId: pocketId }, plane: { kind: 'plane', plane: 'XZ' } });
    const text = serializeDocument(d2, '2026-10-10T12:00:00.000Z');
    const parsed = parseNativeFile(text);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.doc).toEqual(d2);
    const validate = new Ajv2020({ allErrors: true, strict: false }).compile(JSON.parse(readFileSync('docs/vibecad.schema.json', 'utf8')));
    validate(JSON.parse(text));
    expect(validate.errors ?? []).toEqual([]);
  });

  it('plusieurs étapes en une symétrie : le trou et un plot, reflétés ensemble', () => {
    const { doc: base, partId, pocketId } = centeredPlate();
    // Plot Ø 8 × 8 mm posé sur le dessus en (10, −8).
    let doc = base;
    const sk = makeSketchFeature(doc, findPart(doc, partId)!, { kind: 'plane', plane: 'XY', offset: 5 });
    doc = addFeature(doc, partId, { ...sk, params: solveSketch(addCircle(sk.params, { x: 10, y: -8 }, 4).sketch).sketch });
    const boss = makeExtrudeFeature(doc, findPart(doc, partId)!, sk.id, 8);
    doc = addFeature(doc, partId, boss);
    const before = evaluate(doc).res.analysis!.volume;
    const params: MirrorParams = { source: { kind: 'feature', featureId: pocketId, extraFeatureIds: [boss.id] }, plane: { kind: 'plane', plane: 'YZ' } };
    const mirrored = withMirror(doc, partId, params);
    const { res, engine } = evaluate(mirrored);
    expect(res.statuses.at(-1)).toMatchObject({ state: 'ok' });
    expect(res.analysis!.solidCount).toBe(1);
    // Un trou de plus, un plot de plus.
    expect(res.analysis!.volume).toBeCloseTo(before - HOLE + Math.PI * 16 * 8, 3);
    // Le reflet du plot est en (−10, −8) : faces numérotées 2 (deuxième étape reflétée).
    const mesh = engine.meshOf(res, { linearDeflection: 0.05, angularDeflection: 0.3 })!;
    const mirrorId = findPart(mirrored, partId)!.features.at(-1)!.id;
    const bossTop = mesh.faces.filter((f) => f.tags.some((t) => t.featureId === mirrorId && t.role === 'end' && t.index === 2));
    expect(bossTop).toHaveLength(1);
    expect(bossTop[0]!.plane!.origin.z).toBeCloseTo(13, 6);
    // Une étape absente est signalée.
    const missing = withMirror(doc, partId, { ...params, source: { kind: 'feature', featureId: pocketId, extraFeatureIds: ['introuvable'] } });
    expect(evaluate(missing).res.statuses.at(-1)).toMatchObject({ state: 'error', code: 'PATTERN_SOURCE_MISSING', relatedFeatureId: 'introuvable' });
    // Aller-retour du format natif et schéma publié.
    const text = serializeDocument(mirrored, '2026-11-19T12:00:00.000Z');
    const parsed = parseNativeFile(text);
    expect(parsed.ok && parsed.doc).toEqual(mirrored);
    const validate = new Ajv2020({ allErrors: true, strict: false }).compile(JSON.parse(readFileSync('docs/vibecad.schema.json', 'utf8')));
    expect(validate(JSON.parse(text)), JSON.stringify(validate.errors)).toBe(true);
  });

  it('variante symétrique d’une autre pièce : reflet complet, qui suit l’original (et se calcule après lui)', () => {
    const { doc: base, ids } = buildPlateDocument();
    const added = addPart(base, 'Plaque (symétrique)');
    let doc = addFeature(added.doc, added.partId, { ...makeMirrorFeature(added.doc, findPart(added.doc, added.partId)!, { kind: 'otherPart', partId: ids.partId }, { kind: 'plane', plane: 'YZ' }), name: 'Variante symétrique' });
    // La variante en premier dans la liste : elle est quand même calculée après l'original.
    doc = { ...doc, parts: [doc.parts[1]!, doc.parts[0]!] };
    const evalAll = (d: CadDocument) => new RecomputeEngine(kernel, { get: () => undefined }).evaluateDocument(d);
    const [variant, original] = evalAll(doc);
    expect(variant!.statuses.at(-1)?.state).toBe('ok');
    expect(variant!.analysis!.volume).toBeCloseTo(original!.analysis!.volume, 3);
    expect(variant!.analysis!.bbox!.min.x).toBeCloseTo(-60, 6);
    expect(variant!.analysis!.bbox!.max.x).toBeCloseTo(0, 6);
    // Plaque élargie à 80 mm : la variante suit.
    const wider = setDimension(doc, ids.sketch1, ids.widthConstraint, 80);
    const [v2] = evalAll(wider);
    expect(v2!.analysis!.bbox!.min.x).toBeCloseTo(-80, 6);
    // Aller-retour du fichier et schéma.
    const text = serializeDocument(doc, '2026-11-22T12:00:00.000Z');
    const parsed = parseNativeFile(text);
    expect(parsed.ok && parsed.doc).toEqual(doc);
    const validate = new Ajv2020({ allErrors: true, strict: false }).compile(JSON.parse(readFileSync('docs/vibecad.schema.json', 'utf8')));
    expect(validate(JSON.parse(text)), JSON.stringify(validate.errors)).toBe(true);
  });

  it('faces copiées : normales tournées vers l’extérieur de la matière', () => {
    const { doc, ids } = buildPlateDocument();
    const mirrored = withMirror(doc, ids.partId, { source: { kind: 'part' }, plane: { kind: 'plane', plane: 'YZ' } });
    const { res, engine } = evaluate(mirrored);
    const mirrorId = res.statuses.at(-1)!.featureId;
    const mesh = engine.meshOf(res, { linearDeflection: 0.05, angularDeflection: 0.3 })!;
    // Plaque d'origine 0 < x < 60, copie -60 < x < 0, 0 < y < 30, 0 < z < 5 : chaque face plane
    // extérieure de la copie a sa normale vers l'extérieur de la boîte englobante.
    const outward = (o: { x: number; y: number; z: number }, n: { x: number; y: number; z: number }) =>
      (o.x - -30) * n.x * 2 + (o.y - 15) * n.y * 2 + (o.z - 2.5) * n.z * 12 > 0;
    const copied = mesh.faces.filter((f) => f.plane && f.tags.some((t) => t.featureId === mirrorId));
    expect(copied.length).toBeGreaterThan(3);
    for (const f of copied) {
      const k = mesh.indices[f.start]!;
      const p = { x: mesh.positions[3 * k]!, y: mesh.positions[3 * k + 1]!, z: mesh.positions[3 * k + 2]! };
      expect(outward(p, f.plane!.normal), JSON.stringify(f.tags)).toBe(true);
    }
    // Même normale par la recherche de face (esquisse posée sur une face copiée).
    const top = kernel.findFacePlane(res.shape!, { featureId: mirrorId, role: 'end', entityId: `${ids.extrude}/` });
    expect(top.status === 'found' && top.normal.z).toBeCloseTo(1, 9);
  });

  it('copie d’une pièce : un congé sur les faces d’une symétrie suit la copie', () => {
    const { doc: base, ids } = buildPlateDocument();
    let doc = withMirror(base, ids.partId, { source: { kind: 'part' }, plane: { kind: 'plane', plane: 'YZ' } });
    const mirrorId = findPart(doc, ids.partId)!.features.at(-1)!.id;
    // Arête du dessus de la copie, le long du bord avant (y = 0).
    const front = topFrontEdge(doc, ids.sketch1, ids.extrude).faces[1].entityId;
    const edge: EdgeRef = { faces: [{ featureId: mirrorId, role: 'end', entityId: `${ids.extrude}/` }, { featureId: mirrorId, role: 'side', entityId: `${ids.extrude}/${front}` }] };
    doc = addFeature(doc, ids.partId, makeFilletFeature(doc, findPart(doc, ids.partId)!, [edge], 1));
    const before = evaluate(doc).res;
    expect(before.statuses.at(-1)!.state).toBe('ok');
    // Copie dans un projet qui a déjà une pièce : identifiants renouvelés, congé toujours trouvé.
    const copy = copyPartsInto(createDocument('Autre'), doc, [ids.partId]);
    const copied = findPart(copy.doc, copy.partIds[0]!)!;
    expect(JSON.stringify(copied)).not.toContain(ids.extrude);
    const after = new RecomputeEngine(kernel, { get: () => undefined }).evaluateDocument(copy.doc).find((r) => r.partId === copied.id)!;
    expect(after.statuses.map((s) => s.state)).toEqual(before.statuses.map((s) => s.state));
    expect(after.analysis!.volume).toBeCloseTo(before.analysis!.volume, 6);
  });
});
