import { useT } from '../i18n';
import '../sidebar/sidebar.css';

/** Failed load of a Navigator panel: the message and a Retry button. */
export function ErrorBox({
  message,
  retry,
  className,
}: {
  message: string;
  retry: () => void;
  /** The panel's own spacing. */
  className?: string;
}) {
  const t = useT();
  return (
    <div className={className ? `rs-error ${className}` : 'rs-error'} role="alert">
      <span>{message}</span>
      <button type="button" className="io-btn rs-error-btn" onClick={retry}>
        {t('nav.retry')}
      </button>
    </div>
  );
}
