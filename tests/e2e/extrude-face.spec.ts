import { expect, test } from '@playwright/test';
import { appState, buildPlateViaUi, expectVolume, historyList, openApp, PLATE_VOLUME, worldToScreen } from './helpers';

const HOLE = Math.PI * 9;

test('extrusion et poche d’une face choisie : son contour est repris sans esquisse à dessiner', async ({ page }) => {
  await openApp(page);
  await buildPlateViaUi(page);
  const steps = () => appState(page, (s) => s.doc.parts[0].features.length);
  const before = await steps();
  const top = await worldToScreen(page, 45, 22, 5);
  const pickTop = async () => {
    await page.mouse.click(top.x, top.y);
    await expect.poll(() => appState(page, (s) => s.selection?.kind)).toBe('face');
  };

  // Poche : à la moitié de l'épaisseur (pas traversante) ; annulée, elle ne laisse rien.
  await pickTop();
  await page.click('#tool-pocket');
  await expect(page.locator('#draft-distance')).toHaveValue('3');
  await expect(page.getByText('Aperçu à jour')).toBeVisible();
  await page.getByRole('button', { name: 'Annuler', exact: true }).click();
  expect(await steps()).toBe(before);

  // Extrusion de la face du dessus, trou compris : une esquisse sur la face entre avec elle.
  await pickTop();
  await page.click('#tool-extrude');
  await page.locator('#draft-distance').fill('10');
  await expect(page.getByText('Aperçu à jour')).toBeVisible();
  await page.getByRole('button', { name: 'Valider', exact: true }).click();
  await expectVolume(page, PLATE_VOLUME + (1800 - HOLE) * 10);
  expect(await steps()).toBe(before + 2);
  const sketch = await appState(page, (s) => s.doc.parts[0].features.at(-2));
  expect(sketch.type).toBe('sketch');
  expect(sketch.params.support.kind).toBe('face');
  expect(sketch.params.entities.filter((e: any) => e.reference && e.construction === false).length).toBeGreaterThanOrEqual(5);
  const history = await historyList(page);
  await expect(history.locator('.nested-steps .feature-main', { hasText: sketch.name })).toBeVisible();
});
