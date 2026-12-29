/** "Sector — All": one row of the "Narrow by" block. */
import { useT } from '../../i18n';
import { FilterMenu } from '../../ui/FilterMenu';

export function NarrowRow({
  name,
  options,
  selected,
  multi,
  onChange,
  testId,
}: {
  name: string;
  options: readonly string[];
  selected: readonly string[];
  /** Several at once (server rules), else one (live filters). */
  multi: boolean;
  onChange: (selected: string[]) => void;
  testId: string;
}) {
  const t = useT();
  const [first] = selected;
  const label =
    selected.length > 1 ? t('scx.selected', { n: selected.length }) : (first ?? t('scx.all'));
  return (
    <div className="sx-row" data-testid={testId}>
      <span>{name}</span>
      <FilterMenu
        label={label}
        title={name}
        active={selected.length > 0}
        placement="bottom-end"
        testId={`${testId}-menu`}
        groups={[
          {
            id: 'all',
            options: [{ value: '', label: t('scx.all') }],
            selected: selected.length ? [] : [''],
            onChange: () => onChange([]),
          },
          {
            id: 'values',
            multi,
            options: options.map((o) => ({ value: o, label: o })),
            selected,
            onChange,
          },
        ]}
      />
    </div>
  );
}
