import { useId } from 'react';
import type { WorkspaceCoverKey } from '@synclayer/shared';

interface WavePalette {
  baseA: string;
  baseB: string;
  wave1: string;
  wave2: string;
  wave3: string;
  sheen: string;
}

const PALETTES: Record<WorkspaceCoverKey, WavePalette> = {
  'design-pink': {
    baseA: '#FDE8F1',
    baseB: '#F9C6DC',
    wave1: '#F7A8CB',
    wave2: '#FCD6E8',
    wave3: '#FFF4F9',
    sheen: '#FFFFFF',
  },
  'alpha-sky': {
    baseA: '#E5EEFF',
    baseB: '#B8D0FC',
    wave1: '#9FC0FA',
    wave2: '#D0DFFF',
    wave3: '#F4F8FF',
    sheen: '#FFFFFF',
  },
  'study-lavender': {
    baseA: '#F1E8FF',
    baseB: '#D4BFFD',
    wave1: '#C4A5FA',
    wave2: '#E5D5FF',
    wave3: '#FBF8FF',
    sheen: '#FFFFFF',
  },
  'creative-ice': {
    baseA: '#E8F4FE',
    baseB: '#B8DCFA',
    wave1: '#9CCEF7',
    wave2: '#D7ECFD',
    wave3: '#F4FAFF',
    sheen: '#FFFFFF',
  },
  'sunset-peach': {
    baseA: '#FFF1E6',
    baseB: '#FBC9C3',
    wave1: '#F8B3AC',
    wave2: '#FFE0D4',
    wave3: '#FFF9F5',
    sheen: '#FFFFFF',
  },
  'mint-breeze': {
    baseA: '#E8FBF4',
    baseB: '#B6ECD9',
    wave1: '#94DFC8',
    wave2: '#CFEFE8',
    wave3: '#F5FFFC',
    sheen: '#FFFFFF',
  },
};

interface PastelCoverArtProps {
  coverKey: WorkspaceCoverKey | string;
  className?: string;
}

/**
 * Silky layered pastel fluid-wave artwork echoing the 4 workspace cards in the reference image.
 */
export function PastelCoverArt({ coverKey, className = '' }: PastelCoverArtProps) {
  const uid = useId().replace(/:/g, '');
  const p = PALETTES[coverKey as WorkspaceCoverKey] ?? PALETTES['design-pink'];

  return (
    <svg
      viewBox="0 0 320 180"
      preserveAspectRatio="xMidYMid slice"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={`${uid}-bg`} x1="0" y1="0" x2="320" y2="180" gradientUnits="userSpaceOnUse">
          <stop stopColor={p.baseA} />
          <stop offset="1" stopColor={p.baseB} />
        </linearGradient>
        <linearGradient id={`${uid}-w1`} x1="20" y1="10" x2="290" y2="165" gradientUnits="userSpaceOnUse">
          <stop stopColor={p.wave1} stopOpacity="0.85" />
          <stop offset="1" stopColor={p.wave2} stopOpacity="0.65" />
        </linearGradient>
        <linearGradient id={`${uid}-w2`} x1="0" y1="180" x2="320" y2="30" gradientUnits="userSpaceOnUse">
          <stop stopColor={p.wave3} stopOpacity="0.92" />
          <stop offset="0.6" stopColor={p.wave2} stopOpacity="0.7" />
          <stop offset="1" stopColor={p.wave1} stopOpacity="0.4" />
        </linearGradient>
        <radialGradient id={`${uid}-glow`} cx="26%" cy="22%" r="60%">
          <stop stopColor={p.sheen} stopOpacity="0.75" />
          <stop offset="1" stopColor={p.sheen} stopOpacity="0" />
        </radialGradient>
      </defs>

      <rect width="320" height="180" fill={`url(#${uid}-bg)`} />
      <rect width="320" height="180" fill={`url(#${uid}-glow)`} />

      <path
        d="M-20 130 C50 68, 125 148, 200 84 C252 40, 290 54, 345 28 L345 195 L-20 195 Z"
        fill={`url(#${uid}-w1)`}
      />
      <path
        d="M-25 58 C48 22, 118 112, 198 62 C258 24, 300 60, 345 44 L345 -10 L-25 -10 Z"
        fill={p.wave3}
        fillOpacity="0.35"
      />
      <path
        d="M-15 162 C68 118, 122 174, 212 122 C264 92, 298 118, 345 96 L345 200 L-15 200 Z"
        fill={`url(#${uid}-w2)`}
      />
      <path
        d="M12 126 C88 86, 152 138, 232 82 C268 58, 298 62, 326 48"
        fill="none"
        stroke="#FFFFFF"
        strokeOpacity="0.55"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
    </svg>
  );
}
