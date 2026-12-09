/**
 * What the data source picker shows about providers: groups, tags and the state of their
 * keys. Pure functions over `GET /providers`, plus the save / remove calls of the key form.
 */
import { errorMessage } from '../api/client';
import {
  setProviderConfig,
  type ConfigField,
  type ProviderInfo,
  type ProvidersResponse,
} from '../api/provider';

export type GroupKey = 'free' | 'key' | 'testing';

export interface ProviderGroup {
  key: GroupKey;
  title: string;
  providers: ProviderInfo[];
}

const GROUP_TITLES: Record<GroupKey, string> = {
  free: 'Free · no account needed',
  key: 'Bring your own API key',
  testing: 'For testing',
};

/** Settings the user must give before the provider works. */
export const requiredFields = (p: ProviderInfo): ConfigField[] =>
  p.config.filter((f) => f.required);

/** Offline providers (sample data) are for testing; the rest split on whether they need a key. */
export function groupOf(p: ProviderInfo): GroupKey {
  if (!p.network) return 'testing';
  return requiredFields(p).length ? 'key' : 'free';
}

/** Non-empty groups in display order; within one, the provider in use first, then registry order. */
export function groupProviders(
  info: Pick<ProvidersResponse, 'providers' | 'active'>,
): ProviderGroup[] {
  const keys: GroupKey[] = ['free', 'key', 'testing'];
  return keys
    .map((key) => {
      const providers = info.providers.filter((p) => groupOf(p) === key);
      // Array.prototype.sort is stable: registry order survives among the rest.
      providers.sort((a, b) => Number(b.id === info.active) - Number(a.id === info.active));
      return { key, title: GROUP_TITLES[key], providers };
    })
    .filter((g) => g.providers.length > 0);
}

export type KeyState =
  /** Needs no key. */
  | 'none'
  /** A required setting is missing. */
  | 'missing'
  /** All set, at least one saved in the app (can be replaced or removed). */
  | 'saved'
  /** All set by the server environment (read-only here). */
  | 'env';

export function keyState(p: ProviderInfo): KeyState {
  const req = requiredFields(p);
  if (!req.length) return 'none';
  if (req.some((f) => !f.set)) return 'missing';
  return req.some((f) => f.source === 'app') ? 'saved' : 'env';
}

/** Small status tags of a row, in order. */
export function providerTags(p: ProviderInfo): string[] {
  const tags: string[] = [];
  const state = keyState(p);
  if (!p.network) tags.push('Offline');
  else if (state === 'none') tags.push('Free');
  else if (state === 'missing') tags.push('Key needed');
  else tags.push(state === 'saved' ? 'Key saved' : 'Key set');
  return tags;
}

export type SaveResult = { ok: true; info: ProvidersResponse } | { ok: false; error: string };

/** Draft (field name -> typed text) to the request values; an error when nothing usable was typed. */
export function buildValues(
  fields: ConfigField[],
  draft: Record<string, string>,
): { values: Record<string, string> } | { error: string } {
  const values: Record<string, string> = {};
  for (const f of fields) {
    const v = (draft[f.name] ?? '').trim();
    if (!v) return { error: `Enter the ${f.label.toLowerCase()}.` };
    values[f.name] = v;
  }
  return { values };
}

async function send(id: string, values: Record<string, string | null>): Promise<SaveResult> {
  try {
    return { ok: true, info: await setProviderConfig(id, values) };
  } catch (e) {
    return { ok: false, error: errorMessage(e) };
  }
}

/** Save the typed values of `fields` for `p`. */
export function saveKeys(
  p: ProviderInfo,
  fields: ConfigField[],
  draft: Record<string, string>,
): Promise<SaveResult> | SaveResult {
  const built = buildValues(fields, draft);
  if ('error' in built) return { ok: false, error: built.error };
  return send(p.id, built.values);
}

/** Remove the keys saved in the app for `p` (the server environment's are not touched). */
export function removeKeys(p: ProviderInfo): Promise<SaveResult> {
  const values: Record<string, string | null> = {};
  for (const f of requiredFields(p)) if (f.source === 'app') values[f.name] = null;
  return send(p.id, values);
}
