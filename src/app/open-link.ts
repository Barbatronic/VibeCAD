/**
 * Lien d'ouverture : `<adresse de l'application>?open=<adresse du fichier>` ouvre un projet publié
 * en ligne, typiquement un `.vibecad` dans un dépôt GitHub public. L'adresse GitHub d'un fichier
 * (`https://github.com/compte/dépôt/blob/branche/chemin`) est lue sur raw.githubusercontent.com,
 * qui autorise la lecture depuis un autre site ; toute autre adresse https est prise telle quelle.
 */

/** Nom du paramètre d'adresse. */
export const OPEN_PARAM = 'open';

/** Adresse de téléchargement du fichier ; null si l'adresse n'est pas utilisable. */
export function projectFileUrl(source: string): string | null {
  let url: URL;
  try {
    url = new URL(source.trim());
  } catch {
    return null;
  }
  const local = url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
  if (url.protocol !== 'https:' && !local) return null;
  if (url.hostname === 'github.com') {
    // /compte/dépôt/blob/branche/chemin (ou /raw/) : le reste du chemin donne la branche et le fichier.
    const [owner, repo, kind, ...rest] = url.pathname.split('/').filter(Boolean);
    if (!owner || !repo || (kind !== 'blob' && kind !== 'raw') || rest.length < 2) return null;
    return `https://raw.githubusercontent.com/${owner}/${repo}/${rest.join('/')}`;
  }
  if (url.hostname === 'gist.github.com') return null;
  return url.href;
}

/** Nom du fichier désigné par l'adresse (dernier segment, décodé). */
export function fileNameFromUrl(source: string): string {
  try {
    const last = new URL(source).pathname.split('/').filter(Boolean).pop() ?? '';
    return decodeURIComponent(last) || 'projet';
  } catch {
    return 'projet';
  }
}

/** Lien qui ouvre `source` dans l'application publiée à `appUrl` (ses paramètres sont remplacés). */
export function openLink(appUrl: string, source: string): string {
  const url = new URL(appUrl);
  url.search = '';
  url.hash = '';
  // Encodé pour qu'une adresse contenant « & », « # » ou « + » reste intacte ; « : » et « / »
  // restent lisibles (permis dans une requête).
  const value = encodeURIComponent(source.trim()).replace(/%3A/gi, ':').replace(/%2F/gi, '/');
  return `${url.href}?${OPEN_PARAM}=${value}`;
}

/** Ligne Markdown (README d'un dépôt) qui pointe vers le lien d'ouverture. */
export function openLinkMarkdown(link: string, label: string): string {
  return `[${label}](${link})`;
}
