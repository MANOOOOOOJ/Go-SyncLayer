import { Globe, Lock, Users } from 'lucide-react';
import type { WorkspaceCoverKey, WorkspaceVisibility } from '@synclayer/shared';
import { cn } from '../../utils/cn';
import { PastelCoverArt } from '../illustrations/PastelCoverArt';

const COVER_GRADIENTS: Record<WorkspaceCoverKey, string> = {
  'design-pink':
    'radial-gradient(circle at 20% 25%, #fff5f9 0%, #fbcfe8 38%, #f9a8d4 72%, #fce7f3 100%)',
  'alpha-sky':
    'radial-gradient(circle at 75% 25%, #eef4ff 0%, #bfdbfe 42%, #c7d2fe 78%, #dbeafe 100%)',
  'study-lavender':
    'radial-gradient(circle at 30% 20%, #f7f3ff 0%, #ddd6fe 42%, #e9d5ff 78%, #ede9fe 100%)',
  'creative-ice':
    'radial-gradient(circle at 70% 30%, #f5fbff 0%, #bae6fd 45%, #dbeafe 82%, #e0f2fe 100%)',
  'sunset-peach':
    'radial-gradient(circle at 25% 25%, #fff7ed 0%, #fed7aa 42%, #fecdd3 82%, #fce7f3 100%)',
  'mint-breeze':
    'radial-gradient(circle at 35% 25%, #f0fdf4 0%, #bbf7d0 45%, #bae6fd 88%, #ecfdf5 100%)',
};

const VISIBILITY_ICON = {
  PRIVATE: { Icon: Lock, label: 'Private workspace' },
  TEAM: { Icon: Users, label: 'Team workspace' },
  PUBLIC: { Icon: Globe, label: 'Public workspace' },
} as const;

export interface WorkspaceCoverProps {
  coverKey: WorkspaceCoverKey | string;
  imageSrc?: string | null;
  visibility?: WorkspaceVisibility;
  alt: string;
  className?: string;
}

export function WorkspaceCover({
  coverKey,
  imageSrc,
  visibility = 'TEAM',
  alt,
  className,
}: WorkspaceCoverProps) {
  const fallbackGradient =
    COVER_GRADIENTS[coverKey as WorkspaceCoverKey] ?? COVER_GRADIENTS['design-pink'];
  const { Icon, label } = VISIBILITY_ICON[visibility];

  return (
    <div
      className={cn(
        'relative aspect-[16/9] w-full overflow-hidden rounded-xl border border-white/60',
        className,
      )}
      style={{ background: fallbackGradient }}
    >
      {imageSrc ? (
        <img
          src={imageSrc}
          alt={alt}
          className="h-full w-full object-cover transition-transform duration-300 ease-out group-hover:scale-[1.03]"
          loading="lazy"
        />
      ) : (
        <PastelCoverArt
          coverKey={coverKey}
          className="h-full w-full transition-transform duration-300 ease-out group-hover:scale-[1.03]"
        />
      )}
      <span
        role="img"
        aria-label={label}
        title={label}
        className="absolute top-2.5 right-2.5 inline-flex h-7 w-7 items-center justify-center rounded-full border border-white/75 bg-white/70 text-ink-primary backdrop-blur-sm"
      >
        <Icon className="h-3.5 w-3.5" strokeWidth={2} />
      </span>
    </div>
  );
}
