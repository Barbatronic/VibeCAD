import { beforeAll, describe, expect, it } from 'vitest';
import { placeFasteners } from '../../src/app/fasteners';
import { RecomputeEngine } from '../../src/features/engine';
import type { GeometryKernel } from '../../src/geometry/kernel';
import { documentForWorker } from '../../src/geometry/protocol';
import { parseNativeFile, serializeDocument } from '../../src/io/native-format';
import { translation4 } from '../../src/math/mat4';
import { GeometryService } from '../../src/workers/geometry-service';
import { demoMotorMount } from '../helpers/demo-motor';
import { getKernel } from '../helpers/kernel';

let kernel: GeometryKernel;
beforeAll(async () => {
  kernel = await getKernel();
});

describe('projet de démonstration : support moteur NEMA 17', () => {
  it('chaque pièce se calcule, toute la visserie trouve son trou', () => {
    const doc = demoMotorMount();
    const engine = new RecomputeEngine(kernel, { get: () => undefined });
    const res = engine.evaluateDocument(doc);
    for (const p of res) {
      const part = doc.parts.find((x) => x.id === p.partId)!;
      expect({ part: part.name, states: p.statuses.map((s) => s.message ?? s.state) }).toEqual({ part: part.name, states: p.statuses.map(() => 'ok') });
      expect(p.analysis?.solidCount).toBe(1);
    }
    // Capot : tôle pliée deux fois, fentes reportées sur le développé.
    const cover = res.find((p) => doc.parts.find((x) => x.id === p.partId)!.name === 'Capot')!;
    expect(cover.sheet?.folds).toHaveLength(2);
    expect(cover.sheet?.later).toEqual([]);
    const meshes = new Map(res.map((p) => [p.partId, engine.meshOf(p, { linearDeflection: 0.05, angularDeflection: 0.3 })]));
    const inst = new Map(doc.assembly!.instances.map((i) => [i.id, translation4(i.position)]));
    const { matrices, issues } = placeFasteners(doc.assembly!, (id) => meshes.get(id), (id) => inst.get(id));
    expect([...issues.entries()]).toEqual([]);
    expect(matrices.size).toBe(doc.assembly!.fasteners!.length);

    // Enfoncement : l'élément glisse le long de l'axe du trou, vers l'intérieur (côté opposé à la
    // tête), de la même façon qu'il soit retourné ou non ; le fichier le garde.
    const f0 = doc.assembly!.fasteners![0]!;
    const shifted = (patch: Partial<typeof f0>) => {
      const assembly = { ...doc.assembly!, fasteners: [{ ...f0, ...patch }] };
      return placeFasteners(assembly, (id) => meshes.get(id), (id) => inst.get(id)).matrices.get(f0.id)!;
    };
    for (const flip of [false, true]) {
      const a = shifted({ flip });
      const b = shifted({ flip, offset: 1.5 });
      // Axe Z de l'élément : de la tige vers la tête ; l'enfoncement le déplace de -1,5 sur cet axe.
      const move = [b[12]! - a[12]!, b[13]! - a[13]!, b[14]! - a[14]!];
      const along = move[0]! * a[8]! + move[1]! * a[9]! + move[2]! * a[10]!;
      expect(along).toBeCloseTo(-1.5, 9);
      expect(Math.hypot(...move)).toBeCloseTo(1.5, 9);
    }
    const withOffset = { ...doc, assembly: { ...doc.assembly!, fasteners: [{ ...f0, offset: -0.4 }] } };
    const parsed = parseNativeFile(serializeDocument(withOffset, '2026-12-21T00:00:00.000Z'));
    expect(parsed.ok && parsed.doc.assembly!.fasteners![0]!.offset).toBe(-0.4);
  });

  it('les pièces ne se traversent pas', () => {
    const doc = demoMotorMount();
    const placements = doc.assembly!.instances.map((i) => ({
      instanceId: i.id,
      partId: i.partId,
      matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, i.position.x, i.position.y, i.position.z, 1],
    }));
    const { collisions } = new GeometryService(kernel).collisions(documentForWorker(doc), placements);
    expect(collisions.map((c) => `${c.a} / ${c.b} : ${c.volume}`)).toEqual([]);
  });
});
