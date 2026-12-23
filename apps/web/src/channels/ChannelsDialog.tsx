import { useT } from '../i18n';
import { Modal } from '../ui/Modal';
import { ChannelsTab } from './ChannelsTab';

/** The channel settings on top of another dialog, so its unsaved form is not lost. */
export function ChannelsDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  return (
    <Modal title={t('settings.tab.channels')} onClose={onClose} width={560}>
      <div className="chn-dialog">
        <ChannelsTab />
      </div>
    </Modal>
  );
}
