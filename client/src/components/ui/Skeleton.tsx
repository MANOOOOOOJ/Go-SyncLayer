import { cn } from '../../utils/cn';

export interface SkeletonProps {
  className?: string;
}

export function Skeleton({ className }: SkeletonProps) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        'animate-pulse rounded-xl bg-gradient-to-r from-[#efeaf9] via-[#f7f4fd] to-[#efeaf9]',
        className,
      )}
    />
  );
}
