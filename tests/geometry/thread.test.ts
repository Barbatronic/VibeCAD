import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020';
import { beforeAll, describe, expect, it } from 'vitest';
import { addFeature, addPart, createDocument, findPart, makePrimitiveFeature, makeThreadFeature } from '../../src/domain/document';
import type { PrimitiveFeature, ThreadFeature } from '../../src/domain/model';
import { DISPLAY_MESH, EXPORT_MESH } from '../../src/domain/tolerances';
import { RecomputeEngine } from '../../src/features/engine';
import { isoCoarsePitch, threadDefinition, threadIssues, threadPitch } from '../../src/features/thread/definition';
import { parseNativeFile, serializeDocument } from '../../src/io/native-format';
import type { GeometryKernel, ThreadRequest } from '../../src/geometry/kernel';
import { meshOptionsFor } from '../../src/workers/geometry-service';
import { getKernel } from '../helpers/kernel';

let kernel: GeometryKernel;
beforeAll(async () => {
  kernel = await getKernel();
});

const thread = (over: Partial<ThreadRequest>): ThreadRequest => ({ featureId: 't', diameter: 8, pitch: 1.25, length: 20, axis: 'Z', position: { x: 0, y: 0, z: 0 }, ...over });
const params = (over: Partial<ThreadFeature['params']>): ThreadFeature['params'] => ({ diameter: 8, length: 20, axis: 'Z', position: { x: 0, y: 0, z: 0 }, operation: 'add', ...over });

describe('filetage', () => {
  it('construit une tige filetée M8 valide, entre le noyau et le cylindre extérieur', () => {
    const shape = kernel.makeThread(thread({}));
    const a = kernel.analyze(shape);
    expect(a.valid).toBe(true);
    expect(a.solidCount).toBe(1);
    const core = Math.PI * (4 - 0.6134 * 1.25) ** 2 * 20;
    const full = Math.PI * 16 * 20;
    expect(a.volume).toBeGreaterThan(core);
    expect(a.volume).toBeLessThan(full);
    expect(a.bbox!.max.z).toBeCloseTo(20, 3);
    expect(a.bbox!.min.z).toBeCloseTo(0, 3);
    expect(a.bbox!.max.x).toBeLessThanOrEqual(4.01);
    kernel.dispose(shape);
  });

  it('suit l’axe X ou Y demandé', () => {
    const x = kernel.makeThread(thread({ axis: 'X', position: { x: 5, y: 0, z: 0 } }));
    const bx = kernel.analyze(x).bbox!;
    expect(bx.min.x).toBeCloseTo(5, 3);
    expect(bx.max.x).toBeCloseTo(25, 3);
    const y = kernel.makeThread(thread({ axis: 'Y' }));
    const by = kernel.analyze(y).bbox!;
    expect(by.min.y).toBeCloseTo(0, 3);
    expect(by.max.y).toBeCloseTo(20, 3);
    kernel.dispose(x);
    kernel.dispose(y);
  });

  it('se creuse dans un bloc (taraudage) et se relit dans un fichier', () => {
    let doc = createDocument();
    const a = addPart(doc, 'Écrou');
    doc = a.doc;
    const block = makePrimitiveFeature(doc, findPart(doc, a.partId)!);
    doc = addFeature(doc, a.partId, { ...block, params: { ...block.params, width: 16, depth: 16, height: 10, position: { x: -8, y: -8, z: 0 } } } as PrimitiveFeature);
    const tap = makeThreadFeature(doc, findPart(doc, a.partId)!, 'cut');
    doc = addFeature(doc, a.partId, { ...tap, params: { ...tap.params, diameter: 8.4, length: 10, pitch: 1.25 } });
    const res = new RecomputeEngine(kernel, { get: () => undefined }).evaluateDocument(doc).find((r) => r.partId === a.partId);
    expect(res!.statuses.every((s) => s.state === 'ok')).toBe(true);
    expect(res!.analysis!.solidCount).toBe(1);
    expect(res!.analysis!.volume).toBeLessThan(16 * 16 * 10 - Math.PI * 3.4 ** 2 * 10);
    const text = serializeDocument(doc);
    const validate = new Ajv2020({ allErrors: true, strict: false }).compile(JSON.parse(readFileSync('docs/vibecad.schema.json', 'utf8')));
    expect(validate(JSON.parse(text)), JSON.stringify(validate.errors)).toBe(true);
    const again = parseNativeFile(text);
    if (!again.ok) throw new Error('relecture impossible');
    const read = findPart(again.doc, a.partId)!.features.find((f) => f.type === 'thread') as ThreadFeature;
    expect(read.params).toEqual({ diameter: 8.4, pitch: 1.25, length: 10, axis: 'Z', position: { x: 0, y: 0, z: 0 }, operation: 'cut' });
  });

  it('propose le pas ISO gros et refuse un pas trop grand', () => {
    expect(isoCoarsePitch(8)).toBe(1.25);
    expect(isoCoarsePitch(12)).toBe(1.75);
    expect(isoCoarsePitch(14)).toBe(1.75);
    expect(threadIssues(params({ pitch: 4 })).map((i) => i.field)).toContain('pitch');
    expect(threadIssues(params({ length: 2 })).map((i) => i.field)).toContain('length');
  });

  it('le pas non saisi suit le diamètre, à l’écran comme dans la forme construite', () => {
    // Pas absent : celui du diamètre courant (M8 : 1,25), pas celui du diamètre par défaut.
    expect(threadPitch(params({ diameter: 8 }))).toBe(1.25);
    expect(threadPitch(params({ diameter: 20 }))).toBe(2.5);
    expect(threadPitch(params({ diameter: 20, pitch: 1.5 }))).toBe(1.5);
    // Le champ du panneau montre le pas ISO du diamètre de l'étape (pas celui d'un autre diamètre).
    let doc = createDocument();
    const a = addPart(doc, 'Vis');
    doc = a.doc;
    const f = makeThreadFeature(doc, findPart(doc, a.partId)!);
    expect(threadDefinition.tool!.initialFields!(f).pitch).toBe('1,25');
    expect(threadDefinition.tool!.initialFields!({ ...f, params: { ...f.params, diameter: 20 } }).pitch).toBe('2,5');
    expect(threadDefinition.summary(f)).toContain('au pas de 1,25');
  });

  it('maille les faces du filet plus grossièrement à l’affichage, pas à l’export', () => {
    const shape = kernel.makeThread(thread({}));
    const bbox = kernel.analyze(shape).bbox;
    const display = kernel.mesh(shape, meshOptionsFor(bbox, DISPLAY_MESH));
    const { thread: _, ...plain } = meshOptionsFor(bbox, DISPLAY_MESH);
    const fine = kernel.mesh(kernel.makeThread(thread({})), plain);
    const exported = kernel.mesh(kernel.makeThread(thread({})), meshOptionsFor(bbox, EXPORT_MESH));
    const tris = (m: { indices: Uint32Array }) => m.indices.length / 3;
    expect(tris(display)).toBeLessThan(tris(fine) * 0.6);
    expect(tris(exported)).toBeGreaterThan(tris(fine));
    // Toutes les faces restent présentes et bordées, chacune avec ses triangles.
    expect(display.faces.length).toBe(fine.faces.length);
    expect(display.faces.every((f) => f.count > 0)).toBe(true);
    expect(display.edges.length).toBe(fine.edges.length);
  });
});
