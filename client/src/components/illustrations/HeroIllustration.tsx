import { motion } from 'framer-motion';
import { useId } from 'react';

/**
 * Vector 3D-shaded glassmorphic workspace illustration matching the reference hero composition:
 * tilted frosted board with wavy stroke, pastel pink cursor, glossy lavender torus, and pearl orbs.
 * Note: Created as crisp scalable SVG after image-generator returned HTTP 503 capacity error.
 */
export function HeroIllustration() {
  const id = useId().replace(/:/g, '');

  return (
    <div
      className="relative mx-auto h-[290px] w-full max-w-[470px] select-none sm:h-[340px]"
      aria-hidden="true"
    >
      {/* Subtle ambient depth glows */}
      <div className="pointer-events-none absolute top-6 right-12 h-40 w-40 rounded-full bg-[#c4b5fd]/35 blur-3xl" />
      <div className="pointer-events-none absolute bottom-4 left-8 h-36 w-36 rounded-full bg-[#f9a8d4]/30 blur-3xl" />
      <div className="pointer-events-none absolute right-2 bottom-8 h-32 w-32 rounded-full bg-[#93c5fd]/40 blur-3xl" />

      {/* Glossy translucent lavender torus ring (top right) */}
      <motion.svg
        viewBox="0 0 140 120"
        className="absolute top-0 right-2 h-24 w-28 drop-shadow-[0_14px_24px_rgba(139,92,246,0.22)] sm:h-28 sm:w-32"
        animate={{ y: [0, -6, 0], rotate: [-18, -15, -18] }}
        transition={{ duration: 7.5, repeat: Infinity, ease: 'easeInOut' }}
      >
        <defs>
          <linearGradient id={`${id}-torus-main`} x1="10" y1="10" x2="128" y2="108" gradientUnits="userSpaceOnUse">
            <stop stopColor="#F5D0FE" />
            <stop offset="0.45" stopColor="#D8B4FE" />
            <stop offset="0.85" stopColor="#A78BFA" />
            <stop offset="1" stopColor="#C4B5FD" />
          </linearGradient>
          <linearGradient id={`${id}-torus-spec`} x1="25" y1="22" x2="115" y2="85" gradientUnits="userSpaceOnUse">
            <stop stopColor="#FFFFFF" stopOpacity="0.9" />
            <stop offset="0.5" stopColor="#FFFFFF" stopOpacity="0.15" />
            <stop offset="1" stopColor="#FFFFFF" stopOpacity="0.55" />
          </linearGradient>
        </defs>
        <ellipse
          cx="70"
          cy="60"
          rx="48"
          ry="34"
          fill="none"
          stroke={`url(#${id}-torus-main)`}
          strokeWidth="22"
        />
        <ellipse
          cx="70"
          cy="60"
          rx="48"
          ry="34"
          fill="none"
          stroke={`url(#${id}-torus-spec)`}
          strokeWidth="6"
          strokeDasharray="95 140"
          strokeDashoffset="18"
          strokeLinecap="round"
        />
      </motion.svg>

      {/* Small sky-blue pearl sphere (upper left) */}
      <motion.svg
        viewBox="0 0 60 60"
        className="absolute top-12 left-10 h-10 w-10 drop-shadow-[0_10px_18px_rgba(96,165,250,0.3)] sm:left-14 sm:h-12 sm:w-12"
        animate={{ y: [0, 5, 0] }}
        transition={{ duration: 6.2, repeat: Infinity, ease: 'easeInOut' }}
      >
        <defs>
          <radialGradient id={`${id}-orb-sky`} cx="34%" cy="30%" r="68%">
            <stop offset="0%" stopColor="#FFFFFF" />
            <stop offset="32%" stopColor="#DBEAFE" />
            <stop offset="72%" stopColor="#93C5FD" />
            <stop offset="100%" stopColor="#818CF8" />
          </radialGradient>
        </defs>
        <circle cx="30" cy="30" r="24" fill={`url(#${id}-orb-sky)`} />
        <ellipse cx="22" cy="20" rx="6" ry="3.5" fill="#FFFFFF" fillOpacity="0.85" transform="rotate(-25 22 20)" />
      </motion.svg>

      {/* Tilted frosted glass whiteboard card */}
      <motion.div
        animate={{ y: [0, -5, 0] }}
        transition={{ duration: 6.8, repeat: Infinity, ease: 'easeInOut' }}
        className="absolute top-16 right-8 left-12 sm:top-[72px] sm:right-10 sm:left-16"
        style={{ transform: 'rotate(-8deg)' }}
      >
        <div className="relative rounded-[28px] border border-white/85 bg-white/48 p-5 shadow-[0_24px_55px_rgba(124,104,214,0.18),inset_0_1px_0_rgba(255,255,255,0.95)] backdrop-blur-md sm:p-6">
          {/* Subtle inner bevel */}
          <div className="rounded-[20px] border border-white/70 bg-gradient-to-br from-white/70 via-[#f3effe]/55 to-[#dbeafe]/55 px-4 py-8 sm:py-10">
            <svg viewBox="0 0 280 110" className="h-auto w-full overflow-visible">
              <defs>
                <linearGradient id={`${id}-wave-line`} x1="12" y1="75" x2="258" y2="30" gradientUnits="userSpaceOnUse">
                  <stop stopColor="#818CF8" />
                  <stop offset="0.52" stopColor="#7C83F8" />
                  <stop offset="1" stopColor="#93C5FD" />
                </linearGradient>
                <filter id={`${id}-line-glow`} x="-10%" y="-25%" width="120%" height="150%">
                  <feDropShadow dx="0" dy="6" stdDeviation="5" floodColor="#7C3AED" floodOpacity="0.2" />
                </filter>
              </defs>
              {/* Soft guide dots */}
              <circle cx="28" cy="24" r="3" fill="#C4B5FD" fillOpacity="0.65" />
              <circle cx="242" cy="84" r="3" fill="#93C5FD" fillOpacity="0.7" />
              <rect x="24" y="82" width="42" height="8" rx="4" fill="#E9D5FF" fillOpacity="0.75" />
              <rect x="196" y="16" width="52" height="8" rx="4" fill="#DBEAFE" fillOpacity="0.85" />
              {/* Main drawn curve */}
              <path
                d="M28 76 C56 76, 62 32, 92 38 C122 44, 128 84, 158 72 C188 60, 198 22, 232 34"
                fill="none"
                stroke={`url(#${id}-wave-line)`}
                strokeWidth="7"
                strokeLinecap="round"
                filter={`url(#${id}-line-glow)`}
              />
              {/* Active endpoint node */}
              <circle cx="232" cy="34" r="7" fill="#FFFFFF" stroke="#818CF8" strokeWidth="3" />
            </svg>
          </div>

          {/* Floating glossy coral-pink cursor arrow */}
          <motion.svg
            viewBox="0 0 80 80"
            className="absolute -right-4 bottom-2 h-16 w-16 drop-shadow-[0_14px_20px_rgba(244,114,182,0.34)] sm:-right-6 sm:bottom-0 sm:h-20 sm:w-20"
            animate={{ x: [0, -5, 0], y: [0, -4, 0] }}
            transition={{ duration: 4.8, repeat: Infinity, ease: 'easeInOut' }}
          >
            <defs>
              <linearGradient id={`${id}-cursor`} x1="12" y1="12" x2="64" y2="66" gradientUnits="userSpaceOnUse">
                <stop stopColor="#FBCFE8" />
                <stop offset="0.45" stopColor="#F9A8D4" />
                <stop offset="1" stopColor="#F472B6" />
              </linearGradient>
            </defs>
            <path
              d="M16 14 L68 35 C72 36.6 71.5 42.3 67.3 43.2 L46.5 47.6 L41.8 68.1 C40.8 72.3 35.1 72.7 33.5 68.7 L12.8 18.6 C11.4 15.2 14.7 12.6 16 14 Z"
              fill={`url(#${id}-cursor)`}
              stroke="#FFFFFF"
              strokeOpacity="0.8"
              strokeWidth="2.5"
              strokeLinejoin="round"
            />
          </motion.svg>
        </div>
      </motion.div>

      {/* Plump pearl-lavender sphere (bottom left) */}
      <motion.svg
        viewBox="0 0 90 90"
        className="absolute bottom-2 left-2 h-16 w-16 drop-shadow-[0_16px_26px_rgba(168,85,247,0.28)] sm:bottom-4 sm:left-3 sm:h-20 sm:w-20"
        animate={{ y: [0, -7, 0] }}
        transition={{ duration: 5.8, repeat: Infinity, ease: 'easeInOut' }}
      >
        <defs>
          <radialGradient id={`${id}-orb-lav`} cx="35%" cy="28%" r="70%">
            <stop offset="0%" stopColor="#FFFFFF" />
            <stop offset="28%" stopColor="#F5D0FE" />
            <stop offset="68%" stopColor="#C4B5FD" />
            <stop offset="100%" stopColor="#A855F7" />
          </radialGradient>
        </defs>
        <circle cx="45" cy="45" r="36" fill={`url(#${id}-orb-lav)`} />
        <ellipse cx="33" cy="30" rx="10" ry="5.5" fill="#FFFFFF" fillOpacity="0.82" transform="rotate(-24 33 30)" />
      </motion.svg>

      {/* Small lavender sphere peeking on far right */}
      <motion.svg
        viewBox="0 0 56 56"
        className="absolute right-0 bottom-16 h-10 w-10 opacity-85 drop-shadow-[0_10px_18px_rgba(139,92,246,0.24)]"
        animate={{ y: [0, 4, 0] }}
        transition={{ duration: 6.5, repeat: Infinity, ease: 'easeInOut' }}
      >
        <defs>
          <radialGradient id={`${id}-orb-mini`} cx="32%" cy="30%" r="68%">
            <stop offset="0%" stopColor="#FFFFFF" />
            <stop offset="38%" stopColor="#DDD6FE" />
            <stop offset="100%" stopColor="#93C5FD" />
          </radialGradient>
        </defs>
        <circle cx="28" cy="28" r="22" fill={`url(#${id}-orb-mini)`} />
      </motion.svg>
    </div>
  );
}
