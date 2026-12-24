import { useT } from '../i18n';

const BLS_TERMS = 'https://www.bls.gov/developers/termsOfService.htm';

/**
 * Shown where a country can be turned on, when its agency's terms bind the user to more than
 * naming the source: the server connects to the agency itself, so whoever runs it accepts them.
 */
export function AreaTerms({ area, className }: { area: string; className: string }) {
  const t = useT();
  if (area !== 'US') return null;
  return (
    <p className={className} data-testid="stats-terms">
      {t('stats.terms.us')}{' '}
      <a href={BLS_TERMS} target="_blank" rel="noreferrer">
        {t('stats.terms.link')}
      </a>
    </p>
  );
}
