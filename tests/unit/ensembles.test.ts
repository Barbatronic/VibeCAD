import { describe, expect, it } from 'vitest';
import { addInstance, addPart, createDocument, fixedInstanceId, removeInstance, renamePart, setFixedInstance } from '../../src/domain/document';
import {
  addIndependentCopy,
  addLinkedCopy,
  createEnsemble,
  dissolveEnsemble,
  ensembleOf,
  ensembleParent,
  ensembleParts,
  ensemblePath,
  moveEnsembleTo,
  movePartToEnsemble,
  partCounts,
  partIsJointed,
  partJoints,
  renameEnsemble,
  wrapEnsemble,
} from '../../src/domain/ensembles';
import type { CadDocument, AssemblyJoint } from '../../src/domain/model';
import { assemblyContents } from '../../src/domain/subassemblies';
import { parseNativeFile, serializeDocument } from '../../src/io/native-format';

/** Deux pièces posées dans l'assemblage : A à l'origine, B à x = 40. */
function sample() {
  const a = addPart(createDocument('Ensembles'), 'A');
  const b = addPart(a.doc, 'B');
  let doc = addInstance(b.doc, a.partId, { x: 0, y: 0, z: 0 }).doc;
  doc = addInstance(doc, b.partId, { x: 40, y: 0, z: 0 }).doc;
  return { doc, a: a.partId, b: b.partId };
}

describe('ensembles de la liste des pièces', () => {
  it('compte les exemplaires d’une pièce, ensembles répétés compris', () => {
    const { doc, a, b } = sample();
    const made = createEnsemble(doc, a);
    const block = made.doc.assembly!.instances.find((i) => i.subassemblyId)!;
    const twice = { ...made.doc, assembly: { ...made.doc.assembly!, instances: [...made.doc.assembly!.instances, { ...block, id: 'bloc-2' }] } };
    expect([partCounts(doc).get(a), partCounts(doc).get(b)]).toEqual([1, 1]);
    expect([partCounts(twice).get(a), partCounts(twice).get(b)]).toEqual([2, 1]);
  });

  it('liste les liaisons d’une pièce avec la pièce d’en face', () => {
    const { doc, a, b } = sample();
    const [ia, ib] = doc.assembly!.instances;
    const joint = { id: 'j1', name: 'Liaison 1', kind: 'revolute', moving: { instanceId: ib!.id }, base: { instanceId: ia!.id } } as unknown as AssemblyJoint;
    const jointed: CadDocument = { ...doc, assembly: { ...doc.assembly!, joints: [joint] } };
    expect(partJoints(doc, a)).toEqual([]);
    expect(partJoints(jointed, a)).toEqual([{ level: null, id: 'j1', name: 'Liaison 1', kind: 'revolute', other: ib!.name }]);
    expect(partJoints(jointed, b)[0]!.other).toBe(ia!.name);
  });

  it('range des pièces dans un bloc sans les déplacer', () => {
    const { doc, a, b } = sample();
    const made = createEnsemble(doc, a);
    const both = movePartToEnsemble(made.doc, b, made.id);
    expect(ensembleOf(both, a)).toBe(made.id);
    expect(ensembleOf(both, b)).toBe(made.id);
    // L'assemblage ne contient plus que le bloc ; les pièces gardent leur place dans le bloc.
    expect(both.assembly!.instances.map((i) => i.subassemblyId)).toEqual([made.id]);
    expect(both.subassemblies![0]!.instances.map((i) => [i.partId, i.position.x])).toEqual([
      [a, 0],
      [b, 40],
    ]);
    expect(movePartToEnsemble(both, b, made.id)).toBe(both);
  });

  it('garde la place d’une pièce qui entre dans un bloc déplacé, puis en sort', () => {
    const { doc, a, b } = sample();
    const made = createEnsemble(doc, a);
    const shifted = { ...made.doc, assembly: { ...made.doc.assembly!, instances: made.doc.assembly!.instances.map((i) => (i.subassemblyId ? { ...i, position: { x: 100, y: 0, z: 0 } } : i)) } };
    const inside = movePartToEnsemble(shifted, b, made.id);
    expect(inside.subassemblies![0]!.instances.find((i) => i.partId === b)!.position.x).toBe(-60);
    const back = movePartToEnsemble(inside, b, null);
    expect(back.assembly!.instances.find((i) => i.partId === b)!.position.x).toBe(40);
  });

  it('garde la place d’une pièce qui entre dans un bloc tourné, puis en sort', () => {
    const { doc, a, b } = sample();
    const made = createEnsemble(doc, a);
    // Bloc déplacé et tourné d'un quart de tour autour de Z.
    const turned = { ...made.doc, assembly: { ...made.doc.assembly!, instances: made.doc.assembly!.instances.map((i) => (i.subassemblyId ? { ...i, position: { x: 10, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 90 } } : i)) } };
    const inside = movePartToEnsemble(turned, b, made.id);
    const local = inside.subassemblies![0]!.instances.find((i) => i.partId === b)!;
    // Monde (40, 0, 0) → repère du bloc : (0, −30, 0), tournée de −90°.
    expect(local.position.x).toBeCloseTo(0, 6);
    expect(local.position.y).toBeCloseTo(-30, 6);
    expect(local.rotation?.z).toBeCloseTo(-90, 6);
    const back = movePartToEnsemble(inside, b, null).assembly!.instances.find((i) => i.partId === b)!;
    expect(back.position.x).toBeCloseTo(40, 6);
    expect(back.position.y).toBeCloseTo(0, 6);
    expect(back.rotation).toBeUndefined();
  });

  it('retire le bloc d’un ensemble vidé, et défait un ensemble', () => {
    const { doc, a, b } = sample();
    const made = createEnsemble(doc, a);
    const emptied = movePartToEnsemble(made.doc, a, null);
    expect(emptied.assembly!.instances.some((i) => i.subassemblyId)).toBe(false);
    expect(emptied.subassemblies).toHaveLength(1);
    const both = movePartToEnsemble(made.doc, b, made.id);
    const undone = dissolveEnsemble(both, made.id);
    expect(undone.subassemblies).toBeUndefined();
    expect(undone.assembly!.instances.map((i) => [i.partId, i.position.x])).toEqual([
      [a, 0],
      [b, 40],
    ]);
  });

  it('ajoute une copie liée là où la pièce est rangée, et renomme les blocs', () => {
    const { doc, a } = sample();
    const made = createEnsemble(doc, a);
    const copied = addLinkedCopy(made.doc, a, 25);
    expect(copied.subassemblies![0]!.instances.map((i) => [i.name, i.position.x])).toEqual([
      ['A', 0],
      ['A (2)', 25],
    ]);
    expect(assemblyContents(copied, copied.assembly).counts.get(a)).toBe(2);
    expect(partIsJointed(copied, a)).toBe(false);
    const renamed = renameEnsemble(copied, made.id, 'Chariot');
    expect(renamed.subassemblies![0]!.name).toBe('Chariot');
    expect(renamed.assembly!.instances.find((i) => i.subassemblyId)!.name).toBe('Chariot');
    const parsed = parseNativeFile(serializeDocument(renamed));
    expect(parsed.ok && parsed.doc.subassemblies![0]!.instances).toHaveLength(2);
  });

  it('renommer une pièce renomme ses insertions (assemblage et bloc), sauf celles renommées à part', () => {
    const { doc, a, b } = sample();
    let twice = addInstance(doc, a, { x: 0, y: 30, z: 0 }).doc;
    twice = { ...twice, assembly: { ...twice.assembly!, instances: [...twice.assembly!.instances, { ...twice.assembly!.instances[0]!, id: 'in-x', name: 'Roue avant' }] } };
    const renamed = renamePart(twice, a, 'Roue');
    expect(renamed.parts.find((p) => p.id === a)!.name).toBe('Roue');
    expect(renamed.assembly!.instances.filter((i) => i.partId === a).map((i) => i.name)).toEqual(['Roue', 'Roue (2)', 'Roue avant']);
    // Dans un bloc aussi.
    const made = createEnsemble(doc, b);
    const inBlock = renamePart(made.doc, b, 'Moteur');
    expect(inBlock.subassemblies![0]!.instances.find((i) => i.partId === b)!.name).toBe('Moteur');
  });

  it('copie indépendante : une nouvelle pièce, identifiants renouvelés, posée à côté dans le même ensemble', () => {
    const { doc, a } = sample();
    const made = createEnsemble(doc, a);
    const r = addIndependentCopy(made.doc, a, 25)!;
    const original = r.doc.parts.find((p) => p.id === a)!;
    const copy = r.doc.parts.find((p) => p.id === r.partId)!;
    expect(r.doc.parts).toHaveLength(doc.parts.length + 1);
    expect(copy.name).toBe('A (copie)');
    expect(copy.id).not.toBe(a);
    // Aucun identifiant d'étape en commun : modifier la copie ne touche pas l'original.
    expect(copy.features.filter((f) => original.features.some((o) => o.id === f.id))).toEqual([]);
    expect(ensembleOf(r.doc, r.partId)).toBe(made.id);
    const sub = r.doc.subassemblies!.find((s) => s.id === made.id)!;
    expect(sub.instances.map((i) => [i.partId, i.position.x])).toEqual([[a, 0], [r.partId, 25]]);
    // Une seconde copie prend un autre nom ; le projet reste lisible.
    const again = addIndependentCopy(r.doc, a, 25)!;
    expect(again.doc.parts.find((p) => p.id === again.partId)!.name).toBe('A (copie 2)');
    expect(parseNativeFile(serializeDocument(again.doc)).ok).toBe(true);
  });
});

describe('ensembles imbriqués', () => {
  /** A dans l'ensemble 1 (bloc déplacé à x = 100), B dans l'ensemble 2 (bloc à l'origine). */
  function two() {
    const { doc, a, b } = sample();
    const e1 = createEnsemble(doc, a);
    const e2 = createEnsemble(e1.doc, b);
    const moved = {
      ...e2.doc,
      assembly: { ...e2.doc.assembly!, instances: e2.doc.assembly!.instances.map((i) => (i.subassemblyId === e1.id ? { ...i, position: { x: 100, y: 0, z: 0 } } : i)) },
    };
    // A garde sa place dans le monde : −100 dans le bloc déplacé.
    const fixed = { ...moved, subassemblies: moved.subassemblies!.map((s) => (s.id === e1.id ? { ...s, instances: s.instances.map((i) => ({ ...i, position: { x: -100, y: 0, z: 0 } })) } : s)) };
    return { doc: fixed, a, b, e1: e1.id, e2: e2.id };
  }
  const sub = (doc: CadDocument, id: string) => doc.subassemblies!.find((s) => s.id === id)!;

  it('range un ensemble dans un autre sans le déplacer, puis l’en sort', () => {
    const { doc, b, e1, e2 } = two();
    const nested = moveEnsembleTo(doc, e2, e1);
    expect(nested.assembly!.instances.map((i) => i.subassemblyId)).toEqual([e1]);
    const block = sub(nested, e1).instances.find((i) => i.subassemblyId === e2)!;
    // Monde (0) → repère de l'ensemble 1 posé à x = 100 : −100.
    expect(block.position.x).toBe(-100);
    expect(ensembleParent(nested, e2)).toBe(e1);
    expect(ensemblePath(nested, e2)).toEqual([e1, e2]);
    expect(ensembleOf(nested, b)).toBe(e2);
    expect(ensembleParts(nested, e1)).toEqual(new Set([doc.parts.find((p) => p.name === 'A')!.id, b]));
    expect([...assemblyContents(nested, nested.assembly).counts.values()]).toEqual([1, 1]);
    const out = moveEnsembleTo(nested, e2, null);
    expect(out.assembly!.instances.find((i) => i.subassemblyId === e2)!.position.x).toBe(0);
    expect(ensembleParent(out, e2)).toBeNull();
  });

  it('refuse de ranger un ensemble dans lui-même ou dans ce qu’il contient', () => {
    const { doc, e1, e2 } = two();
    const nested = moveEnsembleTo(doc, e2, e1);
    expect(moveEnsembleTo(nested, e1, e2)).toBe(nested);
    expect(moveEnsembleTo(nested, e1, e1)).toBe(nested);
    expect(moveEnsembleTo(nested, e2, e1)).toBe(nested);
  });

  it('un nouvel ensemble créé depuis une pièce rangée s’imbrique dans son ensemble', () => {
    const { doc, a, e1 } = two();
    const made = createEnsemble(doc, a);
    expect(ensembleParent(made.doc, made.id)).toBe(e1);
    expect(ensembleOf(made.doc, a)).toBe(made.id);
    // A garde sa place : bloc imbriqué à l'origine de l'ensemble 1, A à −100 dedans.
    expect(sub(made.doc, made.id).instances[0]!.position.x).toBe(-100);
  });

  it('englobe un ensemble dans un nouvel ensemble, à sa place', () => {
    const { doc, e1 } = two();
    const wrapped = wrapEnsemble(doc, e1);
    expect(ensembleParent(wrapped.doc, e1)).toBe(wrapped.id);
    expect(ensembleParent(wrapped.doc, wrapped.id)).toBeNull();
    expect(sub(wrapped.doc, wrapped.id).instances.find((i) => i.subassemblyId === e1)!.position.x).toBe(100);
  });

  it('défaire un ensemble imbriqué rend son contenu à son parent, à sa place', () => {
    const { doc, b, e1, e2 } = two();
    const flat = dissolveEnsemble(moveEnsembleTo(doc, e2, e1), e2);
    expect(flat.subassemblies!.map((s) => s.id)).toEqual([e1]);
    expect(ensembleOf(flat, b)).toBe(e1);
    expect(sub(flat, e1).instances.find((i) => i.partId === b)!.position.x).toBe(-60);
  });

  it('l’imbrication se relit telle quelle', () => {
    const { doc, e1, e2 } = two();
    const nested = moveEnsembleTo(doc, e2, e1);
    const reread = parseNativeFile(serializeDocument(nested));
    expect(reread.ok).toBe(true);
    expect(reread.ok && ensemblePath(reread.doc, e2)).toEqual([e1, e2]);
  });
});

describe('pièce fixe', () => {
  it('se choisit, se retire, revient à la première si elle disparaît, et se relit', () => {
    const { doc } = sample();
    const [first, second] = doc.assembly!.instances.map((i) => i.id);
    expect(fixedInstanceId(doc.assembly)).toBe(first);
    const chosen = setFixedInstance(doc, second!);
    expect(fixedInstanceId(chosen.assembly)).toBe(second);
    expect(fixedInstanceId(setFixedInstance(doc, null).assembly)).toBeNull();
    expect(setFixedInstance(doc, 'nope')).toBe(doc);
    expect(fixedInstanceId(removeInstance(chosen, second!).assembly)).toBe(first);
    for (const d of [chosen, setFixedInstance(doc, null)]) {
      const reread = parseNativeFile(serializeDocument(d));
      expect(reread.ok && reread.warnings).toEqual([]);
      expect(reread.ok && fixedInstanceId(reread.doc.assembly)).toBe(fixedInstanceId(d.assembly));
    }
  });
});
