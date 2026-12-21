import { describe, expect, it } from 'vitest';
import { createDocument } from '../../src/domain/document';
import type { CadDocument } from '../../src/domain/model';
import { leafFilter, partInScope, scopePrefix } from '../../src/app/ensemble-scope';
import { partShown } from '../../src/app/state';

/** Projet : « Moteur » (pièces A et B) inséré deux fois, plus une pièce C libre. */
function project(): CadDocument {
  const base = createDocument('Projet');
  const parts = ['A', 'B', 'C'].map((name) => ({ ...base.parts[0]!, id: `part-${name}`, name }));
  const at = { x: 0, y: 0, z: 0 };
  return {
    ...base,
    parts,
    subassemblies: [
      {
        id: 'sa-moteur',
        name: 'Moteur',
        instances: [
          { id: 'in-a', partId: 'part-A', name: 'A', position: at },
          { id: 'in-b', partId: 'part-B', name: 'B', position: at },
        ],
        joints: [],
      },
    ],
    assembly: {
      instances: [
        { id: 'in-m1', partId: '', subassemblyId: 'sa-moteur', name: 'Moteur', position: at },
        { id: 'in-m2', partId: '', subassemblyId: 'sa-moteur', name: 'Moteur (2)', position: { x: 50, y: 0, z: 0 } },
        { id: 'in-c', partId: 'part-C', name: 'C', position: at },
      ],
      joints: [],
    },
  };
}

describe('ensemble ouvert dans un onglet ou isolé', () => {
  const keys = ['in-m1/in-a', 'in-m1/in-b', 'in-m2/in-a', 'in-m2/in-b', 'in-c'];

  it('ses pièces seules, sans toucher aux yeux enregistrés', () => {
    const doc = project();
    const s = { doc, isolatedPartId: null, isolatedEnsembleId: null, ensembleTab: 'sa-moteur' };
    expect(doc.parts.map((p) => partShown(s, p))).toEqual([true, true, false]);
    expect(partInScope({ ...s, ensembleTab: null }, 'part-C')).toBe(true);
    // Ensemble disparu : plus de périmètre.
    expect(partInScope({ ...s, ensembleTab: 'sa-perdu' }, 'part-C')).toBe(true);
  });

  it('un seul exemplaire : celui de la pièce modifiée, sinon le premier', () => {
    const doc = project();
    expect(scopePrefix(doc, 'sa-moteur', keys, 'in-m2/in-b')).toBe('in-m2');
    expect(scopePrefix(doc, 'sa-moteur', keys, 'in-c')).toBe('in-m1');
    const shown = leafFilter({ doc, isolatedEnsembleId: 'sa-moteur', ensembleTab: null }, keys, 'in-m2/in-a');
    expect(keys.filter(shown)).toEqual(['in-m2/in-a', 'in-m2/in-b']);
    expect(keys.filter(leafFilter({ doc, isolatedEnsembleId: null, ensembleTab: null }, keys, null))).toEqual(keys);
  });
});
