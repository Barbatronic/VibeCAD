import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { calcStepLabel, stepNames } from '../app/calc-step';
import { leafFilter } from '../app/ensemble-scope';
import { partShown, type AppState } from '../app/state';
import type { Assembly, AssemblyFastener, HoleFeature, ImageFeature, Part, SketchFeature } from '../domain/model';
import { holeCandidates } from '../features/hole/evaluate';
import type { MeshData } from '../geometry/kernel';
import { pointPosition, standalonePoints } from '../sketch/model';
import { frameToWorld } from '../math/frame';
import { DISPLAY_STYLES, type DisplayStyle } from '../viewport/part-meshes';
import { extractProfiles } from '../sketch/profiles';
import {
  cancelEditor,
  confirmEditor,
  confirmInput,
  drawInputCurrentValues,
  editDimension,
  editorUnit,
  escape as sketchEscape,
  moveDimensionLabel,
  pointerDown,
  pointerLeave,
  pointerMove,
  pointerUp,
  selectConstraint,
  sessionPreview,
  addDrivenDimension,
  pendingDimension,
  setEditorChoice,
  setEditorDriven,
  setEditorText,
  setInputActive,
  setInputValue,
  setPixelSize,
  toggleSnapToGrid,
  toggleSnapToObjects,
  TOOL_LABELS,
  type SketchSession,
} from '../sketch/session';
import { dimensionLabelPosition, type SketchRenderInput } from '../viewport/sketch-render';
import { Viewport, type ViewMarker, type ViewportInput, type ViewPartInput, type ViewSelection } from '../viewport/viewport';
import { blockContent, explodeOffsets, flattenAssembly, jointFreedoms, lcsFrame, lcsFromPick, solveAssembly, type AssemblyPlacement, type SolveOptions } from '../app/assembly';
import { subassemblyContent } from '../domain/subassemblies';
import { activeContext, CONTEXT_PREFIX } from '../app/assembly-context';
import { MECHANISM_STUDY, mechanismStudyOf, SCENARIO_STUDY, scenarioAssembly, withValue } from '../app/mechanism';
import { fastenerColor, fastenerMesh, placeFasteners } from '../app/fasteners';
import { fabricationSettings, printItemOf, printLayout, printUp, selectedPlate, variantKey } from '../app/fabrication';
import { cutEdgeFaces, displayLook, engraveColors, sheetOf } from '../domain/material-sheets';
import { renderSettings } from '../domain/render';
import { engravingLoops, partEngravings } from '../app/engravings';
import { engraveSteps, faceMaterials } from '../domain/paint';
import { invertRigid4, multiply4, transformDirection4, transformPoint4, translation4, type Mat4 } from '../math/mat4';
import type { Vec2 } from '../math/vec';
import { STANDARD_VIEWS, type StandardView } from '../viewport/camera-rig';
import { useAppState, useController } from './context';
import { IconButton } from './components/controls';
import { NumberInput } from './components/number-input';
import { MascotBubble } from './Mascot';
import { formatNumber, MIN_POSITIVE } from '../domain/units';
import { Icon } from './icons';
import { allows } from '../app/levels';
import { dot3, sub3, type Vec3 } from '../math/vec';
import { clipLineToOutline, faceOutline, largestPlanarFace } from '../app/laser';
import { imageSize } from '../app/images';
import { edgeRefSegments } from '../app/edges';
import { imageSource, onImageReady } from './image-cache';
import { formatLength } from '../domain/units';
import { studyMaterialId, resultGeometry, studyFaces, studyInput, studyKey, studyOf, type StudySource } from '../app/simulation';
import { exaggerationFor } from '../sim/study';

function sessionRender(session: SketchSession, highlight: Vec2[]): SketchRenderInput {
  return {
    frame: session.frame,
    sketch: session.sketch,
    mode: 'edit',
    freeEntities: new Set(session.freeEntities),
    selection: new Set([...session.selection, ...(session.editor?.constraintId ? [session.editor.constraintId] : [])]),
    hover: session.hover?.id ?? null,
    picks: session.picks,
    highlightPoints: highlight,
    preview: sessionPreview(session),
    pending: pendingDimension(session),
    snap: session.snap,
    projectable: session.tool === 'project' ? session.projectable : [],
    projectHover: session.projectHover,
    // Face survolée avec Projeter : toutes ses arêtes en surbrillance.
    projectFaceCurves: session.tool === 'project' && session.projectFaceHover !== null ? (session.projectableFaces[session.projectFaceHover]?.curves ?? []) : [],
  };
}

/** Visserie des sous-assemblages insérés (récursivement), placée dans le monde. */
function blockFasteners(
  assembly: Assembly,
  placement: AssemblyPlacement,
  meshOf: (partId: string) => MeshData | null | undefined,
  options: SolveOptions,
  depth = 0,
): { key: string; instanceId: string; fastener: AssemblyFastener; matrix: Mat4 }[] {
  const out: { key: string; instanceId: string; fastener: AssemblyFastener; matrix: Mat4 }[] = [];
  if (depth > 8) return out;
  for (const inst of assembly.instances) {
    const m = placement.matrices.get(inst.id);
    const content = blockContent(inst, options);
    if (!m || !content) continue;
    const sub = solveAssembly(content, meshOf, options);
    const placed = content.fasteners?.length ? placeFasteners(content, meshOf, (id) => sub.matrices.get(id)) : null;
    for (const f of content.fasteners ?? []) {
      const fm = placed?.matrices.get(f.id);
      if (fm) out.push({ key: `${inst.id}/${f.id}`, instanceId: inst.id, fastener: f, matrix: multiply4(m, fm) });
    }
    for (const inner of blockFasteners(content, sub, meshOf, options, depth + 1)) out.push({ ...inner, key: `${inst.id}/${inner.key}`, instanceId: inst.id, matrix: multiply4(m, inner.matrix) });
  }
  return out;
}

/** Vue de l'onglet Assemblage : pièces insérées à leur place, repères des liaisons. */
function buildAssemblyInput(s: AppState): ViewportInput {
  const assembly = s.doc.assembly ?? { instances: [], joints: [] };
  const sketchesOf = (partId: string) => s.display[partId]?.result.sketches;
  const meshOf = (partId: string) => s.display[partId]?.mesh;
  const options = { sketchesOf, subassemblyOf: (id: string) => subassemblyContent(s.doc, id) };
  const placement = solveAssembly(assembly, meshOf, options);
  // Pièces placées : les sous-assemblages insérés sont dépliés en leurs pièces.
  const leaves = flattenAssembly(assembly, placement, meshOf, options);
  const leafByKey = new Map(leaves.map((l) => [l.key, l]));
  // Vue éclatée : chaque pièce (et sa visserie) décalée, sans toucher au projet ; un bloc s'écarte d'un seul tenant.
  const exploded = s.explode > 0;
  const offsets = exploded ? explodeOffsets(assembly, placement, meshOf, s.explode, leaves) : null;
  const shifted = (id: string, m: Mat4 | undefined): Mat4 | undefined => {
    const o = offsets?.get(id);
    return m && o ? multiply4(translation4(o), m) : m;
  };
  // Masquées : la pièce (tous ses exemplaires), ou un exemplaire, ici ou dans un ensemble inséré.
  // Elles restent dans la vue (sélection, liaisons), simplement invisibles.
  const hidden = new Set([...assembly.instances, ...(s.doc.subassemblies ?? []).flatMap((x) => x.instances)].filter((i) => i.hidden).map((i) => i.id));
  const parts: ViewPartInput[] = leaves.map((leaf) => {
    const part = s.doc.parts.find((p) => p.id === leaf.partId);
    const d = s.display[leaf.partId];
    return {
      partId: leaf.key,
      ...lookOf(s, part, d?.mesh),
      visible: (part?.visible ?? true) && !hidden.has(leaf.instanceId) && !leaf.member.some((id) => hidden.has(id)),
      meshKey: d?.meshKey ?? null,
      mesh: d?.mesh ?? null,
      appearance: 'normal',
      matrix: shifted(leaf.instanceId, leaf.matrix) ?? leaf.matrix,
    };
  });
  // Visserie posée à l'intérieur des sous-assemblages : placée dans le bloc, puis avec lui.
  for (const block of blockFasteners(assembly, placement, meshOf, options)) {
    const matrix = shifted(block.instanceId, block.matrix);
    if (!matrix) continue;
    const { key, mesh } = fastenerMesh(block.fastener.kind, block.fastener.size, block.fastener.length);
    parts.push({ partId: `fs:${block.key}`, color: fastenerColor(block.fastener.kind), visible: !hidden.has(block.instanceId), meshKey: key, mesh, appearance: 'normal', matrix });
  }
  // Visserie : un objet par élément, placé sur son bord de trou (maillages partagés).
  const fasteners = assembly.fasteners?.length
    ? placeFasteners(assembly, (partId) => s.display[partId]?.mesh, (id) => placement.matrices.get(id))
    : null;
  for (const f of assembly.fasteners ?? []) {
    const matrix = shifted(f.at.instanceId, fasteners?.matrices.get(f.id));
    if (!matrix) continue;
    const { key, mesh } = fastenerMesh(f.kind, f.size, f.length);
    parts.push({ partId: `fs:${f.id}`, color: fastenerColor(f.kind), visible: !hidden.has(f.at.instanceId), meshKey: key, mesh, appearance: 'normal', matrix });
  }
  const markers: ViewMarker[] = [];
  const sel = s.assemblySelection;
  // Liaison survolée dans une liste : elle passe devant la liaison sélectionnée.
  const hovered = s.hoverJoint ? assembly.joints.find((j) => j.id === s.hoverJoint!.id) : undefined;
  const shownJoint = hovered?.id ?? (sel?.kind === 'joint' ? sel.id : null);
  if (shownJoint && !exploded) {
    const f = placement.jointFrames.get(shownJoint);
    if (f) markers.push({ origin: f.base.origin, axis: f.base.normal, role: 'base' }, { origin: f.moving.origin, axis: f.moving.normal, role: 'moving', ...(hovered ? { label: hovered.name } : {}) });
  }
  const selection: ViewportInput['selection'] = [];
  if (hovered && s.hoverJoint?.parts && !exploded) {
    // Les deux pièces de la liaison survolée : toutes leurs arêtes en surbrillance.
    for (const leaf of leaves.filter((l) => l.instanceId === hovered.moving.instanceId || l.instanceId === hovered.base.instanceId)) {
      const mesh = s.display[leaf.partId]?.mesh;
      if (mesh) mesh.edges.forEach((_e, index) => selection.push({ partId: leaf.key, kind: 'edge', index }));
    }
  }
  if (s.mode.kind === 'joint' && s.mode.moving) {
    const m = s.mode.moving;
    // La pièce (dépliée) du repère choisi : pièce insérée, ou pièce d'un bloc.
    const leaf = leafByKey.get([m.instanceId, ...(m.member ?? [])].join('/'));
    const mesh = leaf && s.display[leaf.partId]?.mesh;
    const frame = mesh && leaf ? lcsFrame(mesh, m.lcs, sketchesOf(leaf.partId)) : null;
    if (frame && leaf) {
      markers.push({ origin: transformPoint4(leaf.matrix, frame.origin), axis: transformDirection4(leaf.matrix, frame.normal), role: 'moving', label: 'Pièce qui bouge' });
    }
    // L'élément cliqué reste en surbrillance pendant le choix du second repère.
    if (s.mode.movingPick && leaf) selection.push({ partId: leaf.key, kind: s.mode.movingPick.kind, index: s.mode.movingPick.index });
  }
  if (s.mode.kind === 'joint' && s.hover) {
    // Aperçu du repère qui servira d'accroche sous la souris (centre de face, de cercle, milieu d'arête).
    const h = s.hover;
    const leaf = leafByKey.get(h.partId);
    const part = leaf && s.doc.parts.find((p) => p.id === leaf.partId);
    const mesh = leaf && s.display[leaf.partId]?.mesh;
    const matrix = leaf?.matrix;
    const local = h.kind === 'vertex' && matrix ? transformPoint4(invertRigid4(matrix), h.point) : h.point;
    const r = mesh && part ? lcsFromPick(mesh, h.kind, h.index, part, local) : null;
    const frame = r && !('reason' in r) && mesh ? lcsFrame(mesh, r.ref) : null;
    if (frame && matrix) {
      const second = !!s.mode.moving;
      markers.push({
        origin: transformPoint4(matrix, frame.origin),
        axis: transformDirection4(matrix, frame.normal),
        role: second ? 'base' : 'moving',
        preview: true,
        label: second ? 'Accroche sur la pièce de référence' : 'Accroche sur la pièce qui bouge',
      });
    }
  }
  if (s.mode.kind === 'model' && sel?.kind === 'fasteners') {
    for (const id of sel.ids) {
      const f = assembly.fasteners?.find((x) => x.id === id);
      if (f) fastenerMesh(f.kind, f.size, f.length).mesh.edges.forEach((_e, index) => selection.push({ partId: `fs:${id}`, kind: 'edge', index }));
    }
  }
  if (s.mode.kind === 'model' && sel?.kind === 'instance') {
    // La pièce (ou le bloc) sélectionnée : toutes ses arêtes en surbrillance.
    for (const leaf of leaves.filter((l) => l.instanceId === sel.id)) {
      const mesh = s.display[leaf.partId]?.mesh;
      if (mesh) mesh.edges.forEach((_e, index) => selection.push({ partId: leaf.key, kind: 'edge', index }));
    }
  }
  // Outil Main : seules les pièces tenues par une liaison mobile peuvent être attrapées.
  const dragTargets = s.assemblyHand && s.mode.kind === 'model' && !exploded
    ? (() => {
        // Pièce placée par une liaison qui bouge (dans un sens ou dans l'autre).
        const mobile = new Set(assembly.joints.filter((j) => !placement.issues.has(j.id) && (jointFreedoms(j.kind).angle || jointFreedoms(j.kind).offset)).map((j) => j.id));
        const movable = new Set([...placement.placedBy].filter(([, by]) => mobile.has(by.jointId)).map(([id]) => id));
        // Un bloc s'attrape par n'importe laquelle de ses pièces.
        return leaves.filter((l) => movable.has(l.instanceId)).map((l) => l.key);
      })()
    : [];
  // Collisions : la matière commune à deux pièces, en rouge.
  const highlightMeshes = s.collisionCheck && s.collisions && !exploded ? s.collisions.items.map((c, i) => ({ key: `${s.collisions!.key}:${i}`, mesh: c.mesh })) : [];
  // Création d'une liaison : les points seuls des esquisses deviennent des accroches cliquables.
  const anchors: NonNullable<ViewportInput['anchors']> = [];
  if (s.mode.kind === 'joint' && !exploded) {
    for (const leaf of leaves) {
      const part = s.doc.parts.find((p) => p.id === leaf.partId);
      if (!part) continue;
      for (const sk of s.display[leaf.partId]?.result.sketches ?? []) {
        if (!sk.frame) continue;
        const name = part.features.find((f) => f.id === sk.featureId)?.name ?? 'esquisse';
        for (const p of standalonePoints(sk.solved)) {
          anchors.push({ key: `${leaf.key}|${sk.featureId}|${p.id}`, at: transformPoint4(leaf.matrix, frameToWorld(sk.frame, p)), title: `Point de « ${name} » (${leaf.name})` });
        }
      }
    }
  }
  const lockedFace = s.mode.kind === 'joint' && s.mode.lockedFace ? { partId: s.mode.lockedFace.instanceId, index: s.mode.lockedFace.index } : null;
  if (lockedFace) selection.push({ partId: lockedFace.partId, kind: 'face', index: lockedFace.index });
  // Manipulateur : sur la pièce insérée choisie, si aucune liaison ne la tient (sinon c'est la liaison qui la place).
  let gizmo: ViewportInput['gizmo'] = null;
  if (s.mode.kind === 'model' && sel?.kind === 'instance' && !exploded && !placement.placedBy.has(sel.id)) {
    const pts = leaves
      .filter((l) => l.instanceId === sel.id)
      .flatMap((leaf) => {
        const b = s.display[leaf.partId]?.result.analysis?.bbox;
        return b ? [b.min, b.max].flatMap((u) => [b.min, b.max].flatMap((v) => [b.min, b.max].map((w) => transformPoint4(leaf.matrix, { x: u.x, y: v.y, z: w.z })))) : [];
      });
    if (pts.length) {
      const mid = (k: 'x' | 'y' | 'z') => (Math.min(...pts.map((p) => p[k])) + Math.max(...pts.map((p) => p[k]))) / 2;
      gizmo = { origin: { x: mid('x'), y: mid('y'), z: mid('z') }, rings: true };
    }
  }
  // Mesure : les éléments choisis restent surlignés, et le segment de la distance est tracé.
  if (s.mode.kind === 'measure') for (const p of s.mode.picks) if (p.kind !== 'vertex') selection.push({ partId: p.partId, kind: p.kind, index: p.index });
  const measure = s.mode.kind === 'measure' && s.mode.info?.segment ? s.mode.info.segment : null;
  return { mode: 'model', parts, tool: null, sketches: [], session: null, selection, measure, featurePicking: true, fitRequest: s.fitRequest, markers, dragTargets, lockedFace, highlightMeshes, anchors, gizmo };
}

/** Hauteur de couche affichée des pièces imprimées (mm). */
const PRINT_LAYER = 0.2;

/**
 * Couleur et opacité d'une pièce à l'écran : sa couleur de conception, ou celle de sa fiche matière
 * (rendu réel). L'atelier Fabrication montre toujours les matières.
 */
function lookOf(s: AppState, part: Part | undefined, mesh?: MeshData | null): Pick<ViewPartInput, 'color' | 'opacity' | 'faceColors' | 'markings' | 'finish' | 'layers' | 'layerAxis'> {
  if (!part) return { color: '#888888' };
  // Atelier Versions : la couleur dit ce que la version a fait à la pièce ; la pièce suivie ressort.
  if (s.workspace === 'versions') {
    const status = s.versionView.diff?.parts.find((p) => p.id === part.id)?.status;
    const focus = s.versionView.partId;
    return { color: status ? VERSION_COLORS[status] : VERSION_COLORS.same, ...(focus && focus !== part.id ? { opacity: 0.22 } : {}) };
  }
  const mode = s.workspace === 'fabrication' ? 'materials' : s.colorMode;
  const look = displayLook(s.doc, part, mode);
  const marks = markingsOf(s, part, mode);
  const finish = mode === 'materials' ? sheetOf(s.doc, part)?.finish : undefined;
  const sheet = mode === 'materials' ? sheetOf(s.doc, part) : undefined;
  // Impression 3D : les couches se voient (0,2 mm, la hauteur courante).
  // Elles s'empilent dans le sens d'impression : vers le haut du plateau quand une face est posée dessous.
  const layers = sheet?.process === 'print' ? PRINT_LAYER : undefined;
  const shape = mesh ?? s.display[part.id]?.mesh;
  const up = layers && shape ? printUp(shape, printItemOf(s.doc.fabrication?.print, part.id, s.printPlateId)) : null;
  const base = { ...(look.opacity < 1 ? look : { color: look.color }), ...(marks ? { markings: marks } : {}), ...(finish ? { finish } : {}), ...(layers ? { layers } : {}), ...(up ? { layerAxis: [up.x, up.y, up.z] as [number, number, number] } : {}) };
  // Impression : faces peintes, ou creusées par une gravure colorée, dans d'autres matières.
  const engraves = engraveColors(part);
  if (sheet?.process === 'print' && (part.paint || engraves.length) && mesh) {
    const colorOf = (id: string | null) => (id ? (s.doc.materials?.find((m) => m.id === id)?.color ?? look.color) : look.color);
    return { ...base, faceColors: faceMaterials(part.paint, mesh.faces, engraves, engraveSteps(part)).map(colorOf) };
  }
  // Découpe laser : les chants ont leur couleur (bois brûlé).
  if (!sheet?.edge || sheet.process !== 'laser' || !mesh) return base;
  const edges = cutEdgeFaces(mesh.faces);
  return { ...base, faceColors: edges.map((e) => (e ? sheet.edge! : look.color)) };
}

/**
 * Gravures sans profondeur : dessinées juste au-dessus de la face (elles ne changent pas le volume).
 * Brûlées sur une matière découpée qui a une couleur de chants, en trait foncé sinon.
 */
function markingsOf(s: AppState, part: Part, mode: 'design' | 'materials'): ViewPartInput['markings'] {
  const d = s.display[part.id];
  if (!d || d.result.flat) return undefined;
  const marks = partEngravings(part, d.result.sketches).filter((e) => e.depth <= 0);
  if (!marks.length) return undefined;
  const sheet = mode === 'materials' ? sheetOf(s.doc, part) : undefined;
  // Impression 3D : la zone marquée est une face à part, colorée comme les autres (pinceau, gravure).
  if (sheet?.process === 'print') return undefined;
  // Brûlé sur une matière découpée qui a une couleur de chants, en trait foncé sinon.
  const color = sheet?.process === 'laser' && sheet.edge ? sheet.edge : '#24324a';
  const lines = marks.filter((m) => m.mode === 'outline').flatMap(engravingLoops);
  const fills = marks.filter((m) => m.mode === 'fill').flatMap((m) => m.regions.map((r) => ({ ...r, normal: m.normal })));
  return { lines, fills, color };
}

/** Vue de l'onglet Fabrication (impression) : pièces disposées sur le plateau affiché. */
function buildFabricationInput(s: AppState): ViewportInput {
  const hasSolid = (id: string) => (s.display[id]?.result.analysis?.solidCount ?? 0) > 0;
  const settings = fabricationSettings(s.doc, hasSolid);
  if (s.fabricationTab !== 'print') {
    // Découpe laser et documents : les pièces telles que modélisées (pour choisir une face).
    // Matières : une pièce à la fois (celle choisie dans la liste), sinon elles se superposent.
    // Découpe laser : seulement la pièce dont on choisit la face (le reste du temps, les plaques couvrent la vue).
    const shown =
      s.mode.kind === 'pick-fab-face'
        ? s.mode.partId
        : s.fabricationTab === 'materials'
          ? s.fabricationPart && hasSolid(s.fabricationPart)
            ? s.fabricationPart
            : s.doc.parts.find((p) => hasSolid(p.id))?.id
          : null;
    const parts: ViewPartInput[] = s.doc.parts
      .filter((p) => hasSolid(p.id) && (!shown || p.id === shown))
      .map((p) => ({ partId: `fab:${p.id}:0`, ...lookOf(s, p, s.display[p.id]?.mesh), visible: true, meshKey: s.display[p.id]?.meshKey ?? null, mesh: s.display[p.id]?.mesh ?? null, appearance: 'normal' }));
    return { mode: 'model', parts, tool: null, sketches: [], session: null, selection: [], measure: null, featurePicking: s.mode.kind === 'pick-fab-face' || s.brush !== null, fitRequest: s.fitRequest, markers: [], dragTargets: [], bed: null };
  }
  const plateItems = selectedPlate(settings.print, s.printPlateId).items;
  const layout = printLayout({ ...settings.print, items: plateItems }, s.doc.parts, (id) => s.display[id]?.mesh, (id) => s.display[id]?.result.analysis, (id, series, value) => s.printVariants[variantKey(id, series, value)]);
  const plate = Math.max(0, Math.min(s.printPlate, layout.plates - 1));
  const parts: ViewPartInput[] = layout.placements.filter((p) => p.plate === plate).map((p) => {
    const part = s.doc.parts.find((x) => x.id === p.partId);
    const d = s.display[p.partId];
    // Série d'essais : la version de la pièce pour sa valeur (la pièce actuelle tant qu'elle se calcule, estompée).
    const mesh = p.mesh ?? d?.mesh ?? null;
    const meshKey = p.mesh ? (p.meshKey ?? null) : (d?.meshKey ?? null);
    const look = lookOf(s, part, mesh ?? undefined);
    // Pièce agrandie ou réduite : les couches gardent leur hauteur réelle sur le plateau.
    const scale = (plateItems.find((i) => i.partId === p.partId)?.scale ?? 100) / 100;
    if (look.layers && scale > 0 && scale !== 1) look.layers /= scale;
    return { partId: `fab:${p.partId}:${p.copy}`, ...look, visible: true, meshKey, mesh, appearance: p.variant?.pending ? 'stale' : s.printItem && s.printItem !== p.partId ? 'dimmed' : 'normal', matrix: p.matrix };
  });
  return {
    mode: 'model',
    parts,
    tool: null,
    sketches: [],
    session: null,
    selection: [],
    measure: null,
    featurePicking: s.mode.kind === 'pick-fab-face',
    fitRequest: s.fitRequest,
    markers: [],
    dragTargets: [],
    bed: { x: settings.print.bed.x, y: settings.print.bed.y },
  };
}

/** Le système demande moins d'animations (réglage d'accessibilité). */
function reducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Couleur de la pièce allégée (orangé, bien distinct du dégradé des contraintes et de la pièce). */
const TOPOLOGY_COLOR = [0.93, 0.55, 0.2];

/** Dernier résultat mis en forme (pièce déformée, couleurs) : recalculé seulement s'il change. */
let resultCache: { key: string; value: NonNullable<ViewportInput['resultMesh']> } | null = null;

/** Vue de l'onglet Simulation : la pièce étudiée, ses faces fixées et chargées, le résultat. */
function buildSimulationInput(s: AppState, partId: string | null, source: StudySource | null): ViewportInput {
  const base: ViewportInput = { mode: 'model', parts: [], tool: null, sketches: [], session: null, selection: [], measure: null, featurePicking: s.mode.kind === 'pick-sim-face', fitRequest: s.fitRequest, markers: [], dragTargets: [], bed: null };
  if (!partId || !source) return base;
  const study = studyOf(s.doc, partId);
  const run = s.simulationRun;
  const done = run?.status === 'done' && run.result && run.partId === partId && run.key === studyKey(study, source.key, studyMaterialId(s.doc, study)) && s.mode.kind !== 'pick-sim-face' ? run : null;
  let resultMesh: ViewportInput['resultMesh'] = null;
  // Pièce allégée (optimisation topologique) : elle passe devant le résultat de déformation.
  const topo = s.topologyRun;
  const shape = topo?.status === 'done' && topo.partId === partId && topo.surface && topo.surface.cells > 0 && s.mode.kind !== 'pick-sim-face' ? topo : null;
  if (shape?.surface) {
    const key = `topologie|${shape.key}|${shape.threshold}`;
    if (resultCache?.key !== key) {
      const n = shape.surface.positions.length / 3;
      const colors = new Float32Array(3 * n);
      for (let v = 0; v < n; v++) colors.set(TOPOLOGY_COLOR, 3 * v);
      resultCache = { key, value: { key, positions: shape.surface.positions, colors, indices: shape.surface.indices } };
    }
    resultMesh = resultCache.value;
  } else if (done?.result) {
    const scale = s.simulationDeformed ? exaggerationFor(done.result.maxDisplacement, done.size) : 0;
    const animate = scale > 0 && s.simulationAnimate && !reducedMotion();
    const key = `${done.key}|${s.simulationDisplay}|${scale}|${animate}`;
    if (resultCache?.key !== key) {
      resultCache = {
        key,
        value: {
          key,
          ...resultGeometry(done.result, s.simulationDisplay, scale),
          indices: done.result.indices,
          ...(animate ? { animation: { base: done.result.positions, displacement: done.result.displacement, scale } } : {}),
        },
      };
    }
    resultMesh = resultCache.value;
  }
  const appearance = resultMesh ? 'ghost' : 'normal';
  // Pièce seule, ou pièces de l'assemblage à leur place (repérées par leur insertion).
  const parts: ViewPartInput[] =
    source.kind === 'part'
      ? [{ partId, ...lookOf(s, s.doc.parts.find((p) => p.id === partId)), visible: true, meshKey: source.key, mesh: source.mesh, appearance }]
      : source.items.map((it) => {
          const inst = s.doc.assembly?.instances.find((i) => i.id === it.instanceId);
          return { partId: it.instanceId, ...lookOf(s, s.doc.parts.find((p) => p.id === inst?.partId)), visible: true, meshKey: s.display[inst?.partId ?? '']?.meshKey ?? null, mesh: it.mesh, appearance, matrix: it.matrix };
        });
  // Résultat affiché : les faces fixées restent marquées (elles ne bougent pas), pour que l'on voie
  // où la pièce est tenue ; la charge garde sa flèche.
  const markedFaces: NonNullable<ViewportInput['markedFaces']> = studyFaces(study, source).flatMap((f) => [
    ...f.fixed.map((index) => ({ partId: f.instanceId ?? partId, index, role: 'fixed' as const })),
    ...(resultMesh ? [] : f.load.map((index) => ({ partId: f.instanceId ?? partId, index, role: 'load' as const }))),
    ...(resultMesh ? [] : f.keep.map((index) => ({ partId: f.instanceId ?? partId, index, role: 'keep' as const }))),
  ]);
  // Flèche de la charge : elle arrive sur le centre des faces chargées.
  const markers: ViewMarker[] = [];
  const problem = studyInput(study, source, studyMaterialId(s.doc, study));
  if (problem.ok) {
    const t = problem.input.loaded;
    let cx = 0, cy = 0, cz = 0;
    for (let i = 0; i < t.length; i += 3) {
      cx += t[i]!;
      cy += t[i + 1]!;
      cz += t[i + 2]!;
    }
    const n = t.length / 3;
    const f = problem.input.force;
    const len = Math.hypot(f.x, f.y, f.z) || 1;
    const axis = { x: f.x / len, y: f.y / len, z: f.z / len };
    const label = study.load.kind === 'mass' ? `${formatNumber(study.load.value)} kg` : `${formatNumber(study.load.value)} N`;
    markers.push({ origin: { x: cx / n - 18 * axis.x, y: cy / n - 18 * axis.y, z: cz / n - 18 * axis.z }, axis, role: 'base', label });
  }
  return { ...base, parts, markedFaces, resultMesh, markers };
}

/** Couleurs de l'atelier Versions (les mêmes que les marques des listes). */
export const VERSION_COLORS = { added: '#3fae6a', modified: '#e8962c', removed: '#d1495b', same: '#b9c0ca' } as const;

/**
 * Atelier Versions : le projet tel qu'il était à la version regardée (recalculé à part), assemblé ;
 * les pièces qui ne sont pas dans l'assemblage restent à leur place de dessin.
 */
function buildVersionsInput(s: AppState): ViewportInput {
  const scene = s.versionView.scene;
  const view: AppState = { ...s, doc: scene?.doc ?? s.doc, display: scene?.display ?? s.display, assemblySelection: null, explode: 0, collisionCheck: false };
  const input = buildAssemblyInput(view);
  const placed = new Set([...(view.doc.assembly?.instances ?? []), ...(view.doc.subassemblies ?? []).flatMap((x) => x.instances)].map((i) => i.partId));
  for (const p of view.doc.parts) {
    const d = view.display[p.id];
    if (placed.has(p.id) || !d?.mesh) continue;
    input.parts.push({ partId: `ver:${p.id}`, ...lookOf(view, p, d.mesh), visible: p.visible, meshKey: d.meshKey, mesh: d.mesh, appearance: 'normal' });
  }
  // Pièces supprimées par la version : à la place qu'elles avaient juste avant, en transparence.
  const removed = s.versionView.removed;
  const goneIds = new Set((s.versionView.diff?.parts ?? []).filter((p) => p.status === 'removed').map((p) => p.id));
  if (removed && goneIds.size > 0) {
    const old: AppState = { ...view, doc: removed.doc, display: removed.display };
    const partOf = new Map([...(old.doc.assembly?.instances ?? []), ...(old.doc.subassemblies ?? []).flatMap((x) => x.instances)].map((i) => [i.id, i.partId]));
    const faded = <T extends ViewPartInput>(part: T): T => ({ ...part, opacity: Math.min(part.opacity ?? 1, 0.55) });
    for (const part of buildAssemblyInput(old).parts) {
      if (goneIds.has(partOf.get(part.partId.split('/').pop()!) ?? '')) input.parts.push(faded({ ...part, partId: `gone:${part.partId}` }));
    }
    const oldPlaced = new Set(partOf.values());
    for (const p of old.doc.parts) {
      const d = old.display[p.id];
      if (!goneIds.has(p.id) || oldPlaced.has(p.id) || !d?.mesh) continue;
      input.parts.push(faded({ partId: `gone:ver:${p.id}`, ...lookOf(old, p, d.mesh), visible: p.visible, meshKey: d.meshKey, mesh: d.mesh, appearance: 'normal' }));
    }
  }
  return { ...input, markers: [], selection: [] };
}

/** Construit la représentation d'affichage à partir de l'état de l'application. */
export function buildViewportInput(s: AppState, simulation: { partId: string | null; source: StudySource | null; scenario?: Assembly | null } = { partId: null, source: null }): ViewportInput {
  if (s.workspace === 'assembly') return buildAssemblyInput(s);
  if (s.workspace === 'fabrication') return buildFabricationInput(s);
  if (s.workspace === 'versions') return buildVersionsInput(s);
  // Scénario de mouvement : l'assemblage aux réglages des pilotantes.
  if ((s.workspace === 'simulation' || s.workspace === 'render') && simulation.partId === SCENARIO_STUDY && s.doc.assembly) {
    const scenario = s.doc.simulation?.scenarios?.find((x) => x.id === s.scenarioId) ?? s.doc.simulation?.scenarios?.[0];
    const assembly = simulation.scenario ?? (scenario ? scenarioAssembly(s.doc.assembly, scenario, s.scenarioLive) : s.doc.assembly);
    // Aucune liaison montrée d'office : seule la liaison survolée dans le panneau l'est.
    return buildAssemblyInput({ ...s, doc: { ...s.doc, assembly }, assemblySelection: null, explode: 0 });
  }
  // Étude « Mécanisme » : l'assemblage, à la position survolée sur la courbe.
  if (s.workspace === 'simulation' && simulation.partId === MECHANISM_STUDY) {
    const m = mechanismStudyOf(s.doc);
    const assembly = s.doc.assembly && m && s.mechanismHover !== null ? withValue(s.doc.assembly, m.study.jointId, m.kind, s.mechanismHover) : s.doc.assembly;
    const input = buildAssemblyInput({ ...s, doc: { ...s.doc, ...(assembly ? { assembly } : {}) }, assemblySelection: m ? { kind: 'joint', id: m.study.jointId } : null, explode: 0 });
    // Trajectoire du point suivi, et sa position à l'instant montré (entre les deux instants calculés voisins).
    const motion = s.mechanismRun?.motion;
    const points = (motion?.samples ?? []).flatMap((x) => (x.point ? [x.point] : []));
    let at: Vec3 | null = null;
    if (motion && s.mechanismTime !== null) {
      const k = Math.min(motion.samples.length - 2, Math.max(0, Math.floor((s.mechanismTime / motion.duration) * (motion.samples.length - 1))));
      const [a, b] = [motion.samples[k], motion.samples[k + 1]];
      if (a?.point && b?.point) {
        const f = b.t > a.t ? (s.mechanismTime - a.t) / (b.t - a.t) : 0;
        at = { x: a.point.x + f * (b.point.x - a.point.x), y: a.point.y + f * (b.point.y - a.point.y), z: a.point.z + f * (b.point.z - a.point.z) };
      }
    }
    return { ...input, trace: points.length > 1 ? { points, at } : null };
  }
  if (s.workspace === 'simulation') return buildSimulationInput(s, simulation.partId, simulation.source);
  // Rendu : l'assemblage tel quel (les pièces, s'il n'y en a pas), sans sélection ni repères.
  if (s.workspace === 'render') {
    const plain = s.doc.assembly?.instances.length ? buildAssemblyInput({ ...s, workspace: 'assembly', assemblySelection: null, explode: 0 }) : buildViewportInput({ ...s, workspace: 'parts', selection: null, section: null, showSketches: false, showDatums: false });
    return { ...plain, markers: [], selection: [], sketches: [], gizmo: null };
  }
  const mode = s.mode.kind;
  // Vue en coupe : les pièces coupées remplacent les pièces (hors esquisse et opération en cours).
  const cut = s.section && s.sectionParts && (mode === 'model' || mode === 'measure') ? s.sectionParts : null;
  const sectionFaces: ViewSelection[] = [];
  // Pendant une opération ou une esquisse, les autres pièces deviennent transparentes : on voit
  // ce que l'on fait sur la pièce en cours.
  const workingPartId = s.mode.kind === 'feature' ? s.mode.draft.partId : s.mode.kind === 'sketch' ? s.mode.session.partId : null;
  // Conception dans l'assemblage : la pièce modifiée seule, entourée des pièces voisines à leur place.
  const context = activeContext(s);
  // Contexte pris d'office : les pièces qui ne sont nulle part dans l'assemblage restent visibles, à leur place de dessin.
  const placedParts = new Set(context?.leaves.map((l) => l.partId));
  const outOfContext = (p: Part) => !!context && p.id !== context.partId && !(context.auto && !placedParts.has(p.id));
  const parts: ViewPartInput[] = s.doc.parts.filter((p) => !outOfContext(p)).map((p) => {
    const d = s.display[p.id];
    const sec = cut?.parts[p.id];
    if (cut && sec !== undefined) {
      for (const index of sec.cutFaces) sectionFaces.push({ partId: p.id, kind: 'face', index });
      return { partId: p.id, ...lookOf(s, p, sec.mesh), visible: partShown(s, p) && !!sec.mesh, meshKey: sec.mesh ? `cut|${cut.key}|${p.id}` : null, mesh: sec.mesh, appearance: 'normal' };
    }
    const previewPart = mode === 'feature' && s.mode.kind === 'feature' && s.mode.draft.partId === p.id ? s.preview?.parts[p.id] : undefined;
    // Choix des arêtes d'un congé ou d'un chanfrein : arêtes cachées en pointillés, cliquables.
    const blending = s.mode.kind === 'feature' && (s.mode.draft.feature.type === 'fillet' || s.mode.draft.feature.type === 'chamfer');
    const pickPart = s.mode.kind === 'feature' && (blending || s.mode.draft.feature.type === 'flange') ? s.mode.draft.partId : null;
    const xrayPart = blending && s.blendXray && s.mode.kind === 'feature' ? s.mode.draft.partId : null;
    if (previewPart?.mesh && previewPart.meshKey) {
      // Opération qui retire de la matière (poche, perçage…) : la pièce translucide laisse voir la poche.
      const cutting = s.preview?.tool?.kind === 'cut' && s.preview.tool.partId === p.id;
      return {
        partId: p.id,
        ...lookOf(s, p, previewPart.mesh),
        visible: partShown(s, p),
        meshKey: `preview|${previewPart.meshKey}`,
        mesh: previewPart.mesh,
        appearance: 'preview',
        ...(xrayPart === p.id ? { xray: true } : {}),
        ...(pickPart === p.id ? { pickEdges: true } : {}),
        ...(cutting ? { seeThrough: true } : {}),
      };
    }
    // Tôlerie dépliée : la tôle à plat à la place de la pièce pliée.
    const flat = s.unfolded && mode === 'model' ? d?.result.flat : undefined;
    // Esquisse existante modifiée : la pièce telle qu'elle est à ce point de l'historique.
    const base = s.mode.kind === 'sketch' && s.sketchBase?.partId === p.id && s.sketchBase.featureId === s.mode.session.featureId ? s.sketchBase : null;
    if (base) {
      return {
        partId: p.id,
        ...lookOf(s, p, base.mesh ?? undefined),
        visible: partShown(s, p) && !!base.mesh,
        meshKey: base.meshKey,
        mesh: base.mesh,
        appearance: workingPartId && p.id !== workingPartId ? 'ghost' : 'dimmed',
      };
    }
    return {
      partId: p.id,
      ...lookOf(s, p, flat?.mesh ?? d?.mesh),
      visible: partShown(s, p),
      meshKey: flat?.mesh ? flat.meshKey : (d?.meshKey ?? null),
      mesh: flat?.mesh ?? d?.mesh ?? null,
      appearance:
        workingPartId && p.id !== workingPartId
          ? 'ghost'
          : mode === 'sketch'
            ? 'dimmed'
            : // Pièce choisie (clic) : les autres s'estompent.
              mode === 'model' && s.selection?.kind === 'part' && s.selection.partId !== p.id
              ? 'ghost'
              : d?.stale
                ? 'stale'
                : 'normal',
      ...(xrayPart === p.id ? { xray: true } : {}),
      ...(pickPart === p.id ? { pickEdges: true } : {}),
    };
  });
  if (context) {
    // Exemplaires masqués dans l'arbre (ici ou dans un ensemble) : cachés aussi en contexte.
    const hiddenCopies = new Set([...(s.doc.assembly?.instances ?? []), ...(s.doc.subassemblies ?? []).flatMap((x) => x.instances)].filter((i) => i.hidden).map((i) => i.id));
    // Ensemble ouvert dans un onglet ou isolé : un seul de ses exemplaires, sans le reste du projet.
    const inScope = leafFilter(s, context.leaves.map((l) => l.key), context.instanceId || null);
    for (const leaf of context.leaves) {
      const part = s.doc.parts.find((p) => p.id === leaf.partId);
      const d = s.display[leaf.partId];
      parts.push({
        partId: `${CONTEXT_PREFIX}${leaf.key}`,
        ...lookOf(s, part, d?.mesh),
        visible: (part ? partShown(s, part) : true) && inScope(leaf.key) && !hiddenCopies.has(leaf.instanceId) && !leaf.member.some((id) => hiddenCopies.has(id)),
        meshKey: d?.meshKey ?? null,
        mesh: d?.mesh ?? null,
        // Atténuées (cliquables pour poser une esquisse) ; transparentes pendant une opération.
        // Contexte pris d'office : comme les autres pièces de l'onglet (estompées si une pièce est choisie).
        appearance: workingPartId ? 'ghost' : !context.auto || mode === 'sketch' ? 'dimmed' : mode === 'model' && s.selection?.kind === 'part' ? 'ghost' : 'normal',
        matrix: leaf.local,
      });
    }
  }

  const sketches: ViewportInput['sketches'] = [];
  if (mode !== 'sketch') {
    for (const part of s.doc.parts) {
      if (!partShown(s, part) || outOfContext(part)) continue;
      const result = s.display[part.id]?.result;
      if (!result) continue;
      for (const f of part.features) {
        if (f.type !== 'sketch') continue;
        const selected = s.selection?.kind === 'feature' && s.selection.featureId === f.id;
        const issue = result.statuses.find((st) => st.relatedFeatureId === f.id && st.highlightPoints?.length);
        // Masquée (sur sa ligne, ou toutes les esquisses dans le menu Affichage) : visible seulement choisie ou en erreur.
        if ((!(f as SketchFeature).visible || !s.showSketches) && !selected && !issue) continue;
        const sk = result.sketches.find((x) => x.featureId === f.id);
        if (!sk?.frame) continue;
        const highlightPoints = (issue?.highlightPoints ?? []).map((id) => pointPosition(sk.solved, id)).filter((v): v is Vec2 => !!v);
        sketches.push({ key: f.id, frame: sk.frame, sketch: sk.solved, mode: 'display', emphasis: selected, highlightPoints });
      }
    }
  }

  let session: SketchRenderInput | null = null;
  if (s.mode.kind === 'sketch') {
    const sess = s.mode.session;
    const profile = extractProfiles(sess.sketch);
    const highlight = !profile.ok && (profile.code === 'PROFILE_OPEN' || profile.code === 'PROFILE_BRANCHED') && !sess.start ? profile.positions : [];
    session = sessionRender(sess, highlight);
  }

  const selection: ViewportInput['selection'] = [];
  if (s.selection && (s.selection.kind === 'face' || s.selection.kind === 'edge')) selection.push({ partId: s.selection.partId, kind: s.selection.kind, index: s.selection.index });
  if (s.mode.kind === 'measure') for (const p of s.mode.picks) if (p.kind !== 'vertex') selection.push({ partId: p.partId, kind: p.kind, index: p.index });

  const tool = mode === 'feature' && s.preview?.tool ? { key: s.preview.tool.key, mesh: s.preview.tool.mesh, kind: s.preview.tool.kind } : null;
  const measure = s.mode.kind === 'measure' && s.mode.info?.segment ? s.mode.info.segment : null;
  const featurePicking = s.mode.kind === 'feature' && (s.mode.draft.feature.type === 'fillet' || s.mode.draft.feature.type === 'chamfer' || s.mode.draft.feature.type === 'pattern' || s.mode.draft.feature.type === 'mirror' || s.mode.draft.feature.type === 'split' || s.mode.draft.feature.type === 'draft' || s.mode.draft.feature.type === 'plane' || s.mode.draft.feature.type === 'axis' || (s.mode.draft.feature.type === 'revolve' && s.mode.draft.fields.pick === 'axis') || (s.mode.draft.feature.type === 'extrude' && s.mode.draft.fields.pick === 'upTo') || s.mode.draft.feature.type === 'shell' || s.mode.draft.feature.type === 'flange' || s.mode.draft.feature.type === 'servo');
  // Outils qui demandent des arêtes, ou une arête aussi bien qu'une face : portée de sélection élargie.
  const draftType = s.mode.kind === 'feature' ? s.mode.draft.feature.type : null;
  const edgePicking: ViewportInput['edgePicking'] =
    draftType === 'fillet' || draftType === 'chamfer' || draftType === 'flange'
      ? 'only'
      : s.mode.kind === 'measure' || s.mode.kind === 'fastener' || draftType === 'axis' || draftType === 'plane' || draftType === 'revolve' || draftType === 'pattern' || draftType === 'servo'
        ? 'also'
        : null;
  // Arêtes déjà choisies (congé, chanfrein, bord plié) : surlignées sur la pièce d'avant l'opération.
  const draft = s.mode.kind === 'feature' ? s.mode.draft : null;
  const draftEdges = draft && (draft.feature.type === 'fillet' || draft.feature.type === 'chamfer' || draft.feature.type === 'flange') ? draft.feature.params.edges : [];
  const baseMesh = draft ? s.display[draft.partId]?.mesh : null;
  const chosenEdges = draftEdges.length && baseMesh ? edgeRefSegments(baseMesh, draftEdges) : [];
  // Arête repérée depuis la liste du panneau (survolée, sinon cliquée), en avant des autres.
  const focus = draft && s.edgeFocus?.draftId === draft.feature.id ? (s.edgeFocus.hover ?? s.edgeFocus.picked) : null;
  const focusedRef = focus !== null ? draftEdges[focus] : undefined;
  const focusedEdges = focusedRef && baseMesh ? edgeRefSegments(baseMesh, [focusedRef]) : [];
  // Centre de gravité de la pièce active (pièce entière : pas pendant une coupe ni une esquisse).
  const points: { at: Vec3; label: string }[] = [];
  const active = s.display[s.activePartId]?.result.analysis;
  if (s.showCentroid && allows(s.level, 'view-centroid') && !cut && mode !== 'sketch' && active?.centroid) points.push({ at: active.centroid, label: 'G' });
  // Plans de construction des pièces affichées (hors esquisse) ; pendant la modification d'une
  // étape, ceux de son aperçu. Celui modifié ou sélectionné est mis en avant.
  const datumPlanes: NonNullable<ViewportInput['datumPlanes']> = [];
  const datumAxes: NonNullable<ViewportInput['datumAxes']> = [];
  if (mode !== 'sketch' && !cut) {
    const editing = s.mode.kind === 'feature' ? s.mode.draft.feature.id : null;
    const selectedId = s.selection?.kind === 'feature' ? s.selection.featureId : null;
    for (const part of s.doc.parts) {
      if (!partShown(s, part)) continue;
      const result = (s.mode.kind === 'feature' && s.mode.draft.partId === part.id ? s.preview?.parts[part.id] : undefined) ?? s.display[part.id]?.result;
      // Plan ou axe masqué (sur sa ligne, ou tous dans le menu Affichage) : visible seulement modifié ou choisi.
      const hidden = (id: string) => id !== editing && id !== selectedId && (!s.showDatums || (part.features.find((x) => x.id === id) as { visible?: boolean } | undefined)?.visible === false);
      for (const pl of result?.planes ?? []) {
        if (hidden(pl.featureId)) continue;
        const f = part.features.find((x) => x.id === pl.featureId);
        const label = f?.name ?? (s.mode.kind === 'feature' && s.mode.draft.feature.id === pl.featureId ? s.mode.draft.feature.name : 'Plan');
        datumPlanes.push({ key: pl.featureId, frame: pl.frame, label, active: pl.featureId === editing || pl.featureId === selectedId });
      }
      for (const ax of result?.axes ?? []) {
        if (hidden(ax.featureId)) continue;
        const f = part.features.find((x) => x.id === ax.featureId);
        const label = f?.name ?? (s.mode.kind === 'feature' && s.mode.draft.feature.id === ax.featureId ? s.mode.draft.feature.name : 'Axe');
        datumAxes.push({ key: ax.featureId, point: ax.point, dir: ax.dir, label, active: ax.featureId === editing || ax.featureId === selectedId });
      }
    }
  }
  // Images de référence (calques) : celles de l'historique, et celle en cours d'édition.
  const images: NonNullable<ViewportInput['images']> = [];
  for (const p of s.doc.parts) {
    if (!partShown(s, p)) continue;
    const editing = s.mode.kind === 'feature' && s.mode.draft.partId === p.id ? s.mode.draft.feature : null;
    const result = (editing ? s.preview?.parts[p.id] : undefined) ?? s.display[p.id]?.result;
    for (const im of result?.images ?? []) {
      const f = (editing?.id === im.featureId ? editing : p.features.find((x) => x.id === im.featureId)) as ImageFeature | undefined;
      if (!f || f.type !== 'image' || !f.visible) continue;
      const resource = s.doc.resources[f.params.resourceId] ?? (s.pendingImage?.id === f.params.resourceId ? s.pendingImage : undefined);
      const source = resource ? imageSource(resource, f.params) : null;
      if (!source) continue;
      const size = imageSize(f.params);
      const pr = f.params;
      images.push({ key: `${f.id}|${JSON.stringify(pr)}|${JSON.stringify(im.frame)}`, frame: im.frame, center: pr.center, width: size.w, height: size.h, rotation: pr.rotation, mirror: pr.mirror, opacity: pr.opacity, source });
    }
  }
  // Lignes de pli des tôles dépliées, coupées au contour de la tôle à plat.
  const bendLines: NonNullable<ViewportInput['bendLines']> = [];
  if (s.unfolded && mode === 'model') {
    for (const p of s.doc.parts) {
      const flat = s.display[p.id]?.result.flat;
      if (!flat?.mesh || !partShown(s, p)) continue;
      const face = largestPlanarFace(flat.mesh);
      const outline = face >= 0 ? faceOutline(flat.mesh, face) : null;
      if (!outline) continue;
      for (const bend of flat.bends) {
        bend.lines.forEach((l, k) => {
          const h = dot3(sub3(l.point, outline.frame.origin), outline.frame.normal);
          for (const [a, b] of clipLineToOutline(outline, l.point, l.dir)) {
            const label = k === 0 ? `${formatNumber(Math.abs(bend.angle), 0)}° ${bend.angle >= 0 ? '↑' : '↓'}` : undefined;
            bendLines.push({ a: frameToWorld(outline.frame, a, h), b: frameToWorld(outline.frame, b, h), ...(label ? { label } : {}) });
          }
        });
      }
    }
  }
  // Survol dans la liste : la pièce elle-même, ou sa place dans l'assemblage si c'est une voisine.
  const hoverLeaf = context && s.hoverPart && s.hoverPart !== context.partId ? context.leaves.find((l) => l.partId === s.hoverPart) : undefined;
  const spotlightId = hoverLeaf ? `${CONTEXT_PREFIX}${hoverLeaf.key}` : s.hoverPart;
  // Étape « Déplacer » en cours : manipulateur sur le centre de rotation, après le décalage.
  const moving = s.mode.kind === 'feature' && s.mode.draft.feature.type === 'move' ? s.mode.draft.feature.params : null;
  const gizmo = moving
    ? { origin: { x: moving.center.x + moving.translation.x, y: moving.center.y + moving.translation.y, z: moving.center.z + moving.translation.z }, rings: true }
    : null;
  // Perçage aux points choisis : chaque point de l'esquisse est une pastille à cliquer.
  const anchors: NonNullable<ViewportInput['anchors']> = [];
  if (draft?.feature.type === 'hole' && draft.feature.params.points) {
    const chosen = new Set(draft.feature.params.points);
    const result = s.preview?.parts[draft.partId] ?? s.display[draft.partId]?.result;
    const sk = result?.sketches.find((x) => x.featureId === (draft.feature as HoleFeature).params.sketchId);
    if (sk?.frame) {
      // Un point choisi peut être confondu avec le représentant proposé (coin d'un rectangle).
      const chosenAt = [...chosen].map((id) => pointPosition(sk.solved, id)).filter((v): v is Vec2 => !!v);
      for (const c of holeCandidates(sk.solved)) {
        const id = chosen.has(c.id) ? c.id : ([...chosen].find((k) => { const at = pointPosition(sk.solved, k); return at && Math.abs(at.x - c.at.x) < 1e-6 && Math.abs(at.y - c.at.y) < 1e-6; }) ?? c.id);
        const on = chosen.has(id) || chosenAt.some((a) => Math.abs(a.x - c.at.x) < 1e-6 && Math.abs(a.y - c.at.y) < 1e-6);
        anchors.push({ key: `hole|${id}`, at: frameToWorld(sk.frame, c.at), title: on ? 'Point percé — cliquez pour le retirer' : 'Cliquez pour percer ici', active: on });
      }
    }
  }
  return { mode: mode === 'joint' || mode === 'fastener' || mode === 'pick-fab-face' || mode === 'pick-sim-face' ? 'model' : mode, parts, tool, sketches, session, selection: cut ? [] : selection, measure, featurePicking, edgePicking, fitRequest: s.fitRequest, sectionFaces, points, datumPlanes, datumAxes, bendLines, images, chosenEdges, focusedEdges, gizmo, anchors, spotlight: mode === 'model' ? spotlightId : null };
}

/**
 * Place la saisie d'une cote au-delà de son libellé (du côté opposé à l'élément coté), pour que la
 * cote reste visible pendant la frappe.
 */
function editorPlacement(session: SketchSession, viewport: Viewport): Record<string, string> {
  const ed = session.editor!;
  const W = viewport.size.width;
  const H = viewport.size.height;
  const anchor = viewport.projectSketchPoint(session.frame, ed.anchor);
  const pending = pendingDimension(session);
  const at = pending && dimensionLabelPosition(session.sketch, pending, viewport.pixelSize());
  const label = at ? viewport.projectSketchPoint(session.frame, at) : null;
  const clampX = (x: number) => Math.min(Math.max(x, 140), W - 140);
  if (!label) return { left: `${clampX(anchor.x)}px`, top: `${Math.max(anchor.y, 150)}px` };
  const dx = label.x - anchor.x;
  const dy = label.y - anchor.y;
  const gap = 18;
  if (Math.abs(dy) >= Math.abs(dx)) {
    // Au-dessus ou au-dessous du libellé ; de l'autre côté s'il n'y a pas la place.
    const room = 250;
    const above = dy < 0 ? label.y > room : label.y > H - room;
    return above
      ? { left: `${clampX(label.x)}px`, top: `${label.y - gap}px`, transform: 'translate(-50%, -100%)' }
      : { left: `${clampX(label.x)}px`, top: `${label.y + gap}px`, transform: 'translate(-50%, 0)' };
  }
  const right = dx > 0 ? label.x < W - 320 : label.x < 320;
  const top = `${Math.min(Math.max(label.y, 90), H - 90)}px`;
  return right ? { left: `${label.x + gap + 30}px`, top, transform: 'translate(0, -50%)' } : { left: `${label.x - gap - 30}px`, top, transform: 'translate(-100%, -50%)' };
}

function DimensionEditorPopup({ session, viewport }: { session: SketchSession; viewport: Viewport }) {
  const c = useController();
  const ed = session.editor!;
  const place = editorPlacement(session, viewport);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    if (ed.fresh) el.select();
    else el.setSelectionRange(el.value.length, el.value.length);
  }, [ed.mode, ed.constraintId, ed.choice]);
  const title = ed.mode === 'edit' ? 'Modifier la cote' : 'Nouvelle cote';
  const unit = editorUnit(session);
  const driven = !!ed.driven;
  return (
    <div class="floating-editor" role="dialog" aria-label={title} style={place} onPointerDown={(e) => e.stopPropagation()}>
      <div class="title">{title}</div>
      {ed.mode === 'create' && ed.candidates.length > 1 ? (
        <div class="segmented" role="group" aria-label="Type de cote">
          {ed.candidates.map((cand, i) => (
            <button key={cand.label} type="button" aria-pressed={i === ed.choice} onClick={() => c.updateSession((s) => setEditorChoice(s, i))}>
              {cand.label}
            </button>
          ))}
        </div>
      ) : null}
      <div class="row">
        <NumberInput
          inputRef={inputRef}
          ariaLabel={unit === '°' ? 'Valeur de l’angle en degrés' : 'Valeur de la cote en millimètres'}
          unit={unit}
          value={ed.text}
          invalid={!!ed.error}
          readOnly={driven}
          min={0}
          onInput={(text) => (driven ? undefined : c.updateSession((s) => setEditorText(s, text)))}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              e.stopPropagation();
              c.updateSession(confirmEditor);
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              c.updateSession(cancelEditor);
            }
          }}
        />
        <button type="button" class="btn btn-primary btn-small" onClick={() => c.updateSession(confirmEditor)}>
          OK
        </button>
      </div>
      <label class="checkbox-row" title="Cote de référence : affiche la mesure sans contraindre l’esquisse">
        <input type="checkbox" checked={driven} onChange={() => c.updateSession((s) => setEditorDriven(s, !driven))} />
        <span>Pilotée</span>
      </label>
      {ed.error ? (
        <div class="field-error" role="alert" style={{ marginTop: '6px' }}>
          <Icon name="error" />
          <span>
            {ed.error}
            {ed.canDrive ? (
              <>
                {' '}
                <button type="button" class="btn btn-small" onClick={() => c.updateSession(addDrivenDimension)}>
                  Poser en pilotée
                </button>
              </>
            ) : null}
          </span>
        </div>
      ) : (
        <div class="field-help" style={{ marginTop: '6px' }}>
          Entrée pour valider, Échap pour annuler.
        </div>
      )}
    </div>
  );
}

function DrawInputBox({ session }: { session: SketchSession }) {
  const c = useController();
  const input = session.input!;
  const refs = useRef<(HTMLInputElement | null)[]>([]);
  const typed = input.values.some((v) => v);
  // Dimensions du tracé sous le curseur : point de départ des flèches et de la molette.
  const current = drawInputCurrentValues(session);
  useEffect(() => {
    // Dès qu'une valeur a été tapée, le champ actif prend le focus (curseur en fin de texte).
    if (!typed) return;
    const el = refs.current[input.active];
    if (el && document.activeElement !== el) {
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }
  }, [typed, input.active]);
  return (
    <div class="draw-input" role="group" aria-label="Dimensions au clavier" onPointerDown={(e) => e.stopPropagation()}>
      {input.labels.map((label, i) => (
        <label key={label}>
          {label}
          <NumberInput
            inputRef={(el) => {
              refs.current[i] = el;
            }}
            value={input.values[i] ?? ''}
            unit={label === 'Angle' ? '°' : 'mm'}
            {...(label === 'Angle' ? {} : { min: label === 'Côtés' ? 3 : MIN_POSITIVE })}
            ariaLabel={label === 'Angle' ? 'Angle en degrés' : `${label} en millimètres`}
            {...(current[i] !== undefined ? { fallback: current[i], placeholder: formatNumber(current[i]!) } : {})}
            onInput={(text) => c.updateSession((s) => setInputValue(s, i, text))}
            onFocus={() => c.updateSession((s) => setInputActive(s, i))}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                e.stopPropagation();
                c.updateSession(confirmInput);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                (e.target as HTMLInputElement).blur();
                c.updateSession(sketchEscape);
              }
            }}
          />
        </label>
      ))}
      <span class="hint">{input.error ? <span class="field-error">{input.error}</span> : 'Tapez les valeurs (Tab pour passer au champ suivant), puis Entrée.'}</span>
    </div>
  );
}

/** Réglages de la vue en coupe : plan, position (curseur), moitié montrée. */
function SectionPanel() {
  const c = useController();
  const section = useAppState((s) => (s.workspace === 'parts' ? s.section : null));
  const range = useAppState((s) => (s.section ? c.sectionRange(s.section.plane) : null), (a, b) => JSON.stringify(a) === JSON.stringify(b));
  if (!section) return null;
  const [lo, hi] = range ?? [-50, 50];
  const pad = Math.max(1, (hi - lo) * 0.02);
  return (
    <div class="section-panel" role="group" aria-label="Vue en coupe">
      <div class="section-head">
        <Icon name="section" />
        <strong>Vue en coupe</strong>
        <IconButton icon="close" label="Quitter la vue en coupe" small onClick={() => c.setSection(null)} />
      </div>
      <div class="segmented" role="group" aria-label="Plan de coupe">
        {(['XY', 'XZ', 'YZ'] as const).map((plane) => (
          <button key={plane} type="button" aria-pressed={section.plane === plane} title={`Couper parallèlement au plan ${plane}`} onClick={() => c.setSection({ plane })}>
            {plane}
          </button>
        ))}
      </div>
      <label class="section-slider">
        <span>
          Position : <strong>{formatLength(section.offset, 1)}</strong>
        </span>
        <input
          type="range"
          aria-label="Position du plan de coupe"
          min={Math.floor((lo - pad) * 10) / 10}
          max={Math.ceil((hi + pad) * 10) / 10}
          step={0.1}
          value={section.offset}
          onInput={(e) => c.setSection({ offset: Number((e.target as HTMLInputElement).value) })}
        />
      </label>
      <label class="checkbox-row">
        <input type="checkbox" checked={section.flip} onChange={() => c.setSection({ flip: !section.flip })} />
        <span>Voir l’autre moitié</span>
      </label>
    </div>
  );
}

const DISPLAY_LABELS: Record<DisplayStyle, { label: string; help: string }> = {
  'shaded-edges': { label: 'Ombré avec arêtes', help: 'L’affichage habituel' },
  shaded: { label: 'Ombré sans arêtes', help: 'Rendu lisse, pour présenter' },
  render: { label: 'Rendu', help: 'Éclairage studio : reflets, ombres au sol, ombrage des creux' },
  'hidden-lines': { label: 'Arêtes cachées en pointillés', help: 'Comme un dessin technique : on voit les trous et ce qui est derrière' },
  transparent: { label: 'Transparent', help: 'Voir à travers la matière : l’intérieur, les poches, les perçages' },
  wireframe: { label: 'Fil de fer', help: 'Les arêtes seules, toutes visibles' },
  monochrome: { label: 'Noir et blanc', help: 'Faces blanches, arêtes noires : lisible imprimé ou en capture' },
};

/** Bouton « Affichage » : choix du mode d'affichage des pièces. */
function DisplayMenu() {
  const c = useController();
  const style = useAppState((s) => s.displayStyle);
  const edgeWidth = useAppState((s) => s.edgeWidth);
  const zoomSpeed = useAppState((s) => s.zoomSpeed);
  const colorMode = useAppState((s) => s.colorMode);
  const showSketches = useAppState((s) => s.showSketches);
  const showDatums = useAppState((s) => s.showDatums);
  const inFabrication = useAppState((s) => s.workspace === 'fabrication');
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);
  return (
    <div class="display-menu" ref={root}>
      <IconButton id="view-display" icon="display" label={`Affichage : ${DISPLAY_LABELS[style].label}`} pressed={open} onClick={() => setOpen(!open)} />
      {open ? (
        <div class="menu display-menu-list" role="menu" aria-label="Affichage des pièces">
          {DISPLAY_STYLES.map((d) => (
            <button
              key={d}
              type="button"
              role="menuitemradio"
              aria-checked={style === d}
              class="menu-item"
              title={DISPLAY_LABELS[d].help}
              onClick={() => {
                c.setDisplayStyle(d);
                setOpen(false);
              }}
            >
              <Icon name={style === d ? 'check' : 'blank'} />
              <span>{DISPLAY_LABELS[d].label}</span>
            </button>
          ))}
          <div class="menu-sep" role="separator" />
          <span class="menu-caption">Couleurs des pièces</span>
          {(['design', 'materials'] as const).map((m) => (
            <button
              key={m}
              type="button"
              role="menuitemradio"
              aria-checked={inFabrication ? m === 'materials' : colorMode === m}
              disabled={inFabrication}
              class="menu-item"
              title={m === 'design' ? 'La couleur choisie pour chaque pièce, pratique pour les distinguer en dessinant.' : 'La couleur de la matière de chaque pièce (Fabrication › Matières) : l’objet tel qu’il sera fabriqué.'}
              onClick={() => {
                c.setColorMode(m);
                setOpen(false);
              }}
            >
              <Icon name={(inFabrication ? m === 'materials' : colorMode === m) ? 'check' : 'blank'} />
              <span>{m === 'design' ? 'De conception' : 'Matières réelles'}</span>
            </button>
          ))}
          {inFabrication ? <span class="menu-caption menu-note">Toujours les matières réelles dans l’atelier Fabrication.</span> : null}
          <div class="menu-sep" role="separator" />
          <span class="menu-caption">Afficher</span>
          {([
            ['sketches', 'Esquisses', showSketches, 'Toutes les esquisses de la vue (celle choisie dans l’historique reste visible)'],
            ['datums', 'Plans et axes', showDatums, 'Tous les plans et axes de construction'],
          ] as const).map(([what, label, on, help]) => (
            <button key={what} type="button" role="menuitemcheckbox" aria-checked={on} class="menu-item" title={help} onClick={() => c.setShownInView(what, !on)}>
              <Icon name={on ? 'check' : 'blank'} />
              <span>{label}</span>
            </button>
          ))}
          <div class="menu-sep" role="separator" />
          <label class="field edge-width-field">
            <span class="field-label">
              Épaisseur des arêtes : <strong>{formatNumber(edgeWidth, 1)} px</strong>
            </span>
            <input id="view-edge-width" type="range" min={0.5} max={4} step={0.5} value={edgeWidth} onInput={(e) => c.setEdgeWidth(Number((e.target as HTMLInputElement).value))} />
          </label>
          <label class="field edge-width-field">
            <span class="field-label">
              Vitesse du zoom (molette) : <strong>× {formatNumber(zoomSpeed, 1)}</strong>
            </span>
            <input id="view-zoom-speed" type="range" min={0.2} max={4} step={0.1} value={zoomSpeed} onInput={(e) => c.setZoomSpeed(Number((e.target as HTMLInputElement).value))} />
          </label>
        </div>
      ) : null}
    </div>
  );
}

function ViewControls() {
  const c = useController();
  const projection = useAppState((s) => s.projection);
  const section = useAppState((s) => s.section);
  const canSection = useAppState((s) => s.workspace === 'parts' && allows(s.level, 'view-section'));
  const sketching = useAppState((s) => s.mode.kind === 'sketch');
  const grid = useAppState((s) => (s.mode.kind === 'sketch' ? s.mode.session.snapToGrid : false));
  const objects = useAppState((s) => (s.mode.kind === 'sketch' ? s.mode.session.snapToObjects : false));
  const views: StandardView[] = ['iso', 'front', 'top', 'right'];
  const icons: Record<string, string> = { iso: 'iso', front: 'front', top: 'top', right: 'right' };
  if (sketching) {
    return (
      <div class="view-controls">
        <div class="cluster">
          <IconButton icon="target" label="Vue normale à l’esquisse" onClick={() => c.lookAtSketch()} />
          <IconButton icon="fit" label="Cadrer tout (F)" onClick={() => c.fitAll()} />
        </div>
        <div class="cluster">
          <IconButton
            icon="grid"
            label={grid ? 'Aimantation à la grille : activée (cliquer pour la couper ; Alt maintenu : aucun accrochage)' : 'Aimantation à la grille : coupée (cliquer pour l’activer)'}
            pressed={grid}
            onClick={() => c.updateSession(toggleSnapToGrid)}
          />
          <IconButton
            icon="magnet"
            label={objects ? 'Accrochage aux objets : activé (points, milieux, courbes, axes ; cliquer pour le couper)' : 'Accrochage aux objets : coupé (cliquer pour l’activer)'}
            pressed={objects}
            onClick={() => c.updateSession(toggleSnapToObjects)}
          />
        </div>
      </div>
    );
  }
  return (
    <div class="view-controls" role="toolbar" aria-label="Vues">
      <div class="cluster">
        {views.map((v) => (
          <IconButton key={v} icon={icons[v]!} label={`Vue ${STANDARD_VIEWS[v].label} (${STANDARD_VIEWS[v].key})`} onClick={() => c.setView(v)} />
        ))}
      </div>
      <div class="cluster">
        <IconButton icon="fit" label="Cadrer tout (F)" onClick={() => c.fitAll()} />
        <DisplayMenu />
        {canSection ? (
          <IconButton
            icon="section"
            label={section ? 'Coupe : activée (cliquer pour revoir la pièce entière)' : 'Coupe : voir l’intérieur de la pièce, coupée par un plan'}
            pressed={!!section}
            onClick={() => c.setSection(section ? null : {})}
          />
        ) : null}
        <IconButton
          icon={projection === 'perspective' ? 'perspective' : 'orthographic'}
          label={projection === 'perspective' ? 'Projection : perspective (cliquer pour orthographique)' : 'Projection : orthographique (cliquer pour perspective)'}
          onClick={() => c.setProjection(projection === 'perspective' ? 'orthographic' : 'perspective')}
        />
      </div>
    </div>
  );
}

/** Suites d'un recalcul arrêté : le reprendre, corriger l'étape en cause ou revenir en arrière. */
function StoppedActions() {
  const c = useController();
  const data = useAppState(
    (s) => ({ step: !!s.calcStopped?.featureId, undo: s.history.past[s.history.past.length - 1]?.label ?? null }),
    (a, b) => a.step === b.step && a.undo === b.undo,
  );
  return (
    <span class="stopped-actions">
      <button type="button" class="btn btn-small btn-primary" onClick={() => c.resumeCalculation()}>
        Reprendre
      </button>
      {data.step ? (
        <button type="button" class="btn btn-small" onClick={() => c.editStoppedStep()}>
          Modifier l’étape
        </button>
      ) : null}
      {data.undo ? (
        <button type="button" class="btn btn-small" title={`Annuler : ${data.undo}`} onClick={() => c.undo()}>
          Annuler la modification
        </button>
      ) : null}
    </span>
  );
}

function Banner() {
  const info = useAppState(
    (s) => {
      if (s.mode.kind === 'sketch') return { kind: 'sketch', text: `Mode esquisse — outil ${TOOL_LABELS[s.mode.session.tool]}` };
      if (s.gizmoReadout) return { kind: 'sketch', text: s.gizmoReadout };
      if (s.mode.kind === 'feature') return { kind: s.mode.draft.feature.type === 'pocket' || s.mode.draft.feature.type === 'hole' || s.mode.draft.feature.type === 'servo' ? 'preview cut' : 'preview', text: 'Aperçu — non validé' };
      if (s.mode.kind === 'pick-support') return { kind: 'sketch', text: 'Choisissez un plan ou une face plane' };
      if (s.mode.kind === 'measure') return { kind: 'sketch', text: 'Mesure : cliquez des arêtes ou des faces' };
      if (s.calcStopped) {
        const n = stepNames(s, s.calcStopped);
        return { kind: 'stopped', text: `Calcul arrêté après ${Math.max(1, Math.round(s.calcStopped.ms / 1000))} s : ${n.part}${n.feature ? ` · ${n.feature}` : ''}` };
      }
      const stale = s.doc.parts.find((p) => s.display[p.id]?.stale && s.display[p.id]!.result.failedFeatureId);
      if (stale) {
        const result = s.display[stale.id]!.result;
        const failedStatus = result.statuses.find((st) => st.featureId === result.failedFeatureId);
        const rootId = failedStatus?.blockedBy ?? result.failedFeatureId;
        const root = stale.features.find((f) => f.id === rootId);
        return { kind: 'stale', text: `« ${stale.name} » n’est plus à jour : corrigez l’étape « ${root?.name ?? '?'} » (en rouge dans l’historique).` };
      }
      // Conception dans l'assemblage : rappel, et retour à l'onglet Assemblage.
      const ctx = s.assemblyContext && !s.assemblyContext.auto && s.workspace === 'parts' ? s.doc.assembly?.instances.find((i) => i.id === s.assemblyContext!.instanceId) : undefined;
      if (ctx && ctx.partId === s.activePartId) return { kind: 'context', text: `Dans l’assemblage : « ${ctx.name} », entourée des pièces voisines (liaisons à zéro)` };
      return null;
    },
    (a, b) => JSON.stringify(a) === JSON.stringify(b),
  );
  const c = useController();
  if (!info) return null;
  return (
    <div class={`overlay-banner ${info.kind}`} role="status">
      <Icon name={info.kind === 'stale' || info.kind === 'stopped' ? 'warning' : info.kind.startsWith('preview') ? 'info' : info.kind === 'context' ? 'pivot' : 'sketch'} />
      <span>{info.text}</span>
      {info.kind === 'stopped' ? <StoppedActions /> : null}
      {info.kind === 'context' ? (
        <button type="button" class="tl-link" id="leave-context" onClick={() => c.leaveAssemblyContext()}>
          Revenir à l’assemblage
        </button>
      ) : null}
    </div>
  );
}

const IDENTITY_FRAME: readonly number[] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

export function ViewportHost() {
  const c = useController();
  const container = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState<Viewport | null>(null);
  const [, setTick] = useState(0);
  const tickPending = useRef(false);
  const state = useAppState((s) => s);
  // Une image de référence a fini de se charger : nouveau rendu.
  useEffect(() => onImageReady(() => c.imagesChanged()), []);
  const input = useMemo(
    () => {
      const partId = state.workspace === 'simulation' ? c.simulationPartId() : c.renderShowsScenario() ? SCENARIO_STUDY : null;
      // Scénario de mouvement : l'assemblage aux réglages déjà calculés pour le panneau (un seul calcul).
      const scenario = partId === SCENARIO_STUDY ? (c.scenarioState()?.settled ?? null) : null;
      const built = state.workspace === 'simulation' ? buildViewportInput(state, { partId, source: partId ? c.simulationSource(partId) : null, scenario }) : buildViewportInput(state, { partId, source: null, scenario });
      // Repère de la scène dans l'assemblage : celui de la pièce modifiée (onglet Pièces), l'assemblage lui-même sinon.
      const frame = state.workspace === 'parts' ? (activeContext(state)?.matrix ?? IDENTITY_FRAME) : state.workspace === 'assembly' ? IDENTITY_FRAME : undefined;
      // Atelier Rendu : toujours le style Rendu ; la scène réglée sert aussi au style Rendu des autres ateliers.
      const displayStyle = state.workspace === 'render' ? 'render' : state.displayStyle;
      return { ...built, displayStyle, render: renderSettings(state.doc.render), bare: state.workspace === 'render', edgeWidth: state.edgeWidth, zoomSpeed: state.zoomSpeed, ...(frame ? { frame } : {}) };
    },
    [state.renderScenario, state.simulationPart, state.simulationRun, state.topologyRun, state.simulationDisplay, state.simulationDeformed, state.simulationAnimate, state.activePartId, state.doc, state.display, state.mode, state.selection, state.preview, state.fitRequest, state.workspace, state.assemblySelection, state.assemblyHand, state.fabricationTab, state.printPlate, state.printPlateId, state.printItem, state.printVariants, state.brush, state.mode.kind === 'joint' ? state.hover : null, state.section, state.sectionParts, state.showCentroid, state.unfolded, state.imageVersion, state.pendingImage, state.level, state.collisionCheck, state.collisions, state.isolatedPartId, state.isolatedEnsembleId, state.ensembleTab, state.explode, state.displayStyle, state.edgeWidth, state.zoomSpeed, state.colorMode, state.assemblyContext, state.mechanismHover, state.mechanismRun, state.mechanismTime, state.scenarioId, state.scenarioLive, state.scenarioTime, state.timelineBake, state.hoverPart, state.hoverJoint, state.sketchBase, state.showSketches, state.showDatums, state.versionView, state.edgeFocus],
  );
  const kernel = state.kernel;
  const session = state.mode.kind === 'sketch' ? state.mode.session : null;

  useEffect(() => {
    if (!container.current) return;
    let v: Viewport;
    try {
      v = new Viewport(container.current, {
        onPick: (pick, info) => c.handlePick(pick, info),
        onHover: (pick) => c.setHover(pick),
        edgeHint: (pick) => c.edgePickHint(pick),
        onAssemblyDrag: (event) => c.assemblyDrag(event),
        onGizmo: (event) => c.gizmoDrag(event),
        onPlanePick: (plane) => c.pickPlane(plane),
        onSketchPointer: (type, p, mods) => {
          if (type === 'move') c.updateSession((s) => pointerMove(s, p, mods));
          else if (type === 'down') c.updateSession((s) => pointerDown(s, p, mods));
          else if (type === 'up') c.updateSession((s) => pointerUp(s));
          else c.updateSession((s) => pointerLeave(s));
        },
        onSketchLabelDrag: (id, phase, p) => c.updateSession((s) => moveDimensionLabel(s, id, p, phase)),
        onSketchLabel: (id, action) => {
          if (action === 'edit') c.updateSession((s) => editDimension(s, id));
          else c.updateSession((s) => selectConstraint(s, id, true));
        },
        onSketchScale: (px) => c.updateSession((s) => setPixelSize(s, px)),
        onAnchorPick: (key) => {
          if (key.startsWith('hole|')) return c.toggleHolePoint(key.slice(5));
          const [leafKey, sketchId, pointId] = key.split('|');
          c.pickJointPoint(leafKey!, sketchId!, pointId!);
        },
        onViewChange: () => {
          if (tickPending.current) return;
          tickPending.current = true;
          requestAnimationFrame(() => {
            tickPending.current = false;
            const st = c.state;
            if (st.mode.kind === 'sketch' && st.mode.session.editor) setTick((n) => n + 1);
          });
        },
        onContextLost: () => c.toast('error', 'L’affichage 3D a été interrompu par le navigateur. Rechargez la page (votre travail est sauvegardé automatiquement).'),
      });
    } catch (err) {
      const probe = document.createElement('canvas');
      const hasWebGL = !!(probe.getContext('webgl2') ?? probe.getContext('webgl'));
      c.toast(
        'error',
        hasWebGL
          ? 'La vue 3D n’a pas pu démarrer. Rechargez la page ; si le problème continue, signalez-le avec le détail ci-dessous.'
          : 'La vue 3D ne peut pas démarrer : WebGL est indisponible ou désactivé dans ce navigateur.',
        { detail: (err as Error).stack ?? (err as Error).message },
      );
      return;
    }
    setViewport(v);
    c.attachViewport(v);
    const media = window.matchMedia?.('(prefers-color-scheme: dark)');
    const onScheme = () => v.setPalette();
    media?.addEventListener?.('change', onScheme);
    return () => {
      media?.removeEventListener?.('change', onScheme);
      c.attachViewport(null);
      v.dispose();
    };
  }, []);

  useEffect(() => {
    viewport?.setInput(input);
  }, [viewport, input]);

  // Panneaux flottants (écran large) : place qu'ils prennent sur la vue, à gauche et à droite.
  // Mesurée à chaque rendu, au redimensionnement et pendant leurs animations de repli.
  const measureInsets = useRef<() => void>(() => undefined);
  measureInsets.current = () => {
    const host = container.current;
    const main = host?.closest<HTMLElement>('.main');
    if (!host || !main || !viewport) return;
    const vp = host.getBoundingClientRect();
    const overlap = (selector: string, side: 'left' | 'right') => {
      const panel = main.querySelector<HTMLElement>(`:scope > ${selector}`);
      if (!panel || getComputedStyle(panel).position !== 'absolute') return 0;
      const r = panel.getBoundingClientRect();
      // Volet du bas (petit écran) : il ne prend pas un côté de la vue.
      if (r.width === 0 || r.width > vp.width * 0.6) return 0;
      return Math.max(0, Math.round(side === 'left' ? r.right - vp.left : vp.right - r.left));
    };
    const left = overlap('.left-panel', 'left');
    const right = overlap('.right-panel', 'right');
    // Bandeau du haut posé sur la vue (écran large) : sa hauteur est cachée.
    const header = document.querySelector<HTMLElement>('.app-header');
    const top = header ? Math.max(0, Math.round(header.getBoundingClientRect().bottom - vp.top)) : 0;
    main.style.setProperty('--vp-inset-l', `${left}px`);
    main.style.setProperty('--vp-inset-r', `${right}px`);
    main.style.setProperty('--vp-inset-t', `${top}px`);
    viewport.setInsets(left, right, top);
  };
  useEffect(() => measureInsets.current());
  useEffect(() => {
    const main = container.current?.closest<HTMLElement>('.main');
    if (!main) return;
    let frame = 0;
    let running = 0;
    const loop = () => {
      measureInsets.current();
      frame = running > 0 ? requestAnimationFrame(loop) : 0;
    };
    const isPanel = (e: Event) => e.target instanceof HTMLElement && e.target.parentElement === main && e.target.classList.contains('panel');
    const onStart = (e: TransitionEvent) => {
      if (!isPanel(e) || e.propertyName !== 'transform') return;
      running++;
      if (!frame) frame = requestAnimationFrame(loop);
    };
    const onEnd = (e: TransitionEvent) => {
      if (!isPanel(e) || e.propertyName !== 'transform') return;
      running = Math.max(0, running - 1);
      measureInsets.current();
    };
    const onResize = () => measureInsets.current();
    // La barre d'outils change de hauteur (compactage, onglet, opération en cours).
    const header = document.querySelector('.app-header');
    const observer = new ResizeObserver(onResize);
    if (header) observer.observe(header);
    main.addEventListener('transitionrun', onStart);
    main.addEventListener('transitionend', onEnd);
    main.addEventListener('transitioncancel', onEnd);
    window.addEventListener('resize', onResize);
    return () => {
      cancelAnimationFrame(frame);
      main.removeEventListener('transitionrun', onStart);
      main.removeEventListener('transitionend', onEnd);
      main.removeEventListener('transitioncancel', onEnd);
      window.removeEventListener('resize', onResize);
      observer.disconnect();
    };
  }, [viewport]);

  // Thème choisi dans les préférences : appliqué à la page, puis aux couleurs de la vue 3D.
  const theme = state.theme;
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'auto') root.removeAttribute('data-theme');
    else root.setAttribute('data-theme', theme);
    viewport?.setPalette();
  }, [viewport, theme]);

  return (
    <div class={`viewport-host mode-${state.mode.kind}`} ref={container}>
      <Banner />
      <ViewControls />
      <SectionPanel />
      <MascotBubble />
      {viewport && session?.editor ? <DimensionEditorPopup session={session} viewport={viewport} /> : null}
      {session?.input && session.start ? <DrawInputBox session={session} /> : null}
      {state.opening && kernel.status === 'ready' ? (
        <div class="opening-overlay">
          <div class="loading-card opening-card" role="status">
            <strong>Ouverture de « {state.opening.name} »</strong>
            <div class="opening-bar" role="progressbar" aria-label="Avancement de l’ouverture" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(state.opening.progress * 100)}>
              <span style={{ width: `${Math.round(state.opening.progress * 100)}%` }} />
            </div>
            <span class="opening-percent">{Math.round(state.opening.progress * 100)} %</span>
            <span class="opening-step">{calcStepLabel(state) ?? ' '}</span>
            <button type="button" class="btn btn-small" id="stop-opening" onClick={() => c.stopCalculation()}>
              Arrêter le calcul
            </button>
          </div>
        </div>
      ) : null}
      {kernel.status !== 'ready' ? (
        <div class="loading-overlay">
          <div class="loading-card" role="status">
            {kernel.status === 'loading' ? (
              <>
                <span class="spinner" />
                <strong>Préparation du moteur de calcul 3D…</strong>
              </>
            ) : (
              <>
                <Icon name="error" />
                <strong>Le moteur de calcul n’a pas pu démarrer.</strong>
                <span class="field-help">{kernel.message}</span>
                <span class="field-help">Rechargez la page, ou utilisez un navigateur récent.</span>
              </>
            )}
          </div>
        </div>
      ) : null}
      <span class="visually-hidden" aria-live="polite">
        {session?.message?.text ?? ''}
      </span>
    </div>
  );
}
