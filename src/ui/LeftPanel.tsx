import { allows } from '../app/levels';
import { createPortal } from 'preact/compat';
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { AssemblyInstance, Feature, Id, Part, PartFolder, SubAssembly } from '../domain/model';
import type { FeatureStatus } from '../domain/status';
import { definitionOf, featureDependencies, featureSummary } from '../features/registry';
import { couplingProblem } from '../app/assembly';
import { activeCount } from '../app/rollback';
import { partLocked } from '../app/availability';
import { closedDocument, subassemblyContains, subassemblyList } from '../domain/subassemblies';
import { fixedInstanceId } from '../domain/document';
import { ensembleParent, ensembleParts, ensemblePath } from '../domain/ensembles';
import { useAppState, useController } from './context';
import { APP_NAME } from '../meta';
import { AssemblyChecks, JointsSection } from './AssemblyUi';
import { FastenerSection } from './FastenerUi';
import { FabricationSection, RenderSection, SimulationSection, VersionsSection } from './lazy';
import { ParametersSection } from './ParametersUi';
import { Button, IconButton } from './components/controls';
import { Icon } from './icons';

/** Texte comparé dans les filtres : sans casse ni accents. */
const foldText = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

function InlineRename(props: { value: string; label: string; onDone: (value: string | null) => void }) {
  const [text, setText] = useState(props.value);
  const ref = useRef<HTMLInputElement>(null);
  // Avant l'affichage : une frappe juste après l'ouverture va bien dans le champ.
  useLayoutEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  return (
    <input
      ref={ref}
      class="rename-input"
      aria-label={props.label}
      value={text}
      onInput={(e) => setText((e.target as HTMLInputElement).value)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') props.onDone(text);
        if (e.key === 'Escape') props.onDone(null);
      }}
      onBlur={() => props.onDone(text)}
    />
  );
}

/**
 * Sections repliables du panneau (Pièces, Historique) : repliées, elles ne montrent que l'élément
 * choisi. L'état est gardé d'un atelier à l'autre (le panneau est recréé en changeant d'atelier).
 */
const folded = { parts: false, history: false };
function useFolded(key: keyof typeof folded): [boolean, () => void] {
  const [value, setValue] = useState(folded[key]);
  return [
    value,
    () => {
      folded[key] = !value;
      setValue(!value);
    },
  ];
}

/** Dossiers repliés (gardé d'un atelier à l'autre, pas enregistré dans le projet). */
const closedFolders = new Set<Id>();
/** Étapes de l'historique dont les esquisses rangées dessous sont dépliées (même portée). */
const openSteps = new Set<Id>();
/** Pièces dont les exemplaires sont dépliés (même portée que les dossiers). */
const openCopies = new Set<Id>();
const NO_FOLDERS: PartFolder[] = [];
const NO_ENSEMBLES: SubAssembly[] = [];

/** Hauteur choisie pour la liste des pièces (poignée) ; null : plafond par défaut de la feuille de style. */
let partsHeight: number | null = null;

/** Menu d'une pièce (bouton « ⋯ » ou clic droit) : affiché hors du panneau, qui rogne ce qui dépasse. */
function PartMenu(props: { x: number; y: number; label: string; items: { icon: string; label: string; shortcut?: string; sep?: boolean; action: () => void }[]; onClose: () => void }) {
  const root = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: props.x, top: props.y });
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    // Garde le menu dans la fenêtre (au-dessus du point d'appel s'il n'y a pas la place dessous).
    const r = el.getBoundingClientRect();
    setPos({
      left: Math.max(4, Math.min(props.x, window.innerWidth - r.width - 4)),
      top: props.y + r.height > window.innerHeight - 4 ? Math.max(4, props.y - r.height) : props.y,
    });
    const onDown = (e: PointerEvent) => {
      if (!el.contains(e.target as Node)) props.onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        props.onClose();
      }
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    el.querySelector<HTMLButtonElement>('.menu-item')?.focus();
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, []);
  const onMenuKey = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const items = Array.from(root.current?.querySelectorAll<HTMLButtonElement>('.menu-item') ?? []);
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
  };
  return createPortal(
    <div class="menu part-menu" role="menu" aria-label={props.label} ref={root} style={{ left: `${pos.left}px`, top: `${pos.top}px` }} onKeyDown={onMenuKey}>
      {props.items.flatMap((it, i) => [
        it.sep && i > 0 ? <div key={`sep-${it.label}`} class="menu-sep" role="separator" /> : null,
        <button
          key={it.label}
          type="button"
          role="menuitem"
          class="menu-item"
          onClick={() => {
            props.onClose();
            it.action();
          }}
        >
          <Icon name={it.icon} />
          <span>{it.label}</span>
          {it.shortcut ? <span class="shortcut">{it.shortcut}</span> : null}
        </button>,
      ])}
    </div>,
    document.body,
  );
}

function PartsSection(props: { tabbed?: boolean }) {
  const c = useController();
  // Liste retirée (changement d'atelier) pendant un survol : la vue ne reste pas estompée.
  useEffect(() => () => c.setHoverPart(null), []);
  const parts = useAppState((s) => s.doc.parts);
  const activePartId = useAppState((s) => s.activePartId);
  const busy = useAppState((s) => s.mode.kind !== 'model');
  const isolatedId = useAppState((s) => (s.isolatedPartId && s.doc.parts.some((p) => p.id === s.isolatedPartId) ? s.isolatedPartId : null));
  const [renaming, setRenaming] = useState<Id | null>(null);
  const [menu, setMenu] = useState<{ id: Id; x: number; y: number } | null>(null);
  const isolated = parts.find((p) => p.id === isolatedId);
  const [folded, toggleFold] = useFolded('parts');
  // Onglet : la liste prend tout le volet, sans repli ni poignée.
  const fold = !props.tabbed && folded;
  const shown = fold ? parts.filter((p) => p.id === activePartId) : parts;
  const sectionRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [height, setHeight] = useState(partsHeight);
  const [overflow, setOverflow] = useState(false);
  useLayoutEffect(() => {
    const el = listRef.current;
    if (el) setOverflow(el.scrollHeight > el.clientHeight + 1);
  });
  // La pièce active reste en vue (choisie dans la vue 3D, liste longue).
  useEffect(() => {
    listRef.current?.querySelector('.part-row.is-active')?.scrollIntoView({ block: 'nearest' });
  }, [activePartId]);
  const resize = (e: PointerEvent) => {
    const section = sectionRef.current;
    const panel = section?.parentElement;
    if (!section || !panel) return;
    e.preventDefault();
    const handle = e.currentTarget as HTMLElement;
    handle.setPointerCapture(e.pointerId);
    const top = section.getBoundingClientRect().top;
    const max = panel.getBoundingClientRect().bottom - 160 - top;
    const onMove = (ev: PointerEvent) => {
      partsHeight = Math.round(Math.max(96, Math.min(ev.clientY - top, max)));
      setHeight(partsHeight);
    };
    const onUp = () => {
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onUp);
      handle.removeEventListener('pointercancel', onUp);
    };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onUp);
    handle.addEventListener('pointercancel', onUp);
  };
  const folders = useAppState((s) => s.doc.folders ?? NO_FOLDERS);
  // Même arbre dans les onglets Pièces et Assemblage, lu sur le document refermé : l'ensemble
  // ouvert dans l'onglet Assemblage y garde sa place.
  const doc = useAppState((s) => s.doc);
  const closed = useMemo(() => closedDocument(doc), [doc]);
  const openLevel = doc.editingSubassembly ?? null;
  const asm = useAppState((s) => s.workspace === 'assembly');
  const asmSel = useAppState((s) => (s.assemblySelection?.kind === 'instance' ? s.assemblySelection.id : null));
  const canSubs = useAppState((s) => allows(s.level, 'assembly:subassemblies'));
  const canStep = useAppState((s) => allows(s.level, 'import-step'));
  const canBoard = useAppState((s) => allows(s.level, 'workspace:assembly'));
  /** Menu « Importer » de l'en-tête (position d'ouverture). */
  const [importMenu, setImportMenu] = useState<{ x: number; y: number } | null>(null);
  const importClosedAt = useRef(0);
  const ensembles = closed.subassemblies ?? NO_ENSEMBLES;
  /** Ensemble ouvert dans un onglet (onglet Pièces) : la liste ne montre que lui. */
  const tabEnsemble = useAppState((s) => s.ensembleTab);
  const isolatedEnsemble = useAppState((s) => s.isolatedEnsembleId);
  /** Ensemble seul dans la liste : celui ouvert dans l'assemblage, ou celui de l'onglet. */
  const scope = asm ? openLevel : tabEnsemble && ensembles.some((e) => e.id === tabEnsemble) ? tabEnsemble : null;
  const canEnsemble = useAppState((s) => allows(s.level, 'workspace:assembly'));
  /** Contenu d'un niveau : l'assemblage principal (`null`) ou un ensemble. */
  const levelContent = (level: Id | null) => (level ? ensembles.find((e) => e.id === level) : closed.assembly) ?? { instances: [] as AssemblyInstance[], joints: [] };
  /** Ensemble parent de chaque ensemble (`null` : posé dans l'assemblage principal ou nulle part). */
  const parentOf = useMemo(() => new Map(ensembles.map((e) => [e.id, ensembleParent(closed, e.id)])), [closed, ensembles]);
  const depthOf = (id: Id) => ensemblePath(closed, id).length - 1;
  const levelName = (level: Id | null) => (level ? (ensembles.find((e) => e.id === level)?.name ?? '?') : 'l’assemblage principal');
  type Copy = { inst: AssemblyInstance; level: Id | null };
  /**
   * Exemplaires d'une pièce (copies liées) : d'abord là où elle est rangée, puis ceux posés à un
   * autre niveau (assemblage principal ou autre ensemble), qui disent où ils sont.
   */
  const copiesOf = (p: Part): Copy[] => {
    const home = ensembleOfPart(p);
    return [home, ...[null, ...ensembles.map((e) => e.id)].filter((l) => l !== home)].flatMap((level) =>
      levelContent(level).instances.filter((i) => i.partId === p.id && !i.subassemblyId).map((inst) => ({ inst, level })),
    );
  };
  /** Insertions d'un ensemble (ses blocs), dans l'assemblage principal ou dans un autre ensemble. */
  const insertionsOf = (subId: Id): Copy[] =>
    [null, ...ensembles.map((e) => e.id)].flatMap((level) => levelContent(level).instances.filter((i) => i.subassemblyId === subId).map((inst) => ({ inst, level })));
  const calcPart = useAppState((s) => s.calcStep?.partId ?? null);
  const stoppedPart = useAppState((s) => s.calcStopped?.partId ?? null);
  /** Étapes en défaut de chaque pièce : signalées sur sa ligne. */
  const issues = useAppState(
    (s) =>
      Object.fromEntries(
        s.doc.parts.flatMap((p) => {
          const bad = (s.display[p.id]?.result.statuses ?? []).filter((x) => x.state !== 'ok');
          if (!bad.length) return [];
          const first = bad.find((x) => x.state === 'error') ?? bad[0]!;
          const name = p.features.find((f) => f.id === first.featureId)?.name ?? '';
          return [[p.id, { error: first.state === 'error', text: `${name} : ${first.message ?? 'défaut'}${bad.length > 1 ? ` (+ ${bad.length - 1})` : ''}` }]];
        }),
      ) as Record<Id, { error: boolean; text: string }>,
    (a, b) => JSON.stringify(a) === JSON.stringify(b),
  );
  /** Repère d'un exemplaire dans l'onglet Assemblage : fixe, nombre de liaisons, ou libre. */
  type Tag = { text: string; where: string; fixed: boolean; joints: number; free: boolean };
  const tagOf = ({ inst, level }: Copy, showLevel = false): Tag => {
    const a = levelContent(level);
    const fixed = fixedInstanceId(a) === inst.id;
    const joints = a.joints.filter((j) => j.moving.instanceId === inst.id || j.base.instanceId === inst.id).length;
    // Copie posée ailleurs que sous sa ligne : on dit où.
    const where = showLevel ? (level ? levelName(level) : 'principal') : '';
    return { text: `${where ? `${where} · ` : ''}${fixed ? 'fixe' : joints > 0 ? `${joints} liaison${joints > 1 ? 's' : ''}` : 'libre'}`, where, fixed, joints, free: !fixed && joints === 0 };
  };
  /** Repère compact à droite du nom : « fixe », nombre de liaisons, ou « libre ». */
  const tagView = (t: Tag) => (
    <span class={`asm-tag${t.free ? ' is-free' : ''}`} title={t.text}>
      {t.where ? <span class="where">{t.where}</span> : null}
      {t.fixed ? 'fixe' : t.joints > 0 ? [<Icon key="i" name="pivot" />, t.joints, <span key="t" class="visually-hidden"> liaison{t.joints > 1 ? 's' : ''}</span>] : 'libre'}
    </span>
  );
  /** Filtre de la liste (nom de pièce, de dossier ou d'ensemble), sans casse ni accents. */
  const [query, setQuery] = useState('');
  const q = fold ? '' : foldText(query.trim());
  const matches = (name: string) => !q || foldText(name).includes(q);
  const ensembleOfPart = (p: Part): Id | null => ensembles.find((e) => e.instances.some((i) => i.partId === p.id && !i.subassemblyId))?.id ?? null;
  /** Retrait d'une pièce : 0 hors groupe, 1 dans un dossier, profondeur de son ensemble + 1. */
  const partDepth = (p: Part): number => {
    const e = ensembleOfPart(p);
    return e ? depthOf(e) + 1 : groupOf(p) ? 1 : 0;
  };
  /** Ligne sous laquelle la pièce est rangée : son ensemble, sinon son dossier, sinon aucune (''). */
  const groupOf = (p: Part): Id | '' => ensembleOfPart(p) ?? (p.folder && folders.some((f) => f.id === p.folder) ? p.folder : '');
  /** Dépose d'une pièce sur une ligne (ensemble, dossier) ou hors de tout groupe (''). */
  const dropPart = (partId: Id, target: Id | '') => {
    const part = parts.find((p) => p.id === partId);
    if (!part) return;
    const from = ensembleOfPart(part);
    if (ensembles.some((e) => e.id === target)) return c.movePartToEnsemble(partId, target);
    if (from) c.movePartToEnsemble(partId, null);
    if (target || !from) c.movePartToFolder(partId, target || null);
  };
  const [closedCount, setClosedCount] = useState(0);
  void closedCount;
  const toggleFolder = (id: Id, open?: boolean) => {
    const isClosed = closedFolders.has(id);
    if (open === undefined ? isClosed : open) closedFolders.delete(id);
    else closedFolders.add(id);
    setClosedCount((n) => n + 1);
  };
  // Pièce choisie (dans la vue 3D) alors que son dossier est replié : on l'ouvre.
  useEffect(() => {
    const folder = parts.find((p) => p.id === activePartId)?.folder;
    if (folder && closedFolders.has(folder)) toggleFolder(folder, true);
  }, [activePartId]);
  // Glisser une pièce sur un dossier (souris) ; au doigt : « Ranger dans… » du menu.
  const dragId = useRef<Id | null>(null);
  /** Ensemble glissé (sur un autre ensemble : il s'y range ; hors de tout groupe : il revient au principal). */
  const dragEnsemble = useRef<Id | null>(null);
  const [dropOn, setDropOn] = useState<Id | '' | null>(null);
  const dropTarget = (e: DragEvent): Id | '' => ((e.target as Element).closest?.('li[data-folder]') as HTMLElement | null)?.dataset.folder ?? '';
  const [, setCopiesShown] = useState(0);
  const toggleCopies = (id: Id, open?: boolean) => {
    if (open ?? !openCopies.has(id)) openCopies.add(id);
    else openCopies.delete(id);
    setCopiesShown((n) => n + 1);
  };
  // Exemplaire choisi dans la vue de l'assemblage : sa pièce, son dossier et son ensemble se déplient.
  useEffect(() => {
    if (!asmSel) return;
    for (const p of parts) {
      const list = copiesOf(p);
      if (!list.some((c) => c.inst.id === asmSel)) continue;
      if (list.length > 1 && !openCopies.has(p.id)) toggleCopies(p.id, true);
      const group = groupOf(p);
      if (group && closedFolders.has(group)) toggleFolder(group, true);
    }
    requestAnimationFrame(() => listRef.current?.querySelector('.is-selected')?.scrollIntoView({ block: 'nearest' }));
  }, [asmSel]);
  /** Ligne d'un exemplaire (copie d'une pièce ou insertion d'un ensemble). */
  const copyRow = (copy: Copy, label: string, partId: Id | null, depth = 0) => {
    const { inst, level } = copy;
    const selected = asm && asmSel === inst.id && openLevel === level;
    // Le niveau est dit pour une insertion d'ensemble, ou une copie posée ailleurs que sous sa ligne.
    const owner = partId ? parts.find((x) => x.id === partId) : undefined;
    const tag = asm ? tagOf(copy, !!owner && level !== ensembleOfPart(owner)) : null;
    const here = level === openLevel;
    return (
      <li key={`copy:${inst.id}`} class={`part-row copy-row${selected ? ' is-selected' : ''}${inst.hidden ? ' is-hidden' : ''}`} style={depth ? { '--depth': depth } : undefined}>
        <button
          type="button"
          class={`part-select${inst.hidden ? ' is-hidden' : ''}`}
          aria-pressed={selected}
          title={asm ? `${inst.name} — ${tag!.text}` : inst.name}
          onClick={() => (asm ? c.selectAssemblyInstance(level, inst.id) : partId && c.setActivePart(partId))}
        >
          <span class="name">{label}</span>
          {tag ? tagView(tag) : null}
          {inst.hidden ? <span class="visually-hidden"> (masqué)</span> : null}
        </button>
        <span class="row-actions">
          {asm && here && partId ? (
            <span class="on-demand">
              <IconButton icon="edit" small label={`Modifier « ${inst.name} » dans l’assemblage (pièces voisines autour)`} onClick={() => c.editInAssembly(inst.id)} />
            </span>
          ) : null}
          {asm && here ? (
            <span class="on-demand">
              <IconButton icon="trash" small label={`Retirer « ${inst.name} » de l’assemblage`} onClick={() => c.removeInstance(inst.id)} />
            </span>
          ) : null}
          <span class={`eye${inst.hidden ? ' is-on' : ''}`}>
            <IconButton icon={inst.hidden ? 'eye-off' : 'eye'} small label={`${inst.hidden ? 'Afficher' : 'Masquer'} « ${inst.name} »`} onClick={() => c.setInstancesHidden([inst.id], !inst.hidden)} />
          </span>
        </span>
      </li>
    );
  };
  const partRow = (p: Part) => {
            const hidden = isolatedId ? p.id !== isolatedId : !p.visible;
            const copies = copiesOf(p);
            const many = copies.length > 1;
            const unfolded = many && openCopies.has(p.id);
            // Onglet Assemblage : une pièce posée une fois se choisit directement sur sa ligne.
            const single = asm && copies.length === 1 ? copies[0]! : null;
            const active = asm ? (single ? asmSel === single.inst.id && openLevel === single.level : false) : p.id === activePartId;
            const tag = single ? tagOf(single) : null;
            return [
              <li
                key={p.id}
                data-folder={groupOf(p)}
                draggable={renaming !== p.id && folders.length + ensembles.length > 0}
                onDragStart={(e) => {
                  dragId.current = p.id;
                  e.dataTransfer?.setData('text/plain', p.name);
                  if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
                }}
                onDragEnd={() => {
                  dragId.current = null;
                  setDropOn(null);
                }}
                class={`part-row${active ? (asm ? ' is-selected' : ' is-active') : ''}${hidden ? ' is-hidden' : ''}${menu?.id === p.id ? ' has-menu' : ''}${groupOf(p) && !fold ? ' in-folder' : ''}`}
                style={groupOf(p) && !fold ? { '--depth': partDepth(p) } : undefined}
                onPointerEnter={() => c.setHoverPart(p.id)}
                onPointerLeave={() => c.setHoverPart(null)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setMenu({ id: p.id, x: e.clientX, y: e.clientY });
                }}
              >
                {many ? (
                  <button type="button" class="copies-toggle" aria-expanded={unfolded} title={unfolded ? 'Replier les exemplaires' : 'Montrer chaque exemplaire'} onClick={() => toggleCopies(p.id)}>
                    <Icon name={unfolded ? 'chevron-down' : 'chevron-right'} />
                  </button>
                ) : null}
                <label class="color-swatch" style={{ background: p.color }} title={`Couleur de « ${p.name} »`}>
                  <input
                    type="color"
                    value={p.color}
                    aria-label={`Couleur de la pièce « ${p.name} »`}
                    onChange={(e) => c.setPartColor(p.id, (e.target as HTMLInputElement).value)}
                  />
                </label>
                {renaming === p.id ? (
                  <InlineRename
                    value={p.name}
                    label="Nouveau nom de la pièce"
                    onDone={(v) => {
                      setRenaming(null);
                      if (v !== null) c.renamePart(p.id, v);
                    }}
                  />
                ) : (
                  <button
                    type="button"
                    class={`part-select${hidden ? ' is-hidden' : ''}`}
                    aria-pressed={active}
                    title={
                      asm
                        ? single
                          ? `${p.name} — ${tag!.text}`
                          : many
                            ? `${p.name} : ${copies.length} exemplaires`
                            : p.name
                        : p.id === activePartId
                          ? 'Pièce active : les nouvelles étapes lui sont ajoutées'
                          : 'Rendre cette pièce active'
                    }
                    onClick={() => {
                      if (!asm) return c.setActivePart(p.id);
                      if (single) return c.selectAssemblyInstance(single.level, single.inst.id);
                      if (many) toggleCopies(p.id);
                    }}
                    onDblClick={() => setRenaming(p.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'F2') {
                        e.preventDefault();
                        setRenaming(p.id);
                      } else if (e.key === 'Delete' && !asm) {
                        e.preventDefault();
                        c.deletePart(p.id);
                      }
                    }}
                  >
                    <span class="name">{p.name}</span>
                    {many ? (
                      <span class="copies" title={`${copies.length} exemplaires`}>
                        ×{copies.length}
                      </span>
                    ) : null}
                    {calcPart === p.id ? <span class="calc-mark" title="Calcul en cours" /> : null}
                    {stoppedPart === p.id ? <span class="part-issue" title="Calcul arrêté"><span class="visually-hidden"> Calcul arrêté</span></span> : issues[p.id] ? (
                      <span class={`part-issue${issues[p.id]!.error ? ' is-error' : ''}`} title={issues[p.id]!.text}>
                        <span class="visually-hidden"> {issues[p.id]!.text}</span>
                      </span>
                    ) : null}
                    {tag ? tagView(tag) : null}
                    {p.visible ? null : <span class="visually-hidden"> (masquée)</span>}
                    {p.id === activePartId && !asm ? <span class="visually-hidden"> (pièce active)</span> : null}
                  </button>
                )}
                <span class="row-actions">
                  {asm && single && single.level === openLevel ? (
                    <span class="on-demand">
                      <IconButton icon="edit" small label={`Modifier « ${p.name} » dans l’assemblage (pièces voisines autour)`} onClick={() => c.editInAssembly(single.inst.id)} />
                    </span>
                  ) : null}
                  {parts.length > 1 && !asm ? (
                    <span class={`on-demand${p.id === isolatedId ? ' is-on' : ''}`}>
                      <IconButton
                        icon="isolate"
                        label={p.id === isolatedId ? 'Réafficher toutes les pièces' : `Isoler « ${p.name} » (masquer les autres pièces)`}
                        small
                        pressed={p.id === isolatedId}
                        onClick={() => c.toggleIsolate(p.id)}
                      />
                    </span>
                  ) : null}
                  <span class="on-demand">
                    <IconButton
                      icon="more"
                      label={`Autres actions sur « ${p.name} »`}
                      small
                      onClick={(e) => {
                        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                        setMenu(menu?.id === p.id ? null : { id: p.id, x: r.left, y: r.bottom + 4 });
                      }}
                    />
                  </span>
                  <span class={`eye${p.visible ? '' : ' is-on'}`}>
                    <IconButton
                      icon={p.visible ? 'eye' : 'eye-off'}
                      label={`${p.visible ? 'Masquer' : 'Afficher'} « ${p.name} »${many ? ` (ses ${copies.length} exemplaires)` : ''}`}
                      small
                      onClick={() => c.togglePartVisible(p.id)}
                    />
                  </span>
                </span>
              </li>,
              ...(unfolded ? copies.map((cp) => copyRow(cp, cp.inst.name, p.id, fold ? 0 : partDepth(p))) : []),
            ];
  };
  /** Insertion d'un ensemble : la ligne au-dessus le nomme déjà, celle-ci dit où il est posé. */
  const insertionLabel = (cp: Copy, all: Copy[]) => {
    const same = all.filter((o) => o.level === cp.level);
    return `dans ${cp.level ? levelName(cp.level) : 'l’assemblage'}${same.length > 1 ? ` · ${same.indexOf(cp) + 1}` : ''}`;
  };
  const groupRow = (g: { kind: 'ensemble' | 'folder'; id: Id; name: string }, inside: Part[], depth = 0, kids: ComponentChildren[] = [], kidCount = 0) => {
    const shut = !q && closedFolders.has(g.id);
    // Ensemble : son œil vaut pour toutes ses pièces, y compris celles des ensembles qu'il contient.
    const members = g.kind === 'ensemble' ? parts.filter((p) => ensembleParts(closed, g.id).has(p.id)) : inside;
    const allHidden = members.length > 0 && members.every((p) => !p.visible);
    return [
      <li
        key={g.id}
        data-folder={g.id}
        draggable={g.kind === 'ensemble' && renaming !== g.id && ensembles.length > 1}
        onDragStart={(e) => {
          if (g.kind !== 'ensemble') return;
          dragEnsemble.current = g.id;
          e.dataTransfer?.setData('text/plain', g.name);
          if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
        }}
        onDragEnd={() => {
          dragEnsemble.current = null;
          setDropOn(null);
        }}
        style={depth ? { '--depth': depth } : undefined}
        class={`folder-row${depth ? ' nested' : ''}${g.kind === 'ensemble' ? ' is-ensemble' : ''}${asm && openLevel === g.id ? ' is-open' : ''}${dropOn === g.id ? ' is-drop' : ''}${menu?.id === g.id ? ' has-menu' : ''}`}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ id: g.id, x: e.clientX, y: e.clientY });
        }}
      >
        {renaming === g.id ? (
          <>
            <Icon name={g.kind === 'ensemble' ? 'group' : 'folder'} class="folder-icon" />
            <InlineRename
              value={g.name}
              label={g.kind === 'ensemble' ? 'Nouveau nom de l’ensemble' : 'Nouveau nom du dossier'}
              onDone={(v) => {
                setRenaming(null);
                if (v !== null) (g.kind === 'ensemble' ? c.renameEnsemble(g.id, v) : c.renameFolder(g.id, v));
              }}
            />
          </>
        ) : (
          <button
            type="button"
            class="folder-toggle"
            aria-expanded={!shut}
            onClick={() => toggleFolder(g.id)}
            onDblClick={() => setRenaming(g.id)}
            onKeyDown={(e) => {
              if (e.key === 'F2') {
                e.preventDefault();
                setRenaming(g.id);
              }
            }}
          >
            <Icon name={shut ? 'chevron-right' : 'chevron-down'} class="folder-chevron" />
            <Icon name={g.kind === 'ensemble' ? 'group' : 'folder'} class="folder-icon" />
            <span class="name">{g.name}</span>
            <span class="folder-count">{inside.length + kidCount}</span>
            {asm && g.kind === 'ensemble' && levelContent(g.id).joints.length > 0 ? (
              <span class="asm-tag" title={`${levelContent(g.id).joints.length} liaison${levelContent(g.id).joints.length > 1 ? 's' : ''} dans l’ensemble`}>
                <Icon name="pivot" />
                {levelContent(g.id).joints.length}
              </span>
            ) : null}
          </button>
        )}
        <span class="row-actions">
          {g.kind === 'ensemble' && !asm && members.length > 0 && scope !== g.id ? (
            <span class={`on-demand${isolatedEnsemble === g.id ? ' is-on' : ''}`}>
              <IconButton
                icon="isolate"
                label={isolatedEnsemble === g.id ? 'Réafficher tout le projet' : `Isoler « ${g.name} » (masquer le reste du projet)`}
                small
                pressed={isolatedEnsemble === g.id}
                onClick={() => c.toggleIsolateEnsemble(g.id)}
              />
            </span>
          ) : null}
          <span class="on-demand">
            <IconButton
              icon="more"
              label={`Autres actions sur « ${g.name} »`}
              small
              onClick={(e) => {
                const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                setMenu(menu?.id === g.id ? null : { id: g.id, x: r.left, y: r.bottom + 4 });
              }}
            />
          </span>
          {members.length > 0 ? (
            <span class={`eye${allHidden ? ' is-on' : ''}`}>
              <IconButton
                icon={allHidden ? 'eye-off' : 'eye'}
                label={members.some((p) => !p.visible) ? `Afficher les pièces de « ${g.name} »` : `Masquer les pièces de « ${g.name} »`}
                small
                onClick={() => (g.kind === 'ensemble' ? c.toggleEnsembleVisible(g.id) : c.toggleFolderVisible(g.id))}
              />
            </span>
          ) : null}
        </span>
      </li>,
      // Onglet Assemblage : les insertions de l'ensemble (ses blocs), puis les ensembles qu'il contient, puis ses pièces.
      ...(shut
        ? []
        : [...(asm && g.kind === 'ensemble' && !q ? insertionsOf(g.id).map((cp, _i, all) => copyRow(cp, insertionLabel(cp, all), null, depth)) : []), ...kids, ...inside.map((p) => partRow(p))]),
    ];
  };
  /** Ligne d'un ensemble et tout ce qu'il contient (ensembles imbriqués compris), filtre appliqué. */
  const ensembleRows = (e: SubAssembly, depth: number, seen: Set<Id> = new Set()): ComponentChildren[] => {
    if (seen.has(e.id)) return [];
    const path = new Set(seen).add(e.id);
    const whole = matches(e.name);
    const inside = parts.filter((p) => groupOf(p) === e.id && (whole || matches(p.name)));
    const children = ensembles.filter((k) => parentOf.get(k.id) === e.id);
    const kids = children.flatMap((k) => ensembleRows(k, depth + 1, path));
    if (q && !whole && inside.length === 0 && kids.length === 0) return [];
    return groupRow({ kind: 'ensemble', id: e.id, name: e.name }, inside, depth, kids, children.length);
  };
  const menuPart = menu ? parts.find((p) => p.id === menu.id) : undefined;
  const menuEnsemble = menu ? ensembles.find((e) => e.id === menu.id) : undefined;
  const menuFolder = menu ? folders.find((f) => f.id === menu.id) : undefined;
  return (
    <section
      class={`panel-section parts-section${asm ? ' in-assembly' : ''}${props.tabbed ? ' is-tab' : height !== null && !fold ? ' has-height' : ''}`}
      aria-labelledby={props.tabbed ? 'left-tab-parts' : 'parts-title'}
      ref={sectionRef}
      style={height !== null && !fold && !props.tabbed ? { maxHeight: `${height}px` } : undefined}
    >
      <div class="panel-header">
        {props.tabbed ? null : <button
          type="button"
          class="section-toggle"
          aria-expanded={!fold}
          title={fold ? 'Montrer toutes les pièces' : 'Replier : ne montrer que la pièce choisie'}
          onClick={toggleFold}
        >
          <Icon name={fold ? 'chevron-right' : 'chevron-down'} />
          <span id="parts-title">Pièces</span>
          {parts.length > 1 ? <span class="count">{parts.length}</span> : null}
        </button>}
        <span class="spacer" />
        <IconButton
          id="part-folder"
          icon="folder-plus"
          label="Nouveau dossier"
          small
          onClick={() => {
            if (fold) toggleFold();
            setRenaming(c.addFolder());
          }}
        />
        {asm && canSubs ? (
          <IconButton
            id="as-new-sub"
            icon="group"
            label="Nouvel ensemble vide (un bloc à construire, à insérer ensuite une ou plusieurs fois)"
            small
            disabled={busy}
            onClick={() => {
              if (fold) toggleFold();
              const id = c.createSubassembly();
              if (id) setRenaming(id);
            }}
          />
        ) : null}
        <IconButton
          id="part-import"
          icon="import"
          label={busy ? 'Importer (terminez d’abord l’opération en cours)' : 'Importer : composant, projet, STEP…'}
          small
          disabled={busy}
          menu
          expanded={importMenu !== null}
          onClick={(e: MouseEvent) => {
            // Clic sur le bouton menu ouvert : le menu vient de se fermer (clic à l'extérieur), il reste fermé.
            if (Date.now() - importClosedAt.current < 300) return;
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            setImportMenu(importMenu ? null : { x: r.left, y: r.bottom + 4 });
          }}
        />
        {importMenu ? (
          <PartMenu
            x={importMenu.x}
            y={importMenu.y}
            label="Importer"
            onClose={() => {
              importClosedAt.current = Date.now();
              setImportMenu(null);
            }}
            items={[
              { icon: 'import', label: 'Composant d’une bibliothèque…', action: () => c.openComponents() },
              { icon: 'import', label: `Projet ${APP_NAME}…`, action: () => void c.importProjectFile() },
              ...(canStep ? [{ icon: 'import', label: 'Fichier STEP ou STL…', action: () => void c.importStep() }] : []),
              ...(canBoard ? [{ icon: 'import', label: 'Carte KiCad (dossier du projet)…', action: () => void c.importKicadBoard() }] : []),
            ]}
          />
        ) : null}
        <IconButton
          id="part-add"
          icon="plus"
          label={busy ? 'Ajouter une pièce (terminez d’abord l’opération en cours)' : 'Ajouter une nouvelle pièce indépendante'}
          small
          disabled={busy}
          onClick={() => c.addPart()}
        />
      </div>
      <div class="panel-body">
        {asm && openLevel ? (
          <div class="level-bar" role="navigation" aria-label="Niveau de l’assemblage">
            <button type="button" id="as-back" class="level-back" onClick={() => c.editSubassembly(null)} title="Revenir à l’assemblage principal">
              <Icon name="chevron-left" />
              <span class="level-back-label">Principal</span>
            </button>
            {ensemblePath(closed, openLevel).map((id, i, all) =>
              i < all.length - 1
                ? [
                    <span key={`s${id}`} class="level-sep">›</span>,
                    <button key={id} type="button" class="level-back level-up" onClick={() => c.editSubassembly(id)} title={`Ouvrir « ${levelName(id)} »`}>
                      {levelName(id)}
                    </button>,
                  ]
                : [
                    <span key={`s${id}`} class="level-sep">›</span>,
                    <Icon key="i" name="group" class="folder-icon" />,
                    <strong key={id} class="level-name" title={levelName(id)}>{levelName(id)}</strong>,
                  ],
            )}
          </div>
        ) : null}
        {!fold && (parts.length > 7 || query) ? (
          <label class="part-filter">
            <Icon name="search" />
            <input
              type="search"
              placeholder="Filtrer"
              aria-label="Filtrer les pièces"
              value={query}
              onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === 'Escape') setQuery('');
              }}
            />
          </label>
        ) : null}
        <ul
          class={`part-list${dropOn === '' ? ' is-drop' : ''}`}
          ref={listRef}
          onDragOver={(e) => {
            if (!dragId.current && !dragEnsemble.current) return;
            e.preventDefault();
            const target = dropTarget(e);
            if (target !== dropOn) setDropOn(target);
          }}
          onDrop={(e) => {
            const moving = dragEnsemble.current;
            if (moving) {
              e.preventDefault();
              const target = dropTarget(e);
              // Sur un ensemble : il s'y range ; hors de tout groupe : retour au principal ; sur un dossier : rien.
              if (target !== moving && (target === '' || ensembles.some((x) => x.id === target))) c.moveEnsembleTo(moving, target || null);
              dragEnsemble.current = null;
              setDropOn(null);
              return;
            }
            if (!dragId.current) return;
            e.preventDefault();
            const target = dropTarget(e);
            dropPart(dragId.current, target);
            if (target) toggleFolder(target, true);
            dragId.current = null;
            setDropOn(null);
          }}
        >
          {fold
            ? shown.map((p) => partRow(p))
            : scope
              ? // Ensemble ouvert : lui seul, le reste du projet n'est pas listé.
                ensembles.filter((e) => e.id === scope).flatMap((e) => ensembleRows(e, 0))
              : [
                ...ensembles.filter((e) => !parentOf.get(e.id)).flatMap((e) => ensembleRows(e, 0)),
                ...folders.flatMap((f) => {
                  // Filtre : un groupe dont le nom correspond montre tout son contenu.
                  const whole = matches(f.name);
                  const inside = parts.filter((p) => groupOf(p) === f.id && (whole || matches(p.name)));
                  return q && inside.length === 0 && !whole ? [] : groupRow({ kind: 'folder', id: f.id, name: f.name }, inside);
                }),
                ...parts.filter((p) => groupOf(p) === '' && matches(p.name)).map((p) => partRow(p)),
                ]}
        </ul>
        {q && !parts.some((p) => matches(p.name)) && ![...ensembles, ...folders].some((g) => matches(g.name)) ? <p class="empty-hint">Aucun résultat.</p> : null}
        {!asm && isolatedEnsemble && ensembles.some((e) => e.id === isolatedEnsemble) ? (
          <div class="isolate-banner" role="status">
            <span>« {ensembles.find((e) => e.id === isolatedEnsemble)!.name} » est isolé : le reste du projet est caché.</span>
            <Button small icon="eye" onClick={() => c.toggleIsolateEnsemble(isolatedEnsemble)}>
              Tout réafficher
            </Button>
          </div>
        ) : null}
        {isolated ? (
          <div class="isolate-banner" role="status">
            <span>
              « {isolated.name} » est isolée : les autres pièces sont cachées.
            </span>
            <Button small icon="eye" onClick={() => c.toggleIsolate(isolated.id)}>
              Tout réafficher
            </Button>
          </div>
        ) : null}
      </div>
      {!fold && !props.tabbed && (overflow || height !== null) ? (
        <div
          class="parts-resize"
          role="separator"
          aria-orientation="horizontal"
          title="Glisser pour ajuster la hauteur de la liste (double-clic : hauteur par défaut)"
          onPointerDown={resize}
          onDblClick={() => {
            partsHeight = null;
            setHeight(null);
          }}
        />
      ) : null}
      {menu && menuPart ? (
        <PartMenu
          key={menu.id}
          x={menu.x}
          y={menu.y}
          label={`Actions sur « ${menuPart.name} »`}
          onClose={() => setMenu(null)}
          items={[
            { icon: 'rename', label: 'Renommer', shortcut: 'F2', action: () => setRenaming(menuPart.id) },
            ...(parts.length > 1
              ? [{ icon: 'isolate', label: menuPart.id === isolatedId ? 'Tout réafficher' : 'Isoler', action: () => c.toggleIsolate(menuPart.id) }]
              : []),
            ...(canEnsemble ? [{ icon: 'copy', label: 'Dupliquer (copie liée)', action: () => c.duplicatePart(menuPart.id) }] : []),
            { icon: 'part', label: 'Copier (pièce indépendante)', action: () => c.copyPart(menuPart.id) },
            { icon: 'mirror', label: 'Variante symétrique (suit l’original)', action: () => c.mirrorVariant(menuPart.id) },
            ...folders
              .filter((f) => f.id !== groupOf(menuPart))
              .map((f, i) => ({ sep: i === 0, icon: 'folder', label: `Ranger dans « ${f.name} »`, action: () => dropPart(menuPart.id, f.id) })),
            { sep: folders.every((f) => f.id === groupOf(menuPart)), icon: 'folder-plus', label: 'Nouveau dossier', action: () => setRenaming(c.addFolder(menuPart.id)) },
            ...(canEnsemble
              ? [
                  ...ensembles
                    .filter((e) => e.id !== groupOf(menuPart))
                    .map((e, i) => ({ sep: i === 0, icon: 'group', label: `Mettre dans « ${e.name} »`, action: () => c.movePartToEnsemble(menuPart.id, e.id) })),
                  {
                    sep: ensembles.every((e) => e.id === groupOf(menuPart)),
                    icon: 'group',
                    label: 'Nouvel ensemble',
                    action: () => {
                      const id = c.createEnsemble(menuPart.id);
                      if (id) setRenaming(id);
                    },
                  },
                ]
              : []),
            ...(groupOf(menuPart) ? [{ sep: true, icon: 'chevron-right', label: ensembleOfPart(menuPart) ? 'Sortir de l’ensemble' : 'Sortir du dossier', action: () => dropPart(menuPart.id, '') }] : []),
            { sep: true, icon: 'trash', label: 'Supprimer', shortcut: 'Suppr', action: () => c.deletePart(menuPart.id) },
          ]}
        />
      ) : null}
      {menu && menuEnsemble ? (
        <PartMenu
          key={menu.id}
          x={menu.x}
          y={menu.y}
          label={`Actions sur l’ensemble « ${menuEnsemble.name} »`}
          onClose={() => setMenu(null)}
          items={[
            { icon: 'rename', label: 'Renommer', shortcut: 'F2', action: () => setRenaming(menuEnsemble.id) },
            { icon: 'copy', label: 'Dupliquer (copie liée)', action: () => c.duplicateEnsemble(menuEnsemble.id) },
            { icon: 'group', label: 'Ouvrir dans un onglet', action: () => c.openEnsembleTab(menuEnsemble.id) },
            ...(asm ? [] : [{ icon: 'isolate', label: isolatedEnsemble === menuEnsemble.id ? 'Tout réafficher' : 'Isoler', action: () => c.toggleIsolateEnsemble(menuEnsemble.id) }]),
            { icon: 'pivot', label: 'Ouvrir dans l’assemblage', action: () => c.openEnsemble(menuEnsemble.id) },
            // Imbrication : dans un autre ensemble (pas dans lui-même ni dans ce qu'il contient).
            ...ensembles
              .filter((e) => e.id !== parentOf.get(menuEnsemble.id) && !subassemblyContains(closed, menuEnsemble.id, e.id))
              .map((e, i) => ({ sep: i === 0, icon: 'group', label: `Mettre dans « ${e.name} »`, action: () => c.moveEnsembleTo(menuEnsemble.id, e.id) })),
            {
              icon: 'group',
              label: 'Nouvel ensemble',
              action: () => {
                const id = c.wrapEnsemble(menuEnsemble.id);
                if (id) setRenaming(id);
              },
            },
            ...(parentOf.get(menuEnsemble.id)
              ? [{ icon: 'chevron-right', label: 'Sortir de l’ensemble', action: () => c.moveEnsembleTo(menuEnsemble.id, parentOf.get(parentOf.get(menuEnsemble.id)!) ?? null) }]
              : []),
            { sep: true, icon: 'trash', label: 'Défaire l’ensemble', action: () => c.dissolveEnsemble(menuEnsemble.id) },
          ]}
        />
      ) : null}
      {menu && menuFolder ? (
        <PartMenu
          key={menu.id}
          x={menu.x}
          y={menu.y}
          label={`Actions sur le dossier « ${menuFolder.name} »`}
          onClose={() => setMenu(null)}
          items={[
            { icon: 'rename', label: 'Renommer', shortcut: 'F2', action: () => setRenaming(menuFolder.id) },
            { icon: 'trash', label: 'Supprimer le dossier', action: () => c.deleteFolder(menuFolder.id) },
          ]}
        />
      ) : null}
    </section>
  );
}

/** Au-delà, la durée de calcul d'une étape s'affiche dans l'historique. */
const SLOW_STEP_MS = 500;
const formatStepMs = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(1).replace('.', ',')} s` : `${Math.round(ms)} ms`);

function StatusBadge({ status }: { status: FeatureStatus | undefined }) {
  if (!status || status.state === 'ok') return null;
  const map = {
    warning: { cls: 'status-warning', icon: 'warning', text: 'Attention' },
    error: { cls: 'status-error', icon: 'error', text: 'Erreur' },
    blocked: { cls: 'status-blocked', icon: 'blocked', text: 'En attente' },
  } as const;
  const m = map[status.state];
  return (
    <span class={`status-badge ${m.cls}`}>
      <Icon name={m.icon} />
      {m.text}
    </span>
  );
}

/**
 * Pastille à côté de l'icône d'une étape : orange pour une esquisse qui n'est pas entièrement
 * contrainte (degrés de liberté restants), rouge pour une erreur ou un défaut.
 */
function StatusDot({ status, dof }: { status: FeatureStatus | undefined; dof: number | null }) {
  let tone: 'error' | 'free' | null = null;
  let text = '';
  if (status?.state === 'error' || status?.state === 'warning') {
    tone = 'error';
    text = status.state === 'error' ? 'Erreur dans cette étape' : 'Défaut dans cette étape';
  } else if (dof !== null && dof > 0) {
    tone = 'free';
    text = `Esquisse pas entièrement contrainte : encore ${dof} degré${dof > 1 ? 's' : ''} de liberté`;
  }
  if (!tone) return null;
  return (
    <span class={`status-dot dot-${tone}`} title={text}>
      <span class="visually-hidden">{text}</span>
    </span>
  );
}

function IssueBox(props: { part: Part; feature: Feature; status: FeatureStatus }) {
  const c = useController();
  const { status, part } = props;
  const blocker = status.blockedBy ? part.features.find((f) => f.id === status.blockedBy) : undefined;
  const related = status.relatedFeatureId ? part.features.find((f) => f.id === status.relatedFeatureId) : undefined;
  const supportIssue = status.code === 'SUPPORT_LOST' || status.code === 'SUPPORT_AMBIGUOUS' || status.code === 'SUPPORT_NOT_PLANAR';
  return (
    <div class={`feature-issue ${status.state}`} role={status.state === 'error' ? 'alert' : undefined}>
      <div>
        {status.state === 'blocked' && blocker ? (
          <>
            Cette étape attend la correction de « <strong>{blocker.name}</strong> ».
          </>
        ) : (
          status.message
        )}
      </div>
      {status.detail ? (
        <details>
          <summary>Détail technique</summary>
          <code>{status.detail}</code>
        </details>
      ) : null}
      <div class="issue-actions">
        {supportIssue ? (
          <button type="button" class="btn btn-small btn-primary" onClick={() => c.repairSketch(props.feature.id)}>
            Choisir un nouveau support
          </button>
        ) : null}
        {related ? (
          <button type="button" class="btn btn-small btn-primary" onClick={() => c.editFeature(related.id)}>
            Modifier « {related.name} »
          </button>
        ) : null}
        {status.state === 'error' && !supportIssue && (props.feature.type === 'extrude' || props.feature.type === 'pocket' || props.feature.type === 'hole') ? (
          <button type="button" class="btn btn-small" onClick={() => c.editFeature(props.feature.id)}>
            Modifier les paramètres
          </button>
        ) : null}
        {status.state === 'error' ? (
          <button type="button" class="btn btn-small btn-ghost" onClick={() => c.undo()}>
            Annuler la dernière action
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** Esquisse rangée sous une étape ; `others` : les autres étapes qui l'utilisent (esquisse partagée). */
type Step = { feature: Feature; index: number; others: string[] };

function HistorySection(props: { tabbed?: boolean }) {
  const c = useController();
  const part = useAppState((s) => s.doc.parts.find((p) => p.id === s.activePartId) ?? s.doc.parts[0]);
  const statuses = useAppState((s) => (part ? s.display[part.id]?.result.statuses : undefined));
  const stepMs = useAppState((s) => (part ? s.display[part.id]?.stepMs : undefined));
  const sketchDof = useAppState(
    (s) => Object.fromEntries((part ? (s.display[part.id]?.result.sketches ?? []) : []).map((k) => [k.featureId, k.dof])) as Record<Id, number>,
    (a, b) => JSON.stringify(a) === JSON.stringify(b),
  );
  const calcStep = useAppState((s) => s.calcStep?.featureId ?? null);
  const stoppedStep = useAppState((s) => s.calcStopped?.featureId ?? null);
  const selection = useAppState((s) => s.selection);
  const draft = useAppState((s) => (s.mode.kind === 'feature' && s.mode.draft.isNew ? s.mode.draft.feature : null));
  const editingSketch = useAppState((s) => (s.mode.kind === 'sketch' ? s.mode.session.featureId : null));
  /** Étape existante en cours de modification (hors esquisse). */
  const editingStep = useAppState((s) => (s.mode.kind === 'feature' && !s.mode.draft.isNew ? s.mode.draft.feature.id : null));
  const pickedStep = selection?.kind === 'feature' ? selection.featureId : null;
  const rollback = useAppState((s) => s.rollback);
  const clipboard = useAppState((s) => s.sketchClipboard?.name ?? null);
  const libraryName = useAppState((s) => {
    const cat = part?.component ? s.libraryCatalogs.find((k) => k.source === part.component!.library) : undefined;
    return cat?.status === 'ready' ? cat.index.name : null;
  });
  const [renaming, setRenaming] = useState<Id | null>(null);
  const [featureMenu, setFeatureMenu] = useState<{ id: Id; x: number; y: number } | null>(null);
  const [foldedHistory, toggleFoldHistory] = useFolded('history');
  const foldHistory = !props.tabbed && foldedHistory;
  const [, refresh] = useState(0);
  const list = useRef<HTMLOListElement>(null);
  /** Filtre des étapes (nom, réglages ou esquisses rangées dessous), sans casse ni accents. */
  const [query, setQuery] = useState('');
  const q = props.tabbed ? foldText(query.trim()) : '';
  useEffect(() => setQuery(''), [part?.id]);
  // Étape modifiée ou choisie (dans la vue, dans une liste) : toujours en vue.
  useEffect(() => {
    if (editingStep || editingSketch || pickedStep) list.current?.querySelector('.feature-row.is-selected')?.scrollIntoView({ block: 'nearest' });
  }, [editingStep, editingSketch, pickedStep, part?.id]);
  // Calcul arrêté : l'étape en cause, en vue.
  useEffect(() => {
    if (stoppedStep) list.current?.querySelector('.feature-row.is-stopped')?.scrollIntoView({ block: 'nearest' });
  }, [stoppedStep, part?.id]);
  if (!part) return null;
  const statusOf = (id: Id) => statuses?.find((st) => st.featureId === id);
  const menuFeature = featureMenu ? part.features.find((f) => f.id === featureMenu.id) : undefined;
  // Esquisse existante en cours de modification : l'historique est montré à son niveau (les étapes
  // suivantes, grisées, ne sont pas dans la vue).
  const editingIndex = editingSketch ? part.features.findIndex((f) => f.id === editingSketch) : -1;
  const active = editingIndex >= 0 ? Math.min(editingIndex + 1, activeCount(part, rollback)) : activeCount(part, rollback);
  // Repliée : seule l'étape choisie (sinon l'esquisse en cours, sinon la dernière étape calculée).
  const selectedId = selection?.kind === 'feature' && part.features.some((f) => f.id === selection.featureId) ? selection.featureId : null;
  const shownId = foldHistory ? (selectedId ?? editingSketch ?? part.features[active - 1]?.id ?? null) : null;
  // Esquisse rangée sous chaque étape qui s'en sert, si toutes sont du même côté de la barre de
  // retour. Une esquisse inutilisée ou en cours de modification reste à sa place.
  const nestedIn = new Set<Id>();
  const kidsOf = new Map<Id, Step[]>();
  if (!foldHistory) {
    const indexOf = new Map(part.features.map((f, i) => [f.id, i]));
    const users = new Map<Id, number[]>();
    part.features.forEach((g, j) => {
      if (g.type === 'sketch') return;
      for (const d of new Set(featureDependencies(g))) {
        const i = indexOf.get(d);
        if (i !== undefined && i < j && part.features[i]!.type === 'sketch') users.set(d, [...(users.get(d) ?? []), j]);
      }
    });
    for (const [id, js] of users) {
      const i = indexOf.get(id)!;
      if (id === editingSketch || js.some((j) => i < active !== j < active)) continue;
      nestedIn.add(id);
      for (const j of js) {
        const by = part.features[j]!.id;
        const others = js.filter((k) => k !== j).map((k) => part.features[k]!.name);
        kidsOf.set(by, [...(kidsOf.get(by) ?? []), { feature: part.features[i]!, index: i, others }].sort((x, y) => x.index - y.index));
      }
    }
  }
  /** Esquisse rangée montrée d'office : choisie, ou en erreur. */
  const mustShow = (f: Feature, index: number) =>
    (selection?.kind === 'feature' && selection.featureId === f.id) || (index < active && (statusOf(f.id)?.state ?? 'ok') !== 'ok');
  const draftRow = draft ? (
    <li key="draft-row">
      <div class="feature-row is-selected">
        <span class="feature-main">
          <Icon name={definitionOf(draft).icon} class="feature-icon" />
          <span class="feature-texts">
            <span class="name">{draft.name}</span>
            <span class="summary">aperçu</span>
          </span>
        </span>
      </div>
    </li>
  ) : null;
  const n = part.features.length;
  /** Nombre d'étapes actives pour une position verticale du pointeur (milieu des lignes d'étape). */
  const countAt = (clientY: number): number => {
    // Les lignes suivent l'ordre de l'historique ; une étape porte le compte jusqu'à elle (ses
    // esquisses rangées dessous la précèdent).
    let count = 0;
    for (const el of Array.from(list.current?.querySelectorAll<HTMLElement>(':scope > li[data-step]') ?? [])) {
      const r = el.getBoundingClientRect();
      if (r.top + r.height / 2 < clientY) count = Number(el.dataset.step);
    }
    return count;
  };
  const onMarkerKey = (e: KeyboardEvent) => {
    const moves: Record<string, number> = { ArrowUp: active - 1, ArrowDown: active + 1, Home: 0, End: n };
    const to = moves[e.key];
    if (to === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    c.setRollback(part.id, to);
  };
  const rollbackMarker = (
    <li
      class={`rollback-marker${active < n ? ' is-rolled-back' : ''}`}
      key="rollback-marker"
      role="slider"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label="Barre de retour"
      aria-valuemin={0}
      aria-valuemax={n}
      aria-valuenow={active}
      aria-valuetext={active === n ? `Toutes les étapes (${n})` : `${active} étapes sur ${n}`}
      title="Glisser pour revenir dans l’historique (↑ ↓)"
      onKeyDown={onMarkerKey}
      onPointerDown={(e) => {
        if ((e.target as HTMLElement).closest('button')) return;
        e.preventDefault();
        (e.currentTarget as HTMLElement).focus();
        // La barre change de place dans la liste pendant le glissement (capture du pointeur perdue) :
        // le suivi se fait sur la fenêtre.
        const move = (ev: PointerEvent) => c.setRollback(part.id, countAt(ev.clientY));
        const stop = () => {
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', stop);
          window.removeEventListener('pointercancel', stop);
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', stop);
        window.addEventListener('pointercancel', stop);
      }}
    >
      <span class="rollback-line" aria-hidden="true" />
      {active < n && editingIndex >= 0 ? (
        <span class="rollback-info">
          <span class="rollback-text">
            {n - active} étape{n - active > 1 ? 's' : ''} après l’esquisse
          </span>
        </span>
      ) : active < n ? (
        <span class="rollback-info">
          <span class="rollback-text">{n - active} non calculée{n - active > 1 ? 's' : ''}</span>
          <button type="button" class="tl-link" onClick={() => c.rollbackToEnd(part.id)}>
            Revenir à la fin
          </button>
        </span>
      ) : null}
    </li>
  );
  /** Ligne d'une étape ; `group` : esquisses rangées dessous ; `nested` : esquisse rangée. */
  const stepRow = (f: Feature, index: number, group: { open: boolean; kids: Step[] } | null, nested = false, others: string[] = []): ComponentChildren => {
            const after = index >= active;
            const status = after ? undefined : statusOf(f.id);
            const def = definitionOf(f);
            const selected = selection?.kind === 'feature' && selection.featureId === f.id;
            return (
              <li key={f.id} data-step={nested ? undefined : index + 1}>
                <div
                  class={`feature-row${selected || editingSketch === f.id || editingStep === f.id ? ' is-selected' : ''}${status?.state === 'blocked' ? ' is-blocked' : ''}${after ? ' is-rolled-back' : ''}${stoppedStep === f.id ? ' is-stopped' : ''}${(f.type === 'sketch' || f.type === 'image' || f.type === 'plane' || f.type === 'axis') && f.visible === false ? ' is-hidden' : ''}`}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setFeatureMenu({ id: f.id, x: e.clientX, y: e.clientY });
                  }}
                >
                  {group ? (
                    <button
                      type="button"
                      class="step-toggle"
                      aria-expanded={group.open}
                      aria-label={`${group.open ? 'Replier' : 'Déplier'} : ${group.kids.map((k) => k.feature.name).join(', ')}`}
                      title={group.kids.map((k) => k.feature.name).join(', ')}
                      onClick={() => {
                        if (group.open) openSteps.delete(f.id);
                        else openSteps.add(f.id);
                        refresh((v) => v + 1);
                      }}
                    >
                      <Icon name={group.open ? 'chevron-down' : 'chevron-right'} />
                    </button>
                  ) : null}
                  {renaming === f.id ? (
                    <InlineRename
                      value={f.name}
                      label="Nouveau nom de l’étape"
                      onDone={(v) => {
                        setRenaming(null);
                        if (v !== null) c.renameFeature(f.id, v);
                      }}
                    />
                  ) : (
                    <button
                      type="button"
                      class="feature-main"
                      aria-pressed={selected}
                      title={`${def.explanation}\nDouble-cliquez pour modifier.`}
                      onClick={() => c.select({ kind: 'feature', partId: part.id, featureId: f.id })}
                      onDblClick={() => c.editFeature(f.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'F2') {
                          e.preventDefault();
                          setRenaming(f.id);
                        }
                      }}
                    >
                      <span class="feature-icon-wrap">
                        {calcStep === f.id ? <span class="calc-mark" title="Étape en cours de calcul" /> : <Icon name={def.icon} class="feature-icon" />}
                        {after ? null : <StatusDot status={status} dof={f.type === 'sketch' ? (sketchDof[f.id] ?? null) : null} />}
                      </span>
                      <span class="feature-texts">
                        <span class="name">
                          {others.length ? (
                            <span class="shared-mark" title={`Esquisse partagée, aussi utilisée par ${others.map((o) => `« ${o} »`).join(', ')}`}>
                              <Icon name="link" />
                              <span class="visually-hidden">Esquisse partagée : </span>
                            </span>
                          ) : null}
                          {f.name}
                        </span>
                        <span class="status-line">
                          {after ? <span class="visually-hidden">{editingIndex >= 0 ? 'Après l’esquisse' : 'Non calculée'}</span> : <StatusBadge status={status} />}
                          {stoppedStep === f.id ? <span class="status-badge status-warning">Arrêtée</span> : null}
                          <span class="summary">{featureSummary(f)}</span>
                          {!after && (stepMs?.[f.id] ?? 0) >= SLOW_STEP_MS ? (
                            <span class={`step-time${stepMs![f.id]! >= 1000 ? ' is-slow' : ''}`} title="Durée de calcul de cette étape (dernière mesure)">
                              {formatStepMs(stepMs![f.id]!)}
                            </span>
                          ) : null}
                        </span>
                      </span>
                    </button>
                  )}
                  <span class="row-actions">
                    {f.type !== 'imported-solid' ? <IconButton icon="edit" label={`Modifier « ${f.name} »`} small onClick={() => c.editFeature(f.id)} /> : null}
                    {f.type === 'sketch' ? <IconButton icon="swap" label={`Changer le support de « ${f.name} »`} small onClick={() => c.repairSketch(f.id)} /> : null}
                    {f.type === 'sketch' && f.params.support.kind === 'face' && f.params.support.context ? (
                      <IconButton
                        icon="pivot"
                        small
                        pressed={!!f.params.support.context.frozen}
                        label={f.params.support.context.frozen ? `Suivre de nouveau l’assemblage pour « ${f.name} »` : `Figer la place de la voisine pour « ${f.name} » (ne plus suivre l’assemblage)`}
                        onClick={() => c.toggleContextFrozen(f.id)}
                      />
                    ) : null}
                    {f.type === 'sketch' || f.type === 'image' || f.type === 'plane' || f.type === 'axis' ? (
                      <IconButton icon={f.visible !== false ? 'eye' : 'eye-off'} label={f.visible !== false ? `Masquer « ${f.name} »` : `Afficher « ${f.name} »`} small onClick={() => c.toggleSketchVisible(f.id)} />
                    ) : null}
                    <IconButton icon="trash" label={`Supprimer « ${f.name} »`} small onClick={() => c.deleteFeature(f.id)} />
                  </span>
                </div>
                {status && status.state !== 'ok' ? <IssueBox part={part} feature={f} status={status} /> : null}
                {group?.open ? (
                  <ol class="feature-list nested-steps" aria-label={`Esquisses de ${f.name}`}>
                    {group.kids.map((k) => stepRow(k.feature, k.index, null, true, k.others))}
                  </ol>
                ) : null}
              </li>
            );
  };
  return (
    <section class={`panel-section grow${props.tabbed ? ' is-tab' : ''}`} aria-labelledby={props.tabbed ? 'left-tab-history' : 'history-title'}>
      <div class="panel-header">
        {props.tabbed ? (
          <span class="section-sub" title={part.name}>
            {part.name}
          </span>
        ) : <button
          type="button"
          class="section-toggle"
          aria-expanded={!foldHistory}
          title={foldHistory ? 'Montrer toutes les étapes' : 'Replier : ne montrer que l’étape choisie'}
          onClick={toggleFoldHistory}
        >
          <Icon name={foldHistory ? 'chevron-right' : 'chevron-down'} />
          <span id="history-title" class="section-name" title={`Historique — ${part.name}`}>
            Historique<span class="visually-hidden"> — </span>
          </span>
          <span class="section-sub" title={part.name}>{part.name}</span>
          {part.features.length > 1 && !partLocked(part) ? <span class="count">{part.features.length}</span> : null}
        </button>}
        <span class="spacer" />
        {clipboard && !partLocked(part) ? <IconButton icon="import" small label={`Coller « ${clipboard} » dans « ${part.name} » (Ctrl+V)`} onClick={() => c.pasteSketch()} /> : null}
      </div>
      <div class="panel-body">
        {part.component ? (
          <div class={`component-origin${part.component.editable ? ' is-editable' : ''}`}>
            <Icon name={part.component.editable ? 'part' : 'lock'} class="component-origin-icon" />
            <span class="component-origin-texts">
              <span class="name">{part.component.name}</span>
              <span class="summary" title={part.component.library}>
                {part.component.editable ? 'Composant modifié' : 'Composant'}
                {libraryName ? ` · ${libraryName}` : ''}
              </span>
            </span>
            {part.component.editable ? (
              <IconButton id="component-replace" icon="swap" small label={`Remplacer « ${part.name} » par un autre composant`} onClick={() => c.openComponents(part.id)} />
            ) : (
              <span class="component-origin-actions">
                <Button small id="component-unlock" icon="edit" onClick={() => c.unlockComponent(part.id)}>
                  Rendre modifiable
                </Button>
                <Button small id="component-replace" icon="swap" hint={`Remplacer « ${part.name} » par un autre composant`} onClick={() => c.openComponents(part.id)}>
                  Remplacer…
                </Button>
              </span>
            )}
          </div>
        ) : null}
        {part.component && !part.component.editable ? null : (
        <>
        {part.features.length === 0 && !draft ? (
          <p class="empty-hint">
            Pièce vide.
          </p>
        ) : null}
        {props.tabbed && (part.features.length > 12 || query) ? (
          <label class="part-filter">
            <Icon name="search" />
            <input
              type="search"
              placeholder="Filtrer les étapes"
              aria-label="Filtrer les étapes"
              value={query}
              onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === 'Escape') setQuery('');
              }}
            />
          </label>
        ) : null}
        <ol class={`feature-list history-list${kidsOf.size ? ' has-steps' : ''}`} ref={list} aria-label={`Étapes de construction de ${part.name}`}>
          {active === 0 && part.features.length > 0 && !foldHistory ? [draftRow, rollbackMarker] : null}
          {part.features.flatMap((f, index) => {
            if (foldHistory && f.id !== shownId) return [];
            if (nestedIn.has(f.id)) return [];
            const kids = kidsOf.get(f.id) ?? [];
            if (q && ![f, ...kids.map((k) => k.feature)].some((x) => foldText(`${x.name} ${featureSummary(x)}`).includes(q))) return [];
            const open = kids.length > 0 && (openSteps.has(f.id) || kids.some((k) => mustShow(k.feature, k.index)));
            const row = stepRow(f, index, kids.length ? { open, kids } : null);
            if (foldHistory) return [row];
            return index === active - 1 && active < part.features.length ? [row, draftRow, rollbackMarker] : [row];
          })}
          {active === part.features.length || foldHistory ? draftRow : null}
          {active === part.features.length && part.features.length > 0 && !foldHistory ? rollbackMarker : null}
        </ol>
        {featureMenu && menuFeature ? (
          <PartMenu
            key={featureMenu.id}
            x={featureMenu.x}
            y={featureMenu.y}
            label={`Actions sur « ${menuFeature.name} »`}
            onClose={() => setFeatureMenu(null)}
            items={[
              ...(menuFeature.type !== 'imported-solid' ? [{ icon: 'edit', label: 'Modifier', action: () => c.editFeature(menuFeature.id) }] : []),
              { icon: 'rename', label: 'Renommer', shortcut: 'F2', action: () => setRenaming(menuFeature.id) },
              ...(menuFeature.type === 'sketch'
                ? [
                    { icon: 'swap', label: 'Changer le support', action: () => c.repairSketch(menuFeature.id) },
                    { sep: true, icon: 'copy', label: 'Copier', shortcut: 'Ctrl+C', action: () => c.copySketch(menuFeature.id) },
                  ]
                : []),
              ...(clipboard ? [{ sep: menuFeature.type !== 'sketch', icon: 'import', label: `Coller « ${clipboard} »`, shortcut: 'Ctrl+V', action: () => c.pasteSketch() }] : []),
              ...(menuFeature.type === 'sketch' || menuFeature.type === 'image' || menuFeature.type === 'plane' || menuFeature.type === 'axis'
                ? [{ sep: true, icon: menuFeature.visible !== false ? 'eye-off' : 'eye', label: menuFeature.visible !== false ? 'Masquer' : 'Afficher', action: () => c.toggleSketchVisible(menuFeature.id) }]
                : []),
              { sep: true, icon: 'trash', label: 'Supprimer', action: () => c.deleteFeature(menuFeature.id) },
            ]}
          />
        ) : null}
        </>
        )}
      </div>
    </section>
  );
}

/** Largeur du volet choisie à la poignée (écran large), gardée d'une session à l'autre. */
const WIDTH_KEY = 'vibecad.leftWidth';
const WIDTH_MIN = 240;
const WIDTH_MAX = 560;
function readWidth(): number | null {
  try {
    const v = Number(localStorage.getItem(WIDTH_KEY));
    return v >= WIDTH_MIN && v <= WIDTH_MAX ? v : null;
  } catch {
    return null;
  }
}

function WidthHandle() {
  const ref = useRef<HTMLDivElement>(null);
  const apply = (w: number | null) => {
    const main = ref.current?.closest<HTMLElement>('.main');
    if (!main) return;
    if (w === null) main.style.removeProperty('--left-width');
    else main.style.setProperty('--left-width', `${w}px`);
    // La vue recentre son cadrage sur la zone libre.
    window.dispatchEvent(new Event('resize'));
  };
  const store = (w: number | null) => {
    try {
      if (w === null) localStorage.removeItem(WIDTH_KEY);
      else localStorage.setItem(WIDTH_KEY, String(w));
    } catch {
      /* stockage indisponible : la largeur vaut pour la session */
    }
  };
  useLayoutEffect(() => apply(readWidth()), []);
  return (
    <div
      ref={ref}
      class="panel-width-resize"
      role="separator"
      aria-orientation="vertical"
      title="Glisser pour ajuster la largeur du volet (double-clic : largeur par défaut)"
      onPointerDown={(e) => {
        const handle = e.currentTarget as HTMLElement;
        const panel = handle.parentElement;
        if (!panel) return;
        e.preventDefault();
        handle.setPointerCapture(e.pointerId);
        const left = panel.getBoundingClientRect().left;
        let width: number | null = null;
        const onMove = (ev: PointerEvent) => {
          width = Math.round(Math.max(WIDTH_MIN, Math.min(ev.clientX - left, WIDTH_MAX, window.innerWidth * 0.45)));
          apply(width);
        };
        const onUp = () => {
          handle.removeEventListener('pointermove', onMove);
          handle.removeEventListener('pointerup', onUp);
          handle.removeEventListener('pointercancel', onUp);
          if (width !== null) store(width);
        };
        handle.addEventListener('pointermove', onMove);
        handle.addEventListener('pointerup', onUp);
        handle.addEventListener('pointercancel', onUp);
      }}
      onDblClick={() => {
        store(null);
        apply(null);
      }}
    />
  );
}

interface PanelTab<T extends string> {
  id: T;
  label: string;
  count: number;
  /** Un élément de l'onglet a un défaut : pastille rouge et son explication. */
  issue?: string;
}

/** Rangée d'onglets du volet : un seul à la fois, sur toute la hauteur. */
function PanelTabs<T extends string>(props: { tabs: PanelTab<T>[]; current: T; onChoose: (id: T) => void }) {
  const { tabs, current } = props;
  return (
    <div
      class="left-tabs"
      role="tablist"
      aria-label="Volet"
      onKeyDown={(e) => {
        const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
        if (!step) return;
        e.preventDefault();
        const i = tabs.findIndex((t) => t.id === current);
        const next = tabs[(i + step + tabs.length) % tabs.length]!;
        props.onChoose(next.id);
        (e.currentTarget as HTMLElement).querySelector<HTMLElement>(`#left-tab-${next.id}`)?.focus();
      }}
    >
      {tabs.map((t) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          id={`left-tab-${t.id}`}
          class="left-tab"
          aria-selected={current === t.id}
          tabIndex={current === t.id ? 0 : -1}
          title={t.issue}
          onClick={() => props.onChoose(t.id)}
        >
          {t.label}
          {t.count ? <span class="count">{t.count}</span> : null}
          {t.issue ? (
            <span class="part-issue is-error">
              <span class="visually-hidden">{t.issue}</span>
            </span>
          ) : null}
        </button>
      ))}
    </div>
  );
}

type LeftTab = 'parts' | 'history' | 'parameters';
/** Onglet du volet (gardé d'un atelier à l'autre, le volet étant recréé). */
let leftTab: LeftTab = 'parts';

/** Volet de l'atelier Pièces : Pièces, Historique, Paramètres. */
function ModelTabs(props: { canParameters: boolean }) {
  const [tab, setTab] = useState<LeftTab>(leftTab);
  const partCount = useAppState((s) => s.doc.parts.length);
  const paramCount = useAppState((s) => s.doc.parameters?.length ?? 0);
  const tabs: PanelTab<LeftTab>[] = [
    { id: 'parts', label: 'Pièces', count: partCount > 1 ? partCount : 0 },
    { id: 'history', label: 'Historique', count: 0 },
    ...(props.canParameters ? [{ id: 'parameters' as const, label: 'Paramètres', count: paramCount }] : []),
  ];
  const current = tabs.some((t) => t.id === tab) ? tab : 'parts';
  return (
    <>
      <PanelTabs
        tabs={tabs}
        current={current}
        onChoose={(id) => {
          leftTab = id;
          setTab(id);
        }}
      />
      {current === 'parts' ? <PartsSection tabbed /> : current === 'history' ? <HistorySection tabbed /> : <ParametersSection tabbed />}
    </>
  );
}

type AssemblyTab = 'parts' | 'joints' | 'fasteners';
let assemblyTab: AssemblyTab = 'parts';
/** Onglet qui liste un élément choisi ; null : l'onglet ouvert reste (une pièce filtre les liaisons). */
const tabOfSelection = (kind: string | undefined): AssemblyTab | null => (kind === 'joint' || kind === 'coupling' ? 'joints' : kind === 'fasteners' ? 'fasteners' : null);

/** Volet de l'atelier Assembler : Pièces, Liaisons (et couplages), Visserie. */
function AssemblyTabs() {
  const c = useController();
  const data = useAppState(
    (s) => {
      const a = s.doc.assembly;
      return {
        parts: s.doc.parts.length,
        joints: (a?.joints.length ?? 0) + (a?.couplings?.length ?? 0),
        fasteners: a?.fasteners?.length ?? 0,
        // À l’ouverture d’un projet, les pièces ne sont pas encore calculées : pas de fausse alerte.
        jointIssues: (s.opening || s.calcStopped ? 0 : (c.assemblyPlacement()?.issues.size ?? 0)) + (a?.couplings ?? []).filter((k) => couplingProblem(a!, k)).length,
        fastenerIssues: s.opening || s.calcStopped ? 0 : (c.fastenerPlacement()?.issues.size ?? 0),
      };
    },
    (a, b) => JSON.stringify(a) === JSON.stringify(b),
  );
  const sel = useAppState((s) => s.assemblySelection);
  const [tab, setTab] = useState<AssemblyTab>(assemblyTab);
  const choose = (id: AssemblyTab) => {
    assemblyTab = id;
    setTab(id);
  };
  // Liaison ou vis choisie dans la vue, ou tout juste créée : son onglet s'ouvre.
  useEffect(() => {
    const wanted = tabOfSelection(sel?.kind);
    if (wanted && wanted !== assemblyTab) choose(wanted);
  }, [sel]);
  const plural = (n: number, what: string) => (n ? `${n} ${what}${n > 1 ? 's' : ''} en défaut` : undefined);
  const tabs: PanelTab<AssemblyTab>[] = [
    { id: 'parts', label: 'Pièces', count: data.parts > 1 ? data.parts : 0 },
    { id: 'joints', label: 'Liaisons', count: data.joints, issue: plural(data.jointIssues, 'liaison') },
    { id: 'fasteners', label: 'Visserie', count: data.fasteners, issue: plural(data.fastenerIssues, 'élément') },
  ];
  return (
    <>
      <PanelTabs tabs={tabs} current={tab} onChoose={choose} />
      {tab === 'parts' ? <PartsSection tabbed /> : tab === 'joints' ? <JointsSection /> : <FastenerSection />}
      <AssemblyChecks />
    </>
  );
}

/**
 * Onglets du projet : le projet entier, puis chaque ensemble ouvert à part (liste et vue limitées à
 * lui ; dans l'onglet Assemblage, l'ensemble ouvert). Absents tant qu'aucun ensemble n'est ouvert.
 */
function EnsembleTabs() {
  const c = useController();
  const tabs = useAppState((s) => s.ensembleTabs);
  const current = useAppState((s) => s.ensembleTab);
  const doc = useAppState((s) => s.doc);
  const names = useMemo(() => new Map(subassemblyList(doc).map((e) => [e.id, e.name])), [doc]);
  const shown = tabs.filter((id) => names.has(id));
  if (shown.length === 0) return null;
  return (
    <div class="ensemble-tabs" role="tablist" aria-label="Onglets du projet">
      <button type="button" role="tab" id="ensemble-tab-project" class={`ensemble-tab${current === null ? ' is-active' : ''}`} aria-selected={current === null} onClick={() => c.showEnsembleTab(null)}>
        <Icon name="part" />
        <span class="name">Projet</span>
      </button>
      {shown.map((id) => (
        <span key={id} class={`ensemble-tab${current === id ? ' is-active' : ''}`}>
          <button type="button" role="tab" class="ensemble-tab-open" aria-selected={current === id} title={names.get(id)} onClick={() => c.showEnsembleTab(id)}>
            <Icon name="group" />
            <span class="name">{names.get(id)}</span>
          </button>
          <button type="button" class="ensemble-tab-close" aria-label={`Fermer l’onglet « ${names.get(id)} »`} title="Fermer l’onglet" onClick={() => c.closeEnsembleTab(id)}>
            <Icon name="close" />
          </button>
        </span>
      ))}
    </div>
  );
}

export function LeftPanel() {
  const workspace = useAppState((s) => s.workspace);
  const canParameters = useAppState((s) => allows(s.level, 'parameters'));
  return (
    <aside class="panel left-panel" aria-label={workspace === 'assembly' ? 'Assemblage' : workspace === 'simulation' ? 'Simulation' : workspace === 'render' ? 'Rendu' : workspace === 'versions' ? 'Versions' : 'Pièces et historique'}>
      <WidthHandle />
      {workspace === 'assembly' || workspace === 'parts' ? <EnsembleTabs /> : null}
      {workspace === 'assembly' ? (
        <AssemblyTabs />
      ) : workspace === 'fabrication' ? (
        <FabricationSection />
      ) : workspace === 'simulation' ? (
        <SimulationSection />
      ) : workspace === 'render' ? (
        <RenderSection />
      ) : workspace === 'versions' ? (
        <VersionsSection />
      ) : (
        <ModelTabs canParameters={canParameters} />
      )}
    </aside>
  );
}
