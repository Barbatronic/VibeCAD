import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { readGlb } from '../../src/io/gltf';
import { readZip } from '../../src/io/zip';
import { openExport,
  appState,
  buildPlateViaUi,
  clickSketch,
  expectVolume,
  finishSketch,
  moveSketch,
  openApp,
  openFileMenu,
  PLATE_VOLUME,
  session,
  sketchToScreen,
  WIDE_PLATE_VOLUME, historyList, showLeftTab } from './helpers';

async function exportStep(page: Page, file: string): Promise<string> {
  const dialog = await openExport(page, 'STEP');
  await expect(dialog).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: 'Exporter' }).click()]);
  await download.saveAs(file);
  return readFileSync(file, 'utf8');
}

test('enregistrer dans le navigateur, recharger, puis modifier la première esquisse', async ({ page }) => {
  await openApp(page);
  await buildPlateViaUi(page);
  // Le nom du projet est en tête du menu (logo).
  await openFileMenu(page);
  await page.getByRole('textbox', { name: 'Nom du projet' }).fill('Ma plaque');
  await page.getByRole('textbox', { name: 'Nom du projet' }).press('Enter');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu', { name: 'Fichier' })).toHaveCount(0);
  await page.keyboard.press('Control+s');
  await expect(page.getByText(/Projet enregistré/)).toBeVisible();
  await expect(page.getByText(/Enregistré à/)).toBeVisible();

  await page.reload();
  await page.waitForFunction(() => (window as any).vibecad?.store?.get().kernel.status === 'ready');
  await openFileMenu(page);
  await expect(page.getByRole('textbox', { name: 'Nom du projet' })).toHaveValue('Ma plaque');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu', { name: 'Fichier' })).toHaveCount(0);
  await expectVolume(page, PLATE_VOLUME);
  const history = await historyList(page);
  await expect(history.getByRole('listitem')).toHaveCount(4);

  await history.locator('.feature-main', { hasText: 'Esquisse 1' }).dblclick();
  await expect.poll(() => appState(page, (s) => s.mode.kind)).toBe('sketch');
  await page.waitForTimeout(450);
  await page.locator('.vp-dim', { hasText: '60 mm' }).dblclick();
  const input = page.getByRole('dialog', { name: 'Modifier la cote' }).getByLabel('Valeur de la cote en millimètres');
  await input.fill('80');
  await input.press('Enter');
  await finishSketch(page);
  await expectVolume(page, WIDE_PLATE_VOLUME);
});

test('exporter en STEP, importer le fichier dans un nouveau projet et le retrouver après rechargement', async ({ page }) => {
  await openApp(page);
  await buildPlateViaUi(page);
  const step = await exportStep(page, 'tests/output/e2e-export.step');
  expect(step).toMatch(/^ISO-10303-21;/);
  expect(step).toMatch(/SI_UNIT\(\.MILLI\.,\.METRE\.\)/);
  expect(step).toMatch(/PRODUCT\('Pièce 1'/);

  // Nouveau projet sans enregistrer l'actuel.
  await openFileMenu(page);
  await page.getByRole('menuitem', { name: 'Nouveau projet' }).click();
  await page.getByRole('button', { name: 'Ne pas enregistrer' }).click();
  await expect.poll(() => appState(page, (s) => s.doc.parts[0].features.length)).toBe(0);

  // Import du fichier STEP exporté.
  await page.click('#part-import');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('menuitem', { name: /Fichier STEP ou STL/ }).click()]);
  await chooser.setFiles('tests/output/e2e-export.step');
  const dialog = page.getByRole('dialog', { name: /Importer/ });
  await expect(dialog.getByText(/1 solide trouvé/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Importer' }).click();
  await expectVolume(page, PLATE_VOLUME, 1);
  await expect((await historyList(page)).locator('.feature-main', { hasText: 'e2e-export' })).toBeVisible();

  // Le contenu importé est embarqué : il reste disponible après enregistrement et rechargement.
  await page.keyboard.press('Control+s');
  await expect(page.getByText(/Projet enregistré/)).toBeVisible();
  await page.reload();
  await page.waitForFunction(() => (window as any).vibecad?.store?.get().kernel.status === 'ready');
  await expectVolume(page, PLATE_VOLUME, 1);
  const resources = await appState(page, (s) => Object.values(s.doc.resources).map((r: any) => [r.fileName, r.byteLength > 1000]));
  expect(resources).toEqual([['e2e-export.step', true]]);
});

test('deux pièces nommées, masquées et exportées séparément', async ({ page }) => {
  await openApp(page);
  await buildPlateViaUi(page);

  // Seconde pièce : un bloc 15 × 15 × 10 posé à côté de la plaque.
  await showLeftTab(page, 'parts');
  await page.click('#part-add');
  await page.locator('.part-row', { hasText: 'Pièce 2' }).locator('.part-select').dblclick();
  await page.getByRole('textbox', { name: 'Nouveau nom de la pièce' }).fill('Cale');
  await page.getByRole('textbox', { name: 'Nouveau nom de la pièce' }).press('Enter');
  await page.click('#tool-sketch');
  await page.getByRole('button', { name: /Plan XY/ }).click();
  await expect.poll(async () => (await session(page))?.tool).toBe('select');
  await page.keyboard.press('r');
  await expect.poll(async () => (await session(page))?.tool).toBe('rectangle');
  await page.waitForTimeout(450);
  // Recul (molette) : la plaque remplit la zone libre, la cale se dessine à sa droite.
  const origin = await sketchToScreen(page, 30, 15);
  await page.mouse.move(origin.x, origin.y);
  await page.mouse.wheel(0, 600);
  await page.waitForTimeout(450);
  await clickSketch(page, 70, 0);
  await moveSketch(page, 80, 10);
  await page.keyboard.type('15');
  await page.keyboard.press('Tab');
  await page.keyboard.type('15');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await session(page))?.sketch.entities.length).toBe(12);
  await finishSketch(page);
  await page.click('#tool-extrude');
  await page.locator('#draft-distance').fill('10');
  await expect(page.getByText('Aperçu à jour')).toBeVisible();
  await page.getByRole('button', { name: 'Valider', exact: true }).click();
  await expectVolume(page, 15 * 15 * 10, 1);

  // Masquer la plaque.
  await page.getByRole('button', { name: 'Masquer « Pièce 1 »' }).click();
  await expect.poll(() => appState(page, (s) => s.doc.parts.map((p: any) => p.visible))).toEqual([false, true]);

  // Exporter seulement la cale.
  const dialog = await openExport(page, 'STEP');
  await dialog.getByRole('checkbox').first().uncheck();
  const [download] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: 'Exporter' }).click()]);
  await download.saveAs('tests/output/e2e-cale.step');
  const text = readFileSync('tests/output/e2e-cale.step', 'utf8');
  expect(text).toMatch(/PRODUCT\('Cale'/);
  expect(text).not.toMatch(/PRODUCT\('Pièce 1'/);

  // Exporter les deux pièces en 3MF (impression 3D) : un objet nommé par pièce.
  const dialog3mf = await openExport(page, '3MF');
  for (const box of await dialog3mf.getByRole('checkbox').all()) await box.check();
  const [download3mf] = await Promise.all([page.waitForEvent('download'), dialog3mf.getByRole('button', { name: 'Exporter' }).click()]);
  expect(download3mf.suggestedFilename()).toMatch(/\.3mf$/);
  await download3mf.saveAs('tests/output/e2e-assemblage.3mf');
  const files = await readZip(new Uint8Array(readFileSync('tests/output/e2e-assemblage.3mf')));
  const model = new TextDecoder().decode(files.get('3D/3dmodel.model'));
  expect(model).toContain('unit="millimeter"');
  expect(model).toContain('name="Cale"');
  expect(model).toContain('name="Pièce 1"');
});

test('exporter en GLB (3D pour le web) : un maillage coloré par pièce, en mètres', async ({ page }) => {
  await openApp(page);
  await buildPlateViaUi(page);
  await expectVolume(page, PLATE_VOLUME);
  const dialog = await openExport(page, 'GLB');
  await expect(dialog).toContainText('montrer');
  const [download] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: 'Exporter' }).click()]);
  expect(download.suggestedFilename()).toMatch(/\.glb$/);
  await download.saveAs('tests/output/e2e-export.glb');
  const { json } = readGlb(new Uint8Array(readFileSync('tests/output/e2e-export.glb')));
  const j = json as any;
  expect(j.meshes).toHaveLength(1);
  expect(j.nodes[1].name).toBe('Pièce 1');
  const max = j.accessors[j.meshes[0].primitives[0].attributes.POSITION].max;
  expect(max.map((v: number) => Math.round(v))).toEqual([60, 30, 5]);
  expect(j.nodes[0].matrix[0]).toBe(0.001);
});

test('un projet ouvert depuis le disque se réenregistre dans le même fichier (Ctrl+S)', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'File System Access : Chrome et Edge seulement.');
  // Sélecteurs du système simulés : un seul fichier « plaque.vibecad » dont on garde les écritures.
  await page.addInitScript(() => {
    const w = window as any;
    w.__disk = { text: '', writes: 0, asked: 0, modified: 1 };
    const handle = {
      name: 'plaque.vibecad',
      getFile: async () => new File([w.__disk.text], 'plaque.vibecad', { lastModified: w.__disk.modified }),
      createWritable: async () => {
        let next = '';
        return {
          write: async (d: Blob | string) => void (next = typeof d === 'string' ? d : await d.text()),
          close: async () => void ((w.__disk.text = next), w.__disk.writes++, w.__disk.modified++),
        };
      },
      queryPermission: async () => (w.__disk.asked > 0 ? 'granted' : 'prompt'),
      requestPermission: async () => (w.__disk.asked++, 'granted'),
    };
    w.showSaveFilePicker = async () => handle;
    w.showOpenFilePicker = async () => [handle];
  });
  await openApp(page);
  await buildPlateViaUi(page);
  await page.keyboard.press('Control+Shift+s');
  await expect(page.getByText(/Projet enregistré dans « plaque.vibecad »/)).toBeVisible();

  await openFileMenu(page);
  await page.getByRole('menuitem', { name: 'Nouveau projet' }).click();
  await expect.poll(() => appState(page, (s) => s.doc.parts[0].features.length)).toBe(0);

  await page.keyboard.press('Control+o');
  await page.getByRole('button', { name: /Ouvrir un fichier/ }).click();
  await expectVolume(page, PLATE_VOLUME);
  // L'ouverture n'écrit pas dans le fichier.
  expect(await page.evaluate(() => (window as any).__disk.writes)).toBe(1);

  await openFileMenu(page);
  await page.getByRole('textbox', { name: 'Nom du projet' }).fill('Plaque modifiée');
  await page.getByRole('textbox', { name: 'Nom du projet' }).press('Enter');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+s');
  // L'écriture est asynchrone (autorisation, puis fichier) : on attend qu'elle ait eu lieu.
  await expect.poll(() => page.evaluate(() => (window as any).__disk.writes)).toBe(2);
  const disk = await page.evaluate(() => (window as any).__disk);
  expect(disk.asked).toBe(1);
  expect(disk.text).toContain('Plaque modifiée');
});

test('un fichier lié est relu après rechargement, et pas remplacé s’il a changé ailleurs', async ({ playwright, browserName }, testInfo) => {
  test.skip(browserName !== 'chromium', 'File System Access : Chrome et Edge seulement.');
  // Profil persistant : en navigation privée (contexte Playwright ordinaire), Chromium plante en
  // relisant un accès à un fichier gardé dans IndexedDB.
  const context = await playwright.chromium.launchPersistentContext(testInfo.outputPath('profil'));
  const page = context.pages()[0] ?? (await context.newPage());
  // Un vrai fichier (stockage privé du navigateur) tient lieu de fichier choisi sur le disque.
  await page.addInitScript(() => {
    const w = window as any;
    const pick = async () => (await navigator.storage.getDirectory()).getFileHandle('robot.vibecad', { create: true });
    w.showSaveFilePicker = pick;
    w.showOpenFilePicker = async () => [await pick()];
  });
  const disk = (fn: 'read' | ['write', string, string]) =>
    page.evaluate(async (fn) => {
      const h = await (await navigator.storage.getDirectory()).getFileHandle('robot.vibecad');
      const text = await (await h.getFile()).text();
      if (fn === 'read') return text;
      await new Promise((r) => setTimeout(r, 30)); // date de modification distincte
      const out = await h.createWritable();
      await out.write(text.replace(fn[1], fn[2]));
      await out.close();
      return text;
    }, fn);
  const rename = async (name: string) => {
    await openFileMenu(page);
    await page.getByRole('textbox', { name: 'Nom du projet' }).fill(name);
    await page.getByRole('textbox', { name: 'Nom du projet' }).press('Enter');
    await page.keyboard.press('Escape');
  };
  const reload = async () => {
    await page.reload();
    await page.waitForFunction(() => (window as any).vibecad?.store?.get().kernel.status === 'ready');
  };

  await openApp(page);
  await buildPlateViaUi(page);
  await rename('Plaque VibeCAD');
  await page.keyboard.press('Control+Shift+s');
  await expect(page.getByText(/Projet enregistré dans « robot.vibecad »/)).toBeVisible();

  // Rechargement : le projet reste lié au fichier.
  await reload();
  await expect.poll(() => appState(page, (s) => s.project.file?.name ?? null)).toBe('robot.vibecad');
  await expectVolume(page, PLATE_VOLUME);

  // Modifié ailleurs (synchronisation, git pull) : sa version est relue au rechargement.
  await disk(['write', '"Plaque VibeCAD"', '"Plaque du disque"']);
  await reload();
  await expect.poll(() => appState(page, (s) => s.doc.name)).toBe('Plaque du disque');
  await expect(page.getByText(/« robot.vibecad » relu depuis le disque/)).toBeVisible();

  // Modifié ailleurs pendant l'édition : Ctrl+S ne le remplace pas sans accord.
  await disk(['write', '"Plaque du disque"', '"Plaque distante"']);
  await rename('Plaque locale');
  await page.keyboard.press('Control+s');
  const toast = page.locator('.toast', { hasText: 'modifié en dehors de VibeCAD' });
  await expect(toast).toBeVisible();
  expect(await disk('read')).toContain('"Plaque distante"');
  await toast.getByRole('button', { name: 'Remplacer' }).click();
  await expect.poll(() => disk('read')).toContain('"Plaque locale"');
  await context.close();
});
