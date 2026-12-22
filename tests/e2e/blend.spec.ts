import { expect, test } from '@playwright/test';
import { appState, buildPlateViaUi, clickTool, expectVolume, openApp, PLATE_VOLUME, worldToScreen, historyList } from './helpers';

test('congé sur des arêtes choisies à la souris, avec aperçu', async ({ page }) => {
  await openApp(page);
  await buildPlateViaUi(page);
  await page.waitForTimeout(400);

  // Sélection de l'arête supérieure avant (y = 0, z = 5) puis outil Congé.
  const edge = await worldToScreen(page, 30, 0, 5);
  await page.mouse.click(edge.x, edge.y);
  await expect.poll(() => appState(page, (s) => s.selection?.kind)).toBe('edge');
  await clickTool(page, 'tool-fillet');
  await expect(page.getByText('1 arête', { exact: true })).toBeVisible();
  await page.locator('#draft-size').fill('2');
  await expect(page.getByText('Aperçu à jour')).toBeVisible();
  await page.screenshot({ path: 'tests/output/e2e-conge-apercu.png' });

  // Ajout d'une seconde arête (supérieure arrière, y = 30) en cliquant dans l'aperçu.
  const back = await worldToScreen(page, 40, 30, 5);
  await page.mouse.click(back.x, back.y);
  await expect(page.getByText('2 arêtes', { exact: true })).toBeVisible();
  // Les arêtes choisies sont surlignées, et le survol d'une arête la montre pendant l'opération.
  await expect.poll(() => page.evaluate(() => !!(window as any).vibecad.controller.viewport.chosenEdgeObject)).toBe(true);
  // Une ligne de la liste cliquée repère son arête dans la vue ; un second clic la relâche.
  const firstRow = page.locator('#draft-edge-list .edge-pick').first();
  await firstRow.click();
  await expect(firstRow).toHaveAttribute('aria-pressed', 'true');
  await page.mouse.move(5, 5);
  await expect.poll(() => page.evaluate(() => !!(window as any).vibecad.controller.viewport.focusedEdgeObject)).toBe(true);
  await firstRow.click();
  await page.mouse.move(5, 5);
  await expect.poll(() => page.evaluate(() => !!(window as any).vibecad.controller.viewport.focusedEdgeObject)).toBe(false);
  const other = await worldToScreen(page, 60, 15, 5);
  await page.mouse.move(other.x, other.y);
  await expect.poll(() => page.evaluate(() => !!(window as any).vibecad.controller.viewport.hoverOverlay)).toBe(true);
  await expect(page.getByText('Aperçu à jour')).toBeVisible();
  await page.getByRole('button', { name: 'Valider', exact: true }).click();
  await expectVolume(page, PLATE_VOLUME - 2 * 60 * (4 - Math.PI));
  const history = await historyList(page);
  await expect(history.locator('.feature-main', { hasText: 'Congé 1' })).toBeVisible();
  await page.screenshot({ path: 'tests/output/e2e-conge.png' });
});

test('choix d’une arête : visée approximative, étiquette et surlignage avant le clic', async ({ page }) => {
  await openApp(page);
  await buildPlateViaUi(page);
  await page.waitForTimeout(400);
  await clickTool(page, 'tool-fillet');
  const tip = page.locator('.vp-pick-tip');
  const count = () => appState(page, (s) => s.mode.draft?.feature.params.edges.length ?? -1);
  // À côté de l'arête supérieure avant (60 mm), du côté du vide : elle est désignée quand même.
  const edge = await worldToScreen(page, 30, 0, 5);
  const inside = await worldToScreen(page, 30, 4, 5);
  const n = Math.hypot(edge.x - inside.x, edge.y - inside.y);
  const near = { x: edge.x + ((edge.x - inside.x) / n) * 9, y: edge.y + ((edge.y - inside.y) / n) * 9 };
  await page.mouse.move(near.x, near.y);
  await expect(tip).toHaveText('Arête · 60 mm');
  await expect(tip).toHaveAttribute('data-action', 'add');
  await page.mouse.click(near.x, near.y);
  await expect.poll(count).toBe(1);
  // Sans bouger, l'étiquette dit que le clic suivant la retire.
  await expect(tip).toHaveText(/^Retirer /);
  await page.mouse.click(near.x, near.y);
  await expect.poll(count).toBe(0);
  // Au milieu d'une face : toutes ses arêtes, annoncées.
  const face = await worldToScreen(page, 42, 15, 5);
  await page.mouse.move(face.x, face.y);
  await expect(tip).toHaveText(/^Face entière : \d+ arêtes$/);
  await page.keyboard.press('Escape');
  await expect(tip).toBeHidden();
});
