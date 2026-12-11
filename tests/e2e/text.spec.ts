import { expect, test } from '@playwright/test';
import { appState, buildPlateViaUi, clickSketch, clickTool, finishSketch, openApp, PLATE_VOLUME, session, volumes, worldToScreen, showLeftTab } from './helpers';

test('texte : poser, modifier dans le panneau, graver dans la plaque', async ({ page }) => {
  await openApp(page);
  await buildPlateViaUi(page);
  await page.waitForTimeout(400);

  const top = await worldToScreen(page, 45, 22, 5);
  await page.mouse.dblclick(top.x, top.y);
  await expect.poll(async () => (await session(page))?.sketch.support.kind).toBe('face');
  await page.waitForTimeout(450);

  // Outil Texte : lettres et hauteur réglées dans le panneau, puis un clic pour poser.
  await clickTool(page, 'sk-text');
  await expect.poll(async () => (await session(page))?.tool).toBe('text');
  await page.locator('#sketch-text-content').fill('VIBE');
  await page.locator('#sketch-text-height').fill('6');
  await expect.poll(async () => (await session(page))?.textOptions).toEqual({ text: 'VIBE', height: 6 });
  await clickSketch(page, 28, 8);
  await expect.poll(async () => (await session(page))?.sketch.entities.find((e: any) => e.type === 'text')).toMatchObject({ text: 'VIBE', height: 6 });

  // Le texte posé est sélectionné : on change ses lettres et sa hauteur.
  await page.locator('#sketch-text-content').fill('VIBECAD');
  await page.locator('#sketch-text-height').fill('5');
  await expect.poll(async () => (await session(page))?.sketch.entities.find((e: any) => e.type === 'text')).toMatchObject({ text: 'VIBECAD', height: 5 });
  await page.screenshot({ path: 'tests/output/e2e-texte.png' });
  await finishSketch(page);

  // Gravure : poche de 1 mm.
  await page.click('#tool-pocket');
  await page.getByRole('button', { name: 'Cotée' }).click();
  await page.locator('#draft-distance').fill('1');
  await expect(page.getByText('Aperçu à jour')).toBeVisible();
  await page.getByRole('button', { name: 'Valider', exact: true }).click();
  await expect.poll(async () => (await volumes(page))[0]).toBeLessThan(PLATE_VOLUME - 20);
});

test('texte : lettres données par un paramètre texte, centré sur son ancrage', async ({ page }) => {
  await openApp(page);
  await buildPlateViaUi(page);
  await page.waitForTimeout(400);

  // Paramètre texte : une valeur entre guillemets.
  await showLeftTab(page, 'parameters');
  await page.getByRole('button', { name: 'Ajouter un paramètre' }).click();
  const name$ = page.getByLabel('Nom du paramètre 1');
  await name$.fill('prenom');
  await name$.press('Enter');
  const value$ = page.getByLabel('Valeur ou équation de « prenom »');
  await value$.fill('"Léa"');
  await value$.press('Enter');
  await expect(page.locator('.params-section .param-row.has-error')).toHaveCount(0);

  const top = await worldToScreen(page, 45, 22, 5);
  await page.mouse.dblclick(top.x, top.y);
  await expect.poll(async () => (await session(page))?.sketch.support.kind).toBe('face');
  await page.waitForTimeout(450);
  await clickTool(page, 'sk-text');
  await clickSketch(page, 30, 15);
  const text = async () => (await session(page))?.sketch.entities.find((e: any) => e.type === 'text');
  await expect.poll(text).toMatchObject({ text: 'Texte' });

  // Relié au paramètre, ancré au milieu, longueur maximale 40 mm.
  await page.locator('#sketch-text-parameter').selectOption('prenom');
  await expect.poll(text).toMatchObject({ text: 'Léa', parameter: 'prenom' });
  await expect(page.locator('#sketch-text-content')).toBeDisabled();
  await page.getByRole('group', { name: 'Point d’ancrage (longueur)' }).getByRole('button', { name: 'Milieu' }).click();
  await page.getByRole('group', { name: 'Point d’ancrage (hauteur)' }).getByRole('button', { name: 'Milieu' }).click();
  await page.locator('#sketch-text-max-width').fill('40');
  await expect.poll(text).toMatchObject({ align: 'center', verticalAlign: 'middle', maxWidth: 40 });
  await finishSketch(page);

  // Changer le paramètre change les lettres de l'esquisse.
  await page.getByLabel('Valeur ou équation de « prenom »').fill('"Marie-Hélène"');
  await page.getByLabel('Valeur ou équation de « prenom »').press('Enter');
  const docText = () =>
    appState(page, (s) => s.doc.parts[0].features.flatMap((f: any) => (f.type === 'sketch' ? f.params.entities : [])).find((e: any) => e.type === 'text')?.text);
  await expect.poll(docText).toBe('Marie-Hélène');
  await page.waitForTimeout(2000);
  await page.screenshot({ path: 'tests/output/e2e-texte-parametre.png' });
  // Utilisé par l'esquisse : on ne peut pas le supprimer.
  await page.getByRole('button', { name: 'Supprimer le paramètre « prenom »' }).click();
  await expect(page.getByText(/« prenom » est utilisé par/)).toBeVisible();
});
