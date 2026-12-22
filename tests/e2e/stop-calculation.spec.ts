import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { appState, openApp, showLeftTab } from './helpers';

test('calcul long : étape en cours nommée, arrêt, reprise ; aperçu arrêté sans fermer l’opération', async ({ page }) => {
  test.setTimeout(150_000);
  const text = readFileSync('tests/fixtures/heavy/mg996r.vibecad', 'utf8');
  await openApp(page);
  await page.evaluate(() => (window as any).vibecad.controller.shapeCache(true));
  await page.evaluate((t) => (window as any).vibecad.controller.loadFromText(t, { savedAt: null, dirty: false }), text);

  // Ouverture : l'étape est nommée avec son rang ; arrêt.
  await expect(page.locator('.opening-step')).toHaveText(/ · .+ \(\d+\/61\)$/);
  await page.screenshot({ path: 'tests/output/e2e-calcul-ouverture.png' });
  await page.click('#stop-opening');
  const banner = page.locator('.overlay-banner.stopped');
  await expect(banner).toContainText('Calcul arrêté');
  expect(await appState(page, (s) => [s.evaluating, s.opening, s.doc.parts[0].features.length])).toEqual([false, null, 61]);
  // Rien ne repart de soi-même.
  await page.waitForTimeout(1500);
  expect(await appState(page, (s) => s.evaluating)).toBe(false);

  // Reprise : barre d'état, étape repérée dans l'historique, puis second arrêt et reprise jusqu'au bout.
  await showLeftTab(page, 'history');
  await banner.getByRole('button', { name: 'Reprendre' }).click();
  await expect(page.locator('.busy-status')).toContainText(/\(\d+\/61\)/);
  await expect(page.locator('#stop-calc')).toBeVisible();
  await page.screenshot({ path: 'tests/output/e2e-calcul-en-cours.png' });
  await page.click('#stop-calc');
  await expect(banner).toBeVisible();
  await page.screenshot({ path: 'tests/output/e2e-calcul-arrete.png' });
  await banner.getByRole('button', { name: 'Reprendre' }).click();
  await expect(banner).toHaveCount(0);
  await expect.poll(() => appState(page, (s) => [s.evaluating, !!s.display[s.doc.parts[0].id]?.mesh, s.calcStopped]), { timeout: 60_000 }).toEqual([false, true, null]);

  // Aperçu d'une étape du début (tout le reste se recalcule) : Échap l'arrête, l'opération reste ouverte.
  await page.evaluate(() => {
    const c = (window as any).vibecad.controller;
    const f = c.state.doc.parts[0].features.find((x: any) => x.type === 'extrude');
    c.editFeature(f.id);
    c.updateDraft((x: any) => ({ ...x, params: { ...x.params, distance: x.params.distance + 0.5 } }));
  });
  await expect(page.locator('#stop-calc')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#resume-preview')).toBeVisible();
  expect(await appState(page, (s) => [s.mode.kind, s.evaluating])).toEqual(['feature', false]);
  await page.screenshot({ path: 'tests/output/e2e-apercu-arrete.png' });
  // Échap de nouveau : l'opération se ferme, le projet n'a pas changé.
  await page.keyboard.press('Escape');
  expect(await appState(page, (s) => [s.mode.kind, s.history.past.length])).toEqual(['model', 0]);
});
