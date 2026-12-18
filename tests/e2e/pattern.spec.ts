import { expect, test } from '@playwright/test';
import { appState, buildPlateViaUi, clickTool, expectVolume, openApp, volumes, historyList } from './helpers';

const HOLE = Math.PI * 9 * 5;

test('répétition : le trou refait 3 fois en ligne, puis en grille 3 × 2', async ({ page }) => {
  await openApp(page);
  await buildPlateViaUi(page);
  await expectVolume(page, 9000 - HOLE);

  await clickTool(page, 'tool-pattern');
  // L'étape proposée est la dernière poche (le trou).
  const steps = page.getByRole('group', { name: 'Étapes à répéter' });
  await expect(steps.getByRole('checkbox', { name: 'Poche 1' })).toBeChecked();
  await expect(steps.getByRole('checkbox', { name: 'Poche 1' })).toBeDisabled();
  await expect(steps.getByRole('checkbox', { name: 'Extrusion 1' })).not.toBeChecked();
  await page.locator('#draft-count').fill('3');
  await page.locator('#draft-spacing').fill('15');
  await expect(page.getByText('Aperçu à jour')).toBeVisible();
  await page.getByRole('button', { name: 'Valider', exact: true }).click();
  await expectVolume(page, 9000 - 3 * HOLE);
  await page.waitForTimeout(600);
  await page.screenshot({ path: 'tests/output/e2e-repetition.png' });

  // Modifier : ajouter une deuxième direction (Y, 10 mm).
  const history = await historyList(page);
  await history.locator('.feature-main', { hasText: 'Répétition 1' }).dblclick();
  await page.getByText('Deuxième direction (grille)').click();
  await page.locator('#draft-spacing2').fill('10');
  await expect(page.getByText('Aperçu à jour')).toBeVisible();
  await page.getByRole('button', { name: 'Valider', exact: true }).click();
  await expectVolume(page, 9000 - 6 * HOLE);
  expect(await appState(page, (s) => s.doc.parts[0].features.at(-1).params.second)).toMatchObject({ count: 2, spacing: 10, axis: { kind: 'axis', axis: 'Y' } });

  // Annuler revient à la ligne de trois trous.
  await page.keyboard.press('Control+z');
  await expectVolume(page, 9000 - 3 * HOLE);

  // Plusieurs étapes à la fois : la plaque (Extrusion 1) est répétée avec le trou, dans l'ordre
  // de l'historique ; la cocher seule n'est plus bloquée, décocher la dernière l'est.
  await history.locator('.feature-main', { hasText: 'Répétition 1' }).dblclick();
  await page.getByRole('group', { name: 'Étapes à répéter' }).getByRole('checkbox', { name: 'Extrusion 1' }).check();
  await expect(page.getByRole('group', { name: 'Étapes à répéter' }).getByRole('checkbox', { name: 'Poche 1' })).toBeEnabled();
  await expect(page.getByText('Aperçu à jour')).toBeVisible();
  await page.screenshot({ path: 'tests/output/e2e-repetition-plusieurs.png' });
  await page.getByRole('button', { name: 'Valider', exact: true }).click();
  const params = await appState(page, (s) => s.doc.parts[0].features.at(-1).params);
  expect([params.sourceId, ...params.extraSourceIds]).toEqual(await appState(page, (s) => s.doc.parts[0].features.filter((f: any) => f.name === 'Extrusion 1' || f.name === 'Poche 1').map((f: any) => f.id)));
  // Trois plaques décalées de 15 mm (90 mm de long en tout), percées des copies du trou ; une copie
  // de plaque rebouche en partie le trou d'origine (x = 15), d'où un volume entre ces bornes.
  await expect.poll(async () => (await volumes(page))[0] ?? 0).toBeGreaterThan(90 * 30 * 5 - 3 * HOLE);
  expect((await volumes(page))[0]).toBeLessThan(90 * 30 * 5 - 2 * HOLE);
});

test('répétition le long d’un chemin : le trou suit deux lignes en équerre', async ({ page }) => {
  await openApp(page);
  await buildPlateViaUi(page);
  // Chemin sur XY : du centre du trou (15, 15) à (50, 15), puis jusqu'à (50, 24) — 44 mm.
  await page.evaluate(async () => {
    const c = (window as any).vibecad.controller;
    const [docUrl, modelUrl, solverUrl] = ['/src/domain/document.ts', '/src/sketch/model.ts', '/src/sketch/solver.ts'];
    const d = await import(/* @vite-ignore */ docUrl);
    const m = await import(/* @vite-ignore */ modelUrl);
    const so = await import(/* @vite-ignore */ solverUrl);
    let doc = c.state.doc;
    const partId = doc.parts[0].id;
    const path = d.makeSketchFeature(doc, d.findPart(doc, partId), { kind: 'plane', plane: 'XY', offset: 0 });
    const first = m.addLine(path.params, { x: 15, y: 15 }, { x: 50, y: 15 }).sketch;
    const both = m.addLine(first, { x: 50, y: 15 }, { x: 50, y: 24 }).sketch;
    doc = d.addFeature(doc, partId, { ...path, params: so.solveSketch(both).sketch });
    c.commit(doc, 'Chemin');
  });

  await clickTool(page, 'tool-pattern');
  await page.getByRole('button', { name: 'Le long d’un chemin' }).click();
  await expect(page.locator('#draft-path option:checked')).toHaveText('Esquisse 3');
  await page.locator('#draft-count').fill('4');
  await expect(page.getByText('Aperçu à jour')).toBeVisible();
  await page.getByRole('button', { name: 'Valider', exact: true }).click();
  await expectVolume(page, 9000 - 4 * HOLE);
  expect(await appState(page, (s) => s.doc.parts[0].features.at(-1).params)).toMatchObject({ kind: 'path', count: 4 });
  await page.waitForTimeout(600);
  await page.screenshot({ path: 'tests/output/e2e-repetition-chemin.png' });

  // Espacés de 15 mm au lieu d'être répartis : 4 × 15 dépasse le chemin, 3 tiennent.
  const history = await historyList(page);
  await history.locator('.feature-main', { hasText: 'Répétition 1' }).dblclick();
  await page.getByText('Répartir sur toute la longueur').click();
  await page.locator('#draft-spacing').fill('15');
  await expect(page.getByText(/trop court pour 4 exemplaires/).first()).toBeVisible();
  await page.locator('#draft-count').fill('3');
  await expect(page.getByText('Aperçu à jour')).toBeVisible();
  await page.getByRole('button', { name: 'Valider', exact: true }).click();
  await expectVolume(page, 9000 - 3 * HOLE);
  expect(await appState(page, (s) => s.doc.parts[0].features.at(-1).params)).toMatchObject({ kind: 'path', count: 3, spacing: 15, pathFit: false });
});
