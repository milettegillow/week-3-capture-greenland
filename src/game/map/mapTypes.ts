import { HexCoord, TileType, Faction } from '../gameState';

export type RegionType = 'usa' | 'canada' | 'europe' | 'denmark' | 'greenland' | 'africa' | 'centralAmerica';

export interface JsonMapTile {
  q: number;
  r: number;
  terrain: TileType;
  country?: Faction; // Optional: sets initial owner for home regions
  color?: string; // Optional: hex color string (e.g. "#RRGGBB") for sampled pixel color
  region?: RegionType; // Optional: geographic region tag (never set for ocean tiles)
}

export interface JsonMapUnit {
  q: number;
  r: number;
  type: 'army' | 'settler';
  faction: Faction;
}

export interface JsonMapCity {
  q: number;
  r: number;
  owner: Faction;
}

export interface JsonMapOverlay {
  src: string;
  scale: number;
  offsetX: number;
  offsetY: number;
  opacity?: number; // Optional, defaults to 0.5
}

export interface JsonMap {
  layout: {
    hexOrientation: 'pointy' | 'flat';
    hexSize: number;
  };
  tiles: JsonMapTile[];
  units?: JsonMapUnit[]; // Optional: initial unit placements
  cities?: JsonMapCity[]; // Optional: initial cities
  overlay?: JsonMapOverlay; // Optional: background image overlay
  classification?: { // Optional: terrain classification settings used to generate this map
    oceanThreshold: number;
  };
}
