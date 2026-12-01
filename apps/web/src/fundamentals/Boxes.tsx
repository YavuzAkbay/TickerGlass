import { Landmark } from 'lucide-react';
import { useT } from '../i18n';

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

export function ErrorBox({ message, retry }: { message: string; retry: () => void }) {
  const t = useT();
  return (
    <div className="rs-error fv-error" role="alert">
      <span>{message}</span>
      <button type="button" className="io-btn rs-error-btn" onClick={retry}>
        {t('nav.retry')}
      </button>
    </div>
  );
}

export function EmptyBox({ text, testId }: { text: string; testId: string }) {
  return (
    <div className="rs-empty fv-empty" data-testid={testId}>
      <Landmark size={20} aria-hidden="true" />
      <div className="rs-empty-text">{text}</div>
    </div>
  );
}
