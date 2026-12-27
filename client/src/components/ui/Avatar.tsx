import { cn } from '../../utils/cn';

export type AvatarTone = 'pink' | 'lavender' | 'sky' | 'mint' | 'peach';

const TONE_BACKGROUNDS: Record<AvatarTone, string> = {
  pink: 'bg-gradient-to-br from-[#fbcfe8] to-[#f9a8d4] text-[#831843]',
  lavender: 'bg-gradient-to-br from-[#ddd6fe] to-[#c4b5fd] text-[#4c1d95]',
  sky: 'bg-gradient-to-br from-[#bfdbfe] to-[#93c5fd] text-[#1e3a8a]',
  mint: 'bg-gradient-to-br from-[#bbf7d0] to-[#6ee7b7] text-[#065f46]',
  peach: 'bg-gradient-to-br from-[#fed7aa] to-[#fecdd3] text-[#9a3412]',
};

const SIZE_STYLES = {
  sm: 'h-7 w-7 text-[11px]',
  md: 'h-9 w-9 text-xs',
  lg: 'h-11 w-11 text-sm',
} as const;

export interface AvatarProps {
  name: string;
  src?: string | null;
  tone?: AvatarTone;
  size?: keyof typeof SIZE_STYLES;
  online?: boolean;
  className?: string;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  const first = parts[0]?.[0] ?? '';
  const second = parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? '') : '';
  return (first + second).toUpperCase();
}

export function Avatar({
  name,
  src,
  tone = 'lavender',
  size = 'md',
  online,
  className,
}: AvatarProps) {
  return (
    <span className={cn('relative inline-flex shrink-0 items-center justify-center', className)}>
      {src ? (
        <img
          src={src}
          alt={name}
          className={cn(
            'rounded-full border-2 border-white object-cover shadow-pill',
            SIZE_STYLES[size],
          )}
        />
      ) : (
        <span
          aria-label={name}
          title={name}
          className={cn(
            'inline-flex items-center justify-center rounded-full border-2 border-white font-bold shadow-pill',
            TONE_BACKGROUNDS[tone],
            SIZE_STYLES[size],
          )}
        >
          {getInitials(name)}
        </span>
      )}
      {online && (
        <span
          aria-label="Online"
          className="absolute right-0 bottom-0 h-2.5 w-2.5 rounded-full border-2 border-white bg-status-online"
        />
      )}
    </span>
  );
}

export interface AvatarGroupMember {
  id: string;
  name: string;
  src?: string | null;
  tone?: AvatarTone;
}

export interface AvatarGroupProps {
  members: readonly AvatarGroupMember[];
  max?: number;
  size?: keyof typeof SIZE_STYLES;
  className?: string;
}

export function AvatarGroup({ members, max = 4, size = 'md', className }: AvatarGroupProps) {
  const visible = members.slice(0, max);
  const overflow = members.length - visible.length;

  return (
    <div className={cn('flex items-center -space-x-2.5', className)}>
      {visible.map((member) => (
        <Avatar
          key={member.id}
          name={member.name}
          src={member.src}
          tone={member.tone}
          size={size}
        />
      ))}
      {overflow > 0 && (
        <span
          className={cn(
            'inline-flex items-center justify-center rounded-full border-2 border-white bg-card-tint font-bold text-ink-secondary shadow-pill',
            SIZE_STYLES[size],
          )}
        >
          +{overflow}
        </span>
      )}
    </div>
  );
}
