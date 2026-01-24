import { JsonMap, JsonMapTile } from './mapTypes';
import { HexCoord, TileType, Faction } from '../gameState';

const MAX_TILES = 50000;
const VALID_TERRAIN_TYPES: TileType[] = ['ocean', 'land', 'denmarkHome', 'usaHome', 'flightPath', 'city'];

export async function loadJsonMap(mapPath: string): Promise<JsonMap> {
  console.time('[loadJsonMap] fetch JSON');
  const response = await fetch(mapPath);
  if (!response.ok) {
    throw new Error(`Failed to load JSON map: ${response.statusText}`);
  }
  const jsonData = await response.json();
  console.timeEnd('[loadJsonMap] fetch JSON');
  
  console.time('[loadJsonMap] validate JSON');
  validateJsonMap(jsonData);
  console.timeEnd('[loadJsonMap] validate JSON');
  
  return jsonData as JsonMap;
}

function validateJsonMap(data: any): void {
  if (!data || typeof data !== 'object') {
    throw new Error('Map JSON must be an object');
  }
  
  // Validate layout
  if (!data.layout || typeof data.layout !== 'object') {
    throw new Error('Map must have a "layout" object');
  }
  if (data.layout.hexOrientation !== 'pointy' && data.layout.hexOrientation !== 'flat') {
    throw new Error('layout.hexOrientation must be "pointy" or "flat"');
  }
  // Validate hexSize with detailed error
  if (typeof data.layout.hexSize !== 'number' || !Number.isFinite(data.layout.hexSize)) {
    throw new Error('layout.hexSize must be a finite number');
  }
  if (data.layout.hexSize <= 0) {
    throw new Error(`layout.hexSize must be positive (got ${data.layout.hexSize})`);
  }
  
  // Validate tiles
  if (!Array.isArray(data.tiles)) {
    throw new Error('Map must have a "tiles" array');
  }
  
  if (data.tiles.length > MAX_TILES) {
    throw new Error(`Map has ${data.tiles.length} tiles (max ${MAX_TILES}). Map is too large.`);
  }
  
  if (data.tiles.length === 0) {
    throw new Error('Map must have at least one tile');
  }
  
  // Validate each tile
  const seenCoords = new Set<string>();
  for (let i = 0; i < data.tiles.length; i++) {
    const tile = data.tiles[i];
    if (!tile || typeof tile !== 'object') {
      throw new Error(`Tile ${i} must be an object`);
    }
    
    // Validate q, r
    if (typeof tile.q !== 'number' || !Number.isInteger(tile.q)) {
      throw new Error(`Tile ${i}: "q" must be an integer`);
    }
    if (typeof tile.r !== 'number' || !Number.isInteger(tile.r)) {
      throw new Error(`Tile ${i}: "r" must be an integer`);
    }
    
    // Check for duplicates
    const coordKey = `${tile.q},${tile.r}`;
    if (seenCoords.has(coordKey)) {
      throw new Error(`Tile ${i}: Duplicate coordinates (${tile.q}, ${tile.r})`);
    }
    seenCoords.add(coordKey);
    
    // Validate terrain
    if (typeof tile.terrain !== 'string') {
      throw new Error(`Tile ${i}: "terrain" must be a string`);
    }
    if (!VALID_TERRAIN_TYPES.includes(tile.terrain as TileType)) {
      throw new Error(`Tile ${i}: Invalid terrain type "${tile.terrain}". Valid types: ${VALID_TERRAIN_TYPES.join(', ')}`);
    }
    
    // Validate country (optional)
    if (tile.country !== undefined) {
      if (tile.country !== 'denmark' && tile.country !== 'usa') {
        throw new Error(`Tile ${i}: Invalid country "${tile.country}". Must be "denmark" or "usa"`);
      }
    }
    
    // Validate color (optional)
    if (tile.color !== undefined) {
      if (typeof tile.color !== 'string') {
        throw new Error(`Tile ${i}: "color" must be a string if provided`);
      }
      // Basic hex color validation
      if (!/^#[0-9A-Fa-f]{6}$/.test(tile.color)) {
        throw new Error(`Tile ${i}: "color" must be a valid hex color (e.g. "#RRGGBB")`);
      }
    }
    
    // Validate region (optional)
    if (tile.region !== undefined) {
      if (typeof tile.region !== 'string') {
        throw new Error(`Tile ${i}: "region" must be a string if provided`);
      }
      const validRegions = ['usa', 'canada', 'europe', 'denmark', 'greenland', 'africa', 'centralAmerica'];
      if (!validRegions.includes(tile.region)) {
        throw new Error(`Tile ${i}: Invalid region "${tile.region}". Valid regions: ${validRegions.join(', ')}`);
      }
    }
  }
  
  // Validate units (optional)
  if (data.units !== undefined) {
    if (!Array.isArray(data.units)) {
      throw new Error('"units" must be an array if provided');
    }
    for (let i = 0; i < data.units.length; i++) {
      const unit = data.units[i];
      if (typeof unit.q !== 'number' || !Number.isInteger(unit.q)) {
        throw new Error(`Unit ${i}: "q" must be an integer`);
      }
      if (typeof unit.r !== 'number' || !Number.isInteger(unit.r)) {
        throw new Error(`Unit ${i}: "r" must be an integer`);
      }
      if (unit.type !== 'army' && unit.type !== 'settler') {
        throw new Error(`Unit ${i}: Invalid type "${unit.type}". Must be "army" or "settler"`);
      }
      if (unit.faction !== 'denmark' && unit.faction !== 'usa') {
        throw new Error(`Unit ${i}: Invalid faction "${unit.faction}". Must be "denmark" or "usa"`);
      }
    }
  }
  
  // Validate cities (optional)
  if (data.cities !== undefined) {
    if (!Array.isArray(data.cities)) {
      throw new Error('"cities" must be an array if provided');
    }
    for (let i = 0; i < data.cities.length; i++) {
      const city = data.cities[i];
      if (typeof city.q !== 'number' || !Number.isInteger(city.q)) {
        throw new Error(`City ${i}: "q" must be an integer`);
      }
      if (typeof city.r !== 'number' || !Number.isInteger(city.r)) {
        throw new Error(`City ${i}: "r" must be an integer`);
      }
      if (city.owner !== 'denmark' && city.owner !== 'usa') {
        throw new Error(`City ${i}: Invalid owner "${city.owner}". Must be "denmark" or "usa"`);
      }
    }
  }
  
  // Validate overlay (optional)
  if (data.overlay !== undefined) {
    if (typeof data.overlay !== 'object' || data.overlay === null) {
      throw new Error('"overlay" must be an object if provided');
    }
    if (typeof data.overlay.src !== 'string' || data.overlay.src.length === 0) {
      throw new Error('overlay.src must be a non-empty string');
    }
    if (typeof data.overlay.scale !== 'number' || !Number.isFinite(data.overlay.scale) || data.overlay.scale <= 0) {
      throw new Error('overlay.scale must be a positive finite number');
    }
    if (typeof data.overlay.offsetX !== 'number' || !Number.isFinite(data.overlay.offsetX)) {
      throw new Error('overlay.offsetX must be a finite number');
    }
    if (typeof data.overlay.offsetY !== 'number' || !Number.isFinite(data.overlay.offsetY)) {
      throw new Error('overlay.offsetY must be a finite number');
    }
    if (data.overlay.opacity !== undefined) {
      if (typeof data.overlay.opacity !== 'number' || !Number.isFinite(data.overlay.opacity)) {
        throw new Error('overlay.opacity must be a finite number if provided');
      }
      if (data.overlay.opacity < 0 || data.overlay.opacity > 1) {
        throw new Error('overlay.opacity must be between 0 and 1');
      }
    }
  }
  
  console.log(`[loadJsonMap] Validated map with ${data.tiles.length} tiles${data.overlay ? ' (with overlay)' : ''}`);
}
