import { motion } from 'framer-motion';
import { useId } from 'react';

/**
 * Translucent glossy 3D purple star and curved ribbon accent for the real-time CTA banner.
 */
export function CtaStarAccent() {
  const uid = useId().replace(/:/g, '');

  return (
    <div className="pointer-events-none relative h-28 w-44 shrink-0 select-none sm:h-32 sm:w-56" aria-hidden="true">
      {/* Ribbon trail */}
      <svg viewBox="0 0 240 120" className="absolute inset-0 h-full w-full overflow-visible">
        <defs>
          <linearGradient id={`${uid}-ribbon`} x1="0" y1="108" x2="178" y2="54" gradientUnits="userSpaceOnUse">
            <stop stopColor="#C4B5FD" stopOpacity="0" />
            <stop offset="0.55" stopColor="#C4B5FD" stopOpacity="0.65" />
            <stop offset="1" stopColor="#A78BFA" stopOpacity="0.85" />
          </linearGradient>
        </defs>
        <path
          d="M-12 108 C42 96, 86 112, 134 78 C154 64, 168 60, 184 58"
          fill="none"
          stroke={`url(#${uid}-ribbon)`}
          strokeWidth="6"
          strokeLinecap="round"
        />
      </svg>

      {/* Rounded glossy lavender 5-point star */}
      <motion.svg
        viewBox="0 0 120 120"
        className="absolute top-1 right-2 h-24 w-24 drop-shadow-[0_14px_24px_rgba(139,92,246,0.32)] sm:h-28 sm:w-28"
        animate={{ rotate: [10, 15, 10], y: [0, -4, 0] }}
        transition={{ duration: 6.5, repeat: Infinity, ease: 'easeInOut' }}
      >
        <defs>
          <linearGradient id={`${uid}-star`} x1="20" y1="16" x2="100" y2="104" gradientUnits="userSpaceOnUse">
            <stop stopColor="#E9D5FF" />
            <stop offset="0.48" stopColor="#C4B5FD" />
            <stop offset="1" stopColor="#8B5CF6" />
          </linearGradient>
        </defs>
        <path
          d="M60 12 L72.5 41.2 L104 44.3 L80 65.5 L87 96.5 L60 80.5 L33 96.5 L40 65.5 L16 44.3 L47.5 41.2 Z"
          fill={`url(#${uid}-star)`}
          stroke="#FFFFFF"
          strokeOpacity="0.72"
          strokeWidth="5"
          strokeLinejoin="round"
        />
        <ellipse cx="48" cy="39" rx="7" ry="3.5" fill="#FFFFFF" fillOpacity="0.6" transform="rotate(-24 48 39)" />
      </motion.svg>
    </div>
  );
}
