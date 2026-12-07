import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020';
import { beforeAll, describe, expect, it } from 'vitest';
import { addFeature, addPart, createDocument, findPart, makePrimitiveFeature } from '../../src/domain/document';
import type { PrimitiveFeature } from '../../src/domain/model';
import { RecomputeEngine } from '../../src/features/engine';
import { isoCoarsePitch, primitiveIssues } from '../../src/features/primitive/definition';
import { parseNativeFile, serializeDocument } from '../../src/io/native-format';
import type { GeometryKernel } from '../../src/geometry/kernel';
import { getKernel } from '../helpers/kernel';

let kernel: GeometryKernel;
beforeAll(async () => {
  kernel = await getKernel();
});

const thread = (over: Partial<PrimitiveFeature['params']>) => ({ featureId: 't', shape: 'thread' as const, position: { x: 0, y: 0, z: 0 }, width: 0, depth: 0, height: 20, diameter: 8, thickness: 0, pitch: 1.25, ...over });

describe('filetage', () => {
  it('construit une tige filetée M8 valide, entre le noyau et le cylindre extérieur', () => {
    const shape = kernel.makePrimitive(thread({}));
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
    const x = kernel.makePrimitive(thread({ axis: 'X', position: { x: 5, y: 0, z: 0 } }));
    const bx = kernel.analyze(x).bbox!;
    expect(bx.min.x).toBeCloseTo(5, 3);
    expect(bx.max.x).toBeCloseTo(25, 3);
    const y = kernel.makePrimitive(thread({ axis: 'Y' }));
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
    const tap = makePrimitiveFeature(doc, findPart(doc, a.partId)!, 'thread', 'cut');
    doc = addFeature(doc, a.partId, { ...tap, params: { ...tap.params, diameter: 8.4, height: 10, pitch: 1.25 } } as PrimitiveFeature);
    const res = new RecomputeEngine(kernel, { get: () => undefined }).evaluateDocument(doc).find((r) => r.partId === a.partId);
    expect(res!.statuses.every((s) => s.state === 'ok')).toBe(true);
    expect(res!.analysis!.solidCount).toBe(1);
    expect(res!.analysis!.volume).toBeLessThan(16 * 16 * 10 - Math.PI * 3.4 ** 2 * 10);
    const text = serializeDocument(doc);
    const validate = new Ajv2020({ allErrors: true, strict: false }).compile(JSON.parse(readFileSync('docs/vibecad.schema.json', 'utf8')));
    expect(validate(JSON.parse(text)), JSON.stringify(validate.errors)).toBe(true);
    const again = parseNativeFile(text);
    expect(JSON.stringify(again)).toContain('"shape":"thread"');
  });

  it('propose le pas ISO gros et refuse un pas trop grand', () => {
    expect(isoCoarsePitch(8)).toBe(1.25);
    expect(isoCoarsePitch(12)).toBe(1.75);
    expect(isoCoarsePitch(14)).toBe(1.75);
    expect(primitiveIssues({ ...thread({ pitch: 4 }), operation: 'add' }).map((i) => i.field)).toContain('pitch');
  });
});
