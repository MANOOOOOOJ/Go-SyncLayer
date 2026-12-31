/**
 * Strictly advisory same-browser BroadcastChannel for instant tab coordination.
 * NEVER transmits credentials, cookies, tokens, user identity, roles, or canvas objects.
 * Receiving tabs MUST always treat messages as hints and defer to the server as authority.
 */
export const TAB_SYNC_CHANNEL_NAME = 'synclayer-sync-events';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type TabSyncMessage =
  | { type: 'LOGOUT' }
  | { type: 'SESSION_REVOKED' }
  | { type: 'WORKSPACE_ARCHIVED'; workspaceId: string };

export function parseTabSyncMessage(raw: unknown): TabSyncMessage | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const keys = Object.keys(record);

  if (record.type === 'LOGOUT' && keys.length === 1) {
    return { type: 'LOGOUT' };
  }
  if (record.type === 'SESSION_REVOKED' && keys.length === 1) {
    return { type: 'SESSION_REVOKED' };
  }
  if (
    record.type === 'WORKSPACE_ARCHIVED' &&
    keys.length === 2 &&
    typeof record.workspaceId === 'string' &&
    UUID_RE.test(record.workspaceId)
  ) {
    return { type: 'WORKSPACE_ARCHIVED', workspaceId: record.workspaceId };
  }

  return null;
}

export function postTabSyncMessage(message: TabSyncMessage): void {
  if (typeof BroadcastChannel === 'undefined') return;
  try {
    const channel = new BroadcastChannel(TAB_SYNC_CHANNEL_NAME);
    channel.postMessage(message);
    channel.close();
  } catch {
    // Gracefully ignore restricted browser contexts (e.g., sandboxed iframes).
  }
}

export function subscribeTabSyncMessages(
  listener: (message: TabSyncMessage) => void,
): () => void {
  if (typeof BroadcastChannel === 'undefined') return () => {};
  let channel: BroadcastChannel | null = null;
  try {
    channel = new BroadcastChannel(TAB_SYNC_CHANNEL_NAME);
  } catch {
    return () => {};
  }

  const onMessage = (event: MessageEvent) => {
    const parsed = parseTabSyncMessage(event.data);
    if (parsed) listener(parsed);
  };
  channel.addEventListener('message', onMessage);
  return () => {
    channel?.removeEventListener('message', onMessage);
    channel?.close();
  };
}
