import { BriefCard, type BriefLabels } from '../ai/BriefCard';
import { useT } from '../i18n';
import { COACH_QUESTION } from './coach';

interface Props {
  /** The stats text the coach gets; a change after an answer marks the answer stale. */
  brief: string;
  /** Changes with the portfolio and the scope: the thread starts over. */
  resetKey: string;
}

/** The journal coach: one streamed answer about the stats, then short follow-ups (in memory). */
export function CoachCard({ brief, resetKey }: Props) {
  const t = useT();
  const labels: BriefLabels = {
    title: t('portfolio.coach.title'),
    ask: t('portfolio.coach.run'),
    off: t('portfolio.coach.off'),
    empty: t('portfolio.coach.empty'),
    cloud: t('portfolio.coach.cloud', { connection: '{connection}' }),
    cloudUnnamed: t('portfolio.coach.cloudUnnamed'),
    stale: t('portfolio.coach.stale'),
    error: t('portfolio.coach.error', { error: '{error}' }),
  };
  return (
    <BriefCard
      brief={brief}
      resetKey={resetKey}
      purpose="coach"
      question={COACH_QUESTION}
      labels={labels}
      testIdPrefix="coach"
      className="pf-coach"
    />
  );
}
