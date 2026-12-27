import { cn } from '../../utils/cn';
import { Badge, type BadgeTone } from './Badge';

export interface SectionHeadingProps {
  eyebrow?: string;
  eyebrowTone?: BadgeTone;
  title: string;
  subtitle?: string;
  align?: 'left' | 'center';
  className?: string;
}

export function SectionHeading({
  eyebrow,
  eyebrowTone = 'lavender',
  title,
  subtitle,
  align = 'center',
  className,
}: SectionHeadingProps) {
  return (
    <div
      className={cn(
        'max-w-2xl space-y-3',
        align === 'center' ? 'mx-auto text-center' : 'text-left',
        className,
      )}
    >
      {eyebrow && (
        <Badge tone={eyebrowTone} className="mb-1">
          {eyebrow}
        </Badge>
      )}
      <h2 className="text-3xl font-extrabold tracking-[-0.03em] text-ink-primary sm:text-[38px] sm:leading-[1.12]">
        {title}
      </h2>
      {subtitle && (
        <p className="text-[15px] leading-relaxed text-ink-secondary sm:text-base">{subtitle}</p>
      )}
    </div>
  );
}
