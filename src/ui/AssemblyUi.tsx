/**
 * Mode Assembler de l'onglet Conception : outils (insérer, liaison), liste des
 * liaisons, réglages de la liaison choisie (type, curseurs, limites). Voir docs/assemblage.md.
 */
import type { Workspace } from '../app/state';
import type { Availability } from '../app/availability';
import { allows } from '../app/levels';
import { useEffect, useRef, useState } from 'preact/hooks';
import { clampToLimits, JOINT_ISSUE_MESSAGES, jointFreedoms } from '../app/assembly';
import { fixedInstanceId, JOINT_EXPLANATIONS, JOINT_LABELS } from '../domain/document';
import type { AssemblyJoint, JointKind } from '../domain/model';
import { formatLength, formatNumber, readNumber } from '../domain/units';
import { useAppState, useController } from './context';
import { Button, Callout, IconButton, ToolButton } from './components/controls';
import { NumberInput } from './components/number-input';
import { Icon } from './icons';
import { FastenerList, FastenerMenu, FastenerModePanel, FastenerPanel } from './FastenerUi';
import { CouplingList, CouplingPanel } from './CouplingUi';
import { ToolGroup, type SectorTool } from './ToolSectors';
import { MaterialsToggle } from './MaterialsUi';
import { subassemblyContains, subassemblyContent, subassemblyList } from '../domain/subassemblies';

/**
 * Onglets des ateliers « Pièces / Assemblage / Fabrication / Simulation », dans un bandeau sous la
 * barre d'outils ; grisés pendant une opération (esquisse, étape en cours…).
 */
/**
 * Onglets : Conception (pièces et assemblage, une seule scène), Fabrication, Simulation. Conception
 * a deux modes, Modéliser et Assembler : même vue, même arbre, autre jeu d'outils.
 */
export function WorkspaceTabs() {
  const c = useController();
  const workspace = useAppState((s) => s.workspace);
  const assembly = useAppState((s) => allows(s.level, 'workspace:assembly'));
  const simulation = useAppState((s) => allows(s.level, 'workspace:simulation'));
  const versions = useAppState((s) => allows(s.level, 'versions'));
  const render = useAppState((s) => allows(s.level, 'workspace:render'));
  const busy = useAppState((s) => !['model', 'joint', 'fastener', 'pick-fab-face', 'pick-sim-face'].includes(s.mode.kind));
  const tab = (id: Workspace, label: string, icon: string, title: string) => (
    <button
      key={id}
      type="button"
      role="tab"
      id={`tab-${id}`}
      aria-selected={workspace === id}
      disabled={busy && workspace !== id}
      title={busy && workspace !== id ? `${label} : ${title} — terminez d’abord l’opération en cours` : `${label} : ${title}`}
      onClick={() => c.setWorkspace(id)}
    >
      <Icon name={icon} />
      {/* Icône seule dans la barre : le nom reste lu (lecteurs d'écran) et en infobulle. */}
      <span class="visually-hidden">{label}</span>
    </button>
  );
  const design = workspace === 'parts' || workspace === 'assembly';
  return (
    <nav class="workspace-bar" aria-label="Ateliers">
      <div class="workspace-tabs" role="tablist" aria-label="Espace de travail">
        <div class={`design-tabs${design ? ' is-current' : ''}`} id="tab-design" role="group" aria-label="Conception">
          {tab('parts', 'Modéliser', 'part', 'Conception — esquisses et étapes de la pièce active')}
          {assembly ? tab('assembly', 'Assembler', 'pivot', 'Conception — placer les pièces, les relier, les faire bouger') : null}
        </div>
        {tab('fabrication', 'Fabrication', 'print3d', 'Préparer l’impression 3D et la découpe laser')}
        {simulation ? tab('simulation', 'Simulation', 'simulate', 'Voir comment une pièce se déforme sous une charge') : null}
        {render ? tab('render', 'Rendu', 'render', 'Lumière, sol et fond de la scène ; images et vidéos') : null}
        {versions ? tab('versions', 'Versions', 'branch', 'Ce qui a changé dans le projet, version par version et pièce par pièce') : null}
      </div>
    </nav>
  );
}

function InsertMenu() {
  const c = useController();
  const parts = useAppState(
    (s) => s.doc.parts.map((p) => ({ id: p.id, name: p.name, color: p.color, ok: (s.display[p.id]?.result.analysis?.solidCount ?? 0) > 0 })),
    (a, b) => JSON.stringify(a) === JSON.stringify(b),
  );
  const canBlocks = useAppState((s) => allows(s.level, 'assembly:subassemblies'));
  // Sous-assemblages insérables : pas celui qu'on modifie, ni un bloc qui le contient.
  const blocks = useAppState(
    (s) => {
      if (!allows(s.level, 'assembly:subassemblies')) return [];
      const editing = s.doc.editingSubassembly;
      return subassemblyList(s.doc)
        .filter((x) => !editing || !subassemblyContains(s.doc, x.id, editing))
        .map((x) => ({ id: x.id, name: x.name, empty: x.instances.length === 0 }));
    },
    (a, b) => JSON.stringify(a) === JSON.stringify(b),
  );
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    root.current?.querySelector<HTMLButtonElement>('.menu-item')?.focus();
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open]);
  return (
    <div class="anchor" ref={root}>
      <button type="button" id="as-insert" class="tool-btn" aria-haspopup="menu" aria-expanded={open} title="Insérer une pièce du projet dans l’assemblage" onClick={() => setOpen(!open)}>
        <Icon name="part" />
        <span>
          Insérer <span aria-hidden="true">▾</span>
        </span>
      </button>
      {open ? (
        <div class="menu" role="menu" aria-label="Pièces à insérer" onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}>
          {parts.map((p) => (
            <button
              key={p.id}
              type="button"
              role="menuitem"
              class="menu-item"
              aria-disabled={p.ok ? undefined : 'true'}
              title={p.ok ? undefined : 'Cette pièce n’a pas encore de volume.'}
              onClick={() => {
                setOpen(false);
                c.insertInstance(p.id);
              }}
            >
              <span class="color-swatch" style={{ background: p.color, width: '16px', height: '16px' }} />
              <span>{p.name}</span>
              {!p.ok ? <span class="shortcut">sans volume</span> : null}
            </button>
          ))}
          {canBlocks ? <div class="menu-sep" role="separator" /> : null}
          {blocks.map((b) => (
            <button
              key={b.id}
              type="button"
              role="menuitem"
              class="menu-item"
              aria-disabled={b.empty ? 'true' : undefined}
              title={b.empty ? 'Ce sous-assemblage est vide.' : 'Inséré comme un bloc rigide'}
              onClick={() => {
                setOpen(false);
                c.insertSubassembly(b.id);
              }}
            >
              <Icon name="explode" />
              <span>Sous-assemblage : {b.name}</span>
              {b.empty ? <span class="shortcut">vide</span> : null}
            </button>
          ))}
          {canBlocks ? (
            <button
              type="button"
              role="menuitem"
              class="menu-item"
              title="Les pièces et l’assemblage d’un autre projet deviennent un sous-assemblage de celui-ci"
              onClick={() => {
                setOpen(false);
                void c.importSubassemblyFile();
              }}
            >
              <Icon name="import" />
              <span>Importer un projet comme sous-assemblage…</span>
            </button>
          ) : null}
          <div class="menu-sep" role="separator" />
          <button
            type="button"
            role="menuitem"
            id="as-insert-component"
            class="menu-item"
            title="Roulements, moteurs, poulies… d’une bibliothèque de composants : ajoutés au projet puis insérés"
            onClick={() => {
              setOpen(false);
              c.openComponents();
            }}
          >
            <Icon name="import" />
            <span>Composant d’une bibliothèque…</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}

/** Résultat de la recherche de collisions (quand elle est activée). */
function CollisionReport() {
  const ctl = useController();
  const data = useAppState(
    (s) =>
      s.collisionCheck
        ? {
            ready: !!s.collisions,
            items: (() => {
              // Pièces dépliées : celles d'un sous-assemblage sont nommées « Bloc › Pièce ».
              const names = new Map(ctl.assemblyLeaves().map((l) => [l.key, l.name]));
              return (s.collisions?.items ?? []).map((c) => ({ a: names.get(c.a) ?? '?', b: names.get(c.b) ?? '?', volume: c.volume }));
            })(),
          }
        : null,
    (a, b) => JSON.stringify(a) === JSON.stringify(b),
  );
  if (!data) return null;
  if (!data.ready) return <p class="field-help">Recherche des collisions…</p>;
  if (data.items.length === 0) return <Callout kind="success">Aucune collision.</Callout>;
  return (
    <Callout kind="error">
      <p>
        <strong>
          {data.items.length} collision{data.items.length > 1 ? 's' : ''}
        </strong>{' '}
        (en rouge dans la vue) :
      </p>
      <ul class="collision-list">
        {data.items.map((c, i) => (
          <li key={i}>
            « {c.a} » et « {c.b} » : {formatNumber(c.volume, 1)} mm³ en commun
          </li>
        ))}
      </ul>
    </Callout>
  );
}

/** Outils de l'assemblage (barre d'outils et menu rond), par groupe. */
export function useAssemblyTools() {
  const c = useController();
  const s = useAppState(
    (st) => ({
      joint: st.mode.kind === 'joint',
      fastener: st.mode.kind === 'fastener',
      hand: st.assemblyHand,
      collisions: st.collisionCheck,
      exploded: st.explode > 0,
      measure: st.mode.kind === 'measure',
      count: st.doc.assembly?.instances.length ?? 0,
      sel: st.assemblySelection,
    }),
    (a, b) => JSON.stringify(a) === JSON.stringify(b),
  );
  const atLeast = (n: number, reason: string): Availability => (s.count >= n ? { ok: true } : { ok: false, reason });
  const tool = (t: Omit<SectorTool, 'menuId' | 'id'> & { id?: string }): SectorTool => ({ id: t.id ?? `as-${t.key}`, menuId: `as-menu-${t.key}`, ...t });
  // Insérer et Visserie : listes déroulantes de la barre (le menu rond les ouvre).
  const openMenu = (id: string) => () => requestAnimationFrame(() => document.getElementById(id)?.click());
  return {
    insert: tool({ key: 'insert', icon: 'part', label: 'Insérer', hint: 'Insérer une pièce du projet dans l’assemblage', main: true, onClick: openMenu('as-insert') }),
    fastener: tool({
      key: 'fastener',
      icon: 'screw',
      label: 'Visserie',
      hint: 'Poser des vis, écrous, rondelles et inserts dans les trous des pièces',
      pressed: s.fastener,
      availability: atLeast(1, 'Insérez d’abord une pièce percée.'),
      main: true,
      onClick: s.fastener ? () => c.cancelFastener() : openMenu('as-fastener'),
    }),
    hand: tool({
      key: 'hand',
      icon: 'hand',
      label: 'Main',
      hint: 'Main : attraper une pièce et la faire bouger à la souris, selon sa liaison (tourner, glisser, pencher)',
      pressed: s.hand,
      main: true,
      onClick: () => c.toggleAssemblyHand(),
    }),
    joint: tool({
      key: 'joint',
      icon: 'pivot',
      label: 'Liaison',
      hint: 'Relier deux pièces : cliquez un repère sur la pièce qui bouge, puis sur la pièce de référence',
      pressed: s.joint,
      availability: atLeast(2, 'Insérez d’abord au moins deux pièces.'),
      main: true,
      onClick: () => {
        c.toggleAssemblyHand(false);
        if (s.joint) c.cancelJoint();
        else c.startJoint();
      },
    }),
    measure: tool({
      key: 'measure',
      icon: 'measure',
      label: 'Mesurer',
      hint: 'Mesurer une arête, une face, ou la distance entre deux éléments de l’assemblage',
      pressed: s.measure,
      availability: atLeast(1, 'L’assemblage est vide.'),
      main: true,
      onClick: () => (s.measure ? c.exitMeasure() : c.startMeasure()),
    }),
    collisions: tool({
      key: 'collisions',
      icon: 'collision',
      label: 'Collisions',
      hint: 'Collisions : signaler en rouge les pièces qui se rentrent dedans (un simple contact n’est pas une collision)',
      pressed: s.collisions,
      availability: atLeast(2, 'Insérez d’abord au moins deux pièces.'),
      main: true,
      onClick: () => c.toggleCollisions(),
    }),
    explode: tool({
      key: 'explode',
      icon: 'explode',
      label: 'Éclater',
      hint: 'Vue éclatée : écarter les pièces pour voir comment elles s’emboîtent (le projet ne change pas)',
      pressed: s.exploded,
      availability: atLeast(2, 'Insérez d’abord au moins deux pièces.'),
      main: true,
      onClick: () => c.setExplode(s.exploded ? 0 : 0.6),
    }),
    remove: tool({
      key: 'delete',
      icon: 'trash',
      label: 'Supprimer',
      shortcut: 'Suppr',
      availability: s.sel ? { ok: true } : { ok: false, reason: 'Sélectionnez une pièce insérée, une liaison ou de la visserie.' },
      main: true,
      onClick: () =>
        s.sel?.kind === 'joint'
          ? c.removeJoint(s.sel.id)
          : s.sel?.kind === 'fasteners'
            ? c.removeFasteners(s.sel.ids)
            : s.sel?.kind === 'coupling'
              ? c.removeCoupling(s.sel.id)
              : s.sel
                ? c.removeInstance(s.sel.id)
                : undefined,
    }),
    export: tool({
      key: 'export',
      icon: 'export',
      label: 'Exporter',
      hint: 'Exporter l’assemblage : STEP (FreeCAD), 3MF (impression 3D) ou GLB (3D pour le web, visserie comprise)',
      availability: atLeast(1, 'L’assemblage est vide.'),
      main: true,
      onClick: () => c.showExportDialog(),
    }),
  };
}

function Tool({ t, noId = false }: { t: SectorTool; noId?: boolean }) {
  return <ToolButton id={noId ? undefined : t.id} icon={t.icon} label={t.label} hint={t.hint} shortcut={t.shortcut} pressed={t.pressed} availability={t.availability} onClick={t.onClick} />;
}

export function AssemblyTools() {
  const t = useAssemblyTools();
  return (
    <>
      <ToolGroup name="Insérer">
        <InsertMenu />
        <FastenerMenu />
      </ToolGroup>
      <ToolGroup name="Assembler">
        <Tool t={t.hand} />
        <Tool t={t.joint} />
      </ToolGroup>
      <ToolGroup name="Vérifier">
        <Tool t={t.measure} />
        <Tool t={t.collisions} />
        <Tool t={t.explode} />
      </ToolGroup>
      <ToolGroup name="Modifier">
        <Tool t={t.remove} noId />
      </ToolGroup>
      <ToolGroup name="Exporter">
        <Tool t={t.export} />
      </ToolGroup>
      <ToolGroup name="Afficher">
        <MaterialsToggle id="as-materials" />
      </ToolGroup>
    </>
  );
}

/** Écartement de la vue éclatée (visible tant qu'elle est active). */
function ExplodeSlider() {
  const c = useController();
  const explode = useAppState((s) => s.explode);
  if (explode <= 0) return null;
  return (
    <div class="field explode-field">
      <label class="field-label" for="as-explode-amount">
        Vue éclatée : écartement
      </label>
      <input id="as-explode-amount" type="range" min={0.1} max={2} step={0.05} value={explode} onInput={(e) => c.setExplode(Number((e.target as HTMLInputElement).value))} />
      <Button small icon="close" onClick={() => c.setExplode(0)}>
        Rassembler
      </Button>
    </div>
  );
}

let jointsFolded = false;

/** Panneau de gauche : pièces insérées (la première est fixe) et liaisons. */
export function AssemblySection() {
  const c = useController();
  const data = useAppState(
    (s) => {
      const a = s.doc.assembly ?? { instances: [], joints: [] };
      const placement = c.assemblyPlacement();
      return {
        count: a.instances.length,
        joints: a.joints.map((j) => ({
          id: j.id,
          name: j.name,
          kind: j.kind,
          moving: a.instances.find((i) => i.id === j.moving.instanceId)?.name ?? '?',
          base: a.instances.find((i) => i.id === j.base.instanceId)?.name ?? '?',
          ends: [j.moving.instanceId, j.base.instanceId],
          issue: placement?.issues.get(j.id) ?? null,
        })),
        sel: s.assemblySelection,
        names: Object.fromEntries(a.instances.map((i) => [i.id, i.name])) as Record<string, string>,
      };
    },
    (a, b) => JSON.stringify(a) === JSON.stringify(b),
  );
  const [, refresh] = useState(0);
  const issues = data.joints.filter((j) => j.issue).length;
  /**
   * Pièce choisie : la liste se limite à ses liaisons. Elle le reste quand on choisit l'une d'elles
   * (la liste ne saute pas sous le pointeur), jusqu'à une autre sélection.
   */
  const [focus, setFocus] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const sel = data.sel;
  const selKey = sel ? `${sel.kind}:${'id' in sel ? sel.id : ''}` : '';
  useEffect(() => {
    if (sel?.kind === 'instance') {
      if (sel.id !== focus) setShowAll(false);
      setFocus(sel.id);
    } else if (sel?.kind === 'joint' && focus && data.joints.find((j) => j.id === sel.id)?.ends.includes(focus)) {
      /* liaison de la pièce suivie : le filtre reste */
    } else setFocus(null);
  }, [selKey]);
  const focusName = focus ? data.names[focus] : undefined;
  const filtered = focusName !== undefined && !showAll;
  const joints = filtered ? data.joints.filter((j) => j.ends.includes(focus!)) : data.joints;
  // Les pièces et ensembles sont dans l'arbre « Pièces » au-dessus : ici, l'outillage du niveau ouvert.
  return (
    <section class="panel-section grow asm-section" aria-label="Liaisons et visserie">
      <div class="panel-body">
        {data.count === 0 ? <p class="empty-hint">Assemblage vide. La première pièce insérée est fixe.</p> : null}
        <ExplodeSlider />
        <CollisionReport />
        {data.joints.length > 0 ? (
          <div class="asm-joints-head">
            <button
              type="button"
              class="list-title asm-joints-toggle"
              aria-expanded={!jointsFolded}
              onClick={() => {
                jointsFolded = !jointsFolded;
                refresh((n) => n + 1);
              }}
            >
              <Icon name={jointsFolded ? 'chevron-right' : 'chevron-down'} class="asm-chevron" />
              Liaisons
              <span class="count">{filtered ? `${joints.length} / ${data.joints.length}` : data.joints.length}</span>
              {issues > 0 ? <span class="status-badge status-error">{issues} souci{issues > 1 ? 's' : ''}</span> : null}
            </button>
            <IconButton id="joints-set-zero" icon="target" small label="Prendre la pose actuelle comme zéro (position de référence du mode Modéliser)" onClick={() => c.setAllJointsZero()} />
            <IconButton id="joints-reset" icon="joints-zero" small label="Remettre toutes les liaisons à zéro" onClick={() => c.resetJoints()} />
          </div>
        ) : null}
        {data.joints.length > 0 && !jointsFolded && focusName !== undefined ? (
          <div class="asm-filter">
            <span class="asm-filter-name" title={focusName}>
              {filtered ? focusName : 'Toutes les liaisons'}
            </span>
            <button type="button" class="tl-link" onClick={() => setShowAll(!showAll)}>
              {filtered ? 'Tout afficher' : `Seulement « ${focusName} »`}
            </button>
          </div>
        ) : null}
        {filtered && joints.length === 0 && !jointsFolded ? <p class="empty-hint">Aucune liaison.</p> : null}
        {jointsFolded ? null : (
          <ul class="feature-list asm-list joint-list" aria-label="Liaisons de l’assemblage">
            {joints.map((j) => (
              <li key={j.id} onMouseEnter={() => c.setHoverJoint(j.id)} onMouseLeave={() => c.setHoverJoint(null)} onFocusIn={() => c.setHoverJoint(j.id)} onFocusOut={() => c.setHoverJoint(null)}>
                <div class={`feature-row asm-row${data.sel?.kind === 'joint' && data.sel.id === j.id ? ' is-selected' : ''}`}>
                  <button
                    type="button"
                    class="feature-main"
                    aria-pressed={data.sel?.kind === 'joint' && data.sel.id === j.id}
                    title={`${j.name} · ${JOINT_LABELS[j.kind]} : ${j.moving} → ${j.base}\n${JOINT_EXPLANATIONS[j.kind]}`}
                    onClick={() => c.selectInAssembly({ kind: 'joint', id: j.id })}
                  >
                    <Icon name={`joint-${j.kind}`} class="feature-icon" />
                    <span class="feature-texts">
                      {/* Le nom reste : les couplages désignent les liaisons par lui. Le type est dit par l'icône. */}
                      <span class="name">
                        {j.name}
                        <span class="visually-hidden"> · {JOINT_LABELS[j.kind]} : </span>
                      </span>
                      <span class="status-line">
                        {j.issue ? <span class="status-badge status-error">Souci</span> : null}
                        <span class="summary">
                          {j.moving} → {j.base}
                        </span>
                      </span>
                    </span>
                  </button>
                  <span class="row-actions">
                    <IconButton icon="trash" small label={`Supprimer « ${j.name} »`} onClick={() => c.removeJoint(j.id)} />
                  </span>
                </div>
                {j.issue ? <div class="feature-issue error">{JOINT_ISSUE_MESSAGES[j.issue]}</div> : null}
              </li>
            ))}
          </ul>
        )}
        <CouplingList />
        <FastenerList />
      </div>
    </section>
  );
}

/** Curseur + champ exact pour un mouvement libre d'une liaison. */
function MotionField(props: {
  id: string;
  label: string;
  unit: 'mm' | '°';
  value: number;
  limits: [number, number] | undefined;
  range: [number, number];
  onLive: (v: number) => void;
  onCommit: () => void;
  onExact: (v: number) => void;
}) {
  const [lo, hi] = props.limits ?? props.range;
  const [text, setText] = useState(formatNumber(props.value, 2));
  useEffect(() => setText(formatNumber(props.value, 2)), [props.value]);
  const fmt = (v: number) => (props.unit === '°' ? `${formatNumber(v, 1)}°` : formatLength(v));
  return (
    <div class="field motion-field">
      <label class="field-label" for={props.id}>
        {props.label} : <strong>{fmt(props.value)}</strong>
      </label>
      <input
        id={props.id}
        type="range"
        min={Math.min(lo, hi)}
        max={Math.max(lo, hi)}
        step={props.unit === '°' ? 1 : 0.5}
        value={props.value}
        aria-valuetext={fmt(props.value)}
        onInput={(e) => props.onLive(Number((e.target as HTMLInputElement).value))}
        onChange={() => props.onCommit()}
      />
      <NumberInput
        value={text}
        unit={props.unit}
        min={-100000}
        ariaLabel={`${props.label} exact`}
        onInput={(t) => {
          setText(t);
          const v = readNumber(t);
          if (v !== null) props.onExact(clampToLimits(v, props.limits));
        }}
      />
    </div>
  );
}

function LimitsField(props: { label: string; unit: string; limits: [number, number] | undefined; fallback: [number, number]; onChange: (l: [number, number] | undefined) => void }) {
  const on = !!props.limits;
  const [a, b] = props.limits ?? props.fallback;
  return (
    <div class="field">
      <label class="checkbox-row">
        <input type="checkbox" checked={on} onChange={() => props.onChange(on ? undefined : props.fallback)} />
        <span>Limiter {props.label}</span>
      </label>
      {on ? (
        <div class="limits-row">
          <NumberInput value={formatNumber(a, 2)} unit={props.unit} min={-100000} ariaLabel={`${props.label} minimum`} onInput={(t) => { const v = readNumber(t); if (v !== null) props.onChange([v, b]); }} />
          <NumberInput value={formatNumber(b, 2)} unit={props.unit} min={-100000} ariaLabel={`${props.label} maximum`} onInput={(t) => { const v = readNumber(t); if (v !== null) props.onChange([a, v]); }} />
        </div>
      ) : null}
    </div>
  );
}

/** Nom de la liaison, modifiable sur place (Entrée valide, Échap annule). */
function JointName({ joint }: { joint: AssemblyJoint }) {
  const c = useController();
  const [text, setText] = useState(joint.name);
  useEffect(() => setText(joint.name), [joint.id, joint.name]);
  const done = () => {
    const t = text.trim();
    if (t && t !== joint.name) c.renameJoint(joint.id, t);
    else setText(joint.name);
  };
  return (
    <input
      class="title-input"
      aria-label="Nom de la liaison"
      title="Nom de la liaison (cliquez pour le modifier)"
      value={text}
      onInput={(e) => setText((e.target as HTMLInputElement).value)}
      onBlur={done}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        if (e.key === 'Escape') {
          setText(joint.name);
          (e.target as HTMLInputElement).blur();
        }
      }}
    />
  );
}

function JointPanel({ joint }: { joint: AssemblyJoint }) {
  const c = useController();
  const issue = useAppState(() => c.assemblyPlacement()?.issues.get(joint.id) ?? null);
  const animating = useAppState((s) => s.jointAnimation === joint.id);
  const free = jointFreedoms(joint.kind);
  const kinds: JointKind[] = ['fixed', 'revolute', 'slider', 'cylindrical', 'spherical', 'planar'];
  return (
    <>
      <div class="panel-title">
        <Icon name={`joint-${joint.kind}`} />
        <JointName joint={joint} />
      </div>
      <div class="panel-content">
      {issue ? <Callout kind="error">{JOINT_ISSUE_MESSAGES[issue]}</Callout> : null}
      <label class="checkbox-row">
        <input type="checkbox" checked={joint.flip} onChange={() => c.setJoint(joint.id, { flip: !joint.flip }, 'Retourner la pièce')} />
        <span>Retourner la pièce mobile (inverser le sens de son axe)</span>
      </label>
      {(free.angle && joint.kind !== 'spherical') || free.offset ? (
        <div class="joint-animate">
          <Button small icon={animating ? 'close' : 'play'} variant={animating ? 'default' : 'primary'} onClick={() => c.toggleJointAnimation(joint.id)}>
            {animating ? 'Arrêter' : 'Animer le mécanisme'}
          </Button>
          <Button small icon="target" disabled={animating} onClick={() => c.setJointZero(joint.id)}>
            Définir comme zéro
          </Button>
        </div>
      ) : null}
      <div class="field" role="group" aria-label="Type de liaison">
        <span class="field-label">Type de liaison</span>
        <div class="joint-kinds">
          {kinds.map((k) => (
            <button
              key={k}
              type="button"
              class="joint-kind"
              aria-pressed={joint.kind === k}
              title={`${JOINT_LABELS[k]} : ${JOINT_EXPLANATIONS[k]}`}
              onClick={() => c.setJoint(joint.id, { kind: k }, `Liaison : ${JOINT_LABELS[k]}`)}
            >
              <Icon name={`joint-${k}`} />
              <span>{JOINT_LABELS[k]}</span>
            </button>
          ))}
        </div>
        <p class="field-help joint-explanation">
          <strong>{JOINT_LABELS[joint.kind]}</strong> : {JOINT_EXPLANATIONS[joint.kind]}
        </p>
      </div>
      <MotionField
        id="joint-angle"
        label={free.angle ? 'Angle (rotation)' : 'Angle (fixe)'}
        unit="°"
        value={joint.angle}
        limits={joint.angleLimits}
        range={[-180, 180]}
        onLive={(angle) => c.setJointLive(joint.id, { angle: clampToLimits(angle, joint.angleLimits) })}
        onCommit={() => c.commitLive('Tourner la pièce')}
        onExact={(angle) => c.setJoint(joint.id, { angle }, 'Tourner la pièce')}
      />
      {free.tilt ? (
        <>
          <MotionField
            id="joint-tilt"
            label="Pencher (inclinaison)"
            unit="°"
            value={joint.tilt ?? 0}
            limits={[0, joint.tiltLimit ?? 180]}
            range={[0, joint.tiltLimit ?? 180]}
            onLive={(tilt) => c.setJointLive(joint.id, { tilt: Math.max(0, Math.min(tilt, joint.tiltLimit ?? 180)) })}
            onCommit={() => c.commitLive('Pencher la pièce')}
            onExact={(tilt) => c.setJoint(joint.id, { tilt }, 'Pencher la pièce')}
          />
          <MotionField
            id="joint-tilt-direction"
            label="Direction de l’inclinaison"
            unit="°"
            value={joint.tiltDirection ?? 0}
            limits={undefined}
            range={[-180, 180]}
            onLive={(tiltDirection) => c.setJointLive(joint.id, { tiltDirection })}
            onCommit={() => c.commitLive('Pencher la pièce')}
            onExact={(tiltDirection) => c.setJoint(joint.id, { tiltDirection }, 'Pencher la pièce')}
          />
        </>
      ) : null}
      {free.slide
        ? (['slideX', 'slideY'] as const).map((key) => (
            <MotionField
              key={key}
              id={`joint-${key === 'slideX' ? 'slide-x' : 'slide-y'}`}
              label={key === 'slideX' ? 'Glissement X (dans le plan)' : 'Glissement Y (dans le plan)'}
              unit="mm"
              value={joint[key] ?? 0}
              limits={undefined}
              range={[Math.min(-50, (joint[key] ?? 0) - 20), Math.max(50, (joint[key] ?? 0) + 20)]}
              onLive={(value) => c.setJointLive(joint.id, { [key]: value })}
              onCommit={() => c.commitLive('Faire glisser la pièce')}
              onExact={(value) => c.setJoint(joint.id, { [key]: value }, 'Faire glisser la pièce')}
            />
          ))
        : null}
      <MotionField
        id="joint-offset"
        label={free.offset ? 'Décalage (glissement)' : free.slide ? 'Écart au plan (fixe)' : 'Décalage (fixe)'}
        unit="mm"
        value={joint.offset}
        limits={joint.offsetLimits}
        range={[Math.min(-50, joint.offset - 20), Math.max(50, joint.offset + 20)]}
        onLive={(offset) => c.setJointLive(joint.id, { offset: clampToLimits(offset, joint.offsetLimits) })}
        onCommit={() => c.commitLive('Faire glisser la pièce')}
        onExact={(offset) => c.setJoint(joint.id, { offset }, 'Faire glisser la pièce')}
      />
      <details class="advanced">
        <summary>Limites du mouvement</summary>
        {free.angle ? (
          <LimitsField label="l’angle" unit="°" limits={joint.angleLimits} fallback={[0, 90]} onChange={(angleLimits) => c.setJoint(joint.id, { ...(angleLimits ? { angleLimits } : { angleLimits: undefined }) }, 'Limites de la liaison')} />
        ) : null}
        {free.offset ? (
          <LimitsField label="le décalage" unit="mm" limits={joint.offsetLimits} fallback={[0, 20]} onChange={(offsetLimits) => c.setJoint(joint.id, { ...(offsetLimits ? { offsetLimits } : { offsetLimits: undefined }) }, 'Limites de la liaison')} />
        ) : null}
        {free.tilt ? (
          <div class="field">
            <label class="checkbox-row">
              <input
                type="checkbox"
                checked={joint.tiltLimit !== undefined}
                onChange={() => c.setJoint(joint.id, { tiltLimit: joint.tiltLimit !== undefined ? undefined : 45 }, 'Limites de la liaison')}
              />
              <span>Limiter l’inclinaison</span>
            </label>
            {joint.tiltLimit !== undefined ? (
              <NumberInput
                value={formatNumber(joint.tiltLimit, 1)}
                unit="°"
                min={0}
                max={180}
                ariaLabel="Inclinaison maximale"
                onInput={(t) => {
                  const v = readNumber(t);
                  if (v !== null && v >= 0 && v <= 180) c.setJoint(joint.id, { tiltLimit: v, tilt: Math.min(joint.tilt ?? 0, v) }, 'Limites de la liaison');
                }}
              />
            ) : null}
          </div>
        ) : null}
        {!free.angle && !free.offset ? <p class="field-help">Liaison fixe : aucun mouvement.</p> : null}
      </details>
      </div>
      <div class="panel-actions">
        <Button variant="danger" icon="trash" onClick={() => c.removeJoint(joint.id)}>
          Supprimer la liaison
        </Button>
      </div>
    </>
  );
}

function InstancePanel({ id }: { id: string }) {
  const c = useController();
  const data = useAppState((s) => {
    const a = s.doc.assembly;
    const inst = a?.instances.find((i) => i.id === id);
    if (!inst) return null;
    const fixedId = fixedInstanceId(a);
    const held = !!c.assemblyPlacement()?.placedBy.has(id);
    // Bloc : ses liaisons internes qui bougent (réglables ici s'il est souple).
    const inner = inst.subassemblyId ? (subassemblyContent(s.doc, inst.subassemblyId)?.joints ?? []).filter((j) => j.kind !== 'fixed' && j.kind !== 'spherical') : [];
    return { inst, fixed: fixedId === id, noFixed: fixedId === null, held, inner };
  });
  if (!data) return null;
  const { inst, fixed, noFixed, held, inner } = data;
  const axis = (k: 'x' | 'y' | 'z') => (
    <label class="mini-field" key={k}>
    <span>{k.toUpperCase()}</span>
    <NumberInput
      value={formatNumber(inst.position[k], 2)}
      unit="mm"
      min={-100000}
      ariaLabel={`Position ${k.toUpperCase()}`}
      onInput={(t) => {
        const v = readNumber(t);
        if (v !== null) c.moveInstance(id, { ...inst.position, [k]: v });
      }}
    />
    </label>
  );
  const rot = inst.rotation ?? { x: 0, y: 0, z: 0 };
  const turn = (k: 'x' | 'y' | 'z') => (
    <label class="mini-field" key={`r${k}`}>
      <span>{k.toUpperCase()}</span>
      <NumberInput
        value={formatNumber(rot[k], 2)}
        unit="°"
        step={15}
        min={-100000}
        ariaLabel={`Rotation autour de ${k.toUpperCase()}`}
        onInput={(t) => {
          const v = readNumber(t);
          if (v !== null) c.rotateInstance(id, { ...rot, [k]: v });
        }}
      />
    </label>
  );
  return (
    <>
      <div class="panel-title">
        <Icon name="part" />
        <span>{inst.name}</span>
      </div>
      <div class="panel-content">
      {!inst.subassemblyId ? (
        <Button icon="edit" onClick={() => c.editInAssembly(id)}>
          Modifier dans l’assemblage
        </Button>
      ) : null}
      <div class="fixed-row">
        <p class="field-help">{fixed ? 'Pièce fixe' : held ? 'Placée par une liaison' : noFixed ? 'Pièce libre (aucune pièce fixe)' : 'Pièce libre'}</p>
        {fixed ? (
          <Button small icon="close" onClick={() => c.setFixedInstance(null)}>
            Ne plus fixer
          </Button>
        ) : (
          <Button small icon="target" onClick={() => c.setFixedInstance(id)}>
            Rendre fixe
          </Button>
        )}
      </div>
      {!held ? (
        <>
          <div class="field">
            <span class="field-label">Position (X, Y, Z)</span>
            <div class="limits-row three">{(['x', 'y', 'z'] as const).map(axis)}</div>
          </div>
          <div class="field">
            <span class="field-label">Orientation (autour de X, Y, Z)</span>
            <div class="limits-row three">{(['x', 'y', 'z'] as const).map(turn)}</div>
            <span class="field-help">Pas de 1 mm et 15° · Maj : 0,1 mm et 1°</span>
          </div>
        </>
      ) : null}
      {inst.subassemblyId && inner.length ? (
        <div class="field">
          <label class="checkbox-row">
            <input id="as-block-flexible" type="checkbox" checked={!!inst.flexible} onChange={() => c.setBlockFlexible(id, !inst.flexible)} />
            <span>Bloc souple : ses liaisons bougent ici (chaque insertion a ses propres réglages)</span>
          </label>
          {inst.flexible
            ? inner.map((j) => {
                const v = inst.jointValues?.[j.id] ?? { angle: j.angle, offset: j.offset };
                const free = jointFreedoms(j.kind);
                return (
                  <div key={j.id} class="block-joint">
                    <span class="field-label">{j.name}</span>
                    {free.angle ? (
                      <MotionField
                        id={`as-block-${j.id}-angle`}
                        label="Angle"
                        unit="°"
                        value={v.angle}
                        limits={j.angleLimits}
                        range={[-180, 180]}
                        onLive={(angle) => c.setBlockJoint(id, j.id, { angle }, true)}
                        onCommit={() => c.commitLive(`Régler « ${j.name} » dans « ${inst.name} »`)}
                        onExact={(angle) => c.setBlockJoint(id, j.id, { angle })}
                      />
                    ) : null}
                    {free.offset ? (
                      <MotionField
                        id={`as-block-${j.id}-offset`}
                        label="Décalage"
                        unit="mm"
                        value={v.offset}
                        limits={j.offsetLimits}
                        range={[-50, 50]}
                        onLive={(offset) => c.setBlockJoint(id, j.id, { offset }, true)}
                        onCommit={() => c.commitLive(`Régler « ${j.name} » dans « ${inst.name} »`)}
                        onExact={(offset) => c.setBlockJoint(id, j.id, { offset })}
                      />
                    ) : null}
                  </div>
                );
              })
            : <p class="field-help">Bloc rigide</p>}
        </div>
      ) : null}
      </div>
      <div class="panel-actions">
        <Button variant="danger" icon="trash" onClick={() => c.removeInstance(id)}>
          Retirer de l’assemblage
        </Button>
      </div>
    </>
  );
}

/** Panneau de droite de l'onglet Assemblage. */
export function AssemblyRightPanel() {
  const sel = useAppState((s) => s.assemblySelection);
  const joint = useAppState((s) => (sel?.kind === 'joint' ? s.doc.assembly?.joints.find((j) => j.id === sel.id) ?? null : null));
  const coupling = useAppState((s) => (sel?.kind === 'coupling' ? s.doc.assembly?.couplings?.find((k) => k.id === sel.id) ?? null : null));
  const jointMode = useAppState((s) => (s.mode.kind === 'joint' ? s.mode : null));
  const fastenerKind = useAppState((s) => (s.mode.kind === 'fastener' ? s.mode.fastenerKind : null));
  const c = useController();
  return (
    <aside class="panel right-panel" aria-label="Réglages de l’assemblage">
      {fastenerKind ? (
        <FastenerModePanel kind={fastenerKind} />
      ) : sel?.kind === 'fasteners' ? (
        <FastenerPanel ids={sel.ids} />
      ) : jointMode ? (
        <>
          <div class="panel-title">
            <Icon name="pivot" />
            <span>Nouvelle liaison</span>
          </div>
          <div class="panel-content">
          <ol class="steps">
            <li class={jointMode.moving ? 'done' : 'current'}>Repère sur la pièce mobile</li>
            <li class={jointMode.moving ? 'current' : ''}>Repère sur la pièce de référence</li>
          </ol>
          </div>
          <div class="panel-actions">
            <Button icon="close" onClick={() => c.cancelJoint()}>
              Annuler
            </Button>
          </div>
        </>
      ) : joint ? (
        <JointPanel joint={joint} />
      ) : coupling ? (
        <CouplingPanel coupling={coupling} />
      ) : sel?.kind === 'instance' ? (
        <InstancePanel id={sel.id} />
      ) : (
        <>
          <div class="panel-title">
            <Icon name="pivot" />
            <span>Assembler</span>
          </div>
          <div class="panel-content">
          <ol class="steps">
            <li>
              Les pièces sont posées là où elles ont été dessinées ; <strong>Insérer</strong> en ajoute un exemplaire.
            </li>
            <li>
              <strong>Liaison</strong> : un clic sur la pièce qui bouge, un clic sur la pièce de référence.
            </li>
            <li>Faites bouger la pièce avec les curseurs, ou attrapez-la à la souris.</li>
          </ol>
          </div>
        </>
      )}
    </aside>
  );
}
