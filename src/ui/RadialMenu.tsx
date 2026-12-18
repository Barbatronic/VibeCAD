/**
 * Menu rond autour du pointeur (touche Q), dans la pièce, l'esquisse et l'assemblage : les outils
 * de la barre par anneau (en esquisse : Contraindre d'abord). Choix à la direction du pointeur : Q maintenue
 * puis relâchée vers un outil le lance ; Q tapée laisse le menu ouvert, un clic choisit.
 * Q, Tab ou la molette passent à l'anneau suivant ; Échap ou un clic hors du menu le ferment.
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { isTyping } from '../app/keyboard';
import { useAppState } from './context';
import { Icon } from './icons';
import type { SectorTool } from './ToolSectors';
import { useModelSectors, useSketchSectors, type ToolSectorDef } from './TopBar';
import { useAssemblyTools } from './AssemblyUi';

export const RADIAL_KEY = 'q';
/** Rayon de la zone centrale (pas de choix en deçà). */
const DEAD_ZONE = 34;
/** Q maintenue plus longtemps : relâcher choisit l'outil visé. */
const HOLD_MS = 220;

let pointer = { x: window.innerWidth / 2, y: window.innerHeight / 2 };

type Ring = { name: string; tools: SectorTool[] };
type Open = { x: number; y: number; at: number };

export function RadialMenu() {
  const [open, setOpen] = useState<Open | null>(null);
  const available = useAppState(
    (s) =>
      !s.dialog &&
      ((s.workspace === 'parts' && (s.mode.kind === 'model' || s.mode.kind === 'sketch')) ||
        (s.workspace === 'assembly' && (s.mode.kind === 'model' || s.mode.kind === 'joint' || s.mode.kind === 'measure' || s.mode.kind === 'fastener'))),
  );
  useEffect(() => {
    const onMove = (e: PointerEvent) => (pointer = { x: e.clientX, y: e.clientY });
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => window.removeEventListener('pointermove', onMove);
  }, []);
  const live = useRef({ open: false, available });
  live.current = { open: !!open, available };
  useEffect(() => {
    if (!available) setOpen(null);
  }, [available]);
  // Écouteur posé une fois : un Q tapé juste après la fermeture n'est pas perdu.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (live.current.open || !live.current.available || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.key.toLowerCase() !== RADIAL_KEY || isTyping(e.target)) return;
      e.preventDefault();
      live.current.open = true;
      setOpen({ x: pointer.x, y: pointer.y, at: performance.now() });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const assembly = useAppState((s) => s.workspace === 'assembly');
  if (!open) return null;
  return assembly ? <AssemblyRings open={open} close={() => setOpen(null)} /> : <PartRings open={open} close={() => setOpen(null)} />;
}

function PartRings({ open, close }: { open: Open; close: () => void }) {
  const sketching = useAppState((s) => s.mode.kind === 'sketch');
  const sketchSectors = useSketchSectors();
  const modelSectors = useModelSectors();
  return <RadialRings open={open} close={close} rings={sketching ? sketchRings(sketchSectors) : modelRings(modelSectors)} />;
}

/** Assemblage : un seul anneau, dans l'ordre de la barre. */
function AssemblyRings({ open, close }: { open: Open; close: () => void }) {
  const t = useAssemblyTools();
  return <RadialRings open={open} close={close} rings={[{ name: 'Assemblage', tools: [t.insert, t.fastener, t.hand, t.joint, t.measure, t.collisions, t.explode, t.remove, t.export] }]} />;
}

function RadialRings({ open, close, rings }: { open: Open; close: () => void; rings: Ring[] }) {
  const [index, setIndex] = useState(0);
  const [hover, setHover] = useState<number | null>(null);
  const ring = rings[index % rings.length];
  const tools = ring?.tools ?? [];
  const radius = Math.max(92, (tools.length * 50) / (2 * Math.PI));
  // Le menu reste entier dans la fenêtre.
  const margin = radius + 34;
  const cx = Math.min(Math.max(open.x, margin), window.innerWidth - margin);
  const cy = Math.min(Math.max(open.y, margin), window.innerHeight - margin);
  const state = useRef({ tools, hover, cx, cy, rings: rings.length });
  state.current = { tools, hover, cx, cy, rings: rings.length };

  const aim = (x: number, y: number): number | null => {
    const { tools: list, cx: ox, cy: oy } = state.current;
    const dx = x - ox;
    const dy = y - oy;
    if (!list.length || Math.hypot(dx, dy) < DEAD_ZONE) return null;
    // Angle depuis le haut, sens horaire.
    const a = (Math.atan2(dx, -dy) + 2 * Math.PI) % (2 * Math.PI);
    return Math.round(a / ((2 * Math.PI) / list.length)) % list.length;
  };
  const run = (i: number | null) => {
    const t = i === null ? undefined : state.current.tools[i];
    if (!t || (t.availability && !t.availability.ok)) return false;
    close();
    t.onClick();
    return true;
  };
  const nextRing = (step = 1) => {
    setIndex((i) => (i + step + state.current.rings) % state.current.rings);
    setHover(null);
  };

  useEffect(() => {
    setHover(aim(pointer.x, pointer.y));
    const onMove = (e: PointerEvent) => setHover(aim(e.clientX, e.clientY));
    const onKeyDown = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      if (key === 'escape') {
        e.preventDefault();
        e.stopPropagation();
        close();
      } else if ((key === RADIAL_KEY && !e.repeat) || key === 'tab') {
        e.preventDefault();
        e.stopPropagation();
        nextRing(e.shiftKey ? -1 : 1);
      } else if (key === 'enter') {
        e.preventDefault();
        e.stopPropagation();
        run(state.current.hover);
      } else if (key !== 'shift' && key !== RADIAL_KEY) close();
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== RADIAL_KEY || performance.now() - open.at < HOLD_MS) return;
      // Q maintenue puis relâchée : l'outil visé, sinon le menu reste ouvert.
      run(state.current.hover);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('blur', close);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('blur', close);
      window.removeEventListener('resize', close);
    };
  }, []);

  const hovered = hover === null ? undefined : tools[hover];
  const blocked = hovered?.availability && !hovered.availability.ok ? hovered.availability.reason : null;
  return (
    <div
      class="radial-layer"
      onPointerDown={(e) => {
        e.preventDefault();
        if (e.button !== 0) return close();
        const i = aim(e.clientX, e.clientY);
        if (i !== null) {
          if (Math.hypot(e.clientX - cx, e.clientY - cy) > radius + 40) close();
          else run(i);
        } else if (rings.length > 1) nextRing();
        else close();
      }}
      onWheel={(e) => {
        e.preventDefault();
        if (rings.length > 1) nextRing(e.deltaY > 0 ? 1 : -1);
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div class="radial" role="menu" aria-label={`Menu rapide : ${ring?.name ?? ''}`} style={{ left: `${cx}px`, top: `${cy}px`, '--radial-r': `${radius}px` }}>
        <div class="radial-ring" aria-hidden="true" />
        {tools.map((t, i) => {
          const a = (i / tools.length) * 2 * Math.PI;
          const off = !!t.availability && !t.availability.ok;
          return (
            <div
              key={t.key}
              role="menuitem"
              id={`radial-${t.key}`}
              aria-label={t.label}
              aria-disabled={off ? 'true' : undefined}
              aria-current={t.pressed ? 'true' : undefined}
              class={`radial-item${i === hover ? ' is-hover' : ''}${off ? ' is-off' : ''}${t.pressed ? ' is-on' : ''}`}
              style={{ left: `${Math.sin(a) * radius}px`, top: `${-Math.cos(a) * radius}px` }}
            >
              <Icon name={t.icon} />
              {t.shortcut ? <span class="radial-key">{t.shortcut}</span> : null}
            </div>
          );
        })}
        <div class="radial-center">
          {hovered ? (
            <>
              <strong>{hovered.label}</strong>
              {blocked ? <span class="radial-reason">{blocked}</span> : null}
            </>
          ) : (
            <>
              <strong>{ring?.name}</strong>
              {rings.length > 1 ? (
                <span class="radial-dots" aria-hidden="true">
                  {rings.map((r, i) => (
                    <i key={r.name} class={i === index % rings.length ? 'is-on' : ''} />
                  ))}
                </span>
              ) : null}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** Esquisse : Contraindre, puis Dessiner, puis Modifier. */
function sketchRings(sectors: ToolSectorDef[]): Ring[] {
  const order = ['Contraindre', 'Dessiner', 'Modifier'];
  return [...sectors]
    .sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name))
    .filter((s) => s.tools.length)
    .map((s) => ({ name: s.name, tools: s.tools }));
}

/** Pièce : les outils principaux de chaque secteur, puis un anneau par secteur. */
function modelRings(sectors: ToolSectorDef[]): Ring[] {
  const main = sectors.flatMap((s) => s.tools.filter((t) => t.main));
  return [{ name: 'Fonctions', tools: main }, ...sectors.filter((s) => s.tools.length > 1).map((s) => ({ name: s.name, tools: s.tools }))].filter((r) => r.tools.length);
}
