/**
 * Propriétés de la pièce active (outil « Propriétés » du secteur Contrôler, ou rappel de la barre
 * d'état) : place dans le projet et matière, volume, masse et encombrement, liaisons.
 */
import type { ComponentChildren } from 'preact';
import { useMemo, useState } from 'preact/hooks';
import { allows } from '../app/levels';
import { JOINT_LABELS } from '../domain/document';
import { ensembleOf, partCounts, partJoints } from '../domain/ensembles';
import { PROCESS_LABELS, sheetOf } from '../domain/material-sheets';
import type { JointKind } from '../domain/model';
import { massOf, partMaterial, partMaterialId } from '../domain/part-material';
import { subassemblyList } from '../domain/subassemblies';
import { formatLength, formatNumber, formatVolume } from '../domain/units';
import { useAppState, useController } from './context';
import { IconButton } from './components/controls';
import { Icon } from './icons';
import { PartMaterialSelect } from './MaterialsUi';

/** Sections repliées (gardées d'une pièce à l'autre). */
const folded = new Set<string>();

function Section(props: { id: string; title: string; count?: number; children: ComponentChildren }) {
  const [open, setOpen] = useState(!folded.has(props.id));
  return (
    <section class="props-section">
      <button
        type="button"
        class="props-toggle"
        aria-expanded={open}
        onClick={() => {
          if (open) folded.add(props.id);
          else folded.delete(props.id);
          setOpen(!open);
        }}
      >
        <Icon name={open ? 'chevron-down' : 'chevron-right'} />
        <span>{props.title}</span>
        {props.count !== undefined ? <span class="count">{props.count}</span> : null}
      </button>
      {open ? <div class="props-body">{props.children}</div> : null}
    </section>
  );
}

export function PropertiesPanel() {
  const c = useController();
  const part = useAppState((s) => s.doc.parts.find((p) => p.id === s.activePartId) ?? s.doc.parts[0]);
  const analysis = useAppState((s) => (part ? s.display[part.id]?.result.analysis : null));
  const sheet = useAppState((s) => (part ? sheetOf(s.doc, part) : undefined));
  const showCentroid = useAppState((s) => s.showCentroid);
  const canCentroid = useAppState((s) => allows(s.level, 'view-centroid'));
  const doc = useAppState((s) => s.doc);
  const partId = part?.id;
  const place = useMemo(() => {
    if (!partId) return null;
    const ensemble = ensembleOf(doc, partId);
    return { count: partCounts(doc).get(partId) ?? 0, ensemble: ensemble ? (subassemblyList(doc).find((e) => e.id === ensemble)?.name ?? null) : null, joints: partJoints(doc, partId) };
  }, [doc, partId]);
  const canJoints = useAppState((s) => allows(s.level, 'workspace:assembly'));
  if (!part || !place) return null;
  const material = partMaterial(partMaterialId(part));
  const solid = analysis && analysis.solidCount > 0 ? analysis : null;
  const size = solid?.bbox ? { x: solid.bbox.max.x - solid.bbox.min.x, y: solid.bbox.max.y - solid.bbox.min.y, z: solid.bbox.max.z - solid.bbox.min.z } : null;
  return (
    <aside class="panel right-panel" aria-label={`Propriétés de « ${part.name} »`}>
      <div class="panel-title">
        <Icon name="info" />
        <span class="panel-title-name" title={part.name}>
          {part.name}
        </span>
        <IconButton icon="close" small label="Fermer les propriétés" onClick={() => c.toggleProperties(false)} />
      </div>
      <div class="panel-content">
        <Section id="part" title="Pièce">
          <dl class="props-list">
            {place.ensemble ? (
              <>
                <dt>Ensemble</dt>
                <dd title={place.ensemble}>{place.ensemble}</dd>
              </>
            ) : null}
            {place.count > 0 ? (
              <>
                <dt>Exemplaires</dt>
                <dd>{place.count}</dd>
              </>
            ) : null}
          </dl>
          <div class="field">
            <span class="field-label">Matière</span>
            <div class="props-material">
              {sheet ? <span class="color-swatch" style={{ background: sheet.color, width: '16px', height: '16px' }} /> : null}
              <PartMaterialSelect partId={part.id} name={part.name} make={part.make ?? ''} />
              <IconButton icon="material" small label="Matières du projet" onClick={() => c.showMaterials()} />
            </div>
            <span class="field-help" id="part-sheet-name">
              {sheet ? PROCESS_LABELS[sheet.process] : `Non choisie (comptée en ${material.name})`}
            </span>
          </div>
        </Section>
        <Section id="measures" title="Propriétés">
          {solid ? (
            <dl class="props-list" aria-live="polite">
              <dt>Volume</dt>
              <dd>{formatVolume(solid.volume)}</dd>
              <dt>Masse (pleine)</dt>
              <dd>≈ {formatNumber(massOf(solid.volume, material), 1)} g</dd>
              {place.count > 1 ? (
                <>
                  <dt>Masse × {place.count}</dt>
                  <dd>≈ {formatNumber(massOf(solid.volume, material) * place.count, 1)} g</dd>
                </>
              ) : null}
              {size ? (
                <>
                  <dt>Encombrement</dt>
                  <dd title="X × Y × Z">
                    {formatLength(size.x, undefined, false)} × {formatLength(size.y, undefined, false)} × {formatLength(size.z)}
                  </dd>
                </>
              ) : null}
              {solid.solidCount > 1 ? (
                <>
                  <dt>Morceaux</dt>
                  <dd>{solid.solidCount} séparés</dd>
                </>
              ) : null}
            </dl>
          ) : (
            <p class="field-help">Pas encore de volume.</p>
          )}
          {solid && canCentroid && solid.centroid ? (
            <label class="checkbox-row" title="Point d’équilibre de la pièce">
              <input type="checkbox" checked={showCentroid} onChange={() => c.toggleCentroid()} />
              <span>
                Centre de gravité ({formatNumber(solid.centroid.x, 1)} ; {formatNumber(solid.centroid.y, 1)} ; {formatNumber(solid.centroid.z, 1)})
              </span>
            </label>
          ) : null}
        </Section>
        {canJoints ? (
          <Section id="joints" title="Liaisons" count={place.joints.length}>
            {place.joints.length === 0 ? <p class="field-help">Aucune liaison.</p> : null}
            <ul class="feature-list joint-list" aria-label={`Liaisons de « ${part.name} »`}>
              {place.joints.map((j) => (
                <li key={`${j.level ?? ''}:${j.id}`}>
                  <div class="feature-row">
                    <button type="button" class="feature-main" title={`${j.name} · ${JOINT_LABELS[j.kind as JointKind]} avec ${j.other}`} onClick={() => c.openJoint(j.level, j.id)}>
                      <Icon name={`joint-${j.kind}`} class="feature-icon" />
                      <span class="feature-texts">
                        <span class="name">{j.name}</span>
                        <span class="status-line">
                          <span class="summary">{j.other}</span>
                        </span>
                      </span>
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </Section>
        ) : null}
      </div>
    </aside>
  );
}
