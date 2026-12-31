import type { PresenceUserDTO } from '@synclayer/shared';
import type { RealtimeConnectionState } from '../../services/socketService';

export interface LivePresenceBadgeProps {
  connectionState: RealtimeConnectionState;
  onlineUsers: PresenceUserDTO[];
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0]!.slice(0, 1).toUpperCase();
  return `${parts[0]![0]!}${parts[parts.length - 1]![0]!}`.toUpperCase();
}

/**
 * Displays ONLY verified server-supplied online presence.
 * Never fabricates collaborators or claims online status while disconnected.
 */
export function LivePresenceBadge({ connectionState, onlineUsers }: LivePresenceBadgeProps) {
  if (connectionState === 'disconnected' || connectionState === 'auth_error') {
    return null;
  }

  if (connectionState === 'connecting' || connectionState === 'reconnecting') {
    return (
      <span
        role="status"
        aria-label={connectionState === 'reconnecting' ? 'Reconnecting presence' : 'Connecting presence'}
        title={connectionState === 'reconnecting' ? 'Reconnecting live presence…' : 'Connecting live presence…'}
        className="hidden h-7 items-center gap-1.5 rounded-full border border-border-subtle bg-surface/90 px-2.5 text-[11px] font-medium text-ink-muted md:inline-flex"
      >
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent-lavender" />
        <span>{connectionState === 'reconnecting' ? 'Reconnecting' : 'Connecting'}</span>
      </span>
    );
  }

  if (connectionState === 'error' || onlineUsers.length === 0) {
    return null;
  }

  const visible = onlineUsers.slice(0, 3);
  const overflow = onlineUsers.length - visible.length;
  const summaryTooltip = onlineUsers
    .map((u) => {
      const tabs = u.connectionCount > 1 ? ` · ${u.connectionCount} tabs` : '';
      return `${u.name} (${u.role}, ${u.status.toLowerCase()}${tabs})`;
    })
    .join('\n');

  return (
    <div
      role="group"
      aria-label={`${onlineUsers.length} online`}
      title={summaryTooltip}
      className="inline-flex h-7 items-center gap-1 rounded-full border border-border-subtle bg-surface/95 px-1.5 shadow-pill sm:h-8 sm:gap-1.5 sm:px-2"
    >
      <div className="hidden -space-x-1.5 lg:flex">
        {visible.map((u) => (
          <span
            key={u.userId}
            className="inline-flex h-5 w-5 items-center justify-center rounded-full border border-white text-[9px] font-bold text-white shadow-sm"
            style={{ backgroundColor: u.color }}
            aria-hidden="true"
          >
            {getInitials(u.name)}
          </span>
        ))}
        {overflow > 0 && (
          <span
            className="inline-flex h-5 w-5 items-center justify-center rounded-full border border-white bg-nav-active text-[9px] font-bold text-ink-primary"
            aria-hidden="true"
          >
            +{overflow}
          </span>
        )}
      </div>
      <span className="flex items-center gap-1 text-[11px] font-semibold tabular-nums text-ink-secondary">
        <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
        <span>{onlineUsers.length}</span>
      </span>
    </div>
  );
}
