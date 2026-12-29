import { useT } from '../i18n';
import { Segmented } from '../ui/Segmented';
import type { ViewMode } from './viewMode';

interface Props {
  value: ViewMode;
  onChange: (mode: ViewMode) => void;
  /** Test id prefix (`<prefix>-table`, `<prefix>-heatmap`). */
  testId: string;
}

/** Segmented Table | Heatmap switch of a list screen's header. */
export function ViewToggle({ value, onChange, testId }: Props) {
  const t = useT();
  return (
    <Segmented
      label={t('hm.view')}
      testId={testId}
      value={value}
      onChange={onChange}
      options={[
        { value: 'table', label: t('hm.view.table') },
        { value: 'heatmap', label: t('hm.view.heatmap') },
      ]}
    />
  );
}
