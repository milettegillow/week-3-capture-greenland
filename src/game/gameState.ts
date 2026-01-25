export interface HexCoord {
  q: number;
  r: number;
}

export type TileType = 'ocean' | 'land' | 'denmarkHome' | 'usaHome' | 'flightPath' | 'city';
export type Faction = 'denmark' | 'usa' | 'greenland' | 'locals-ca' | 'locals-eu' | 'locals-mx' | 'locals-na';
export type UnitType = 'army' | 'settler' | 'greenland_defender' | 'local_defender';

export interface Tile {
  coord: HexCoord;
  type: TileType;
  owner: Faction | null;
  productionCooldown?: number; // For cities: cooldown until next production (0 = ready)
  color?: string; // Optional: hex color string (e.g. "#RRGGBB") for sampled pixel color
  region?: string; // Optional: geographic region tag (never set for ocean tiles)
  isPlayable?: boolean; // If false, tile is not part of the playable map (border tiles, etc.). Defaults to true.
}

export interface Unit {
  id: string;
  type: UnitType;
  coord: HexCoord;
  faction: Faction;
  movementPoints: number;
  maxMovementPoints: number;
  health: number;
  maxHealth: number;
}

export interface GameSettings {
  faction: Faction;
  difficulty: 'easy' | 'normal' | 'hard';
  factCheckMode: boolean;
  seed?: number; // For deterministic RNG
}

export interface Settlement {
  id: string;
  coord: HexCoord;
  owner: Faction;
  ownedHexes: Set<string>; // Set of "q,r" keys for owned hexes
  growthTurn: number; // Last turn this settlement grew (for 6-turn growth cycle)
  productionCooldown?: number;
  health: number; // Settlement health/strength (Civ6-like)
  maxHealth: number; // Maximum health
  garrisonUnitId?: string; // ID of garrisoned army unit
}

export type GameStateProgressCallback = (message: string) => void;
export type GameStateReadyCallback = () => void;
export type GameStateErrorCallback = (error: Error) => void;

export class GameState {
  private turn: number = 1;
  private currentFactionTurn: Faction | null = null; // Current faction whose turn it is (player or AI)
  private selectedHex: HexCoord | null = null;
  private selectedUnit: Unit | null = null;
  private settings: GameSettings | null = null;
  private tiles: Map<string, Tile> = new Map();
  private units: Unit[] = [];
  private mapBounds: HexCoord[] = [];
  private settlements: Map<string, Settlement> = new Map(); // Key: "q,r" of city hex
  private rngSeed: number = 0; // For deterministic growth
  private mapOverlay: { src: string; scale: number; offsetX: number; offsetY: number; opacity: number } | null = null;
  private mapLayout: { hexOrientation: 'pointy' | 'flat'; hexSize: number } | null = null;
  private onProgress: GameStateProgressCallback | null = null;
  private onReady: GameStateReadyCallback | null = null;
  private onError: GameStateErrorCallback | null = null;
  
  public setProgressCallbacks(callbacks: {
    onProgress?: GameStateProgressCallback;
    onReady?: GameStateReadyCallback;
    onError?: GameStateErrorCallback;
  }): void {
    this.onProgress = callbacks.onProgress || null;
    this.onReady = callbacks.onReady || null;
    this.onError = callbacks.onError || null;
  }
  async initialize(settings: GameSettings): Promise<void> {
    const { logBoot } = await import('../utils/bootLogger');
    logBoot('Game boot');
    this.onProgress?.('Loading map data');
    
    this.settings = settings;
    this.turn = 1;
    // Player always starts - set currentFactionTurn to player's faction
    this.currentFactionTurn = settings.faction;
    this.selectedHex = null;
    this.selectedUnit = null;
    this.tiles.clear();
    this.units = [];
    const unitsBeforeMap = this.units.length;
    
    try {
    await this.generateMap();
      
      // Critical check: ensure we have tiles after map load
      if (this.tiles.size === 0) {
        const error = new Error('Map loaded but produced 0 tiles (likely off-map filter removed everything).');
        logBoot('ERROR: ' + error.message);
        this.onError?.(error);
        throw error;
      }
      
      logBoot(`Tiles created: ${this.tiles.size}`);
      this.onProgress?.('Building tiles');
      
    // Only place initial units if they weren't loaded from JSON
    if (this.units.length === unitsBeforeMap) {
      this.placeInitialUnits();
    }
      
      logBoot(`Units spawned: ${this.units.length}`);
    
    // Log final counts after initialization
    const usaHomeTiles = this.getTiles().filter(t => t.type === 'usaHome');
    const denmarkHomeTiles = this.getTiles().filter(t => t.type === 'denmarkHome');
    const usaUnits = this.units.filter(u => u.faction === 'usa');
    const denmarkUnits = this.units.filter(u => u.faction === 'denmark');
    console.log('[GameState] Initialization complete:', {
        tiles: this.tiles.size,
        units: this.units.length,
        mapOverlay: this.mapOverlay ? 'present' : 'missing',
      usaHomeTiles: usaHomeTiles.length,
      denmarkHomeTiles: denmarkHomeTiles.length,
      usaUnits: usaUnits.length,
      denmarkUnits: denmarkUnits.length,
    });
      
      this.onProgress?.('Map data loaded');
      this.onReady?.();
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      logBoot('ERROR: ' + err.message);
      this.onError?.(err);
      throw err;
    }
  }

  getSettings(): GameSettings | null {
    return this.settings;
  }

  getCurrentTurn(): number {
    return this.turn;
  }

  getCurrentPlayer(): Faction {
    // Return the current faction whose turn it is
    // If not set, fallback to old logic for backward compatibility
    if (this.currentFactionTurn) {
      return this.currentFactionTurn;
    }
    // Fallback: US always goes on odd turns, Denmark on even turns (legacy)
    return this.turn % 2 === 1 ? 'usa' : 'denmark';
  }
  
  /**
   * Get the AI faction (the faction that is NOT the player)
   */
  getAIFaction(): Faction {
    if (!this.settings) {
      // Fallback: if no settings, assume player is USA
      return 'denmark';
    }
    return this.settings.faction === 'usa' ? 'denmark' : 'usa';
  }

  isPlayerTurn(): boolean {
    if (!this.settings) return false;
    return this.getCurrentPlayer() === this.settings.faction;
  }

  getSelectedHex(): HexCoord | null {
    return this.selectedHex;
  }

  getSelectedUnit(): Unit | null {
    return this.selectedUnit;
  }

  getSelectedCity(): Tile | null {
    if (!this.selectedHex) return null;
    const tile = this.getTile(this.selectedHex);
    if (tile && tile.type === 'city') {
      const settlement = this.getSettlement(this.selectedHex);
      if (settlement && settlement.owner === this.getCurrentPlayer()) {
        return tile;
      }
    }
    return null;
  }

  getMapOverlay(): { src: string; scale: number; offsetX: number; offsetY: number; opacity: number } | null {
    return this.mapOverlay;
  }

  getMapLayout(): { hexOrientation: 'pointy' | 'flat'; hexSize: number } | null {
    return this.mapLayout;
  }

  selectHex(hex: HexCoord | null): void {
    if (!hex) {
      this.selectedHex = null;
      this.selectedUnit = null;
      return;
    }

    console.log('[GameState] selectHex: CALLED', {
      hex: { q: hex.q, r: hex.r },
      currentSelectedUnit: this.selectedUnit?.id,
      selectedUnitFaction: this.selectedUnit?.faction,
      isPlayerTurn: this.isPlayerTurn(),
      currentPlayer: this.getCurrentPlayer()
    });

    const currentPlayer = this.getCurrentPlayer();
    
    // If clicking on a unit, select it (don't move)
    const unit = this.getUnitsAt(hex).find(
      (u) => u.faction === currentPlayer && u.health > 0
    );
    if (unit) {
      console.log('[GameState] selectHex: found unit at hex:', unit.id);
      // Clicking the selected unit again deselects it
      if (this.selectedUnit?.id === unit.id) {
        console.log('[GameState] selectHex: deselecting already-selected unit');
        this.selectedUnit = null;
        this.selectedHex = null;
        return;
      }
      console.log('[GameState] selectHex: selecting unit:', unit.id);
      this.selectedUnit = unit;
      this.selectedHex = hex;
      return;
    }

    // If we have a selected unit, try to move to the clicked hex
    if (this.selectedUnit) {
      const fromCoord = { ...this.selectedUnit.coord };
      const dist = this.hexDistance(fromCoord, hex);
      
      // Check for free move debug flag
      const freeMove = typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('freeMove');
      
      console.log('[GameState] selectHex: attempting move', {
        unitId: this.selectedUnit.id,
        from: fromCoord,
        to: hex,
        dist,
        freeMove,
        unitFaction: this.selectedUnit.faction,
        currentPlayer,
        unitMovementPoints: this.selectedUnit.movementPoints
      });
      
      // Check if it's the current player's unit
      if (this.selectedUnit.faction !== currentPlayer) {
        console.log('[GameState] selectHex: move result FAIL - not current player\'s unit', {
          unitFaction: this.selectedUnit.faction,
          currentPlayer
        });
        // Keep unit selected (don't auto-deselect on failed move)
        return;
      }
      
      // Check if target is reachable (this handles ocean movement up to 3 hexes)
      // This is just for early rejection, moveUnit will do the real validation
      let shouldAttemptMove = false;
      if (freeMove) {
        // Debug mode: allow moving to any tile
        shouldAttemptMove = true;
        console.log('[GameState] selectHex: freeMove enabled, allowing move to any tile');
      } else {
        // Normal mode: check if target is in reachable hexes (handles ocean 3-hex movement)
        const reachable = this.getReachableHexes(this.selectedUnit);
        shouldAttemptMove = reachable.some(
          (h) => h.q === hex.q && h.r === hex.r
        );
        if (!shouldAttemptMove) {
          const debugMove = typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('debugMove');
          if (debugMove) {
            const reachable = this.getReachableHexes(this.selectedUnit);
            console.log(`[GameState] selectHex: move FAIL - target (${hex.q},${hex.r}) not in reachable hexes. Reachable count: ${reachable.length}, target in list: ${reachable.some(h => h.q === hex.q && h.r === hex.r)}`);
          } else {
            console.log('[GameState] selectHex: move result FAIL - target not in reachable hexes');
          }
          // Keep unit selected (don't auto-deselect on failed move)
          return;
        }
      }
      
      if (shouldAttemptMove) {
        console.log('[GameState] selectHex: calling moveUnit');
        // Call moveUnit with ignoreReachability flag if freeMove is enabled
        const moved = this.moveUnit(this.selectedUnit, hex, { ignoreReachability: freeMove });
        
        if (moved) {
          // Move succeeded - keep unit selected at new position
          console.log('[GameState] selectHex: move result SUCCESS - unit moved from', fromCoord, 'to', this.selectedUnit.coord);
          this.selectedHex = this.selectedUnit.coord;
        } else {
          // Move failed - log reason already logged by moveUnit, keep unit selected
          console.log('[GameState] selectHex: move result FAIL - see moveUnit logs for reason');
        }
      } else {
        console.log('[GameState] selectHex: shouldAttemptMove is false, not calling moveUnit');
      }
    } else {
      // No unit selected - check if clicking on a city
      const tile = this.getTile(hex);
      if (tile && tile.type === 'city') {
        const settlement = this.getSettlement(hex);
        if (settlement && settlement.owner === currentPlayer) {
          // Select the city
          console.log('[GameState] selectHex: selecting city at', hex);
          this.selectedHex = hex;
          this.selectedUnit = null; // Clear unit selection
        } else {
          // Just select the hex
          console.log('[GameState] selectHex: no unit selected, just selecting hex');
          this.selectedHex = hex;
        }
      } else {
        // Just select the hex
        console.log('[GameState] selectHex: no unit selected, just selecting hex');
        this.selectedHex = hex;
      }
    }
  }

  selectUnit(unit: Unit | null): void {
    console.log('[GameState] selectUnit:', unit?.id || 'null', 'at', unit?.coord);
    this.selectedUnit = unit;
    this.selectedHex = unit ? unit.coord : null;
  }

  getTiles(): Tile[] {
    // Return playable tiles with ownership computed from settlements
    const tiles = Array.from(this.tiles.values());
    return tiles
      .filter(tile => tile.isPlayable !== false) // Filter out non-playable tiles
      .map(tile => {
      const owner = this.getTileOwner(tile.coord);
      return { ...tile, owner }; // Create a new tile object with computed owner
    });
  }

  getTile(coord: HexCoord): Tile | null {
    const key = `${coord.q},${coord.r}`;
    const tile = this.tiles.get(key);
    // Return null for non-playable tiles (including r <= -22) so units can't travel there
    if (!tile || tile.isPlayable === false) {
      return null;
    }
    return tile;
  }

  // Get tile owner from settlements (territory-based ownership)
  getTileOwner(coord: HexCoord): Faction | null {
    const key = `${coord.q},${coord.r}`;
    // Check all settlements to see if this hex is in their territory
    for (const settlement of this.settlements.values()) {
      if (settlement.ownedHexes.has(key)) {
        return settlement.owner;
      }
    }
    return null;
  }

  // Get settlement at a coordinate
  getSettlement(coord: HexCoord): Settlement | null {
    const key = `${coord.q},${coord.r}`;
    return this.settlements.get(key) || null;
  }

  // Get all settlements
  getSettlements(): Settlement[] {
    return Array.from(this.settlements.values());
  }

  // Deterministic RNG for growth
  private seededRandom(): number {
    this.rngSeed = (this.rngSeed * 9301 + 49297) % 233280;
    return this.rngSeed / 233280;
  }

  getUnits(): Unit[] {
    return this.units;
  }

  getUnitsAt(coord: HexCoord): Unit[] {
    return this.units.filter(
      (u) => u.coord.q === coord.q && u.coord.r === coord.r && u.health > 0
    );
  }

  getMapBounds(): HexCoord[] {
    return this.mapBounds;
  }

  // Get hex neighbors
  getNeighbors(coord: HexCoord): HexCoord[] {
    return [
      { q: coord.q + 1, r: coord.r },
      { q: coord.q + 1, r: coord.r - 1 },
      { q: coord.q, r: coord.r - 1 },
      { q: coord.q - 1, r: coord.r },
      { q: coord.q - 1, r: coord.r + 1 },
      { q: coord.q, r: coord.r + 1 },
    ];
  }

  // Check if a coord is on a flight path and which path (denmark/usa)
  private getFlightPathType(coord: HexCoord): 'denmark' | 'usa' | null {
    const tile = this.getTile(coord);
    if (!tile || tile.type !== 'flightPath') return null;
    
    // Denmark flight path: q=6, q=5, q=4
    if ((coord.q === 6 || coord.q === 5 || coord.q === 4) && coord.r === 0) {
      return 'denmark';
    }
    // USA flight path: q=-6, q=-5, q=-4
    if ((coord.q === -6 || coord.q === -5 || coord.q === -4) && coord.r === 0) {
      return 'usa';
    }
    return null;
  }

  // Get all tiles on a flight path
  private getFlightPathTiles(pathType: 'denmark' | 'usa'): HexCoord[] {
    if (pathType === 'denmark') {
      return [
        { q: 6, r: 0 },
        { q: 5, r: 0 },
        { q: 4, r: 0 },
      ];
    } else {
      return [
        { q: -6, r: 0 },
        { q: -5, r: 0 },
        { q: -4, r: 0 },
      ];
    }
  }

  // Get reachable hexes for a unit
  // On ocean: can move up to 3 hexes per movement point (only through ocean)
  // On land: can move 1 hex per movement point
  getReachableHexes(unit: Unit): HexCoord[] {
    const debugMove = typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('debugMove');
    const reachable: HexCoord[] = [];
    
    const currentTile = this.getTile(unit.coord);
    if (!currentTile) return reachable;
    
    const currentFlightPath = this.getFlightPathType(unit.coord);
    const isOnOcean = currentTile.type === 'ocean';
    
    // Check movement points based on tile type:
    // - Ocean: need at least 1/3 movement point (can move 1 ocean hex)
    // - Land: need at least 1 movement point (can move 1 land hex)
    const MIN_OCEAN_MOVEMENT = 1 / 3;
    const MIN_LAND_MOVEMENT = 1;
    if (isOnOcean) {
      if (unit.movementPoints < MIN_OCEAN_MOVEMENT) {
      return reachable;
      }
    } else {
      if (unit.movementPoints < MIN_LAND_MOVEMENT) {
        return reachable;
      }
    }

    // If unit is on a flight path, add all tiles on that flight path as reachable
    if (currentFlightPath) {
      const flightPathTiles = this.getFlightPathTiles(currentFlightPath);
      for (const pathTile of flightPathTiles) {
        // Skip current position
        if (pathTile.q === unit.coord.q && pathTile.r === unit.coord.r) continue;
        
        // BUG FIX: Ensure tile exists in tile map before adding to reachable
        const pathTileObj = this.getTile(pathTile);
        if (!pathTileObj) continue;
        
        // Check for friendly units
        const unitsHere = this.getUnitsAt(pathTile);
        const friendlyUnit = unitsHere.find((u) => u.faction === unit.faction);
        if (friendlyUnit) continue;

        reachable.push(pathTile);
      }
    }

    // If on ocean, use BFS to find all ocean tiles within 3 hexes, plus adjacent land endpoints
    if (isOnOcean) {
      // Use epsilon to handle floating point precision when computing maxSteps
      const EPSILON = 1e-6;
      const maxSteps = Math.floor(unit.movementPoints * 3 + EPSILON); // 3 steps per movement point
      if (maxSteps <= 0) {
        if (debugMove) {
          console.log(`[GameState] getReachableHexes (ocean): unit=${unit.id}, movementPoints=${unit.movementPoints}, maxSteps=${maxSteps} (no movement available)`);
        }
        return reachable;
      }
      const maxDistance = maxSteps;
      const visited = new Set<string>();
      const reachableLand = new Set<string>(); // Track land endpoints separately to avoid duplicates
      const queue: Array<{ coord: HexCoord; distance: number }> = [{ coord: unit.coord, distance: 0 }];
      // BFS invariant: mark nodes as visited ONLY when processing them from the queue, not when enqueueing.
      // This ensures we process each node exactly once and can explore all neighbors.

      while (queue.length > 0) {
        const { coord, distance } = queue.shift()!;
        const coordKey = `${coord.q},${coord.r}`;
        
        // Skip if already processed (prevents processing same node twice if it appears in queue multiple times)
        if (visited.has(coordKey)) continue;
        
        // Skip if we've exceeded max distance
        if (distance > maxDistance) continue;
        
        // Mark as visited when processing (BFS invariant: visit exactly once)
        visited.add(coordKey);
        
        // BUG FIX: Add ocean tile to reachable if not the starting position (distance > 0) AND tile exists
        if (distance > 0) {
          const coordTile = this.getTile(coord);
          if (coordTile) {
            reachable.push(coord);
          } else {
            // Tile doesn't exist - skip this coord (shouldn't happen if BFS is correct, but safety check)
            if (debugMove) {
              console.warn(`[GameState] getReachableHexes: coord (${coord.q},${coord.r}) in queue but tile doesn't exist`);
            }
            continue;
          }
        }

        // Only explore neighbors if we haven't reached max distance yet
        if (distance < maxDistance) {
          for (const neighbor of this.getNeighbors(coord)) {
            const neighborKey = `${neighbor.q},${neighbor.r}`;
            // Skip if already visited (prevents cycles and duplicate queue entries)
            if (visited.has(neighborKey)) continue;

            const neighborTile = this.getTile(neighbor);
            if (!neighborTile) continue;

            // If neighbor is ocean: enqueue for traversal
            if (neighborTile.type === 'ocean') {
              // Cannot move onto ocean tile with friendly unit
              const unitsHere = this.getUnitsAt(neighbor);
              const friendlyUnit = unitsHere.find((u) => u.faction === unit.faction);
              if (friendlyUnit) continue;

              // Enqueue ocean neighbor for processing (will be marked visited when dequeued)
              queue.push({ coord: neighbor, distance: distance + 1 });
            } 
            // If neighbor is land: add as endpoint (don't traverse through it)
            else if (neighborTile.type === 'land' || neighborTile.type === 'city' || neighborTile.type === 'usaHome' || neighborTile.type === 'denmarkHome') {
              // Check if we can end on this land tile (within range and not friendly-occupied)
              if (distance + 1 <= maxDistance && !reachableLand.has(neighborKey)) {
                // Cannot end on tile with friendly unit
                const unitsHere = this.getUnitsAt(neighbor);
                const friendlyUnit = unitsHere.find((u) => u.faction === unit.faction);
                if (!friendlyUnit) {
                  reachableLand.add(neighborKey);
                  reachable.push(neighbor);
                }
              }
            }
            // Other tile types (flightPath, etc.) are not reachable from ocean
          }
        }
      }
      
      if (debugMove) {
        const oceanCount = reachable.filter(h => {
          const tile = this.getTile(h);
          return tile && tile.type === 'ocean';
        }).length;
        const landCount = reachable.length - oceanCount;
        const sampleReachable = reachable.slice(0, 5).map(h => {
          const tile = this.getTile(h);
          const type = tile ? tile.type : 'unknown';
          return `(${h.q},${h.r}:${type})`;
        }).join(', ');
        console.log(`[GameState] getReachableHexes (ocean): unit=${unit.id}, type=${unit.type}, movementPoints=${unit.movementPoints}, maxSteps=${maxSteps}, reachableCount=${reachable.length} (ocean:${oceanCount}, land:${landCount}), sample=[${sampleReachable}${reachable.length > 5 ? '...' : ''}]`);
      }
    } else {
      // On land: only check adjacent neighbors (1 hex per movement point)
    for (const neighbor of this.getNeighbors(unit.coord)) {
      const tile = this.getTile(neighbor);
      if (!tile) continue;

      // Cannot move onto tile with friendly unit
      const unitsHere = this.getUnitsAt(neighbor);
      const friendlyUnit = unitsHere.find((u) => u.faction === unit.faction);
      if (friendlyUnit) continue;

      // If we're on a flight path, we've already added flight path tiles above
      // So skip adding adjacent flight path tiles again to avoid duplicates
      if (currentFlightPath && tile.type === 'flightPath') {
        const neighborFlightPath = this.getFlightPathType(neighbor);
        if (neighborFlightPath === currentFlightPath) {
          continue; // Already added above
        }
      }

      reachable.push(neighbor);
    }

      if (debugMove) {
        console.log(`[GameState] getReachableHexes (land): unit=${unit.id}, type=${unit.type}, movementPoints=${unit.movementPoints}, reachableCount=${reachable.length}`);
      }
    }

    // BUG FIX: Final safety check - filter out any hexes that don't exist in tile map
    // This is a defensive check in case any code path above missed validation
    const validatedReachable = reachable.filter(hex => {
      const tile = this.getTile(hex);
      if (!tile) {
        if (debugMove) {
          console.warn(`[GameState] getReachableHexes: filtering out invalid hex (${hex.q},${hex.r}) - no tile exists`);
        }
        return false;
      }
      return true;
    });

    return validatedReachable;
  }

  /**
   * Compute the shortest path distance (in steps) from unit's current position to target.
   * Returns null if target is not reachable.
   * For ocean units: distance is number of ocean steps (including final step to land if landing).
   * For land units: returns 1 if adjacent, null otherwise.
   */
  private getMoveDistanceSteps(unit: Unit, target: HexCoord): number | null {
    const currentTile = this.getTile(unit.coord);
    if (!currentTile) return null;

    const targetTile = this.getTile(target);
    if (!targetTile) return null;

    const isOnOcean = currentTile.type === 'ocean';

    if (isOnOcean) {
      // BFS from unit position to target, traversing through ocean only
      const visited = new Set<string>();
      const queue: Array<{ coord: HexCoord; distance: number }> = [{ coord: unit.coord, distance: 0 }];
      const startKey = `${unit.coord.q},${unit.coord.r}`;
      visited.add(startKey);

      // Early return if target is the starting position
      if (unit.coord.q === target.q && unit.coord.r === target.r) {
        return 0;
      }

      while (queue.length > 0) {
        const { coord, distance } = queue.shift()!;

        // Check if we reached the target
        if (coord.q === target.q && coord.r === target.r) {
          return distance;
        }

        // Explore neighbors
        for (const neighbor of this.getNeighbors(coord)) {
          const neighborKey = `${neighbor.q},${neighbor.r}`;
          if (visited.has(neighborKey)) continue;

          const neighborTile = this.getTile(neighbor);
          if (!neighborTile) continue;

          // If target is land and neighbor is the target, allow it (endpoint)
          if (neighbor.q === target.q && neighbor.r === target.r) {
            const isLandTarget = targetTile.type === 'land' || targetTile.type === 'city' || 
                                 targetTile.type === 'usaHome' || targetTile.type === 'denmarkHome';
            if (isLandTarget) {
              // Check for friendly unit
              const unitsHere = this.getUnitsAt(neighbor);
              const friendlyUnit = unitsHere.find((u) => u.faction === unit.faction);
              if (!friendlyUnit) {
                return distance + 1; // Landing on land costs 1 step
              }
            }
          }

          // Can only traverse through ocean tiles
          if (neighborTile.type !== 'ocean') continue;

          // Cannot move onto ocean tile with friendly unit
          const unitsHere = this.getUnitsAt(neighbor);
          const friendlyUnit = unitsHere.find((u) => u.faction === unit.faction);
          if (friendlyUnit) continue;

          visited.add(neighborKey);
          queue.push({ coord: neighbor, distance: distance + 1 });
        }
      }

      return null; // Target not reachable
    } else {
      // Land unit: only adjacent moves allowed
      const neighbors = this.getNeighbors(unit.coord);
      const isAdjacent = neighbors.some(n => n.q === target.q && n.r === target.r);
      if (isAdjacent) {
        return 1;
      }
      return null;
    }
  }

  private moveUnit(unit: Unit, target: HexCoord, opts?: { ignoreReachability?: boolean }): boolean {
    const debugMove = typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('debugMove');
    const fromCoord = { ...unit.coord };
    const movementPointsBefore = unit.movementPoints;
    
    console.log('[GameState] moveUnit: START', {
      unitId: unit.id,
      from: fromCoord,
      to: target,
      movementPoints: unit.movementPoints,
      ignoreReachability: opts?.ignoreReachability,
      unitType: unit.type,
      unitFaction: unit.faction
    });
    
    // Calculate movement cost FIRST (before any checks)
    const currentTile = this.getTile(unit.coord);
    const targetTile = this.getTile(target);
    if (!targetTile) {
      if (debugMove) {
        console.log(`[GameState] moveUnit: FAIL - invalid target tile (missing or non-playable) at (${target.q},${target.r})`);
      } else {
        console.log('[GameState] moveUnit: FAIL - invalid target tile (missing)');
      }
      return false;
    }
    
    // Calculate movement cost based on path distance and transition type
    let movementCost: number;
    let stepsUsed: number | null = null;
    
    // Detect transition types
    const fromIsOcean = currentTile?.type === 'ocean';
    const toIsOcean = targetTile.type === 'ocean';
    
    // Flight path moves cost 1 movement point total (not per tile)
    const currentFlightPath = currentTile ? this.getFlightPathType(unit.coord) : null;
    if (currentFlightPath && targetTile.type === 'flightPath') {
      movementCost = 1; // Flight path always costs 1
    } else if (!fromIsOcean && toIsOcean) {
      // EMBARK: Land → Ocean transition
      // Require adjacent move (stepsUsed must be 1)
      stepsUsed = this.getMoveDistanceSteps(unit, target);
      if (stepsUsed === null || stepsUsed !== 1) {
        if (debugMove) {
          console.log(`[GameState] moveUnit: FAIL - embark requires adjacent move. unit=${unit.id}, from=${currentTile?.type || 'unknown'}->${targetTile.type}, stepsUsed=${stepsUsed}`);
        } else {
          console.log('[GameState] moveUnit: FAIL - embark requires adjacent move');
        }
        return false;
      }
      movementCost = 1; // Embark costs FULL 1 movement point (ends turn)
      if (debugMove) {
        console.log(`[GameState] moveUnit: EMBARK land->ocean cost=1 mpBefore=${movementPointsBefore.toFixed(3)} mpAfter=0`);
      }
    } else if (fromIsOcean) {
      // Already on ocean: use BFS-based steps logic
      stepsUsed = this.getMoveDistanceSteps(unit, target);
      if (stepsUsed === null) {
        if (debugMove) {
          console.log(`[GameState] moveUnit: FAIL - target not reachable. unit=${unit.id}, from=${currentTile.type}->${targetTile.type}, movementPoints=${movementPointsBefore}`);
        } else {
          console.log('[GameState] moveUnit: FAIL - target not reachable');
        }
        return false;
      }
      movementCost = stepsUsed / 3; // Ocean: 3 steps per movement point
    } else {
      // Land → Land movement: only adjacent moves allowed, cost = 1
      stepsUsed = this.getMoveDistanceSteps(unit, target);
      if (stepsUsed === null || stepsUsed !== 1) {
        if (debugMove) {
          console.log(`[GameState] moveUnit: FAIL - target not adjacent. unit=${unit.id}, from=${currentTile?.type || 'unknown'}->${targetTile.type}, movementPoints=${movementPointsBefore}, stepsUsed=${stepsUsed}`);
        } else {
          console.log('[GameState] moveUnit: FAIL - target not adjacent');
        }
        return false;
      }
      movementCost = 1; // Land: 1 step per movement point
    }
    
    // Debug logging for move attempt
    if (debugMove) {
      console.log(`[GameState] moveUnit: attempt - unit=${unit.id}, from=${currentTile?.type || 'unknown'}->${targetTile.type}, movementPoints=${movementPointsBefore}, stepsUsed=${stepsUsed}, cost=${movementCost}`);
    }
    
    // Check if unit has enough movement points (use epsilon to avoid float precision issues)
    const EPSILON = 1e-6;
    if (unit.movementPoints < movementCost - EPSILON) {
      if (debugMove) {
        console.log(`[GameState] moveUnit: FAIL - insufficient movement points. Have: ${unit.movementPoints}, Need: ${movementCost}, Current tile: ${currentTile?.type || 'unknown'}, Target tile: ${targetTile.type}, stepsUsed: ${stepsUsed}`);
      } else {
        console.log('[GameState] moveUnit: FAIL - unit has insufficient movement points');
      }
      return false;
    }
    
    // Check reachability unless bypassed
    if (!opts?.ignoreReachability) {
      const reachable = this.getReachableHexes(unit);
      const canReach = reachable.some(
        (h) => h.q === target.q && h.r === target.r
      );

      if (!canReach) {
        console.log('[GameState] moveUnit: FAIL - target not reachable');
        return false;
      }
    }

    // Ocean tiles are now allowed - units can move onto ocean and convert to ships/ironclads
    
    console.log('[GameState] moveUnit: executing move');

    // Check if this is a flight path move (moving along the same flight path)
    // Check for enemy unit at target
    const enemyUnits = this.getUnitsAt(target).filter(
      (u) => u.faction !== unit.faction
    );

    // Settlers cannot attack
    if (enemyUnits.length > 0 && unit.type === 'army') {
      // Combat - both units lose 1 health
      const enemy = enemyUnits[0];
      unit.health -= 1;
      enemy.health -= 1;

      if (unit.health <= 0) {
        this.units = this.units.filter((u) => u.id !== unit.id);
        this.selectedUnit = null;
        console.log('[GameState] moveUnit: FAIL - unit died in combat');
        return false;
      }

      if (enemy.health <= 0) {
        this.units = this.units.filter((u) => u.id !== enemy.id);
      }

      // If enemy defeated, unit can move to target
      if (enemy.health <= 0) {
        // Movement cost already calculated above
        unit.movementPoints = Math.max(0, unit.movementPoints - movementCost);
        // Float safety clamp: round to 3 decimal places to avoid precision bugs
        unit.movementPoints = Math.max(0, Math.round(unit.movementPoints * 1000) / 1000);
        // Clamp to 0 if slightly negative due to float error
        if (unit.movementPoints < 0) unit.movementPoints = 0;
        
        // EMBARK: If moving from land to ocean, force movementPoints to 0 (ends turn)
        if (!fromIsOcean && toIsOcean) {
          if (debugMove) {
            console.log(`[GameState] moveUnit: EMBARK land->ocean: forcing movementPoints=0 (turn ends)`);
          }
          unit.movementPoints = 0;
        }
        
        // DISEMBARK: If moving from ocean to land, force movementPoints to 0 (ends turn)
        if (fromIsOcean && !toIsOcean) {
          if (debugMove) {
            console.log(`[GameState] moveUnit: DISEMBARK ocean->land: forcing movementPoints=0 (turn ends)`);
          }
          unit.movementPoints = 0;
        }
        
        unit.coord = target;
        
        // Check if there's a settlement here to capture
        if (targetTile && targetTile.type === 'city') {
          this.captureSettlement(target, unit.faction);
        }
        
        // Check if unit actually moved
        const moved = unit.coord.q !== fromCoord.q || unit.coord.r !== fromCoord.r;
        if (moved) {
          if (debugMove) {
            console.log(`[GameState] moveUnit: SUCCESS (combat) - unit=${unit.id}, tile=${currentTile?.type || 'unknown'}->${targetTile.type}, stepsUsed=${stepsUsed}, movementPoints=${movementPointsBefore}->${unit.movementPoints}, cost=${movementCost}`);
          } else {
          console.log('[GameState] moveUnit: SUCCESS - unit moved after combat');
          }
        }
        return moved;
      } else {
        // Enemy still alive, unit cannot move
        console.log('[GameState] moveUnit: FAIL - enemy unit still alive, cannot move');
        return false;
      }
    } else if (enemyUnits.length === 0) {
      // Normal movement (no enemy or settler cannot attack)
      // Movement cost already calculated above
      unit.movementPoints = Math.max(0, unit.movementPoints - movementCost);
      // Float safety clamp: round to 3 decimal places to avoid precision bugs
      unit.movementPoints = Math.max(0, Math.round(unit.movementPoints * 1000) / 1000);
      // Clamp to 0 if slightly negative due to float error
      if (unit.movementPoints < 0) unit.movementPoints = 0;
      
      // EMBARK: If moving from land to ocean, force movementPoints to 0 (ends turn)
      if (!fromIsOcean && toIsOcean) {
        if (debugMove) {
          console.log(`[GameState] moveUnit: EMBARK land->ocean: forcing movementPoints=0 (turn ends)`);
        }
        unit.movementPoints = 0;
      }
      
      // DISEMBARK: If moving from ocean to land, force movementPoints to 0 (ends turn)
      if (fromIsOcean && !toIsOcean) {
        if (debugMove) {
          console.log(`[GameState] moveUnit: DISEMBARK ocean->land: forcing movementPoints=0 (turn ends)`);
        }
        unit.movementPoints = 0;
      }
      
      unit.coord = target;
      this.captureTile(target, unit.faction);
      
      // Check if unit moved onto a settlement - handle garrison
      if (targetTile && targetTile.type === 'city' && unit.type === 'army') {
        const settlement = this.getSettlement(target);
        if (settlement && settlement.owner === unit.faction && !settlement.garrisonUnitId) {
          // Auto-garrison: set garrisonUnitId (unit stays on map but is considered garrisoned)
          settlement.garrisonUnitId = unit.id;
          console.log('[GameState] moveUnit: unit', unit.id, 'garrisoned in settlement', settlement.id);
        }
      }
      
      this.selectedUnit = unit;
      
      // Check if unit actually moved
      const moved = unit.coord.q !== fromCoord.q || unit.coord.r !== fromCoord.r;
      if (moved) {
        if (debugMove) {
          console.log(`[GameState] moveUnit: SUCCESS - unit=${unit.id}, tile=${currentTile?.type || 'unknown'}->${targetTile.type}, stepsUsed=${stepsUsed}, movementPoints=${movementPointsBefore}->${unit.movementPoints}, cost=${movementCost}`);
        } else {
          console.log('[GameState] moveUnit: SUCCESS - unit moved');
        }
      }
      return moved;
    } else {
      // Settler cannot attack, so cannot move onto enemy unit
      console.log('[GameState] moveUnit: FAIL - settler cannot attack enemy unit');
      return false;
    }
  }

  // Settle the currently selected unit (robust API)
  settleSelectedUnit(): boolean {
    console.log('[GameState] settleSelectedUnit: selectedUnitId:', this.selectedUnit?.id, 'type:', this.selectedUnit?.type);
    
    if (!this.selectedUnit) {
      console.log('[GameState] settleSelectedUnit: no unit selected');
      return false;
    }
    
    if (this.selectedUnit.type !== 'settler') {
      console.log('[GameState] settleSelectedUnit: selected unit is not a settler, type:', this.selectedUnit.type);
      return false;
    }
    
    // Get the actual unit from the units array to ensure we have the latest reference
    const actualSettler = this.units.find(u => u.id === this.selectedUnit!.id);
    if (!actualSettler) {
      console.log('[GameState] settleSelectedUnit: settler not found in units array');
      return false;
    }
    
    console.log('[GameState] settleSelectedUnit: calling settleCity with settler at', actualSettler.coord);
    const success = this.settleCity(actualSettler);
    console.log('[GameState] settleSelectedUnit: result:', success);
    return success;
  }

  // Settle action: consumes settler and creates a city, converts surrounding tiles
  settleCity(settler: Unit): boolean {
    if (settler.type !== 'settler') {
      console.log('[GameState] settleCity: not a settler');
      return false;
    }

    const tile = this.getTile(settler.coord);
    if (!tile) {
      console.log('[GameState] settleCity: no tile at settler location');
      return false;
    }

    // Cannot settle on ocean or existing cities
    if (tile.type === 'ocean' || tile.type === 'city') {
      console.log('[GameState] settleCity: invalid tile type (ocean or city)');
      return false;
    }

    // Can settle on home tiles if the settler's faction matches
    const isHomeTerritory = (tile.type === 'usaHome' && settler.faction === 'usa') ||
                           (tile.type === 'denmarkHome' && settler.faction === 'denmark');
    if (tile.type === 'denmarkHome' || tile.type === 'usaHome') {
      if (!isHomeTerritory) {
        console.log('[GameState] settleCity: cannot settle on enemy home territory');
        return false;
      }
      // Allow settling on matching home territory
    }

    // Create city on settler's tile
    tile.type = 'city';
    tile.productionCooldown = 0; // City starts ready to produce

    // Create settlement and initialize territory
    const settlementKey = `${settler.coord.q},${settler.coord.r}`;
    const ownedHexes = new Set<string>();
    
    // Settlement owns itself
    ownedHexes.add(settlementKey);
    
    // Settlement owns all 6 adjacent hexes (if they are land)
    const neighbors = this.getNeighbors(settler.coord);
    for (const neighborCoord of neighbors) {
      const neighborTile = this.getTile(neighborCoord);
      if (neighborTile && (neighborTile.type === 'land' || neighborTile.type === 'flightPath')) {
        const neighborKey = `${neighborCoord.q},${neighborCoord.r}`;
        ownedHexes.add(neighborKey);
      }
    }

    const settlement: Settlement = {
      id: `settlement-${settlementKey}-${Date.now()}`,
      coord: settler.coord,
      owner: settler.faction,
      ownedHexes,
      growthTurn: this.turn,
      productionCooldown: 0,
      health: 100, // Base health for settlements
      maxHealth: 100,
    };

    this.settlements.set(settlementKey, settlement);
    console.log('[GameState] settleCity: created settlement with', ownedHexes.size, 'owned hexes at', settler.coord);

    // Remove settler
    this.units = this.units.filter((u) => u.id !== settler.id);
    if (this.selectedUnit?.id === settler.id) {
      this.selectedUnit = null;
      this.selectedHex = null;
    }

    // Spawn defenders if US settles
    if (settler.faction === 'usa') {
      const settlementTile = this.getTile(settler.coord);
      if (settlementTile) {
        if (settlementTile.region === 'greenland') {
          // Greenland defenders (existing logic)
          this.spawnGreenlandDefenders(settlement);
        } else if (settlementTile.region) {
          // Local defenders for other regions
          this.spawnLocalDefendersForRegion(settlement, settler.faction, settlementTile.region);
        }
      }
    }

    console.log('[GameState] settleCity: city created at', settler.coord, 'by', settler.faction, 'surrounding tiles converted');
    return true;
  }

  /**
   * Spawn 3 Greenland defenders near a US settlement in Greenland
   */
  private spawnGreenlandDefenders(settlement: Settlement): void {
    console.log('[GameState] spawnGreenlandDefenders: spawning defenders near settlement', settlement.id);
    
    // Find spawn locations in rings around settlement (radius 1, then 2)
    const spawnCoords: HexCoord[] = [];
    
    for (let radius = 1; radius <= 2 && spawnCoords.length < 3; radius++) {
      const candidates = this.getHexesInRadius(settlement.coord, radius);
      
      for (const candidate of candidates) {
        if (spawnCoords.length >= 3) break;
        
        // Skip the settlement tile itself
        if (candidate.q === settlement.coord.q && candidate.r === settlement.coord.r) {
          continue;
        }
        
        const tile = this.getTile(candidate);
        if (!tile) continue;
        
        // Must be passable land (not ocean)
        if (tile.type === 'ocean') continue;
        
        // Must not be occupied by a unit
        const unitsAtCoord = this.getUnitsAt(candidate);
        if (unitsAtCoord.length > 0) continue;
        
        // Must not be occupied by a settlement
        const existingSettlement = this.getSettlement(candidate);
        if (existingSettlement) continue;
        
        spawnCoords.push(candidate);
      }
    }
    
    console.log('[GameState] spawnGreenlandDefenders: found', spawnCoords.length, 'spawn locations');
    
    // Spawn defenders
    for (const spawnCoord of spawnCoords) {
      const defenderId = `greenland-defender-${spawnCoord.q}-${spawnCoord.r}-${Date.now()}`;
      const defender: Unit = {
        id: defenderId,
        type: 'greenland_defender',
        coord: spawnCoord,
        faction: 'greenland',
        movementPoints: 2,
        maxMovementPoints: 2,
        health: 20,
        maxHealth: 20,
      };
      
      this.units.push(defender);
      console.log('[GameState] spawnGreenlandDefenders: spawned defender', defenderId, 'at', spawnCoord);
      
      // Immediately attack the settlement
      this.attackSettlement(defenderId, settlement.id);
    }
    
    if (spawnCoords.length > 0) {
      console.log('[GameState] Greenland defenders attack!');
    }
  }

  /**
   * Spawn local defenders for a region when US settles outside Greenland
   */
  private spawnLocalDefendersForRegion(settlement: Settlement, settlingFaction: Faction, regionId: string): void {
    const debugSpawns = typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('debugSpawns');
    
    if (debugSpawns) {
      console.log(`[GameState] spawnLocalDefendersForRegion: region=${regionId}, settlement=${settlement.id}, faction=${settlingFaction}`);
    }
    
    // Map region to defender type and faction
    let defenderFaction: Faction;
    
    switch (regionId) {
      case 'canada':
        defenderFaction = 'locals-ca';
        break;
      case 'europe':
        defenderFaction = 'locals-eu';
        break;
      case 'centralAmerica':
        defenderFaction = 'locals-mx';
        break;
      case 'usa':
        // Use na-army for USA region settlements (outside home territory)
        defenderFaction = 'locals-na';
        break;
      case 'africa':
        // Use na-army for africa as well (or skip if not needed)
        defenderFaction = 'locals-na';
        break;
      default:
        // Skip unknown regions
        if (debugSpawns) {
          console.log(`[GameState] spawnLocalDefendersForRegion: skipping unknown region ${regionId}`);
        }
        return;
    }
    
    // Find spawn locations in rings around settlement (radius 1, then 2)
    const spawnCoords: HexCoord[] = [];
    
    for (let radius = 1; radius <= 2 && spawnCoords.length < 3; radius++) {
      const candidates = this.getHexesInRadius(settlement.coord, radius);
      
      for (const candidate of candidates) {
        if (spawnCoords.length >= 3) break;
        
        // Skip the settlement tile itself
        if (candidate.q === settlement.coord.q && candidate.r === settlement.coord.r) {
          continue;
        }
        
        const tile = this.getTile(candidate);
        if (!tile) continue;
        
        // Must be playable land (not ocean, not off-map)
        if (tile.type === 'ocean' || tile.isPlayable === false) continue;
        
        // Must not be occupied by a unit
        const unitsAtCoord = this.getUnitsAt(candidate);
        if (unitsAtCoord.length > 0) continue;
        
        // Must not be occupied by a settlement
        const existingSettlement = this.getSettlement(candidate);
        if (existingSettlement) continue;
        
        spawnCoords.push(candidate);
      }
    }
    
    if (debugSpawns) {
      console.log(`[GameState] spawnLocalDefendersForRegion: found ${spawnCoords.length} spawn locations for region ${regionId}`);
      spawnCoords.forEach((coord, i) => {
        console.log(`  [${i + 1}] (${coord.q}, ${coord.r})`);
      });
    }
    
    // Spawn defenders
    for (const spawnCoord of spawnCoords) {
      const defenderId = `local-defender-${regionId}-${spawnCoord.q}-${spawnCoord.r}-${Date.now()}`;
      const defender: Unit = {
        id: defenderId,
        type: 'local_defender',
        coord: spawnCoord,
        faction: defenderFaction,
        movementPoints: 1,
        maxMovementPoints: 1,
        health: 18, // Slightly weaker than Greenland defenders
        maxHealth: 18,
      };
      
      this.units.push(defender);
      
      if (debugSpawns) {
        console.log(`[GameState] spawnLocalDefendersForRegion: spawned ${regionId} defender ${defenderId} at (${spawnCoord.q}, ${spawnCoord.r})`);
      }
      
      // Immediately attack the settlement
      this.attackSettlement(defenderId, settlement.id);
    }
    
    if (spawnCoords.length > 0) {
      console.log(`[GameState] ${regionId} local defenders attack! (${spawnCoords.length} spawned)`);
    }
  }

  /**
   * Get all hexes within a radius (using hex distance)
   */
  private getHexesInRadius(center: HexCoord, radius: number): HexCoord[] {
    const hexes: HexCoord[] = [];
    for (let q = -radius; q <= radius; q++) {
      const r1 = Math.max(-radius, -q - radius);
      const r2 = Math.min(radius, -q + radius);
      for (let r = r1; r <= r2; r++) {
        const hex = { q: center.q + q, r: center.r + r };
        // Hex distance formula: (|dq| + |dr| + |dq + dr|) / 2
        const dq = hex.q - center.q;
        const dr = hex.r - center.r;
        const dist = (Math.abs(dq) + Math.abs(dr) + Math.abs(dq + dr)) / 2;
        if (dist <= radius && dist > 0) { // Exclude center
          hexes.push(hex);
        }
      }
    }
    return hexes;
  }

  /**
   * Calculate settlement strength (Civ6-like)
   */
  getSettlementStrength(settlementId: string): number {
    const settlement = Array.from(this.settlements.values()).find(s => s.id === settlementId);
    if (!settlement) return 20; // Default base strength
    
    let strength = 20; // Base strength
    
    // Garrison bonus: +10 if garrisoned
    if (settlement.garrisonUnitId) {
      const garrisonUnit = this.units.find(u => u.id === settlement.garrisonUnitId);
      if (garrisonUnit && garrisonUnit.type === 'army' && garrisonUnit.faction === settlement.owner) {
        strength += 10;
      }
    } else {
      // Check if an army is on the settlement tile (stacking allowed)
      const unitsAtSettlement = this.getUnitsAt(settlement.coord);
      const garrisonedArmy = unitsAtSettlement.find(
        u => u.type === 'army' && u.faction === settlement.owner
      );
      if (garrisonedArmy) {
        strength += 10;
      }
    }
    
    // Adjacent support: +2 per adjacent friendly army (cap at +6)
    const neighbors = this.getNeighbors(settlement.coord);
    let adjacentSupport = 0;
    for (const neighbor of neighbors) {
      const unitsAtNeighbor = this.getUnitsAt(neighbor);
      const friendlyArmy = unitsAtNeighbor.find(
        u => u.type === 'army' && u.faction === settlement.owner
      );
      if (friendlyArmy) {
        adjacentSupport += 2;
        if (adjacentSupport >= 6) {
          adjacentSupport = 6;
          break;
        }
      }
    }
    strength += adjacentSupport;
    
    return strength;
  }

  /**
   * Apply melee attack to a settlement
   */
  attackSettlement(attackerUnitId: string, settlementId: string): boolean {
    const attacker = this.units.find(u => u.id === attackerUnitId);
    if (!attacker) {
      console.log('[GameState] attackSettlement: attacker not found', attackerUnitId);
      return false;
    }
    
    const settlement = Array.from(this.settlements.values()).find(s => s.id === settlementId);
    if (!settlement) {
      console.log('[GameState] attackSettlement: settlement not found', settlementId);
      return false;
    }
    
    // Calculate damage
    let attackerStrength = 10; // Default
    if (attacker.type === 'greenland_defender') {
      attackerStrength = 18; // Greenland defenders have 18 melee strength
    } else if (attacker.type === 'local_defender') {
      attackerStrength = 16; // Local defenders have 16 melee strength
    }
    const defenderStrength = this.getSettlementStrength(settlementId);
    
    // Civ-ish damage formula: higher defender reduces damage
    const damage = Math.max(2, Math.min(10, Math.round(12 * attackerStrength / (attackerStrength + defenderStrength))));
    const retaliation = Math.max(1, Math.min(8, Math.round(8 * defenderStrength / (attackerStrength + defenderStrength))));
    
    console.log('[GameState] attackSettlement: attacker', attackerUnitId, 'strength', attackerStrength, 'vs settlement', settlementId, 'strength', defenderStrength, 'damage', damage, 'retaliation', retaliation);
    
    // Apply damage
    settlement.health -= damage;
    attacker.health -= retaliation;
    
    console.log('[GameState] attackSettlement: settlement health', settlement.health, '/', settlement.maxHealth, 'attacker health', attacker.health, '/', attacker.maxHealth);
    
    // Check if settlement is destroyed
    if (settlement.health <= 0) {
      console.log('[GameState] attackSettlement: settlement destroyed!');
      const settlementKey = `${settlement.coord.q},${settlement.coord.r}`;
      this.settlements.delete(settlementKey);
      
      // Convert tile back to land
      const tile = this.getTile(settlement.coord);
      if (tile) {
        tile.type = 'land';
        tile.owner = null;
      }
    }
    
    // Check if attacker is destroyed
    if (attacker.health <= 0) {
      console.log('[GameState] attackSettlement: attacker destroyed!');
      this.units = this.units.filter(u => u.id !== attackerUnitId);
    }
    
    return true;
  }

  // Check if settler can settle at current location
  canSettle(settler: Unit): boolean {
    const debugSettle = typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('debugSettle');
    
    if (debugSettle) {
    console.log('[GameState] canSettle: checking settler', settler?.id, settler?.type);
    }
    
    if (settler.type !== 'settler') {
      if (debugSettle) {
      console.log('[GameState] canSettle: not a settler');
      }
      return false;
    }

    const tile = this.getTile(settler.coord);
    if (!tile) {
      if (debugSettle) {
      console.log('[GameState] canSettle: no tile at settler location');
      }
      return false;
    }

    // Cannot settle on ocean or existing cities
    if (tile.type === 'ocean' || tile.type === 'city') {
      if (debugSettle) {
        console.log('[GameState] canSettle: invalid tile type (ocean or city)');
      }
      return false;
    }

    // Can settle on land, flight path, or home territory matching the settler's faction
    const isHomeTerritory = (tile.type === 'usaHome' && settler.faction === 'usa') ||
                           (tile.type === 'denmarkHome' && settler.faction === 'denmark');
    const canSettle = tile.type === 'land' || tile.type === 'flightPath' || isHomeTerritory;
    
    if (debugSettle) {
      console.log('[GameState] canSettle: tile type', tile.type, 'faction', settler.faction, 'isHomeTerritory', isHomeTerritory, 'canSettle:', canSettle);
    }
    
    return canSettle;
  }

  // Produce a unit at a city
  produceUnit(cityCoord: HexCoord, unitType: UnitType): boolean {
    const cityTile = this.getTile(cityCoord);
    if (!cityTile || cityTile.type !== 'city') {
      console.log('[GameState] produceUnit: not a city', cityCoord);
      return false;
    }

    const settlement = this.getSettlement(cityCoord);
    if (!settlement) {
      console.log('[GameState] produceUnit: no settlement found at city');
      return false;
    }

    if (settlement.owner !== this.getCurrentPlayer()) {
      console.log('[GameState] produceUnit: city not owned by current player', 'cityOwner:', settlement.owner, 'currentPlayer:', this.getCurrentPlayer());
      return false;
    }

    const cooldown = settlement.productionCooldown ?? 0;
    if (cooldown > 0) {
      console.log('[GameState] produceUnit: city on cooldown, remaining:', cooldown);
      return false;
    }

    // Find spawn location: city hex if free, else adjacent owned hex
    let spawnCoord: HexCoord | null = null;
    
    // Check if city hex is free
    const unitsAtCity = this.getUnitsAt(cityCoord);
    if (unitsAtCity.length === 0) {
      spawnCoord = cityCoord;
    } else {
      // Find adjacent owned hex
      const neighbors = this.getNeighbors(cityCoord);
      for (const neighbor of neighbors) {
        const neighborOwner = this.getTileOwner(neighbor);
        if (neighborOwner === settlement.owner) {
          const unitsAtNeighbor = this.getUnitsAt(neighbor);
          if (unitsAtNeighbor.length === 0) {
            spawnCoord = neighbor;
            break;
          }
        }
      }
    }

    if (!spawnCoord) {
      console.log('[GameState] produceUnit: no available spawn location');
      return false;
    }

    // Create unit
    const unitId = `${settlement.owner}-${unitType}-${Date.now()}`;
    const newUnit: Unit = {
      id: unitId,
      type: unitType,
      coord: spawnCoord,
      faction: settlement.owner,
      movementPoints: 1,
      maxMovementPoints: 1,
      health: unitType === 'army' ? 3 : 1,
      maxHealth: unitType === 'army' ? 3 : 1,
    };

    this.units.push(newUnit);

    // Reset cooldown to 6 turns (3 turns per side)
    settlement.productionCooldown = 6;
    cityTile.productionCooldown = 6; // Also update tile for rendering

    console.log('[GameState] produceUnit: produced', unitType, 'at', spawnCoord, 'cooldown set to 6');
    return true;

    console.log('[GameState] produceUnit: produced', unitType, 'at', spawnCoord, 'cooldown set to 2', 'unitId:', unitId);
    return true;
  }

  private hexDistance(a: HexCoord, b: HexCoord): number {
    return (
      (Math.abs(a.q - b.q) +
        Math.abs(a.q + a.r - b.q - b.r) +
        Math.abs(a.r - b.r)) /
      2
    );
  }

  // Capture a settlement (city) - flips ownership and all its territory
  captureSettlement(coord: HexCoord, faction: Faction): void {
    const settlement = this.getSettlement(coord);
    if (!settlement) {
      console.log('[GameState] captureSettlement: no settlement at', coord);
      return;
    }

    console.log('[GameState] captureSettlement: capturing settlement at', coord, 'from', settlement.owner, 'to', faction);
    
    // Flip settlement owner
    settlement.owner = faction;
    
    // All territory owned by this settlement now belongs to the new owner
    // (ownedHexes set remains the same, just owner changes)
    
    // Update production cooldown
    settlement.productionCooldown = 0;
    const tile = this.getTile(coord);
    if (tile && tile.type === 'city') {
      tile.productionCooldown = 0;
    }
  }

  private captureTile(coord: HexCoord, faction: Faction): void {
    // Units moving onto tiles no longer capture them
    // Only settlements can be captured via combat
    // This method is kept for compatibility but does nothing
    const tile = this.getTile(coord);
    if (!tile) return;
    
    // Check if there's a settlement here that can be captured
    if (tile.type === 'city') {
      const settlement = this.getSettlement(coord);
      if (settlement && settlement.owner !== faction) {
        this.captureSettlement(coord, faction);
      }
    }
  }

  private async generateMap(): Promise<void> {
    console.log('[GameState] generateMap: start');
    console.time('[GameState] generateMap total');
    
    // Try JSON map first (default), fallback to SVG
    const jsonPath = `${import.meta.env.BASE_URL || '/'}maps/week3-map.json`;
    const svgPath = `${import.meta.env.BASE_URL || '/'}maps/week3-map.svg`;
    
    console.log('[GameState] generateMap: Will try JSON path:', jsonPath);
    console.log('[GameState] generateMap: Will fallback to SVG path:', svgPath);
    
    // Try JSON map first - use try/catch instead of brittle HEAD check
    try {
      console.log('[GameState] generateMap: Attempting to load JSON map from', jsonPath);
      await this.loadJsonMap(jsonPath);
      console.log('[GameState] generateMap: JSON map loaded successfully. Tiles:', this.tiles.size, 'Units:', this.units.length, 'Overlay:', this.mapOverlay ? 'present' : 'missing');
    } catch (error) {
      console.warn('[GameState] generateMap: JSON map load failed, falling back to SVG:', error);
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.log('[GameState] generateMap: JSON load exception:', errorMessage);
      console.log('[GameState] generateMap: Falling back to SVG from', svgPath);
      await this.loadSvgMap(svgPath);
      console.log('[GameState] generateMap: SVG map loaded. Tiles:', this.tiles.size, 'Units:', this.units.length);
    }
    
    console.log('[GameState] generateMap: Complete. Total tiles:', this.tiles.size, 'Total units:', this.units.length);
    console.timeEnd('[GameState] generateMap total');
  }
  
  private async loadJsonMap(jsonPath: string): Promise<void> {
    console.time('[GameState] loadJsonMap');
    const { loadJsonMap } = await import('./map/loadJsonMap');
    
    const mapData = await loadJsonMap(jsonPath);
    
    // Immediate diagnostics after mapData load
    console.log('[GameState] loadJsonMap: Map data loaded:', {
      tilesCount: mapData.tiles.length,
      overlaySrc: mapData.overlay?.src || 'none',
      layout: mapData.layout ? { hexOrientation: mapData.layout.hexOrientation, hexSize: mapData.layout.hexSize } : 'none',
    });
    
    // Guard: ensure we have input tiles
    if (mapData.tiles.length === 0) {
      throw new Error('Map JSON loaded but contains 0 tiles. Check map file.');
    }
    
    // Store layout
    this.mapLayout = {
      hexOrientation: mapData.layout.hexOrientation,
      hexSize: mapData.layout.hexSize,
    };
    console.log('[GameState] Map layout loaded:', this.mapLayout);
    
    // Store overlay if present
    if (mapData.overlay) {
      this.mapOverlay = {
        src: mapData.overlay.src,
        scale: mapData.overlay.scale,
        offsetX: mapData.overlay.offsetX,
        offsetY: mapData.overlay.offsetY,
        opacity: mapData.overlay.opacity ?? 0.5,
      };
      console.log('[GameState] Map overlay loaded:', this.mapOverlay);
    } else {
      this.mapOverlay = null;
      console.log('[GameState] Map overlay: not present in map data');
    }
    
    // Clear existing tiles
    this.tiles.clear();
    this.mapBounds = [];
    
    // Create tiles from JSON
    // Mark top 3 rows as non-playable (border tiles) instead of filtering them out
    // Compute min/max coordinates from input for diagnostics
    const inputRValues = mapData.tiles.map(t => t.r);
    const minR = Math.min(...inputRValues);
    const maxR = Math.max(...inputRValues);
    
    if (!Number.isFinite(minR)) {
      throw new Error('minR is not finite - map data may be corrupted');
    }
    
    // Mark top 3 rows as non-playable: tiles where r <= minR+2
    const BORDER_TOP_R_THRESHOLD = minR + 2; // Top 3 rows: minR, minR+1, minR+2
    let nonPlayableCount = 0;
    
    console.log('[GameState] loadJsonMap: Input tile range:', {
      minR,
      maxR,
      totalInputTiles: mapData.tiles.length,
      borderThreshold: BORDER_TOP_R_THRESHOLD,
    });
    
    const totalTiles = mapData.tiles.length;
    let createdCount = 0;
    const PROGRESS_UPDATE_INTERVAL = 250; // Emit progress every 250 tiles (more frequent updates)
    
    for (const tileData of mapData.tiles) {
      createdCount++;
      
      // Emit periodic progress updates during tile creation
      // BUG FIX: Emit every 250 tiles and always at the final count
      if (createdCount % PROGRESS_UPDATE_INTERVAL === 0 || createdCount === totalTiles) {
        this.onProgress?.(`Building tiles (${createdCount}/${totalTiles})`);
      }
      
      const coord: HexCoord = { q: tileData.q, r: tileData.r };
      const key = `${tileData.q},${tileData.r}`;
      
      // Mark border tiles (top 3 rows) as non-playable
      const isBorderTile = tileData.r <= BORDER_TOP_R_THRESHOLD;
      // Mark all tiles with r <= -22 as non-playable (not part of the board)
      const isRMinus22OrLess = tileData.r <= -22;
      // Mark all tiles with r >= 25 as non-playable (not part of the board)
      const isR25OrGreater = tileData.r >= 25;
      const isNonPlayable = isBorderTile || isRMinus22OrLess || isR25OrGreater;
      
      if (isNonPlayable) {
        nonPlayableCount++;
      }
      
      // Determine owner: use country if specified, otherwise null
      let owner: Faction | null = null;
      if (tileData.country) {
        owner = tileData.country;
      } else if (tileData.terrain === 'denmarkHome') {
        owner = 'denmark';
      } else if (tileData.terrain === 'usaHome') {
        owner = 'usa';
      }
      
      this.tiles.set(key, {
        coord,
        type: tileData.terrain,
        owner,
        color: tileData.color, // Preserve color if present
        region: tileData.region, // Preserve region if present
        isPlayable: !isNonPlayable, // Mark border tiles, r <= -22, and r >= 25 tiles as non-playable
      });
      
      // Only add playable tiles to mapBounds
      if (!isNonPlayable) {
      this.mapBounds.push(coord);
      }
    }
    
    // BUG FIX: Always emit final progress update (ensures we always see 6561/6561)
    // This is a safety net in case the loop didn't emit at the final count
    const finalCount = this.tiles.size;
    if (finalCount > 0) {
      // Always emit final progress (even if already emitted in loop)
      this.onProgress?.(`Building tiles (${finalCount}/${totalTiles})`);
    }
    
    // Critical check: ensure we have playable tiles
    const playableCount = Array.from(this.tiles.values()).filter(t => t.isPlayable !== false).length;
    if (nonPlayableCount > 0) {
      console.log(`[GameState] loadJsonMap: Marked ${nonPlayableCount} border tiles as non-playable (r <= ${BORDER_TOP_R_THRESHOLD})`);
      console.log(`[GameState] loadJsonMap: Created ${this.tiles.size} total tiles (${playableCount} playable, ${nonPlayableCount} non-playable)`);
      
      if (playableCount === 0) {
        throw new Error(`All tiles marked as non-playable! Non-playable: ${nonPlayableCount}, playable: ${playableCount}. Check BORDER_TOP_R_THRESHOLD (${BORDER_TOP_R_THRESHOLD}) vs actual map range (minR=${minR}, maxR=${maxR}).`);
      }
    }
    
    // Compute and log final tile coordinate range
    const playableTiles = Array.from(this.tiles.values()).filter(t => t.isPlayable !== false);
    if (playableTiles.length > 0) {
      const finalRValues = playableTiles.map(t => t.coord.r);
      const finalQValues = playableTiles.map(t => t.coord.q);
      const finalMinR = Math.min(...finalRValues);
      const finalMaxR = Math.max(...finalRValues);
      const finalMinQ = Math.min(...finalQValues);
      const finalMaxQ = Math.max(...finalQValues);
      
      console.log('[GameState] loadJsonMap: Final tile range after filtering:', {
        minQ: finalMinQ,
        maxQ: finalMaxQ,
        minR: finalMinR,
        maxR: finalMaxR,
        totalTiles: playableTiles.length,
      });
    }
    
    // Log tile type counts for verification
    const tileCounts: Record<string, number> = {
      total: this.tiles.size,
      ocean: 0,
      land: 0,
      usaHome: 0,
      denmarkHome: 0,
      city: 0,
      flightPath: 0,
    };
    
    for (const tile of this.tiles.values()) {
      const type = tile.type;
      if (type === 'ocean') {
        tileCounts.ocean++;
      } else if (type === 'land') {
        tileCounts.land++;
      } else if (type === 'usaHome') {
        tileCounts.usaHome++;
      } else if (type === 'denmarkHome') {
        tileCounts.denmarkHome++;
      } else if (type === 'city') {
        tileCounts.city++;
      } else if (type === 'flightPath') {
        tileCounts.flightPath++;
      }
    }
    
    console.log('[GameState] Loaded JSON tiles:', tileCounts);
    
    // Log region counts for verification
    const regionCounts: Record<string, number> = {
      usa: 0,
      canada: 0,
      europe: 0,
      denmark: 0,
      greenland: 0,
      africa: 0,
      centralAmerica: 0,
      unassignedLand: 0,
    };
    
    for (const tile of this.tiles.values()) {
      if (tile.type !== 'ocean') {
        if (tile.region) {
          regionCounts[tile.region] = (regionCounts[tile.region] || 0) + 1;
        } else {
          regionCounts.unassignedLand++;
        }
      }
    }
    
    console.log('[GameState] Region counts:', regionCounts);
    
    // OCEAN FILL: Fill in missing ocean tiles within map bounds
    // This ensures the entire map area is clickable and pathfinding works consistently
    const playableTilesForBounds = Array.from(this.tiles.values()).filter(t => t.isPlayable !== false);
    if (playableTilesForBounds.length > 0) {
      const allRValues = playableTilesForBounds.map(t => t.coord.r);
      const allQValues = playableTilesForBounds.map(t => t.coord.q);
      const minQ = Math.min(...allQValues);
      const maxQ = Math.max(...allQValues);
      const minRForBounds = Math.min(...allRValues);
      const maxR = Math.max(...allRValues);
      
      // Recompute border threshold from the original input (before ocean fill)
      const inputRValues = mapData.tiles.map(t => t.r);
      const originalMinR = Math.min(...inputRValues);
      const oceanFillBorderThreshold = originalMinR + 2; // Top 3 rows: originalMinR, originalMinR+1, originalMinR+2
      
      console.log('[GameState] Ocean fill: computing bounds', { minQ, maxQ, minR: minRForBounds, maxR, borderThreshold: oceanFillBorderThreshold });
      
      let oceanTilesCreated = 0;
      // Fill all hexes in bounding box that don't already exist
      for (let q = minQ; q <= maxQ; q++) {
        for (let r = minRForBounds; r <= maxR; r++) {
          // Skip r <= -22 tiles (not part of the board)
          if (r <= -22) {
            continue;
          }
          // Skip r >= 25 tiles (not part of the board)
          if (r >= 25) {
            continue;
          }
          
          const key = `${q},${r}`;
          if (!this.tiles.has(key)) {
            // Check if this is a border tile (top 3 rows) - use original input minR
            const isBorderTile = r <= oceanFillBorderThreshold;
            // Also mark r <= -22 and r >= 25 as non-playable (though we skip creating them)
            const isRMinus22OrLess = r <= -22;
            const isR25OrGreater = r >= 25;
            const isNonPlayable = isBorderTile || isRMinus22OrLess || isR25OrGreater;
            
            this.tiles.set(key, {
              coord: { q, r },
              type: 'ocean',
              owner: null,
              isPlayable: !isNonPlayable, // Mark border tiles, r <= -22, and r >= 25 as non-playable
            });
            oceanTilesCreated++;
            
            // Only add playable tiles to mapBounds
            if (!isNonPlayable) {
              this.mapBounds.push({ q, r });
            }
          }
        }
      }
      
      if (oceanTilesCreated > 0) {
        console.log(`[GameState] Ocean fill: created ${oceanTilesCreated} ocean tiles`);
      }
    }
    
    // Create initial units from JSON if provided
    // Filter out units in border rows (r >= 38)
    if (mapData.units && mapData.units.length > 0) {
      for (const unitData of mapData.units) {
        // Skip units in border rows
        if (unitData.r >= BORDER_TOP_R_THRESHOLD) {
          continue;
        }
        
        const coord: HexCoord = { q: unitData.q, r: unitData.r };
        const unitId = `${unitData.faction}-${unitData.type}-${Date.now()}-${Math.random()}`;
        
        this.units.push({
          id: unitId,
          type: unitData.type,
          coord,
          faction: unitData.faction,
          movementPoints: unitData.type === 'army' ? 2 : 2,
          maxMovementPoints: unitData.type === 'army' ? 2 : 2,
          health: unitData.type === 'army' ? 3 : 1,
          maxHealth: unitData.type === 'army' ? 3 : 1,
        });
      }
    }
    
    // Create initial cities from JSON if provided
    // Filter out cities in border rows (r >= 38)
    if (mapData.cities && mapData.cities.length > 0) {
      for (const cityData of mapData.cities) {
        // Skip cities in border rows
        if (cityData.r >= BORDER_TOP_R_THRESHOLD) {
          continue;
        }
        
        const coord: HexCoord = { q: cityData.q, r: cityData.r };
        const key = `${cityData.q},${cityData.r}`;
        
        // Update tile to city type
        const tile = this.tiles.get(key);
        if (tile) {
          tile.type = 'city';
          tile.owner = cityData.owner;
          tile.productionCooldown = 0;
        }
        
        // Create settlement
        const settlementId = `city-${key}`;
        const settlement: Settlement = {
          id: settlementId,
          coord,
          owner: cityData.owner,
          ownedHexes: new Set([key]),
          growthTurn: 0,
          productionCooldown: 0,
          health: 100,
          maxHealth: 100,
        };
        
        // Add adjacent hexes to settlement territory
        const neighbors = this.getNeighbors(coord);
        for (const neighbor of neighbors) {
          const neighborKey = `${neighbor.q},${neighbor.r}`;
          const neighborTile = this.tiles.get(neighborKey);
          if (neighborTile && neighborTile.type !== 'ocean') {
            settlement.ownedHexes.add(neighborKey);
            neighborTile.owner = cityData.owner;
          }
        }
        
        this.settlements.set(key, settlement);
      }
    }
    
    // Validate that map has starting positions (either home tiles or units)
    const usaHomeTiles = Array.from(this.tiles.values()).filter(t => t.type === 'usaHome');
    const denmarkHomeTiles = Array.from(this.tiles.values()).filter(t => t.type === 'denmarkHome');
    const usaUnits = this.units.filter(u => u.faction === 'usa');
    const denmarkUnits = this.units.filter(u => u.faction === 'denmark');
    
    const hasUsaStart = usaHomeTiles.length >= 2 || usaUnits.length > 0;
    const hasDenmarkStart = denmarkHomeTiles.length >= 2 || denmarkUnits.length > 0;
    
    if (!hasUsaStart || !hasDenmarkStart) {
      const missing = [];
      if (!hasUsaStart) missing.push('USA');
      if (!hasDenmarkStart) missing.push('Denmark');
      throw new Error(
        `Map is missing starting positions for: ${missing.join(' and ')}. ` +
        `Add ≥2 usaHome and ≥2 denmarkHome tiles, or provide units[] in JSON. ` +
        `Current: USA homes=${usaHomeTiles.length}, units=${usaUnits.length}; ` +
        `Denmark homes=${denmarkHomeTiles.length}, units=${denmarkUnits.length}`
      );
    }
    
    console.log('[GameState] Map validation passed:', {
      usaHomeTiles: usaHomeTiles.length,
      denmarkHomeTiles: denmarkHomeTiles.length,
      usaUnits: usaUnits.length,
      denmarkUnits: denmarkUnits.length,
    });
    
    console.timeEnd('[GameState] loadJsonMap');
  }
  
  private async loadSvgMap(svgPath: string): Promise<void> {
    // SVG maps don't have explicit layout, use defaults
    this.mapLayout = {
      hexOrientation: 'pointy',
      hexSize: 25, // Default hexSize for SVG maps
    };
    console.log('[GameState] Using default layout for SVG map:', this.mapLayout);
    
    console.time('[GameState] loadSvgMap');
    // Load map regions from SVG
    const { loadMapFromSVG } = await import('./map/svgHexify');
    const hexSize = 25; // Match Phaser scene hexSize
    const offsetX = 400; // Match Phaser scene offsetX
    const offsetY = 300; // Match Phaser scene offsetY
    
    let regionMask;
    try {
      regionMask = await loadMapFromSVG(svgPath, hexSize, offsetX, offsetY, 5);
    } catch (error) {
      console.error('[GameState] generateMap: Failed to load SVG:', error);
      throw new Error(`Failed to load map SVG: ${error instanceof Error ? error.message : String(error)}`);
    }
    
    // Debug logging
    console.log('[GameState] generateMap: SVG regions loaded', {
      greenlandHexes: regionMask.greenlandHexes.size,
      denmarkHexes: regionMask.denmarkHexes.size,
      usaHexes: regionMask.usaHexes.size,
      seed: this.rngSeed,
    });
    
    // Safety limit: prevent excessive tile generation
    const MAX_HEXES = 50000;
    const totalRegionHexes = regionMask.greenlandHexes.size + regionMask.denmarkHexes.size + regionMask.usaHexes.size;
    if (totalRegionHexes > MAX_HEXES) {
      throw new Error(`Map generation would create ${totalRegionHexes} tiles (max ${MAX_HEXES}). SVG regions are too large.`);
    }
    
    console.time('[GameState] create region tiles');
    
    // Create tiles for Greenland (land)
    for (const hexKey of regionMask.greenlandHexes) {
      const [q, r] = hexKey.split(',').map(Number);
      const coord: HexCoord = { q, r };
      this.tiles.set(hexKey, {
        coord,
        type: 'land',
        owner: null, // Neutral initially
      });
      this.mapBounds.push(coord);
    }
    
    // Create tiles for Denmark home region
    for (const hexKey of regionMask.denmarkHexes) {
      const [q, r] = hexKey.split(',').map(Number);
      const coord: HexCoord = { q, r };
      this.tiles.set(hexKey, {
        coord,
        type: 'denmarkHome',
        owner: 'denmark',
      });
      this.mapBounds.push(coord);
    }
    
    // Create tiles for USA home region
    for (const hexKey of regionMask.usaHexes) {
      const [q, r] = hexKey.split(',').map(Number);
      const coord: HexCoord = { q, r };
      this.tiles.set(hexKey, {
        coord,
        type: 'usaHome',
        owner: 'usa',
      });
      this.mapBounds.push(coord);
    }
    console.timeEnd('[GameState] create region tiles');
    
    console.time('[GameState] find closest hexes for flight paths');
    
    // Find closest Greenland hexes to home regions for flight paths
    // Optimize: find center of each region first, then find closest Greenland hex to each center
    let closestToDenmark: HexCoord | null = null;
    let closestToUSA: HexCoord | null = null;
    let minDistDenmark = Infinity;
    let minDistUSA = Infinity;
    
    // Calculate center of Denmark region (average of all Denmark hexes)
    let denmarkCenterQ = 0, denmarkCenterR = 0, denmarkCount = 0;
    for (const denmarkKey of regionMask.denmarkHexes) {
      const [dq, dr] = denmarkKey.split(',').map(Number);
      denmarkCenterQ += dq;
      denmarkCenterR += dr;
      denmarkCount++;
    }
    if (denmarkCount > 0) {
      denmarkCenterQ = Math.round(denmarkCenterQ / denmarkCount);
      denmarkCenterR = Math.round(denmarkCenterR / denmarkCount);
    }
    
    // Calculate center of USA region
    let usaCenterQ = 0, usaCenterR = 0, usaCount = 0;
    for (const usaKey of regionMask.usaHexes) {
      const [uq, ur] = usaKey.split(',').map(Number);
      usaCenterQ += uq;
      usaCenterR += ur;
      usaCount++;
    }
    if (usaCount > 0) {
      usaCenterQ = Math.round(usaCenterQ / usaCount);
      usaCenterR = Math.round(usaCenterR / usaCount);
    }
    
    // Find closest Greenland hex to each center (O(n) instead of O(n*m))
    for (const hexKey of regionMask.greenlandHexes) {
      const [q, r] = hexKey.split(',').map(Number);
      const coord: HexCoord = { q, r };
      
      const distToDenmark = this.hexDistance(coord, { q: denmarkCenterQ, r: denmarkCenterR });
      if (distToDenmark < minDistDenmark) {
        minDistDenmark = distToDenmark;
        closestToDenmark = coord;
      }
      
      const distToUSA = this.hexDistance(coord, { q: usaCenterQ, r: usaCenterR });
      if (distToUSA < minDistUSA) {
        minDistUSA = distToUSA;
        closestToUSA = coord;
      }
    }
    console.timeEnd('[GameState] find closest hexes for flight paths');
    
    console.time('[GameState] create flight paths');
    
    // Create flight paths from home regions to closest Greenland hexes
    if (closestToDenmark) {
      const denmarkHomeHexes = Array.from(regionMask.denmarkHexes).map(k => {
        const [q, r] = k.split(',').map(Number);
        return { q, r };
      });
      if (denmarkHomeHexes.length > 0) {
        const startHex = denmarkHomeHexes[0];
        const path = this.findPath(startHex, closestToDenmark);
        for (const coord of path) {
          const key = `${coord.q},${coord.r}`;
          // Don't overwrite home or Greenland, only create flight paths in gaps
          if (!this.tiles.has(key)) {
            this.tiles.set(key, {
              coord,
              type: 'flightPath',
              owner: null,
            });
            this.mapBounds.push(coord);
          }
        }
      }
    }
    
    if (closestToUSA) {
      const usaHomeHexes = Array.from(regionMask.usaHexes).map(k => {
        const [q, r] = k.split(',').map(Number);
        return { q, r };
      });
      if (usaHomeHexes.length > 0) {
        const startHex = usaHomeHexes[0];
        const path = this.findPath(startHex, closestToUSA);
        for (const coord of path) {
          const key = `${coord.q},${coord.r}`;
          // Don't overwrite home or Greenland, only create flight paths in gaps
          if (!this.tiles.has(key)) {
            this.tiles.set(key, {
              coord,
              type: 'flightPath',
              owner: null,
            });
            this.mapBounds.push(coord);
          }
        }
      }
    }
    
    console.timeEnd('[GameState] create flight paths');
    
    console.time('[GameState] compute bounds and fill ocean');
    // Fill in ocean for surrounding area (bounding box of all regions)
    const allHexes = new Set([
      ...regionMask.greenlandHexes,
      ...regionMask.denmarkHexes,
      ...regionMask.usaHexes,
    ]);
    
    // Find bounds
    let minQ = Infinity, maxQ = -Infinity, minR = Infinity, maxR = -Infinity;
    for (const hexKey of allHexes) {
      const [q, r] = hexKey.split(',').map(Number);
      minQ = Math.min(minQ, q);
      maxQ = Math.max(maxQ, q);
      minR = Math.min(minR, r);
      maxR = Math.max(maxR, r);
    }
    
    // Add padding for ocean
    minQ -= 2;
    maxQ += 2;
    minR -= 2;
    maxR += 2;
    
    // Calculate ocean tile count
    const cols = maxQ - minQ + 1;
    const rows = maxR - minR + 1;
    const totalOceanTiles = cols * rows;
    const existingTiles = this.tiles.size;
    const estimatedNewOceanTiles = totalOceanTiles - existingTiles;
    
    console.log('[GameState] Ocean fill bounds:', { minQ, maxQ, minR, maxR, cols, rows, totalOceanTiles, existingTiles, estimatedNewOceanTiles });
    
    // Safety limit: prevent excessive ocean tile generation
    if (estimatedNewOceanTiles > 10000) {
      console.warn(`[GameState] Warning: Would create ${estimatedNewOceanTiles} ocean tiles. Limiting to 10000.`);
      // Limit padding instead of failing
      const maxOceanTiles = 10000;
      const maxCols = Math.ceil(Math.sqrt(maxOceanTiles));
      const maxRows = maxCols;
      if (cols > maxCols || rows > maxRows) {
        // Reduce padding
        const centerQ = Math.round((minQ + maxQ) / 2);
        const centerR = Math.round((minR + maxR) / 2);
        minQ = centerQ - Math.floor(maxCols / 2);
        maxQ = centerQ + Math.floor(maxCols / 2);
        minR = centerR - Math.floor(maxRows / 2);
        maxR = centerR + Math.floor(maxRows / 2);
        console.log('[GameState] Adjusted ocean bounds to:', { minQ, maxQ, minR, maxR });
      }
    }
    
    let oceanTilesCreated = 0;
    for (let q = minQ; q <= maxQ; q++) {
      for (let r = minR; r <= maxR; r++) {
        // Skip r <= -22 tiles (not part of the board)
        if (r <= -22) {
          continue;
        }
        // Skip r >= 25 tiles (not part of the board)
        if (r >= 25) {
          continue;
        }
        
        const key = `${q},${r}`;
        if (!this.tiles.has(key)) {
          this.tiles.set(key, {
            coord: { q, r },
            type: 'ocean',
            owner: null,
            isPlayable: true, // Ocean fill tiles are playable (unless r <= -22 or r >= 25, which we skip)
          });
          oceanTilesCreated++;
          
          // Yield to browser every 1000 tiles to prevent freeze
          if (oceanTilesCreated % 1000 === 0) {
            await new Promise(resolve => requestAnimationFrame(resolve));
          }
        }
      }
    }
    
    console.log('[GameState] Ocean tiles created:', oceanTilesCreated);
    console.timeEnd('[GameState] compute bounds and fill ocean');
    console.timeEnd('[GameState] loadSvgMap');
  }
  
  // Simple pathfinding to find flight path between two hexes
  private findPath(start: HexCoord, end: HexCoord): HexCoord[] {
    const path: HexCoord[] = [];
    let current = start;
    
    while (this.hexDistance(current, end) > 1) {
      // Move towards target
      const neighbors = this.getNeighbors(current);
      let bestNeighbor = neighbors[0];
      let bestDist = this.hexDistance(bestNeighbor, end);
      
      for (const neighbor of neighbors) {
        const dist = this.hexDistance(neighbor, end);
        if (dist < bestDist) {
          bestDist = dist;
          bestNeighbor = neighbor;
        }
      }
      
      path.push(bestNeighbor);
      current = bestNeighbor;
      
      // Safety: prevent infinite loops
      if (path.length > 20) break;
    }
    
    return path;
  }

  private placeInitialUnits(): void {
    if (!this.settings) return;

    // Place USA units on USA home tiles
    const usaHomeTiles = this.getTiles().filter((t) => t.type === 'usaHome');
    if (usaHomeTiles.length >= 2) {
      // USA Settler
      this.units.push({
        id: 'usa-settler',
        type: 'settler',
        coord: usaHomeTiles[0].coord,
        faction: 'usa',
        movementPoints: 1,
        maxMovementPoints: 1,
        health: 1,
        maxHealth: 1,
      });
      // USA Army
      this.units.push({
        id: 'usa-army',
        type: 'army',
        coord: usaHomeTiles[1].coord,
        faction: 'usa',
        movementPoints: 1,
        maxMovementPoints: 1,
        health: 3,
        maxHealth: 3,
      });
    }

    // Place Denmark units on Denmark home tiles
    const denmarkHomeTiles = this.getTiles().filter((t) => t.type === 'denmarkHome');
    if (denmarkHomeTiles.length >= 2) {
      // Denmark Settler
      this.units.push({
        id: 'denmark-settler',
        type: 'settler',
        coord: denmarkHomeTiles[0].coord,
        faction: 'denmark',
        movementPoints: 1,
        maxMovementPoints: 1,
        health: 1,
        maxHealth: 1,
      });
      // Denmark Army
      this.units.push({
        id: 'denmark-army',
        type: 'army',
        coord: denmarkHomeTiles[1].coord,
        faction: 'denmark',
        movementPoints: 1,
        maxMovementPoints: 1,
        health: 3,
        maxHealth: 3,
      });
    }
  }

  endTurn(): void {
    const debugMove = typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('debugMove');
    
    // Switch to the other faction's turn
    if (this.currentFactionTurn && this.settings) {
      const aiFaction = this.getAIFaction();
      // If it was the player's turn, switch to AI
      // If it was the AI's turn, switch back to player
      this.currentFactionTurn = this.currentFactionTurn === this.settings.faction ? aiFaction : this.settings.faction;
    } else {
      // Fallback: increment turn and use old logic
      this.turn++;
    }
    
    this.selectedHex = null;
    this.selectedUnit = null;
    // Reset movement points for the current player's units
    // All units have movementPoints in range 0..1 (ocean movement uses stepsUsed/3 cost)
    const currentPlayer = this.getCurrentPlayer();
    this.units.forEach((unit) => {
      if (unit.faction === currentPlayer) {
        // All units get maxMovementPoints=1 and movementPoints=1 at turn start
        // Ocean units can move 3 hexes because ocean cost is stepsUsed/3
        unit.maxMovementPoints = 1;
        unit.movementPoints = 1;
        
        if (debugMove) {
          const currentTile = this.getTile(unit.coord);
          const tileIsOcean = currentTile?.type === 'ocean';
          console.log(`[GameState] TURN RESET unit=${unit.id} ocean?=${tileIsOcean} mp=1 (can move up to 3 ocean hexes if on ocean)`);
        }
      }
    });
    
    // Decrement production cooldowns for all settlements
    this.settlements.forEach((settlement) => {
      if (settlement.productionCooldown !== undefined && settlement.productionCooldown > 0) {
        settlement.productionCooldown--;
      }
      // Also update tile production cooldown for rendering
      const tile = this.getTile(settlement.coord);
      if (tile && tile.type === 'city') {
        tile.productionCooldown = settlement.productionCooldown;
      }
    });

    // Settlement growth: every 6 turns, each settlement expands by 1 hex
    this.settlements.forEach((settlement) => {
      const turnsSinceGrowth = this.turn - settlement.growthTurn;
      if (turnsSinceGrowth >= 10) {
        this.growSettlement(settlement);
        settlement.growthTurn = this.turn;
      }
    });
  }

  // Count how many adjacent hexes are owned by the same player
  private countAdjacentPlayerTerritory(coord: HexCoord, player: Faction): number {
    const neighbors = this.getNeighbors(coord);
    let count = 0;
    for (const neighbor of neighbors) {
      const owner = this.getTileOwner(neighbor);
      if (owner === player) {
        count++;
      }
    }
    return count;
  }

  // Grow a settlement by 1 hex (clumpy growth - prefers hexes adjacent to multiple player-owned hexes)
  private growSettlement(settlement: Settlement): void {
    // Find all candidate hexes adjacent to the settlement's territory
    const candidateHexes: HexCoord[] = [];
    const checkedHexes = new Set<string>();

    // Check all hexes currently owned by this settlement
    for (const hexKey of settlement.ownedHexes) {
      const [q, r] = hexKey.split(',').map(Number);
      const neighbors = this.getNeighbors({ q, r });
      
      for (const neighbor of neighbors) {
        const neighborKey = `${neighbor.q},${neighbor.r}`;
        if (checkedHexes.has(neighborKey)) continue;
        checkedHexes.add(neighborKey);

        // Skip if already owned by this settlement
        if (settlement.ownedHexes.has(neighborKey)) continue;

        const neighborTile = this.getTile(neighbor);
        if (!neighborTile) continue;

        // Only grow into land (not ocean, not home tiles)
        if (neighborTile.type !== 'land' && neighborTile.type !== 'flightPath') continue;

        // Check if another settlement already owns this hex
        let alreadyOwned = false;
        for (const otherSettlement of this.settlements.values()) {
          if (otherSettlement.id !== settlement.id && otherSettlement.ownedHexes.has(neighborKey)) {
            alreadyOwned = true;
            break;
          }
        }
        if (alreadyOwned) continue;

        candidateHexes.push(neighbor);
      }
    }

    if (candidateHexes.length === 0) {
      console.log('[GameState] growSettlement: no candidate hexes for settlement at', settlement.coord);
      return;
    }

    // Filter candidates by adjacency count to player territory (prefer clumpy growth)
    // Try N=3 first, then fallback to N=2, then N=1
    let minAdjacency = 3;
    let eligibleHexes: HexCoord[] = [];
    
    while (minAdjacency >= 1 && eligibleHexes.length === 0) {
      eligibleHexes = candidateHexes.filter(candidate => {
        const adjCount = this.countAdjacentPlayerTerritory(candidate, settlement.owner);
        return adjCount >= minAdjacency;
      });
      
      if (eligibleHexes.length === 0 && minAdjacency > 1) {
        minAdjacency--;
      } else {
        break;
      }
    }

    if (eligibleHexes.length === 0) {
      // Final fallback: use all candidates (shouldn't happen, but safety net)
      eligibleHexes = candidateHexes;
      minAdjacency = 0;
      console.log('[GameState] growSettlement: WARNING - using fallback with N=0 for settlement at', settlement.coord);
    } else if (minAdjacency < 3) {
      console.log('[GameState] growSettlement: fallback to N=', minAdjacency, 'for settlement at', settlement.coord);
    }

    // Use deterministic selection: prefer closest, then stable ordering
    eligibleHexes.sort((a, b) => {
      const distA = this.hexDistance(settlement.coord, a);
      const distB = this.hexDistance(settlement.coord, b);
      if (distA !== distB) return distA - distB;
      // Stable ordering by coordinates
      if (a.q !== b.q) return a.q - b.q;
      return a.r - b.r;
    });

    // Select deterministically (use seeded RNG for tie-breaking if needed)
    const selectedHex = eligibleHexes[Math.floor(this.seededRandom() * eligibleHexes.length)];
    const selectedKey = `${selectedHex.q},${selectedHex.r}`;
    
    settlement.ownedHexes.add(selectedKey);
    console.log('[GameState] growSettlement: settlementId=', settlement.id, 'chosenHex=', selectedHex, 'N=', minAdjacency, 'turnCount=', this.turn);
  }

  // Check win conditions
  // Map editor methods (dev-only)
  cycleTerrainAtHex(hex: HexCoord): void {
    const tile = this.getTile(hex);
    if (!tile) {
      // Create new tile if it doesn't exist
      const key = `${hex.q},${hex.r}`;
      this.tiles.set(key, {
        coord: hex,
        type: 'ocean',
        owner: null,
      });
      this.mapBounds.push(hex);
      return;
    }
    
    // Cycle terrain types
    const terrainCycle: TileType[] = ['ocean', 'land', 'denmarkHome', 'usaHome', 'flightPath'];
    const currentIndex = terrainCycle.indexOf(tile.type);
    const nextIndex = (currentIndex + 1) % terrainCycle.length;
    tile.type = terrainCycle[nextIndex];
    
    // Update owner based on terrain
    if (tile.type === 'denmarkHome') {
      tile.owner = 'denmark';
    } else if (tile.type === 'usaHome') {
      tile.owner = 'usa';
    } else if (tile.type === 'ocean' || tile.type === 'land' || tile.type === 'flightPath') {
      tile.owner = null;
    }
  }
  
  exportMapToJson(): string {
    const tiles = Array.from(this.tiles.values()).map(tile => ({
      q: tile.coord.q,
      r: tile.coord.r,
      terrain: tile.type,
      ...(tile.owner ? { country: tile.owner } : {}),
    }));
    
    const mapJson = {
      layout: {
        hexOrientation: 'pointy' as const,
        hexSize: 25,
      },
      tiles,
    };
    
    return JSON.stringify(mapJson, null, 2);
  }

  checkWinCondition(): { winner: Faction | null; reason: string } | null {
    const denmarkUnits = this.units.filter(
      (u) => u.faction === 'denmark' && u.health > 0
    );
    const usaUnits = this.units.filter(
      (u) => u.faction === 'usa' && u.health > 0
    );

    // Eliminate all enemy units
    if (denmarkUnits.length === 0) {
      return { winner: 'usa', reason: 'Eliminated all Denmark units' };
    }
    if (usaUnits.length === 0) {
      return { winner: 'denmark', reason: 'Eliminated all USA units' };
    }

    // Capture enemy home region
    const denmarkHomeTiles = this.getTiles().filter((t) => t.type === 'denmarkHome');
    const usaHomeTiles = this.getTiles().filter((t) => t.type === 'usaHome');

    const denmarkHomeCaptured = denmarkHomeTiles.every(
      (t) => t.owner === 'usa'
    );
    const usaHomeCaptured = usaHomeTiles.every((t) => t.owner === 'denmark');

    if (denmarkHomeCaptured) {
      return { winner: 'usa', reason: 'Captured Denmark home region' };
    }
    if (usaHomeCaptured) {
      return { winner: 'denmark', reason: 'Captured USA home region' };
    }

    return null;
  }

  // Simple AI turn - move to random adjacent tile
  async executeAITurn(opts?: {
    onBeforeUnitAct?: (unitId: string, coord: HexCoord) => Promise<void> | void;
    onAfterUnitAct?: (unitId: string, coord: HexCoord) => Promise<void> | void;
  }): Promise<void> {
    // Verify it's actually the AI's turn
    const aiFaction = this.getAIFaction();
    const currentPlayer = this.getCurrentPlayer();
    
    if (currentPlayer !== aiFaction) {
      console.warn(`[GameState] executeAITurn: Not AI's turn! Current player is ${currentPlayer}, AI is ${aiFaction}`);
      return;
    }
    
    // Double-check it's not the player's turn
    if (this.settings && currentPlayer === this.settings.faction) {
      console.warn(`[GameState] executeAITurn: Current player is the human player (${this.settings.faction}), not AI. Aborting.`);
      return;
    }
    // Filter units that can move: need at least 1/3 movement point (for ocean) or 1 (for land)
    // We check > 0 here and let moveUnit/getReachableHexes handle the specific thresholds
    const aiUnits = this.units.filter(
      (u) => u.faction === aiFaction && u.health > 0 && u.movementPoints > 0
    );

    // Process each unit that can act
    for (const aiUnit of aiUnits) {
      // Call before callback
      await opts?.onBeforeUnitAct?.(aiUnit.id, { ...aiUnit.coord });

    // Get reachable adjacent tiles
    const reachable = this.getReachableHexes(aiUnit);
    
    // BUG FIX: Filter out any hexes that don't exist in the tile map (safety check)
    // This prevents AI from moving off the edge of the map
    const validReachable = reachable.filter(hex => {
      const tile = this.getTile(hex);
      if (!tile) {
        console.warn(`[GameState] executeAITurn: filtering out invalid hex (${hex.q},${hex.r}) - no tile exists`);
        return false;
      }
      return true;
    });
    
    if (validReachable.length > 0) {
      // Pick a random reachable tile (from validated list)
      const randomMove = validReachable[Math.floor(Math.random() * validReachable.length)];
      const moved = this.moveUnit(aiUnit, randomMove);
      if (!moved) {
        console.log('[GameState] AI move failed for unit', aiUnit.id);
      }
      } else {
        console.log(`[GameState] executeAITurn: unit ${aiUnit.id} has no valid reachable tiles (${reachable.length} reachable, ${validReachable.length} valid)`);
      }

      // Get unit after action (in case it moved or was removed)
      const unitAfter = this.units.find(u => u.id === aiUnit.id);
      const finalCoord = unitAfter ? unitAfter.coord : aiUnit.coord;

      // Call after callback
      await opts?.onAfterUnitAct?.(aiUnit.id, finalCoord);
    }
  }

  /**
   * Execute AI turn for local defenders (hostile to US)
   * Local defenders prioritize attacking US units and settlements
   */
  async executeLocalDefendersTurn(): Promise<void> {
    // Get all local defender units
    const localDefenders = this.units.filter(
      (u) => u.faction.startsWith('locals-') && u.health > 0 && u.movementPoints > 0
    );

    if (localDefenders.length === 0) return;

    // Process each local defender
    for (const defender of localDefenders) {
      // Find nearest US unit or settlement
      const usUnits = this.units.filter(u => u.faction === 'usa' && u.health > 0);
      const usSettlements = Array.from(this.settlements.values()).filter(s => s.owner === 'usa');
      
      let target: { coord: HexCoord; priority: number } | null = null;
      
      // Check for adjacent US units (highest priority - attack immediately)
      for (const usUnit of usUnits) {
        const dist = this.hexDistance(defender.coord, usUnit.coord);
        if (dist === 1) {
          // Adjacent - attack if possible (for now, just move toward)
          target = { coord: usUnit.coord, priority: 10 };
          break;
        }
      }
      
      // If no adjacent target, find nearest US unit or settlement
      if (!target) {
        const allTargets: Array<{ coord: HexCoord; priority: number }> = [];
        
        for (const usUnit of usUnits) {
          const dist = this.hexDistance(defender.coord, usUnit.coord);
          allTargets.push({ coord: usUnit.coord, priority: 5 - dist }); // Closer = higher priority
        }
        
        for (const settlement of usSettlements) {
          const dist = this.hexDistance(defender.coord, settlement.coord);
          if (dist === 1) {
            // Adjacent settlement - attack it
            this.attackSettlement(defender.id, settlement.id);
            continue; // Skip movement for this defender
          }
          allTargets.push({ coord: settlement.coord, priority: 3 - dist });
        }
        
        if (allTargets.length > 0) {
          // Sort by priority (higher = better)
          allTargets.sort((a, b) => b.priority - a.priority);
          target = allTargets[0];
        }
      }
      
      // Move toward target if found
      if (target) {
        const reachable = this.getReachableHexes(defender);
        const validReachable = reachable.filter(hex => {
          const tile = this.getTile(hex);
          return tile !== null;
        });
        
        if (validReachable.length > 0) {
          // Move toward target (pick closest reachable hex to target)
          let bestMove: HexCoord | null = null;
          let bestDist = Infinity;
          
          for (const hex of validReachable) {
            const dist = this.hexDistance(hex, target.coord);
            if (dist < bestDist) {
              bestDist = dist;
              bestMove = hex;
            }
          }
          
          if (bestMove) {
            this.moveUnit(defender, bestMove);
            
            // Check if we're now adjacent to a settlement and can attack
            const finalTile = this.getTile(bestMove);
            if (finalTile) {
              const adjacentSettlement = this.getSettlement(bestMove);
              if (!adjacentSettlement) {
                // Check adjacent hexes for settlements
                const neighbors = this.getNeighbors(bestMove);
                for (const neighbor of neighbors) {
                  const neighborSettlement = this.getSettlement(neighbor);
                  if (neighborSettlement && neighborSettlement.owner === 'usa') {
                    this.attackSettlement(defender.id, neighborSettlement.id);
                    break;
                  }
                }
              } else if (adjacentSettlement.owner === 'usa') {
                this.attackSettlement(defender.id, adjacentSettlement.id);
              }
            }
          }
        }
      } else {
        // No target found - move randomly
        const reachable = this.getReachableHexes(defender);
        const validReachable = reachable.filter(hex => {
          const tile = this.getTile(hex);
          return tile !== null;
        });
        
        if (validReachable.length > 0) {
          const randomMove = validReachable[Math.floor(Math.random() * validReachable.length)];
          this.moveUnit(defender, randomMove);
        }
      }
    }
  }
}
