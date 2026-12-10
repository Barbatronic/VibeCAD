import { describe, expect, it } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { diskState, fileLinkKey, fileReadable, modifiedOutside, type FileLink } from '../../src/persistence/file-link';
import type { FileSystemFileHandleLike } from '../../src/persistence/files';
import { ProjectStore } from '../../src/persistence/db';

/** Fichier simulé : contenu et date de modification réglables, accès accordé ou à confirmer. */
function fakeHandle(opts: { lastModified: number; missing?: boolean; permission?: PermissionState; grant?: boolean }): FileSystemFileHandleLike & { lastModified: number } {
  const h = {
    name: 'robot.vibecad',
    lastModified: opts.lastModified,
    async getFile() {
      if (opts.missing) throw new DOMException('absent', 'NotFoundError');
      return new File(['{}'], 'robot.vibecad', { lastModified: h.lastModified });
    },
    async createWritable() {
      return { write: async () => undefined, close: async () => undefined };
    },
    async queryPermission() {
      return opts.permission ?? 'granted';
    },
    async requestPermission() {
      return opts.grant ? ('granted' as const) : ('denied' as const);
    },
  };
  return h;
}

const link = (handle: FileSystemFileHandleLike, stamp: number): FileLink => ({ name: 'robot.vibecad', handle, stamp, savedAt: '2026-12-08T10:00:00.000Z' });

describe('fichier lié', () => {
  it('reconnaît un fichier inchangé', async () => {
    expect((await diskState(link(fakeHandle({ lastModified: 100 }), 100), '2026-12-08T10:00:00.000Z')).kind).toBe('same');
  });

  it('relit un fichier modifié ailleurs (git pull, synchronisation)', async () => {
    const state = await diskState(link(fakeHandle({ lastModified: 200 }), 100), '2026-12-08T10:00:00.000Z');
    expect(state.kind).toBe('changed');
  });

  it('signale un conflit si la copie du navigateur a aussi changé', async () => {
    const state = await diskState(link(fakeHandle({ lastModified: 200 }), 100), '2026-12-08T11:00:00.000Z');
    expect(state.kind).toBe('conflict');
  });

  it('signale un fichier introuvable', async () => {
    expect((await diskState(link(fakeHandle({ lastModified: 100, missing: true }), 100), '2026-12-08T10:00:00.000Z')).kind).toBe('missing');
  });

  it('ne remplace pas un fichier modifié depuis sa dernière lecture', async () => {
    const handle = fakeHandle({ lastModified: 100 });
    const target = { name: 'robot.vibecad', handle, stamp: 100 };
    expect(await modifiedOutside(target)).toBe(false);
    handle.lastModified = 150;
    expect(await modifiedOutside(target)).toBe(true);
    expect(await modifiedOutside({ name: 'robot.vibecad' })).toBe(false);
  });

  it('ne demande l’accès que pendant un geste', async () => {
    expect(await fileReadable(fakeHandle({ lastModified: 1 }), false)).toBe(true);
    expect(await fileReadable(fakeHandle({ lastModified: 1, permission: 'prompt', grant: true }), false)).toBe(false);
    expect(await fileReadable(fakeHandle({ lastModified: 1, permission: 'prompt', grant: true }), true)).toBe(true);
    expect(await fileReadable(fakeHandle({ lastModified: 1, permission: 'prompt', grant: false }), true)).toBe(false);
  });

  it('garde le lien par projet dans les réglages', async () => {
    const store = await ProjectStore.open(new IDBFactory());
    const value = { name: 'robot.vibecad', stamp: 100, savedAt: '2026-12-08T10:00:00.000Z' };
    await store.setSetting(fileLinkKey('doc_1'), value);
    expect(await store.getSetting(fileLinkKey('doc_1'))).toEqual(value);
    expect(await store.getSetting(fileLinkKey('doc_2'))).toBeUndefined();
    store.close();
  });
});
