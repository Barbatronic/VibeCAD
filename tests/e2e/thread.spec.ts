import { expect, test } from '@playwright/test';
import { clickTool, openApp } from './helpers';

const bbox = (page: import('@playwright/test').Page) => page.evaluate(() => (window as any).vibecad.controller.state.display[(window as any).vibecad.controller.state.doc.parts[0].id]?.result.analysis?.bbox);

test('filetage : le pas suit le diamètre tant qu’il n’est pas saisi', async ({ page }) => {
  await openApp(page);
  await clickTool(page, 'tool-thread');
  const pitch = page.locator('#draft-pitch');
  await expect(pitch).toHaveValue('1,25');
  await page.locator('#draft-diameter').fill('20');
  await expect(pitch).toHaveValue('2,5');
  // Pas saisi : il ne bouge plus avec le diamètre.
  await pitch.fill('2');
  await page.locator('#draft-diameter').fill('24');
  await expect(pitch).toHaveValue('2');
  // Champ vidé : retour au pas ISO, qui suit de nouveau le diamètre.
  await pitch.fill('');
  await page.locator('#draft-diameter').fill('8');
  await expect(pitch).toHaveValue('1,25');
  await expect(page.getByText('Aperçu à jour')).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: 'tests/output/e2e-thread.png' });
  await page.getByRole('button', { name: 'Valider', exact: true }).click();
  await expect.poll(async () => (await bbox(page))?.max.z, { timeout: 30_000 }).toBeCloseTo(20, 3);
  expect((await bbox(page)).min.z).toBeCloseTo(0, 3);
  // Étape enregistrée sans pas : il reste le pas ISO du diamètre.
  const params = await page.evaluate(() => (window as any).vibecad.controller.state.doc.parts[0].features.at(-1).params);
  expect(params).toMatchObject({ diameter: 8, length: 20, axis: 'Z', operation: 'add' });
  expect(params.pitch).toBeUndefined();
});
