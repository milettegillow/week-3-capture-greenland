/**
 * Centralized asset registry for unit and settlement sprites
 */

export type UnitDisplayMode = 'land' | 'ocean';

export interface UnitAssetKey {
  faction: 'usa' | 'denmark' | 'greenland' | 'locals-ca' | 'locals-eu' | 'locals-mx' | 'locals-na';
  unitType: 'army' | 'settler' | 'greenland_defender' | 'local_defender';
  displayMode: UnitDisplayMode;
}

export interface SettlementAssetKey {
  faction: 'usa' | 'denmark' | 'greenland';
  isInGreenland: boolean;
}

/**
 * Get unit sprite texture key based on faction, type, and display mode
 */
export function getUnitTextureKey(key: UnitAssetKey): string {
  const { faction, unitType, displayMode } = key;
  
  // Greenland defenders use special sprites
  if (faction === 'greenland' && unitType === 'greenland_defender') {
    return 'gl-defender-up'; // Default to up sprite
  }
  
  // Local defenders use region-specific sprites
  if (unitType === 'local_defender') {
    if (faction === 'locals-ca') return 'ca-army';
    if (faction === 'locals-eu') return 'eu-army';
    if (faction === 'locals-mx') return 'mx-army';
    if (faction === 'locals-na') return 'na-army';
    return 'ca-army'; // Fallback
  }
  
  const prefix = faction === 'usa' ? 'us' : 'dk';
  
  if (displayMode === 'ocean') {
    // Ocean mode: army -> ironclad, settler -> ship-of-the-line
    const oceanType = unitType === 'army' ? 'ironclad' : 'ship-of-the-line';
    return `${prefix}-${oceanType}`;
  } else {
    // Land mode: use base type
    return `${prefix}-${unitType}`;
  }
}

/**
 * Get settlement sprite texture key based on faction and location
 */
export function getSettlementTextureKey(key: SettlementAssetKey): string {
  const { faction, isInGreenland } = key;
  const prefix = faction === 'usa' ? 'us' : 'dk';
  const location = isInGreenland ? 'greenland' : 'continent';
  return `${prefix}-settlement-${location}`;
}

/**
 * Asset paths for all unit and settlement sprites
 */
export const UNIT_ASSET_PATHS: Record<string, string> = {
  // US units
  'us-army': '/assets/units/us/us-army.png',
  'us-settler': '/assets/units/us/us-settler.png',
  'us-ironclad': '/assets/units/us/us-ironclad.png',
  'us-ship-of-the-line': '/assets/units/us/us-ship-of-the-line.png',
  'us-settlement-greenland': '/assets/units/us/us-settlement-greenland.png',
  'us-settlement-continent': '/assets/units/us/us-settlement-continent.png',
  
  // Denmark units
  'dk-army': '/assets/units/denmark/dk-army.png',
  'dk-settler': '/assets/units/denmark/dk-settler.png',
  'dk-ironclad': '/assets/units/denmark/dk-ironclad.png',
  'dk-ship-of-the-line': '/assets/units/denmark/dk-ship-of-the-line.png',
  'dk-settlement-greenland': '/assets/units/denmark/dk-settlement-greenland.png',
  'dk-settlement-continent': '/assets/units/denmark/dk-settlement-continent.png',
  
  // Greenland defenders
  'gl-defender-left': '/assets/units/greenland/gl-defender-left.png',
  'gl-defender-right': '/assets/units/greenland/gl-defender-right.png',
  'gl-defender-up': '/assets/units/greenland/gl-defender-up.png',
  
  // Local defenders (world regions)
  'ca-army': '/assets/units/world/ca-army.png',
  'eu-army': '/assets/units/world/eu-army.png',
  'mx-army': '/assets/units/world/mx-army.png',
  'na-army': '/assets/units/world/na-army.png',
};

/**
 * Preload all unit and settlement assets in a Phaser scene
 */
export function preloadUnitAssets(scene: Phaser.Scene): void {
  const baseUrl = import.meta.env.BASE_URL || '/';
  
  for (const [key, path] of Object.entries(UNIT_ASSET_PATHS)) {
    // Handle BASE_URL prefix if needed
    let fullPath = path;
    if (baseUrl !== '/' && path.startsWith('/')) {
      fullPath = baseUrl + path.substring(1);
    } else if (!path.startsWith('http') && !path.startsWith('/')) {
      fullPath = baseUrl + path;
    }
    
    scene.load.image(key, fullPath);
  }
}
