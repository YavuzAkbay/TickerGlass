/**
 * What the MCP tab does when asked: create, revoke, copy. Plain async functions (the tab only
 * holds state), so the flows can be tested without a DOM. The plaintext token passes through here
 * and is never stored: not in a store, not in localStorage, not in the token list.
 */

import { errorMessage } from '../api/client';
import { createToken, revokeToken, type McpToken, type McpTokenCreated } from '../api/mcpTokens';
import type { MessageKey, MessageParams } from '../i18n';
import { confirmDialog } from '../ui/Prompt';
import { toast } from '../ui/Toast';
import { expiryDays, failureKey, nameProblem } from './mcpModel';

export type Translate = (key: MessageKey, params?: MessageParams) => string;

export type CreateResult = { created: McpTokenCreated } | { error: string };

/** Validate, then create. The error is words for the form, never a thrown value. */
export async function createFlow(
  t: Translate,
  name: string,
  expiry: string,
): Promise<CreateResult> {
  const problem = nameProblem(name);
  if (problem) return { error: t(problem) };
  try {
    return { created: await createToken(name.trim(), expiryDays(expiry)) };
  } catch (err) {
    const key = failureKey(err);
    return { error: key ? t(key) : t('mcp.error.create', { error: errorMessage(err) }) };
  }
}

/** Ask, then revoke. True when the token was revoked. */
export async function revokeFlow(t: Translate, token: McpToken): Promise<boolean> {
  const yes = await confirmDialog({
    title: t('mcp.revokeTitle'),
    message: t('mcp.revokeText', { name: token.name }),
    okLabel: t('mcp.revoke'),
    danger: true,
  });
  if (!yes) return false;
  try {
    await revokeToken(token.id);
  } catch (err) {
    toast(t('mcp.revokeFail', { error: errorMessage(err) }), 'error', 6000);
    return false;
  }
  toast(t('mcp.revoked', { name: token.name }), 'success');
  return true;
}

/**
 * Copy text with a toast for the outcome. The clipboard API only exists on secure pages (https
 * or localhost): over plain http the user selects the text by hand, hence the failure toast.
 */
export async function copyFlow(t: Translate, text: string): Promise<boolean> {
  try {
    if (!navigator.clipboard) throw new Error('no clipboard');
    await navigator.clipboard.writeText(text);
  } catch {
    toast(t('mcp.copyFail'), 'error');
    return false;
  }
  toast(t('mcp.copied'), 'success');
  return true;
}
