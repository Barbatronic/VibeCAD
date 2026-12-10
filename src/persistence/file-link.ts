/**
 * Fichier lié à un projet du navigateur (Chrome, Edge) : son accès est gardé dans IndexedDB avec
 * le projet, pour le relire et y réenregistrer après un rechargement. La date de modification du
 * fichier dit s'il a changé ailleurs (synchronisation cloud, git pull).
 */
import type { Id } from '../domain/model';
import type { FileSystemFileHandleLike, SaveTarget } from './files';

/** Accès à un fichier gardé avec le projet du navigateur. */
export interface FileLink {
  name: string;
  handle: FileSystemFileHandleLike;
  /** Date de modification du fichier lors de la dernière synchronisation. */
  stamp?: number;
  /** Date d'enregistrement du projet du navigateur à cette synchronisation. */
  savedAt: string;
}

export type DiskState = { kind: 'same' } | { kind: 'missing' } | { kind: 'changed'; file: File } | { kind: 'conflict'; file: File };

export function fileLinkKey(projectId: Id): string {
  return `fileLink:${projectId}`;
}

/** Lecture permise ; `interactive` (pendant un geste) : le navigateur peut la demander. */
export async function fileReadable(handle: FileSystemFileHandleLike, interactive: boolean): Promise<boolean> {
  try {
    if (!handle.queryPermission) return true;
    // Pendant un geste, l'écriture est demandée aussi : Ctrl+S n'aura plus à la demander.
    if ((await handle.queryPermission({ mode: interactive ? 'readwrite' : 'read' })) === 'granted') return true;
    return interactive && !!handle.requestPermission && (await handle.requestPermission({ mode: 'readwrite' })) === 'granted';
  } catch {
    return false;
  }
}

export async function fileStamp(handle: FileSystemFileHandleLike): Promise<number | undefined> {
  try {
    return (await handle.getFile()).lastModified;
  } catch {
    return undefined;
  }
}

/** Vrai si le fichier a changé sur le disque depuis sa dernière lecture ou écriture. */
export async function modifiedOutside(file: SaveTarget): Promise<boolean> {
  if (!file.handle || file.stamp === undefined) return false;
  const stamp = await fileStamp(file.handle);
  return stamp !== undefined && stamp !== file.stamp;
}

/**
 * État du fichier lié : inchangé, introuvable, modifié ailleurs (`changed`), ou modifié ailleurs
 * alors que la copie du navigateur a aussi été enregistrée sans lui (`conflict`).
 */
export async function diskState(link: FileLink, storedSavedAt: string): Promise<DiskState> {
  let file: File;
  try {
    file = await link.handle.getFile();
  } catch {
    return { kind: 'missing' };
  }
  if (link.stamp !== undefined && file.lastModified === link.stamp) return { kind: 'same' };
  return { kind: storedSavedAt === link.savedAt ? 'changed' : 'conflict', file };
}
