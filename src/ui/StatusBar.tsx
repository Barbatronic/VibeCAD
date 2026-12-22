import { LEVELS, type Level } from '../app/levels';
import { calcStepLabel, STOP_CALC_AFTER_MS } from '../app/calc-step';
import type { AppState } from '../app/state';
import { isDirty } from '../app/state';
import { formatLength, formatNumber, formatVolume } from '../domain/units';
import { massOf, partMaterial, partMaterialId } from '../domain/part-material';
import { describeFaceRef, pickFaceReference } from '../features/sketch/support';
import { TOOL_HELP } from '../sketch/session';
import { useEffect, useState } from 'preact/hooks';
import { installOffer, onInstallOffer, promptInstall } from '../app/install';
import { PerfIndicator } from './PerfMonitor';
import { applyUpdate } from '../app/offline';
import type { ModelPick } from '../viewport/viewport';
import { useAppState, useController } from './context';
import { Icon } from './icons';

const VIEW_HINT = 'Glisser : tourner · Clic droit ou Maj + glisser : déplacer · Molette : zoomer';
const NAVIGATION_HINT = `${VIEW_HINT} · Double-clic sur une face : esquisse dessus`;

function describePick(s: AppState, pick: { partId: string; kind: 'face' | 'edge'; index: number }): string {
  const part = s.doc.parts.find((p) => p.id === pick.partId);
  const mesh = s.display[pick.partId]?.mesh;
  if (!part || !mesh) return '';
  if (pick.kind === 'face') {
    const face = mesh.faces[pick.index];
    if (!face) return '';
    const ref = pickFaceReference(face.tags, part);
    const kind = face.surface === 'plane' ? 'Face plane' : face.surface === 'cylinder' ? `Face cylindrique Ø ${formatLength((face.cylinder?.radius ?? 0) * 2)}` : 'Face';
    return `${part.name} — ${kind}${ref ? `, ${describeFaceRef(ref, part)}` : ''}`;
  }
  const edge = mesh.edges[pick.index];
  if (!edge) return '';
  if (edge.curve === 'circle' && edge.circle) return `${part.name} — arête circulaire Ø ${formatLength(edge.circle.radius * 2)}`;
  return `${part.name} — arête de ${formatLength(edge.length)}`;
}

function helpText(s: AppState): string {
  switch (s.mode.kind) {
    case 'sketch':
      return s.mode.session.message?.text ?? TOOL_HELP[s.mode.session.tool];
    case 'feature':
      return 'Entrée : valider · Échap : annuler';
    case 'pick-support':
      return 'Plan ou face plane (de n’importe quelle pièce) · Échap : annuler';
    case 'measure':
      return 'Arête ou face ; un second élément pour la distance · Échap : terminer';
    case 'pick-fab-face':
      return s.mode.purpose === 'print'
        ? 'Face posée sur le plateau · Échap : annuler'
        : 'Face plate à découper · Échap : annuler';
    case 'fastener':
      return 'Bord d’un trou · Échap : terminer';
    case 'pick-sim-face':
      return s.mode.role === 'fixed'
        ? 'Faces fixées · second clic : retirer · Échap : terminer'
        : s.mode.role === 'keep'
          ? 'Faces à garder pleines · second clic : retirer · Échap : terminer'
          : 'Faces chargées · second clic : retirer · Échap : terminer';
    case 'joint':
      if (s.mode.lockedFace) return 'Face verrouillée : visez un coin · relâchez Maj pour revenir';
      return s.mode.moving
        ? 'Liaison : repère sur la pièce de référence · Maj : viser un sommet · Échap : annuler'
        : 'Liaison : repère sur la pièce mobile · Maj : viser un sommet · Échap : annuler';
    case 'model': {
      const hover = s.hover as ModelPick | null;
      if (hover && hover.kind !== 'vertex') return describePick(s, { ...hover, kind: hover.kind });
      const sel = s.selection;
      if (sel && (sel.kind === 'face' || sel.kind === 'edge')) return `Sélection : ${describePick(s, sel)}`;
      // L'esquisse sur une face ne vaut qu'en conception.
      return s.workspace === 'parts' || s.workspace === 'assembly' ? NAVIGATION_HINT : VIEW_HINT;
    }
  }
}

function InstallButton() {
  const c = useController();
  const [offer, setOffer] = useState(installOffer);
  useEffect(() => onInstallOffer(setOffer), []);
  if (offer.kind === 'none') return null;
  const onClick = () => {
    if (offer.kind === 'prompt') void promptInstall();
    else c.toast('info', offer.mobile ? 'Bouton Partager, puis « Sur l’écran d’accueil »' : 'Menu Fichier, puis « Ajouter au Dock »');
  };
  return (
    <button type="button" class="item install-btn" title="Installer VibeCAD sur cet ordinateur : icône sur le bureau, fenêtre dédiée, fonctionne sans réseau" onClick={onClick}>
      <Icon name="save" /> Installer
    </button>
  );
}

/** Délai avant d'afficher le témoin : un calcul plus court ne ferait que clignoter. */
const BUSY_DELAY_MS = 250;

/**
 * Témoin de calcul : une barre animée sur toute la largeur, au ras de la vue 3D, et un libellé
 * avec le temps écoulé, en tête de la barre d'état. Le panneau de droite ne le cache jamais.
 */
function BusyStatus() {
  const c = useController();
  const step = useAppState(calcStepLabel);
  const busy = useAppState((s) => s.evaluating && !s.opening && s.kernel.status === 'ready');
  const [elapsed, setElapsed] = useState<number | null>(null);
  useEffect(() => {
    if (!busy) {
      setElapsed(null);
      return;
    }
    const start = performance.now();
    const tick = () => {
      const ms = performance.now() - start;
      setElapsed(ms >= BUSY_DELAY_MS ? ms : null);
    };
    const timer = window.setInterval(tick, 250);
    return () => window.clearInterval(timer);
  }, [busy]);
  if (elapsed === null) return null;
  const seconds = Math.floor(elapsed / 1000);
  const label = step ?? 'Calcul en cours';
  return (
    <>
      <span class="busy-bar" aria-hidden="true" />
      <span class="item busy-status" role="status" title={`Calcul en cours${step ? ` : ${step}` : ''}`}>
        <span class="spinner" />
        <span class="busy-label">{label}</span>
        {seconds >= 1 ? ` · ${seconds} s` : '…'}
      </span>
      {elapsed >= STOP_CALC_AFTER_MS ? (
        <button type="button" class="btn btn-small busy-stop" id="stop-calc" onClick={() => c.stopCalculation()}>
          <Icon name="close" /> Arrêter
        </button>
      ) : null}
    </>
  );
}

function time(iso: string | null): string {
  if (!iso) return '';
  return new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
}

export function StatusBar() {
  const c = useController();
  const level = useAppState((s) => s.level);
  const text = useAppState(helpText);
  const doc = useAppState(
    (s) => ({ dirty: isDirty(s), savedAt: s.project.savedAt, autosave: s.project.autosave, storage: s.project.storageAvailable }),
    (a, b) => JSON.stringify(a) === JSON.stringify(b),
  );
  const offline = useAppState((s) => s.offline);
  // Rappel de la pièce active (atelier Pièces) : volume et masse dans sa matière ; un clic ouvre Propriétés.
  const readout = useAppState(
    (s) => {
      if (s.workspace !== 'parts') return null;
      const part = s.doc.parts.find((p) => p.id === s.activePartId);
      const a = part ? s.display[part.id]?.result.analysis : null;
      if (!part || !a || a.solidCount === 0) return null;
      return { name: part.name, volume: formatVolume(a.volume), mass: formatNumber(massOf(a.volume, partMaterial(partMaterialId(part))), 1), idle: s.mode.kind === 'model' };
    },
    (a, b) => JSON.stringify(a) === JSON.stringify(b),
  );
  return (
    <footer class="statusbar">
      <BusyStatus />
      <span class="help-text" aria-live="polite" title={text}>
        {text}
      </span>
      {readout ? (
        <button type="button" class="item part-readout" title="Propriétés de la pièce : matière, volume, masse, encombrement" disabled={!readout.idle} onClick={() => c.toggleProperties(true)}>
          <Icon name="info" />
          <span>
            {readout.name} · {readout.volume} · ≈ {readout.mass} g
          </span>
        </button>
      ) : null}
      <PerfIndicator />
      <label class="item level-pick" title={LEVELS.map((l) => `${l.label} : ${l.description}`).join('\n')}>
        Niveau
        <select class="level-select" aria-label="Niveau de l’interface" value={level} onChange={(e) => c.setLevel((e.target as HTMLSelectElement).value as Level)}>
          {LEVELS.map((l) => (
            <option key={l.id} value={l.id}>
              {l.label}
            </option>
          ))}
        </select>
      </label>
      <span class="item units-item" title="Toutes les longueurs sont en millimètres">
        Unités : mm
      </span>
      <span class="item" title={doc.storage ? 'Les projets sont conservés dans ce navigateur' : 'Stockage du navigateur indisponible : utilisez Enregistrer sous…'}>
        <span class={`dot ${doc.dirty ? 'warn' : 'ok'}`} />
        {doc.dirty ? 'Modifications non enregistrées' : doc.savedAt ? `Enregistré à ${time(doc.savedAt)}` : 'Nouveau projet'}
        {doc.autosave.kind === 'saved' && doc.dirty ? ` · sauvegarde auto ${time(doc.autosave.at)}` : ''}
        {doc.autosave.kind === 'error' ? ' · sauvegarde auto impossible' : ''}
      </span>
      {offline.status === 'ready' ? (
        <span class="item" title="L’application et le moteur de calcul sont enregistrés : elle fonctionne sans réseau.">
          <Icon name="offline" /> Hors ligne : prêt
        </span>
      ) : offline.status === 'preparing' ? (
        <span class="item" title="Téléchargement des fichiers nécessaires au mode hors ligne">
          <span class="dot" /> Préparation hors ligne {offline.total ? Math.round((offline.done / offline.total) * 100) : 0} %
        </span>
      ) : offline.status === 'update-ready' ? (
        <span class="item">
          <span class="dot warn" /> Nouvelle version disponible{' '}
          <button type="button" class="tl-link" onClick={() => applyUpdate()}>
            Mettre à jour
          </button>
        </span>
      ) : offline.status === 'error' ? (
        <span class="item" title={offline.message}>
          <span class="dot bad" /> Mode hors ligne indisponible
        </span>
      ) : null}
      <InstallButton />
    </footer>
  );
}
