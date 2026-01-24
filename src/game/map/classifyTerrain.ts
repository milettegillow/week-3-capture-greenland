/**
 * Shared terrain classification function.
 * Used by both calibration preview and map generation.
 */

export interface ClassifyTerrainOptions {
  oceanThreshold: number; // Threshold for blue-dominant detection (-50 to 100, lower = more ocean)
}

/**
 * Classify terrain type from RGB color.
 * Ocean if blue/teal-dominant (accounting for sepia tones), else land.
 * For sepia-toned maps, ocean appears as teal/greenish-blue.
 */
export function classifyTerrain(
  rgb: { r: number; g: number; b: number },
  opts: ClassifyTerrainOptions
): 'ocean' | 'land' {
  const { oceanThreshold } = opts;
  
  // Ocean detection for sepia-toned maps:
  // Ocean appears as teal/greenish-blue, so we check:
  // 1. Blue is stronger than red (by threshold)
  // 2. Blue + green (teal component) is significantly stronger than red
  // This accounts for the greenish-teal appearance of ocean in sepia maps
  const threshold = oceanThreshold;
  const blueDominant = rgb.b > rgb.r + threshold;
  const tealDominant = (rgb.b + rgb.g) > rgb.r * 1.5 + threshold; // Teal = blue + green
  
  const isOcean = blueDominant && tealDominant;
  
  return isOcean ? 'ocean' : 'land';
}
