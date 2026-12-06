import { describe, expect, it } from 'vitest';
import { fileNameFromUrl, openLink, projectFileUrl } from '../../src/app/open-link';

describe('lien d’ouverture', () => {
  it('lit un fichier GitHub sur raw.githubusercontent.com', () => {
    expect(projectFileUrl('https://github.com/compte/depot/blob/main/robot/chassis.vibecad')).toBe('https://raw.githubusercontent.com/compte/depot/main/robot/chassis.vibecad');
    expect(projectFileUrl(' https://github.com/compte/depot/blob/3f2a1c9/a%20b.vibecad ')).toBe('https://raw.githubusercontent.com/compte/depot/3f2a1c9/a%20b.vibecad');
    expect(projectFileUrl('https://github.com/compte/depot/raw/refs/heads/main/p.vibecad')).toBe('https://raw.githubusercontent.com/compte/depot/refs/heads/main/p.vibecad');
  });

  it('prend les autres adresses https telles quelles', () => {
    expect(projectFileUrl('https://raw.githubusercontent.com/c/d/main/p.vibecad')).toBe('https://raw.githubusercontent.com/c/d/main/p.vibecad');
    expect(projectFileUrl('https://exemple.fr/p.vibecad?x=1')).toBe('https://exemple.fr/p.vibecad?x=1');
  });

  it('refuse les adresses inutilisables', () => {
    for (const bad of ['', 'pas une adresse', 'http://exemple.fr/p.vibecad', 'file:///home/p.vibecad', 'javascript:alert(1)', 'https://github.com/compte/depot', 'https://github.com/compte/depot/tree/main/dossier', 'https://github.com/compte/depot/blob/main']) {
      expect(projectFileUrl(bad), bad).toBeNull();
    }
  });

  it('construit le lien en remplaçant les paramètres de l’application', () => {
    const source = 'https://exemple.fr/p.vibecad?a=1&b=2';
    const link = openLink('https://barbatronic.github.io/VibeCAD/?niveau=expert#x', source);
    const url = new URL(link);
    expect(url.origin + url.pathname).toBe('https://barbatronic.github.io/VibeCAD/');
    expect([...url.searchParams.keys()]).toEqual(['open']);
    expect(url.searchParams.get('open')).toBe(source);
    expect(url.hash).toBe('');
    expect(openLink('https://barbatronic.github.io/VibeCAD/', 'https://github.com/c/d/blob/main/p.vibecad')).toBe(
      'https://barbatronic.github.io/VibeCAD/?open=https://github.com/c/d/blob/main/p.vibecad',
    );
  });

  it('donne le nom du fichier', () => {
    expect(fileNameFromUrl('https://raw.githubusercontent.com/c/d/main/mon%20robot.vibecad')).toBe('mon robot.vibecad');
    expect(fileNameFromUrl('???')).toBe('projet');
  });
});
