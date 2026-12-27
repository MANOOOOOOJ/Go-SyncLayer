import { useId } from 'react';

interface SyncLayerLogoProps {
  size?: number;
  showWordmark?: boolean;
  className?: string;
}

/**
 * Geometric SyncLayer mark representing two interlocking translucent layers in sync.
 */
export function SyncLayerLogo({
  size = 32,
  showWordmark = true,
  className = '',
}: SyncLayerLogoProps) {
  const gradientId = useId();
  const softId = useId();

  return (
    <span className={`inline-flex items-center gap-2.5 select-none ${className}`}>
      <svg
        width={size}
        height={size}
        viewBox="0 0 36 36"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={gradientId} x1="4" y1="6" x2="32" y2="30" gradientUnits="userSpaceOnUse">
            <stop stopColor="#F472B6" />
            <stop offset="0.52" stopColor="#A78BFA" />
            <stop offset="1" stopColor="#60A5FA" />
          </linearGradient>
          <linearGradient id={softId} x1="6" y1="16" x2="30" y2="31" gradientUnits="userSpaceOnUse">
            <stop stopColor="#C4B5FD" stopOpacity="0.9" />
            <stop offset="1" stopColor="#93C5FD" stopOpacity="0.9" />
          </linearGradient>
        </defs>
        {/* Bottom synchronized layer */}
        <path
          d="M18 17.5L30 23.2L18 29L6 23.2L18 17.5Z"
          fill={`url(#${softId})`}
        />
        {/* Top active layer */}
        <path
          d="M18 7L30 12.8L18 18.5L6 12.8L18 7Z"
          fill={`url(#${gradientId})`}
        />
        {/* Connecting sync nodes */}
        <circle cx="18" cy="18" r="2.2" fill="#FFFFFF" />
      </svg>
      {showWordmark && (
        <span className="text-[19px] font-bold tracking-[-0.02em] text-ink-primary">
          SyncLayer
        </span>
      )}
    </span>
  );
}
