import type { ActivityMode } from '../types/timeline';

export const THEME = {
  bg: {
    abyss: '#050811',
    navy: '#070d1c',
    charcoal: '#0e131f',
    elevated: '#141c2e',
    glass: 'rgba(13, 18, 32, 0.72)',
    glassStrong: 'rgba(9, 13, 24, 0.86)',
  },
  text: {
    primary: '#f1f5f9',
    secondary: '#cbd5e1',
    muted: '#94a3b8', // WCAG AA >= 4.5:1 on abyss/navy/charcoal
  },
  accent: {
    cyan: '#22d3ee',
    cyanSoft: '#38bdf8',
    violet: '#8b5cf6',
    violetSoft: '#a78bfa',
    amber: '#f59e0b',
    amberSoft: '#fbbf24',
    rose: '#f43f5e',
    emerald: '#10b981',
  },
  border: {
    subtle: 'rgba(148, 163, 184, 0.16)',
    glass: 'rgba(186, 230, 253, 0.22)',
    glowCyan: 'rgba(34, 211, 238, 0.45)',
    glowViolet: 'rgba(139, 92, 246, 0.42)',
    glowAmber: 'rgba(245, 158, 11, 0.42)',
  },
  fonts: {
    sans: '"Space Grotesk", system-ui, -apple-system, sans-serif',
    mono: '"JetBrains Mono", ui-monospace, SFMono-Regular, monospace',
  },
} as const;

export const MODE_ACCENT_COLORS: Record<ActivityMode, string> = {
  WALKING: THEME.accent.emerald,
  CYCLING: THEME.accent.cyan,
  DRIVING: THEME.accent.amber,
  TRANSIT: THEME.accent.violetSoft,
  FLYING: THEME.accent.rose,
  STATIONARY: THEME.text.muted,
  UNKNOWN: THEME.accent.cyanSoft,
};

export function getModeColor(mode: ActivityMode): string {
  return MODE_ACCENT_COLORS[mode] ?? THEME.accent.cyanSoft;
}
