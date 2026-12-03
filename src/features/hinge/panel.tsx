/** Panneau de la charnière : arête de l'axe, pièce partenaire, charnons, jeu et trou de l'axe. */
import type { HingeFeature } from '../../domain/model';
import { formatLength, readNumber, MIN_POSITIVE } from '../../domain/units';
import { LengthField, Segmented } from '../../ui/components/controls';
import { PreviewStatus, withParams } from '../../ui/components/feature-fields';
import { useAppState } from '../../ui/context';
import type { FeaturePanelProps } from '../panel-types';
import { hingeAutoRelief, hingeIssues, hingeLength } from './definition';

type NumericField = 'knuckles' | 'diameter' | 'clearance' | 'pinDiameter';

const FIELD_LABELS: Record<NumericField, string> = {
  knuckles: 'Nombre de charnons (les deux pièces)',
  diameter: 'Ø des charnons',
  clearance: 'Jeu',
  pinDiameter: 'Ø du trou de l’axe (0 : aucun)',
};

export function HingePanel(props: FeaturePanelProps<HingeFeature>) {
  const { draft, update, setField } = props;
  const f = draft.feature;
  const p = f.params;
  const others = useAppState((s) => s.doc.parts.filter((x) => x.id !== draft.partId).map((x) => ({ id: x.id, name: x.name })));
  const numberField = (field: NumericField, opts: { unit: string; step: number; min?: number; help?: string; autoFocus?: boolean }) => (
    <LengthField
      key={field}
      id={`draft-${field}`}
      label={FIELD_LABELS[field]}
      value={draft.fields[field] ?? ''}
      error={draft.errors[field] ?? null}
      unit={opts.unit}
      step={opts.step}
      min={opts.min ?? MIN_POSITIVE}
      {...(opts.help ? { help: opts.help } : {})}
      {...(opts.autoFocus ? { autoFocus: true } : {})}
      onInput={(text) => {
        const v = readNumber(text);
        if (v === null) return setField(field, text, { error: `${FIELD_LABELS[field]} : saisissez un nombre.` });
        const next = withParams(f, { [field]: v } as Partial<HingeFeature['params']>);
        const issue = hingeIssues(next.params).find((i) => i.field === field);
        setField(field, text, issue ? { error: issue.message } : { feature: next });
      }}
      onEnter={props.confirm}
      onEscape={props.cancel}
    />
  );
  const partnerId = p.partner?.partId ?? '';
  return (
    <>
      <p class="field-help" id="draft-hinge-axis">
        {p.axis
          ? `Axe sur une arête de ${formatLength(hingeLength(p))}. Cliquez une autre arête droite dans la vue 3D pour déplacer la charnière.`
          : 'Cliquez dans la vue 3D l’arête droite où les deux pièces se rejoignent (par exemple le bord arrière du dessus d’une boîte, sous son couvercle).'}
      </p>
      {p.axis ? (
        <div class="field">
          <span class="field-label">Décalage de l’axe par rapport à l’arête (mm)</span>
          <div class="limits-row three">
            {(['x', 'y', 'z'] as const).map((k) => {
              const name = `offset${k.toUpperCase()}`;
              return (
                <LengthField
                  key={k}
                  id={`draft-hinge-offset-${k}`}
                  label={k.toUpperCase()}
                  value={draft.fields[name] ?? ''}
                  error={draft.errors[name] ?? null}
                  onInput={(text) => {
                    const v = text.trim() === '' ? 0 : readNumber(text);
                    if (v === null) return setField(name, text, { error: 'Le décalage doit être un nombre de millimètres.' });
                    const offset = { ...(p.offset ?? { x: 0, y: 0, z: 0 }), [k]: v };
                    const { offset: _drop, ...rest } = f.params;
                    const zero = offset.x === 0 && offset.y === 0 && offset.z === 0;
                    setField(name, text, { feature: { ...f, params: zero ? rest : { ...rest, offset } } });
                  }}
                  onEnter={props.confirm}
                  onEscape={props.cancel}
                />
              );
            })}
          </div>
          <span class="field-help">Par exemple Z = −5 : l’axe descend de 5 mm (à mi-épaisseur d’une plaque de 10).</span>
        </div>
      ) : null}
      <label class="field">
        <span class="field-label">Autre pièce de la charnière</span>
        <select
          id="draft-hinge-partner"
          class="select"
          value={partnerId}
          onChange={(e) => {
            const id = (e.target as HTMLSelectElement).value;
            update((x) => {
              const { partner: _drop, ...rest } = x.params;
              // Même pièce qu'avant : on garde le lien vers son étape « Charnière ».
              if (!id) return { ...x, params: rest };
              return { ...x, params: { ...rest, partner: x.params.partner?.partId === id ? x.params.partner : { partId: id } } };
            });
          }}
        >
          <option value="">Aucune (seulement cette pièce)</option>
          {others.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </select>
        <span class="field-help">Elle reçoit les autres charnons à la validation ; les deux pièces restent réglées ensemble.</span>
      </label>
      {numberField('knuckles', { unit: 'charnons', step: 1, min: 2, autoFocus: true, help: 'Un nombre impair (3, 5, 7) garde la charnière symétrique.' })}
      {numberField('diameter', { unit: 'mm', step: 0.5, min: 2 })}
      {numberField('clearance', { unit: 'mm', step: 0.1, min: 0, help: 'Entre les charnons des deux pièces, en long et autour : 0,3 à 0,5 mm en impression 3D.' })}
      {p.partnerGap !== undefined && p.partnerGap > 0.05 ? (
        <LengthField
          id="draft-relief"
          label="Dégagement (rayon creusé face aux charnons de l’autre pièce)"
          value={draft.fields.relief ?? ''}
          error={draft.errors.relief ?? null}
          unit="mm"
          step={0.5}
          min={p.diameter / 2 + p.clearance}
          help={`Vide : ${formatLength(hingeAutoRelief(p))}, la place que balaient les pattes de l’autre pièce sur un tour complet. Le minimum, ${formatLength(p.diameter / 2 + p.clearance)}, laisse juste passer ses charnons : vérifiez alors le mouvement (onglet Assemblage, Collisions).`}
          onInput={(text) => {
            if (text.trim() === '') {
              const { relief: _drop, ...rest } = f.params;
              return setField('relief', text, { feature: { ...f, params: rest } });
            }
            const v = readNumber(text);
            if (v === null) return setField('relief', text, { error: 'Dégagement : saisissez un nombre, ou laissez vide pour le calcul.' });
            const next = withParams(f, { relief: v });
            const issue = hingeIssues(next.params).find((i) => i.field === 'relief');
            setField('relief', text, issue ? { error: issue.message } : { feature: next });
          }}
          onEnter={props.confirm}
          onEscape={props.cancel}
        />
      ) : null}
      <Segmented<'hole' | 'cones'>
        label="Axe"
        value={p.pin ?? 'hole'}
        options={[
          { value: 'hole', label: 'Trou pour un axe', title: 'Un trou sur toute la longueur : on y glisse du filament, une vis ou un clou' },
          { value: 'cones', label: 'Imprimé en place', title: 'Des pointes coniques entrent dans des creux, avec le jeu : la charnière sort de l’imprimante montée' },
        ]}
        onChange={(pin) => update((x) => withParams(x, { pin }))}
      />
      {p.pin === 'cones' ? (
        <p class="field-help" id="draft-hinge-cones">
          Pointes à 45° (imprimables sans support), Ø de base {formatLength(p.diameter / 1.5)}. Les charnons « 1er, 3e… » portent les pointes. Faites un essai : avec un jeu trop faible, la charnière reste soudée.
        </p>
      ) : (
        numberField('pinDiameter', { unit: 'mm', step: 0.1, min: 0, help: 'Filament 1,75 mm : 2 · vis M3 : 3,2 · clou ou pointe : son Ø + 0,2.' })
      )}
      <Segmented<'odd' | 'even'>
        label="Charnons de cette pièce"
        value={p.side}
        options={[
          { value: 'odd', label: '1er, 3e…', title: 'Le premier charnon depuis le début de l’arête, puis un sur deux' },
          { value: 'even', label: '2e, 4e…', title: 'Le deuxième charnon, puis un sur deux' },
        ]}
        onChange={(side) => update((x) => withParams(x, { side }))}
      />
      <PreviewStatus status={props.status} kind="modify" />
    </>
  );
}
