/**
 * Exemples d'engrenages coniques (fichiers .vibecad), écrits dans le dossier BEVEL_EXAMPLES_OUT.
 * Chaque pièce est recalculée : le solide doit être valide. Sans la variable, rien ne tourne (le
 * calcul est long ; tests/geometry/bevel-gear.test.ts couvre les solides et l'engrènement) :
 *   BEVEL_EXAMPLES_OUT=/chemin/du/dossier npx vitest run tests/geometry/bevel-examples.test.ts
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, expect, it as vitestIt } from 'vitest';
import { addFeature, addPart, createDocument, makeGearFeature, makeMoveFeature, renamePart, setPartColor } from '../../src/domain/document';
import type { CadDocument, GearFeature, Id } from '../../src/domain/model';
import { bevelInputs, bevelGeometry } from '../../src/features/gear/bevel';
import { bevelWheelPlacement } from '../../src/features/gear/evaluate';
import { RecomputeEngine } from '../../src/features/engine';
import { serializeDocument } from '../../src/io/native-format';
import type { GeometryKernel } from '../../src/geometry/kernel';
import { getKernel } from '../helpers/kernel';

const OUT = process.env.BEVEL_EXAMPLES_OUT;
const it = OUT ? vitestIt : vitestIt.skip;
let kernel: GeometryKernel;
beforeAll(async () => {
  kernel = await getKernel();
});

function withGear(doc: CadDocument, partId: Id, name: string, params: Partial<GearFeature['params']>): CadDocument {
  const part = doc.parts.find((p) => p.id === partId)!;
  const f = makeGearFeature(doc, part, 'bevel');
  return addFeature(doc, partId, { ...f, name, params: { ...f.params, ...params } });
}

function firstPart(name: string, partName: string): { doc: CadDocument; partId: Id } {
  const doc = createDocument(name);
  const partId = doc.parts[0]!.id;
  return { doc: renamePart(doc, partId, partName), partId };
}

function check(doc: CadDocument, file: string) {
  const parts = new RecomputeEngine(kernel, { get: () => undefined }).evaluateDocument(doc);
  for (const part of parts) {
    expect(part.failedFeatureId, `${file} : ${part.partId}`).toBeNull();
    expect(part.analysis!.valid).toBe(true);
  }
  if (OUT) writeFileSync(join(OUT, file), serializeDocument(doc));
}

const common = { module: 1.5, teeth: 15, teeth2: 45, thickness: 10, pressureAngle: 20 };

it('paire droite 15 × 45 (rapport 3)', () => {
  const { doc, partId } = firstPart('Engrenage conique : paire droite 15 × 45', 'Paire droite 15 × 45');
  check(withGear(doc, partId, 'Paire 15 × 45', { ...common, bore: 5, bevelMember: 'pair' }), 'conique-paire-droite-15x45.vibecad');
}, 300000);

it('renvoi d’angle 1:1 (onglet) 20 × 20', () => {
  const { doc, partId } = firstPart('Engrenage conique : renvoi d’angle 1:1', 'Onglet 20 × 20');
  check(withGear(doc, partId, 'Paire 20 × 20', { module: 2, teeth: 20, teeth2: 20, thickness: 8, pressureAngle: 20, bore: 6, bevelMember: 'pair' }), 'conique-onglet-20x20.vibecad');
}, 300000);

it('pignon spirale seul', () => {
  const { doc, partId } = firstPart('Engrenage conique : pignon spirale', 'Pignon spirale 15 dents');
  check(withGear(doc, partId, 'Pignon spirale', { ...common, bore: 5, bevelMember: 'pinion', spiralAngle: 35, spiralHand: 'left' }), 'conique-pignon-spirale.vibecad');
}, 300000);

it('paire spirale 12 × 24 (35°)', () => {
  const { doc, partId } = firstPart('Engrenage conique : paire spirale 12 × 24', 'Paire spirale 12 × 24');
  check(withGear(doc, partId, 'Paire spirale', { module: 2, teeth: 12, teeth2: 24, thickness: 9, pressureAngle: 20, bore: 5, bevelMember: 'pair', spiralAngle: 35, spiralHand: 'left' }), 'conique-paire-spirale-12x24.vibecad');
}, 600000);

it('swerve : pignon et roue dans deux pièces, la roue déplacée en prise', () => {
  const params = { ...common, backlash: 0.1 };
  const first = firstPart('Swerve : renvoi d’angle conique 15 × 45', 'Pignon 15 dents');
  let doc = withGear(first.doc, first.partId, 'Pignon', { ...params, bore: 5, hubLength: 8, bevelMember: 'pinion' });
  doc = setPartColor(doc, first.partId, '#d9822b');
  const added = addPart(doc, 'Roue 45 dents');
  doc = withGear(added.doc, added.partId, 'Roue', { ...params, bore: 8, bevelMember: 'wheel' });
  doc = setPartColor(doc, added.partId, '#3d7cc9');
  // Roue en prise : même placement que dans la paire (axe X, côté −X, sommet commun des cônes).
  const pinionParams = { ...params, bore: 5, hubLength: 8 };
  const placed = bevelWheelPlacement({ ...makeGearFeature(doc, doc.parts[0]!, 'bevel').params, ...pinionParams }, { x: 0, y: 0, z: 0 });
  const move = (name: string, axis: 'X' | 'Y' | 'Z', angle: number, translation = { x: 0, y: 0, z: 0 }) => {
    const part = doc.parts.find((p) => p.id === added.partId)!;
    const f = makeMoveFeature(doc, part);
    doc = addFeature(doc, added.partId, { ...f, name, params: { ...f.params, axis, angle, translation, center: { x: 0, y: 0, z: 0 } } });
  };
  if (placed.phase !== 0) move('Calage d’un demi-pas', 'Z', (placed.phase * 180) / Math.PI);
  // Repère de la roue : X local → −Z, axe local → +X (rotation de 90° autour de Y) ; sa face
  // d'appui à sa hauteur de sommet du sommet du pignon, côté −X.
  const zp = bevelGeometry(bevelInputs(pinionParams).pinion).apexHeight;
  const zw = bevelGeometry(bevelInputs({ ...params, bore: 8 }).wheel).apexHeight;
  const wheelOrigin = { x: -zw, y: 0, z: zp };
  move('En prise avec le pignon', 'Y', 90, wheelOrigin);
  check(doc, 'swerve-pignon-roue-15x45.vibecad');
}, 300000);
