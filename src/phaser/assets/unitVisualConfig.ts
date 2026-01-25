/**
 * Visual configuration for unit sprites
 * Defines anchor points, hit areas, and outline settings per unit type
 */

export interface UnitVisualConfig {
  /** Origin X (0-1, 0.5 = center) */
  originX: number;
  /** Origin Y (0-1, 0.8-0.95 = bottom-center area where brass base sits) */
  originY: number;
  /** Hit area width as fraction of sprite width (0.7-0.9) */
  hitAreaWidth: number;
  /** Hit area height as fraction of sprite height (0.35-0.5) */
  hitAreaHeight: number;
  /** Outline scale factor (1.05-1.15 for subtle outline) */
  outlineScale: number;
  /** Outline alpha (0.3-0.5 for subtle shadow) */
  outlineAlpha: number;
}

/**
 * Visual configuration map keyed by texture key
 */
export const UNIT_VISUAL_CONFIG: Record<string, UnitVisualConfig> = {
  // Land units - brass base at bottom
  'us-army': {
    originX: 0.5,
    originY: 0.88, // Base sits on hex
    hitAreaWidth: 0.75,
    hitAreaHeight: 0.4,
    outlineScale: 1.08,
    outlineAlpha: 0.4,
  },
  'us-settler': {
    originX: 0.5,
    originY: 0.88,
    hitAreaWidth: 0.75,
    hitAreaHeight: 0.4,
    outlineScale: 1.08,
    outlineAlpha: 0.4,
  },
  'dk-army': {
    originX: 0.5,
    originY: 0.88,
    hitAreaWidth: 0.75,
    hitAreaHeight: 0.4,
    outlineScale: 1.08,
    outlineAlpha: 0.4,
  },
  'dk-settler': {
    originX: 0.5,
    originY: 0.88,
    hitAreaWidth: 0.75,
    hitAreaHeight: 0.4,
    outlineScale: 1.08,
    outlineAlpha: 0.4,
  },
  // Ocean units - ships may need slightly different anchor
  'us-ironclad': {
    originX: 0.5,
    originY: 0.85, // Ships float slightly above base
    hitAreaWidth: 0.8,
    hitAreaHeight: 0.45,
    outlineScale: 1.1,
    outlineAlpha: 0.35,
  },
  'us-ship-of-the-line': {
    originX: 0.5,
    originY: 0.85,
    hitAreaWidth: 0.8,
    hitAreaHeight: 0.45,
    outlineScale: 1.1,
    outlineAlpha: 0.35,
  },
  'dk-ironclad': {
    originX: 0.5,
    originY: 0.85,
    hitAreaWidth: 0.8,
    hitAreaHeight: 0.45,
    outlineScale: 1.1,
    outlineAlpha: 0.35,
  },
  'dk-ship-of-the-line': {
    originX: 0.5,
    originY: 0.85,
    hitAreaWidth: 0.8,
    hitAreaHeight: 0.45,
    outlineScale: 1.1,
    outlineAlpha: 0.35,
  },
  // Greenland defenders
  'gl-defender-left': {
    originX: 0.5,
    originY: 0.88,
    hitAreaWidth: 0.75,
    hitAreaHeight: 0.4,
    outlineScale: 1.08,
    outlineAlpha: 0.4,
  },
  'gl-defender-right': {
    originX: 0.5,
    originY: 0.88,
    hitAreaWidth: 0.75,
    hitAreaHeight: 0.4,
    outlineScale: 1.08,
    outlineAlpha: 0.4,
  },
  'gl-defender-up': {
    originX: 0.5,
    originY: 0.88,
    hitAreaWidth: 0.75,
    hitAreaHeight: 0.4,
    outlineScale: 1.08,
    outlineAlpha: 0.4,
  },
  // Local defenders (world regions)
  'ca-army': {
    originX: 0.5,
    originY: 0.88,
    hitAreaWidth: 0.75,
    hitAreaHeight: 0.4,
    outlineScale: 1.08,
    outlineAlpha: 0.4,
  },
  'eu-army': {
    originX: 0.5,
    originY: 0.88,
    hitAreaWidth: 0.75,
    hitAreaHeight: 0.4,
    outlineScale: 1.08,
    outlineAlpha: 0.4,
  },
  'mx-army': {
    originX: 0.5,
    originY: 0.88,
    hitAreaWidth: 0.75,
    hitAreaHeight: 0.4,
    outlineScale: 1.08,
    outlineAlpha: 0.4,
  },
  'na-army': {
    originX: 0.5,
    originY: 0.88,
    hitAreaWidth: 0.75,
    hitAreaHeight: 0.4,
    outlineScale: 1.08,
    outlineAlpha: 0.4,
  },
};

/**
 * Get visual config for a texture key, with fallback defaults
 */
export function getUnitVisualConfig(textureKey: string): UnitVisualConfig {
  return UNIT_VISUAL_CONFIG[textureKey] || {
    originX: 0.5,
    originY: 0.88,
    hitAreaWidth: 0.75,
    hitAreaHeight: 0.4,
    outlineScale: 1.08,
    outlineAlpha: 0.4,
  };
}
