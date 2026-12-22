/** Panneau des paramètres d'une symétrie. */
import { mirrorSources, PATTERN_SOURCE_TYPES } from '../../domain/document';
import type { MirrorFeature, MirrorPlane, PlaneName } from '../../domain/model';
import { Button, Segmented } from '../../ui/components/controls';
import { DatumPlaneSelect, datumPlanesBefore, PreviewStatus, withParams } from '../../ui/components/feature-fields';
import type { FeaturePanelProps } from '../panel-types';
import { useAppState } from '../../ui/context';

type PlaneChoice = PlaneName | 'face' | 'datum';

/** Nom du côté gardé : selon l'axe pour un plan d'origine (normales +Z, −Y, +X), sinon côté 1 / 2. */
function sideLabel(plane: MirrorPlane, side: 'normal' | 'opposite'): string {
  if (plane.kind === 'plane') {
    const [axis, sign] = plane.plane === 'XY' ? ['Z', 1] : plane.plane === 'XZ' ? ['Y', -1] : ['X', 1];
    return `Garder ${axis}${(side === 'normal' ? sign : -sign) > 0 ? '+' : '−'}`;
  }
  if (plane.kind === 'face') return side === 'normal' ? 'Garder l’extérieur' : 'Garder le côté matière';
  return side === 'normal' ? 'Garder le côté 1' : 'Garder le côté 2';
}

export function MirrorPanel(props: FeaturePanelProps<MirrorFeature>) {
  const { draft, update, setField } = props;
  const f = draft.feature;
  const p = f.params;
  const own = props.part.features.findIndex((x) => x.id === f.id);
  const steps = props.part.features.filter((x, i) => PATTERN_SOURCE_TYPES.includes(x.type) && (own < 0 || i < own));
  const picking = draft.fields.pick === 'plane';
  const datums = datumPlanesBefore(props.part, f.id);
  const chosen = new Set(mirrorSources(p));
  /** Coche ou décoche une étape ; les étapes gardent l'ordre de l'historique. */
  const toggleSource = (id: string) =>
    update((x) => {
      const now = new Set(mirrorSources(x.params));
      if (now.has(id)) now.delete(id);
      else now.add(id);
      const ordered = steps.map((s) => s.id).filter((s) => now.has(s));
      if (ordered.length === 0) return x;
      const [featureId, ...extra] = ordered;
      return withParams(x, { source: { kind: 'feature', featureId: featureId!, ...(extra.length ? { extraFeatureIds: extra } : {}) } });
    });
  const plane: PlaneChoice = picking || p.plane.kind === 'face' ? 'face' : p.plane.kind === 'datum' ? 'datum' : p.plane.plane;
  const otherName = useAppState((st) => (p.source.kind === 'otherPart' ? (st.doc.parts.find((x) => x.id === (p.source as { partId: string }).partId)?.name ?? '?') : null));
  if (p.source.kind === 'otherPart') {
    // Variante symétrique : le reflet d'une autre pièce, par rapport à un plan d'origine ou de construction.
    return (
      <>
        <div class="field">
          <span class="field-label">Variante symétrique de</span>
          <strong>« {otherName} »</strong>
          <span class="field-help">Elle suit les modifications de cette pièce.</span>
        </div>
        <Segmented<PlaneName | 'datum'>
          label="Plan de symétrie (le miroir)"
          value={p.plane.kind === 'datum' ? 'datum' : p.plane.kind === 'plane' ? p.plane.plane : 'YZ'}
          options={[
            { value: 'YZ', label: 'YZ', title: 'Plan YZ : reflet de gauche à droite (selon X)' },
            { value: 'XZ', label: 'XZ', title: 'Plan XZ : reflet d’avant en arrière (selon Y)' },
            { value: 'XY', label: 'XY', title: 'Plan XY : reflet de haut en bas (selon Z)' },
            ...(datums.length ? [{ value: 'datum', label: 'Plan…', title: 'Un plan de construction de cette pièce' } as const] : []),
          ]}
          onChange={(v) => update((x) => withParams(x, { plane: v === 'datum' ? { kind: 'datum', featureId: datums[datums.length - 1]!.id } : { kind: 'plane', plane: v } }))}
        />
        {p.plane.kind === 'datum' ? <DatumPlaneSelect planes={datums} value={p.plane.featureId} onChange={(featureId) => update((x) => withParams(x, { plane: { kind: 'datum', featureId } }))} /> : null}
        <PreviewStatus status={props.status} kind="modify" />
      </>
    );
  }
  return (
    <>
      <Segmented<'part' | 'feature'>
        label="Copier"
        value={p.source.kind}
        options={[
          { value: 'part', label: 'Toute la pièce', title: 'Le reflet de toute la pièce est ajouté' },
          { value: 'feature', label: 'Des étapes', title: 'Seuls les volumes ajoutés ou retirés par les étapes cochées (trous, plots…) sont reproduits' },
        ]}
        onChange={(kind) =>
          update((x) => withParams(x, { source: kind === 'part' ? { kind: 'part' } : { kind: 'feature', featureId: steps[steps.length - 1]?.id ?? '' } }))
        }
      />
      {p.source.kind === 'feature' ? (
        <fieldset class="field pattern-sources">
          <legend class="field-label">Étapes à reproduire</legend>
          {steps.length === 0 ? <span class="field-help">Aucune extrusion, poche, révolution ni congé avant</span> : null}
          {steps.map((s) => (
            <label key={s.id} class="checkbox-row">
              <input
                type="checkbox"
                checked={chosen.has(s.id)}
                // La dernière étape cochée reste cochée : la symétrie reproduit au moins une étape.
                disabled={chosen.has(s.id) && chosen.size === 1}
                onChange={() => toggleSource(s.id)}
              />
              <span>{s.name}</span>
            </label>
          ))}
          {steps.some((s) => chosen.has(s.id) && (s.type === 'fillet' || s.type === 'chamfer')) ? (
            <span class="field-help">Un congé ou un chanfrein est refait sur les arêtes reflétées : cochez aussi, avant lui, l’étape qui crée ces arêtes.</span>
          ) : null}
        </fieldset>
      ) : null}
      <Segmented<PlaneChoice>
        label="Plan de symétrie (le miroir)"
        value={plane}
        options={[
          { value: 'YZ', label: 'YZ', title: 'Plan YZ : reflet de gauche à droite (selon X)' },
          { value: 'XZ', label: 'XZ', title: 'Plan XZ : reflet d’avant en arrière (selon Y)' },
          { value: 'XY', label: 'XY', title: 'Plan XY : reflet de haut en bas (selon Z)' },
          { value: 'face', label: 'Face…', title: 'Une face plane de la pièce, cliquée dans la vue 3D' },
          ...(datums.length ? [{ value: 'datum', label: 'Plan…', title: 'Un plan de construction (outil « Plan »)' } as const] : []),
        ]}
        onChange={(v) =>
          v === 'face'
            ? setField('pick', 'plane', { feature: f })
            : setField('pick', '', { feature: withParams(f, { plane: v === 'datum' ? { kind: 'datum', featureId: datums[datums.length - 1]!.id } : { kind: 'plane', plane: v } }) })
        }
      />
      {p.plane.kind === 'datum' && !picking ? (
        <DatumPlaneSelect planes={datums} value={p.plane.featureId} onChange={(featureId) => update((x) => withParams(x, { plane: { kind: 'datum', featureId } }))} />
      ) : null}
      {picking ? (
        <span class="field-help">Sélectionnez une face plane</span>
      ) : p.plane.kind === 'face' ? (
        <span class="field-help">Face choisie</span>
      ) : null}
      {p.source.kind === 'part' ? (
        <>
          <Segmented<'both' | 'normal' | 'opposite'>
            label="Moitié reflétée"
            value={p.keep ?? 'both'}
            options={[
              { value: 'both', label: 'Toute la pièce', title: 'La pièce entière et son reflet sont réunis' },
              { value: 'normal', label: sideLabel(p.plane, 'normal'), title: 'La pièce est coupée par le plan : cette moitié est gardée et reflétée à la place de l’autre' },
              { value: 'opposite', label: sideLabel(p.plane, 'opposite'), title: 'La pièce est coupée par le plan : cette moitié est gardée et reflétée à la place de l’autre' },
            ]}
            onChange={(v) =>
              update((x) => {
                const { keep: _old, ...rest } = x.params;
                return { ...x, params: v === 'both' ? rest : { ...rest, keep: v } };
              })
            }
          />
          {p.keep ? (
            <Button small icon="swap" onClick={() => update((x) => withParams(x, { keep: x.params.keep === 'normal' ? 'opposite' : 'normal' }))}>
              Inverser le côté
            </Button>
          ) : null}
        </>
      ) : null}
      <PreviewStatus status={props.status} kind="modify" />
    </>
  );
}
