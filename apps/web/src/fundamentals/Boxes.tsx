import { Landmark } from 'lucide-react';
import { PanelEmpty, type PanelEmptyAction } from '../ui/PanelEmpty';

export function EmptyBox({
  title,
  text,
  testId,
  action,
}: {
  title: string;
  text: string;
  testId: string;
  action?: PanelEmptyAction;
}) {
  return (
    <PanelEmpty
      icon={Landmark}
      title={title}
      text={text}
      testId={testId}
      {...(action ? { action } : {})}
    />
  );
}
