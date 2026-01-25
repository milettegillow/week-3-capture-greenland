export interface HexCoord {
  q: number;
  r: number;
}

export type TileType = 'ocean' | 'land' | 'denmarkHome' | 'usaHome' | 'flightPath' | 'city';
export type Faction = 'denmark' | 'usa';
export type UnitType = 'army' | 'settler';

export interface Tile {
  coord: HexCoord;
  type: TileType;
  owner: Faction | null;
  productionCooldown?: number; // For cities: cooldown until next production (0 = ready)
  color?: string; // Optional: hex color string (e.g. "#RRGGBB") for sampled pixel color
  region?: string; // Optional: geographic region tag (never set for ocean tiles)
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
}

export class GameState {
  private turn: number = 1;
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
  async initialize(settings: GameSettings): Promise<void> {
    this.settings = settings;
    this.turn = 1; // US always starts (odd turns)
    this.selectedHex = null;
    this.selectedUnit = null;
    this.tiles.clear();
    this.units = [];
    const unitsBeforeMap = this.units.length;
    await this.generateMap();
    // Only place initial units if they weren't loaded from JSON
    if (this.units.length === unitsBeforeMap) {
      this.placeInitialUnits();
    }
    
    // Log final counts after initialization
    const usaHomeTiles = this.getTiles().filter(t => t.type === 'usaHome');
    const denmarkHomeTiles = this.getTiles().filter(t => t.type === 'denmarkHome');
    const usaUnits = this.units.filter(u => u.faction === 'usa');
    const denmarkUnits = this.units.filter(u => u.faction === 'denmark');
    console.log('[GameState] Initialization complete:', {
      usaHomeTiles: usaHomeTiles.length,
      denmarkHomeTiles: denmarkHomeTiles.length,
      usaUnits: usaUnits.length,
      denmarkUnits: denmarkUnits.length,
    });
  }

  getSettings(): GameSettings | null {
    return this.settings;
  }

  getCurrentTurn(): number {
    return this.turn;
  }

  getCurrentPlayer(): Faction {
    // US always goes on odd turns, Denmark on even turns
    return this.turn % 2 === 1 ? 'usa' : 'denmark';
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
    console.log('[GameState] selectHex:', hex, 'currentSelectedUnit:', this.selectedUnit?.id);
    if (!hex) {
      this.selectedHex = null;
      this.selectedUnit = null;
      return;
    }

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
      });
      
      // Check if it's the current player's unit
      if (this.selectedUnit.faction !== currentPlayer) {
        console.log('[GameState] selectHex: move result FAIL - not current player\'s unit');
        // Keep unit selected (don't auto-deselect on failed move)
        return;
      }
      
      // Simple distance check: allow move if distance === 1, or if freeMove is enabled
      // This is just for early rejection, moveUnit will do the real validation
      let shouldAttemptMove = false;
      if (freeMove) {
        // Debug mode: allow moving to any tile
        shouldAttemptMove = true;
        console.log('[GameState] selectHex: freeMove enabled, allowing move to any tile');
      } else {
        // Normal mode: only allow adjacent moves (distance === 1)
        shouldAttemptMove = dist === 1;
        if (!shouldAttemptMove) {
          console.log('[GameState] selectHex: move result FAIL - distance is', dist, '(must be 1 for adjacent move)');
          // Keep unit selected (don't auto-deselect on failed move)
          return;
        }
      }
      
      if (shouldAttemptMove) {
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
    // Return tiles with ownership computed from settlements
    const tiles = Array.from(this.tiles.values());
    return tiles.map(tile => {
      const owner = this.getTileOwner(tile.coord);
      return { ...tile, owner }; // Create a new tile object with computed owner
    });
  }

  getTile(coord: HexCoord): Tile | null {
    const key = `${coord.q},${coord.r}`;
    return this.tiles.get(key) || null;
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

  // Get reachable hexes for a unit (adjacent only, 1 movement point)
  getReachableHexes(unit: Unit): HexCoord[] {
    const reachable: HexCoord[] = [];
    
    // Only check adjacent neighbors (1 movement point)
    if (unit.movementPoints < 1) {
      return reachable;
    }

    const currentTile = this.getTile(unit.coord);
    const currentFlightPath = currentTile ? this.getFlightPathType(unit.coord) : null;

    // If unit is on a flight path, add all tiles on that flight path as reachable
    if (currentFlightPath) {
      const flightPathTiles = this.getFlightPathTiles(currentFlightPath);
      for (const pathTile of flightPathTiles) {
        // Skip current position
        if (pathTile.q === unit.coord.q && pathTile.r === unit.coord.r) continue;
        
        // Check for friendly units
        const unitsHere = this.getUnitsAt(pathTile);
        const friendlyUnit = unitsHere.find((u) => u.faction === unit.faction);
        if (friendlyUnit) continue;

        reachable.push(pathTile);
      }
    }

    // Always check adjacent neighbors
    for (const neighbor of this.getNeighbors(unit.coord)) {
      const tile = this.getTile(neighbor);
      if (!tile) continue;

      // Ocean tiles are now allowed (units convert to ships/ironclads)
      // No restriction on ocean movement

      // Can move through flight paths, land, and home regions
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

    return reachable;
  }

  private moveUnit(unit: Unit, target: HexCoord, opts?: { ignoreReachability?: boolean }): boolean {
    const fromCoord = { ...unit.coord };
    console.log('[GameState] moveUnit: unit', unit.id, 'from', fromCoord, 'to', target, 'movementPoints:', unit.movementPoints, 'ignoreReachability:', opts?.ignoreReachability);
    
    if (unit.movementPoints < 1) {
      console.log('[GameState] moveUnit: FAIL - unit has no movement points');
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

    const targetTile = this.getTile(target);
    if (!targetTile) {
      console.log('[GameState] moveUnit: FAIL - invalid target tile (missing)');
      return false;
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
        unit.movementPoints = 0; // Used movement
        unit.coord = target;
        
        // Check if there's a settlement here to capture
        const targetTile = this.getTile(target);
        if (targetTile && targetTile.type === 'city') {
          this.captureSettlement(target, unit.faction);
        }
        
        // Check if unit actually moved
        const moved = unit.coord.q !== fromCoord.q || unit.coord.r !== fromCoord.r;
        if (moved) {
          console.log('[GameState] moveUnit: SUCCESS - unit moved after combat');
        }
        return moved;
      } else {
        // Enemy still alive, unit cannot move
        console.log('[GameState] moveUnit: FAIL - enemy unit still alive, cannot move');
        return false;
      }
    } else if (enemyUnits.length === 0) {
      // Normal movement (no enemy or settler cannot attack)
      // Flight path moves cost 1 movement point total (not per tile)
      unit.movementPoints = 0; // Used movement
      unit.coord = target;
      this.captureTile(target, unit.faction);
      this.selectedUnit = unit;
      
      // Check if unit actually moved
      const moved = unit.coord.q !== fromCoord.q || unit.coord.r !== fromCoord.r;
      if (moved) {
        console.log('[GameState] moveUnit: SUCCESS - unit moved normally');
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

    // Cannot settle on ocean, home tiles, or existing cities
    if (tile.type === 'ocean' || tile.type === 'denmarkHome' || tile.type === 'usaHome' || tile.type === 'city') {
      console.log('[GameState] settleCity: invalid tile type for settling');
      return false;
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
    };

    this.settlements.set(settlementKey, settlement);
    console.log('[GameState] settleCity: created settlement with', ownedHexes.size, 'owned hexes at', settler.coord);

    // Remove settler
    this.units = this.units.filter((u) => u.id !== settler.id);
    if (this.selectedUnit?.id === settler.id) {
      this.selectedUnit = null;
      this.selectedHex = null;
    }

    console.log('[GameState] settleCity: city created at', settler.coord, 'by', settler.faction, 'surrounding tiles converted');
    return true;
  }

  // Check if settler can settle at current location
  canSettle(settler: Unit): boolean {
    console.log('[GameState] canSettle: checking settler', settler?.id, settler?.type);
    if (settler.type !== 'settler') {
      console.log('[GameState] canSettle: not a settler');
      return false;
    }

    const tile = this.getTile(settler.coord);
    if (!tile) {
      console.log('[GameState] canSettle: no tile at settler location');
      return false;
    }

    // Can settle on land or flight path, but not ocean, home tiles, or existing cities
    const canSettle = tile.type === 'land' || tile.type === 'flightPath';
    console.log('[GameState] canSettle: tile type', tile.type, 'canSettle:', canSettle);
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
    console.time('[GameState] generateMap total');
    
    // Try JSON map first (default), fallback to SVG
    const jsonPath = `${import.meta.env.BASE_URL || '/'}maps/week3-map.json`;
    const svgPath = `${import.meta.env.BASE_URL || '/'}maps/week3-map.svg`;
    
    // Check if JSON map exists
    let useJson = true;
    try {
      const jsonResponse = await fetch(jsonPath, { method: 'HEAD' });
      if (!jsonResponse.ok) {
        useJson = false;
      }
    } catch {
      useJson = false;
    }
    
    if (useJson) {
      console.log('[GameState] generateMap: Loading JSON map from', jsonPath);
      await this.loadJsonMap(jsonPath);
    } else {
      console.log('[GameState] generateMap: JSON map not found, falling back to SVG from', svgPath);
      await this.loadSvgMap(svgPath);
    }
    
    console.log('[GameState] generateMap: Complete. Total tiles:', this.tiles.size);
    console.timeEnd('[GameState] generateMap total');
  }
  
  private async loadJsonMap(jsonPath: string): Promise<void> {
    console.time('[GameState] loadJsonMap');
    const { loadJsonMap } = await import('./map/loadJsonMap');
    
    const mapData = await loadJsonMap(jsonPath);
    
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
    }
    
    // Clear existing tiles
    this.tiles.clear();
    this.mapBounds = [];
    
    // Create tiles from JSON
    for (const tileData of mapData.tiles) {
      const coord: HexCoord = { q: tileData.q, r: tileData.r };
      const key = `${tileData.q},${tileData.r}`;
      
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
      });
      this.mapBounds.push(coord);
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
    
    // Create initial units from JSON if provided
    if (mapData.units && mapData.units.length > 0) {
      for (const unitData of mapData.units) {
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
    if (mapData.cities && mapData.cities.length > 0) {
      for (const cityData of mapData.cities) {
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
        const key = `${q},${r}`;
        if (!this.tiles.has(key)) {
          this.tiles.set(key, {
            coord: { q, r },
            type: 'ocean',
            owner: null,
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
    this.turn++;
    this.selectedHex = null;
    this.selectedUnit = null;
    // Reset movement points for the current player's units
    const currentPlayer = this.getCurrentPlayer();
    this.units.forEach((unit) => {
      if (unit.faction === currentPlayer) {
        unit.movementPoints = unit.maxMovementPoints;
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
    const aiFaction = this.getCurrentPlayer();
    const aiUnits = this.units.filter(
      (u) => u.faction === aiFaction && u.health > 0 && u.movementPoints >= 1
    );

    // Process each unit that can act
    for (const aiUnit of aiUnits) {
      // Call before callback
      await opts?.onBeforeUnitAct?.(aiUnit.id, { ...aiUnit.coord });

      // Get reachable adjacent tiles
      const reachable = this.getReachableHexes(aiUnit);
      
      if (reachable.length > 0) {
        // Pick a random reachable tile
        const randomMove = reachable[Math.floor(Math.random() * reachable.length)];
        const moved = this.moveUnit(aiUnit, randomMove);
        if (!moved) {
          console.log('[GameState] AI move failed for unit', aiUnit.id);
        }
      }

      // Get unit after action (in case it moved or was removed)
      const unitAfter = this.units.find(u => u.id === aiUnit.id);
      const finalCoord = unitAfter ? unitAfter.coord : aiUnit.coord;

      // Call after callback
      await opts?.onAfterUnitAct?.(aiUnit.id, finalCoord);
    }
  }
}
