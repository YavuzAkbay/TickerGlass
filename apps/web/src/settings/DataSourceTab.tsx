import { useState } from 'react';
import { Section } from '../dialogs/controls';
import { useT } from '../i18n';
import { LocalDataSection } from '../localdata/LocalDataSection';
import { SourcesSection } from '../orderflow/SourcesSection';
import { DataSourcePicker } from '../setup/ProviderPicker';
import { EconomicSection } from '../statistics/EconomicSection';
import { SectionTabs } from './SectionTabs';

const SECTIONS = ['prices', 'level2', 'economic', 'files'] as const;
type DataSection = (typeof SECTIONS)[number];

/** Settings → Data source: the price provider, Level 2 data, official statistics and imported
 * files. */
export function DataSourceTab({
  section: wanted,
  onClose,
}: {
  /** The section to open on (`openDialog('settings', { tab: 'dataSource', section })`). */
  section?: unknown;
  /** Closes the dialog, when the provider changes or a symbol opens on the chart. */
  onClose: () => void;
}) {
  const t = useT();
  const [section, setSection] = useState<DataSection>(
    () => SECTIONS.find((id) => id === wanted) ?? 'prices',
  );
  const content = {
    prices: (
      <Section title={t('settings.dataSource.title')}>
        <p className="dlg-note">{t('settings.dataSource.note')}</p>
        <DataSourcePicker beforeSwitch={onClose} />
      </Section>
    ),
    level2: <SourcesSection />,
    economic: <EconomicSection onClose={onClose} />,
    files: <LocalDataSection beforeOpen={onClose} />,
  };
  return (
    <SectionTabs
      prefix="data"
      label={t('settings.dataSource.sections')}
      sections={SECTIONS.map((id) => ({
        id,
        label: t(`settings.dataSource.section.${id}`),
        content: content[id],
      }))}
      value={section}
      onChange={setSection}
    />
  );
}
