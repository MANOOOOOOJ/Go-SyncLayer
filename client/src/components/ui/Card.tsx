import type { HTMLAttributes } from 'react';
import { cn } from '../../utils/cn';

export type CardVariant = 'surface' | 'tinted' | 'glass';

const VARIANT_STYLES: Record<CardVariant, string> = {
  surface: 'border border-border-subtle bg-surface shadow-card',
  tinted: 'border border-border-lavender bg-card-tint/80 shadow-pill',
  glass: 'border border-white/75 bg-white/72 backdrop-blur-md shadow-soft',
};

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  variant?: CardVariant;
  interactive?: boolean;
  radius?: '2xl' | '3xl';
}

export function Card({
  variant = 'surface',
  interactive = false,
  radius = '2xl',
  className,
  ...props
}: CardProps) {
  return (
    <div
      className={cn(
        radius === '3xl' ? 'rounded-3xl' : 'rounded-2xl',
        VARIANT_STYLES[variant],
        interactive &&
          'transition-all duration-200 ease-out hover:-translate-y-0.5 hover:border-border-lavender hover:shadow-[var(--shadow-card-hover)]',
        className,
      )}
      {...props}
    />
  );
}
