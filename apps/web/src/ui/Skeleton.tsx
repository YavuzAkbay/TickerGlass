import { useT } from '../i18n';
import '../sidebar/sidebar.css';

/** Loading placeholder of a Navigator panel: four shimmering lines. */
export function Skeleton() {
  const t = useT();
  return (
    <div className="rs-skel-block" aria-busy="true" aria-label={t('nav.loading')}>
      {[0, 1, 2, 3].map((i) => (
        <i key={i} className="rs-skel" style={{ width: `${90 - i * 15}%` }} />
      ))}
    </div>
  );
}
