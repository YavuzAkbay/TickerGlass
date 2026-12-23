import { useId, useState, type FormEvent, type ReactNode } from 'react';
import type { BackupChange, BackupConfig, BackupsState, StorageInput } from '../api/backups';
import { useT } from '../i18n';
import { Reveal } from '../ui/Reveal';
import { MIN_PASSWORD, retentionOptions, retentionValue } from './backupsModel';
import { ActionRow, Switch } from './serverUi';

type Save = (change: BackupChange) => Promise<boolean>;
type Form = 'folder' | 's3' | 'password';

export interface BackupSetupProps {
  state: BackupsState;
  config: BackupConfig;
  disabled: boolean;
  /** Resolves to whether it was saved. */
  onSave: Save;
}

const browserZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

/** When, where and how backups are made; every change is saved on its own. */
export function BackupSetup({ state, config, disabled, onSave }: BackupSetupProps) {
  const t = useT();
  const [open, setOpen] = useState<Form | null>(null);
  const toggle = (form: Form) => setOpen(open === form ? null : form);
  /** Saves a form's values and closes it when they were accepted. */
  const submit = async (change: BackupChange) => {
    if (await onSave(change)) setOpen(null);
  };
  const { schedule, retention } = state;
  const local = state.targets.find((x) => x.kind === 'local');
  // Switching off the only place is refused by the server; do not offer it.
  const onlyLocal = config.local && !config.s3;

  return (
    <>
      {schedule ? (
        <ActionRow title={t('bak.time')} hint={t('bak.timeHint', { tz: schedule.tz })}>
          <TimeField
            key={schedule.at}
            value={schedule.at}
            disabled={disabled}
            onCommit={(at) => void onSave({ at, tz: browserZone() })}
          />
        </ActionRow>
      ) : null}
      {retention ? (
        <ActionRow title={t('bak.keep')} hint={t('bak.keepHint')}>
          <select
            className="io-input"
            aria-label={t('bak.keep')}
            value={retentionValue(retention)}
            disabled={disabled}
            onChange={(e) => {
              const [keepDaily, keepWeekly, keepMonthly] = e.target.value.split('-').map(Number);
              void onSave({
                keepDaily: keepDaily!,
                keepWeekly: keepWeekly!,
                keepMonthly: keepMonthly!,
              });
            }}
          >
            {retentionOptions(t, retention).map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </ActionRow>
      ) : null}

      <ActionRow
        title={t('bak.local')}
        hint={config.local ? (config.folder ?? config.standardFolder) : t('bak.localOff')}
      >
        {config.local ? (
          <FormButton open={open === 'folder'} disabled={disabled} onClick={() => toggle('folder')}>
            {t('bak.change')}
          </FormButton>
        ) : null}
        <Switch
          label={t('bak.local')}
          checked={config.local}
          disabled={disabled || onlyLocal}
          title={onlyLocal ? t('bak.onlyPlace') : undefined}
          onChange={(on) => void onSave({ local: on })}
        />
      </ActionRow>
      {config.local && local?.warning ? (
        <p className="srv-hint srv-caution srv-row-note bak-note">{t('bak.sameDisk')}</p>
      ) : null}
      <Reveal open={open === 'folder'}>
        <FolderForm config={config} disabled={disabled} onSubmit={submit} />
      </Reveal>

      <ActionRow
        title={t('bak.online')}
        hint={config.s3 ? `${config.s3.bucket} · ${config.s3.endpoint}` : t('bak.onlineHint')}
      >
        <FormButton open={open === 's3'} disabled={disabled} onClick={() => toggle('s3')}>
          {t(config.s3 ? 'bak.change' : 'bak.setUp')}
        </FormButton>
        {config.s3 ? (
          <button
            type="button"
            className="io-btn"
            disabled={disabled || !config.local}
            title={config.local ? undefined : t('bak.onlyPlace')}
            onClick={() => void submit({ s3: null })}
          >
            {t('bak.remove')}
          </button>
        ) : null}
      </ActionRow>
      <Reveal open={open === 's3'}>
        <StorageForm
          key={config.s3?.endpoint ?? ''}
          config={config}
          disabled={disabled}
          onSubmit={submit}
        />
      </Reveal>

      <ActionRow
        title={t('bak.password')}
        hint={t(state.encrypted ? 'bak.passwordOn' : 'bak.passwordOff')}
      >
        <FormButton
          open={open === 'password'}
          disabled={disabled}
          onClick={() => toggle('password')}
        >
          {t(state.encrypted ? 'bak.change' : 'bak.passwordSet')}
        </FormButton>
        {state.encrypted ? (
          <button
            type="button"
            className="io-btn"
            disabled={disabled}
            onClick={() => void submit({ password: null })}
          >
            {t('bak.remove')}
          </button>
        ) : null}
      </ActionRow>
      <Reveal open={open === 'password'}>
        <PasswordForm
          key={String(open === 'password')}
          disabled={disabled}
          onSubmit={(password) => void submit({ password })}
        />
      </Reveal>

      <ActionRow title={t('bak.cache')} hint={t('bak.cacheHint')}>
        <Switch
          label={t('bak.cache')}
          checked={state.includeCache}
          disabled={disabled}
          onChange={(includeCache) => void onSave({ includeCache })}
        />
      </ActionRow>
    </>
  );
}

function FormButton({
  open,
  disabled,
  onClick,
  children,
}: {
  open: boolean;
  disabled: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  const t = useT();
  return (
    <button
      type="button"
      className="io-btn"
      aria-expanded={open}
      disabled={disabled}
      onClick={onClick}
    >
      {open ? t('bak.close') : children}
    </button>
  );
}

/** Saved when left (or on Enter), not on every keystroke. */
function TimeField({
  value,
  disabled,
  onCommit,
}: {
  value: string;
  disabled: boolean;
  onCommit: (at: string) => void;
}) {
  const t = useT();
  const [draft, setDraft] = useState(value);
  const commit = () => {
    if (!draft) setDraft(value);
    else if (draft !== value) onCommit(draft);
  };
  return (
    <input
      type="time"
      className="io-input"
      aria-label={t('bak.time')}
      value={draft}
      disabled={disabled}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
      }}
    />
  );
}

function Field({
  label,
  value,
  onChange,
  ...input
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: 'password';
  placeholder?: string;
  autoComplete?: string;
  required?: boolean;
}) {
  const id = useId();
  return (
    <div className="bak-field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        className="io-input"
        spellCheck={false}
        autoComplete="off"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        {...input}
      />
    </div>
  );
}

function FormBody({
  disabled,
  hint,
  error,
  onSubmit,
  children,
}: {
  disabled: boolean;
  hint: string;
  error?: string | null;
  onSubmit: () => void;
  children: ReactNode;
}) {
  const t = useT();
  return (
    <form
      className="srv-field bak-form"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      {children}
      <p className="srv-hint">{hint}</p>
      {error ? (
        <p className="srv-hint srv-warn" role="alert">
          {error}
        </p>
      ) : null}
      <button type="submit" className="io-btn io-btn-primary" disabled={disabled}>
        {t('bak.save')}
      </button>
    </form>
  );
}

function FolderForm({
  config,
  disabled,
  onSubmit,
}: {
  config: BackupConfig;
  disabled: boolean;
  onSubmit: (change: BackupChange) => Promise<void>;
}) {
  const t = useT();
  const [folder, setFolder] = useState(config.folder ?? '');
  return (
    <FormBody
      disabled={disabled}
      hint={t('bak.folderHint')}
      onSubmit={() => void onSubmit({ folder: folder.trim() || null })}
    >
      <Field
        label={t('bak.folder')}
        value={folder}
        onChange={setFolder}
        placeholder={config.standardFolder}
      />
    </FormBody>
  );
}

function StorageForm({
  config,
  disabled,
  onSubmit,
}: {
  config: BackupConfig;
  disabled: boolean;
  onSubmit: (change: BackupChange) => Promise<void>;
}) {
  const t = useT();
  const stored = config.s3;
  const [form, setForm] = useState<Required<StorageInput>>({
    endpoint: stored?.endpoint ?? '',
    bucket: stored?.bucket ?? '',
    region: stored?.region ?? '',
    accessKeyId: '',
    secretAccessKey: '',
  });
  const set = (key: keyof StorageInput) => (value: string) => setForm({ ...form, [key]: value });
  // An empty key keeps the stored one, unless that one can no longer be read.
  const keep = stored !== null && config.problem !== 'storage';
  return (
    <FormBody
      disabled={disabled}
      hint={t('bak.s3Hint')}
      onSubmit={() => void onSubmit({ s3: form })}
    >
      <Field
        label={t('bak.s3Endpoint')}
        value={form.endpoint}
        onChange={set('endpoint')}
        placeholder="https://s3.eu-central-1.amazonaws.com"
        required
      />
      <Field label={t('bak.s3Bucket')} value={form.bucket} onChange={set('bucket')} required />
      <Field
        label={t('bak.s3Region')}
        value={form.region}
        onChange={set('region')}
        placeholder="us-east-1"
      />
      <Field
        label={t('bak.s3Key')}
        value={form.accessKeyId}
        onChange={set('accessKeyId')}
        placeholder={stored?.accessKeyHint ? `••••${stored.accessKeyHint}` : ''}
        required={!stored}
      />
      <Field
        label={t('bak.s3Secret')}
        type="password"
        autoComplete="new-password"
        value={form.secretAccessKey}
        onChange={set('secretAccessKey')}
        placeholder={keep ? t('bak.s3Unchanged') : ''}
        required={!keep}
      />
    </FormBody>
  );
}

function PasswordForm({
  disabled,
  onSubmit,
}: {
  disabled: boolean;
  onSubmit: (password: string) => void;
}) {
  const t = useT();
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState<string | null>(null);
  return (
    <FormBody
      disabled={disabled}
      hint={t('bak.passwordHint')}
      error={error}
      onSubmit={() => {
        const wrong =
          password.length < MIN_PASSWORD
            ? t('bak.passwordShort', { min: MIN_PASSWORD })
            : password !== again
              ? t('bak.passwordMismatch')
              : null;
        setError(wrong);
        if (!wrong) onSubmit(password);
      }}
    >
      <Field
        label={t('bak.passwordNew')}
        type="password"
        autoComplete="new-password"
        value={password}
        onChange={setPassword}
      />
      <Field
        label={t('bak.passwordAgain')}
        type="password"
        autoComplete="new-password"
        value={again}
        onChange={setAgain}
      />
    </FormBody>
  );
}
