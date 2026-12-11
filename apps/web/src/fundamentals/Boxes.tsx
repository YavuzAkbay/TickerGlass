import { Landmark } from 'lucide-react';
import { PanelEmpty } from '../ui/PanelEmpty';

export function EmptyBox({ title, text, testId }: { title: string; text: string; testId: string }) {
  return <PanelEmpty icon={Landmark} title={title} text={text} testId={testId} />;
}
