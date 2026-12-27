import type { HTMLAttributes } from 'react';
import { cn } from '../../utils/cn';

export type BadgeTone = 'lavender' | 'pink' | 'sky' | 'mint' | 'neutral';

const TONE_STYLES: Record<BadgeTone, string> = {
  lavender: 'border-border-lavender bg-card-tint text-accent-violet',
  pink: 'border-[#fbd0e5] bg-[#fdf2f8] text-[#be185d]',
  sky: 'border-[#cfe3fd] bg-[#eff6ff] text-[#1d4ed8]',
  mint: 'border-[#bbf7d0] bg-[#ecfdf5] text-[#047857]',
  neutral: 'border-border-subtle bg-surface text-ink-secondary',
};

const DOT_STYLES: Record<BadgeTone, string> = {
  lavender: 'bg-accent-lavender',
  pink: 'bg-accent-pink',
  sky: 'bg-accent-sky',
  mint: 'bg-status-online',
  neutral: 'bg-ink-muted',
};

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: BadgeTone;
  withDot?: boolean;
}

export function Badge({
  tone = 'lavender',
  withDot = false,
  className,
  children,
  ...props
}: BadgeProps) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold tracking-[-0.005em]',
        TONE_STYLES[tone],
        className,
      )}
      {...props}
    >
      {withDot && <span className={cn('h-1.5 w-1.5 rounded-full', DOT_STYLES[tone])} aria-hidden="true" />}
      {children}
    </span>
  );
}
