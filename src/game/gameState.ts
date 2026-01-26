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
  // TASK A: defendersSpawnedTotal removed (defenders permanently disabled)
  lastProducedUnitType?: 'settler' | 'army'; // Last unit type produced (for alternating production)
}

export type GameStateProgressCallback = (message: string) => void;
export type GameStateReadyCallback = () => void;
export type GameStateErrorCallback = (error: Error) => void;

// Combat event types for logging
export type CombatEventType = 'UNIT_COMBAT' | 'SETTLEMENT_ATTACK' | 'SETTLEMENT_CAPTURED' | 'UNIT_DIED' | 'SETTLEMENT_DESTROYED';

export interface CombatEvent {
  id: string;
  type: CombatEventType;
  turn: number;
  timestamp: number;
  attackerCoord: { q: number; r: number };
  defenderCoord?: { q: number; r: number };
  attacker?: { id: string; faction: Faction; unitType: UnitType; hpBefore: number; hpAfter: number };
  defender?: { id: string; faction: Faction; unitType: UnitType; hpBefore: number; hpAfter: number };
  settlement?: { id: string; ownerBefore?: Faction; ownerAfter?: Faction; hpBefore?: number; hpAfter?: number };
  message: string;
}

/**
 * Binary heap priority queue for Dijkstra
 */
class MinHeap<T> {
  private heap: Array<{ item: T; priority: number }> = [];

  push(item: T, priority: number): void {
    this.heap.push({ item, priority });
    this.bubbleUp(this.heap.length - 1);
  }

  popMin(): T | null {
    if (this.heap.length === 0) return null;
    if (this.heap.length === 1) return this.heap.pop()!.item;

    const min = this.heap[0].item;
    this.heap[0] = this.heap.pop()!;
    this.bubbleDown(0);
    return min;
  }

  isEmpty(): boolean {
    return this.heap.length === 0;
  }

  private bubbleUp(index: number): void {
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2);
      if (this.heap[parent].priority <= this.heap[index].priority) break;
      [this.heap[parent], this.heap[index]] = [this.heap[index], this.heap[parent]];
      index = parent;
    }
  }

  private bubbleDown(index: number): void {
    while (true) {
      let smallest = index;
      const left = 2 * index + 1;
      const right = 2 * index + 2;

      if (left < this.heap.length && this.heap[left].priority < this.heap[smallest].priority) {
        smallest = left;
      }
      if (right < this.heap.length && this.heap[right].priority < this.heap[smallest].priority) {
        smallest = right;
      }
      if (smallest === index) break;
      [this.heap[index], this.heap[smallest]] = [this.heap[smallest], this.heap[index]];
      index = smallest;
    }
  }
}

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
  private gameOver: { winner: Faction; reason: string } | null = null;
  
  // AI stuck detection tracking
  private aiUnitTracking: Map<string, {
    lastPosition: HexCoord;
    prevPosition: HexCoord | null; // Previous position to detect ping-pong (A→B→A)
    turnsWithoutProgress: number;
    currentTarget: HexCoord | null;
    lastCostToTarget: number | null; // Travel cost instead of distance
  }> = new Map();
  
  // Performance optimization: cost field caching
  private aiTurnCounter: number = 0; // Increment each AI turn
  private travelCostCache: Map<string, Map<string, number>> = new Map(); // Cache key: `${aiTurnCounter}|${unit.id}|${from.q},${from.r}`
  
  // TASK A: Cache for Greenland coast distance (recompute only when map loads)
  private greenlandCoastDistance: Map<string, number> | null = null; // Key: "q,r", value: distance to coast (0 = coast, 1 = one step inland, etc.)
  
  // Combat event log (capped at last 50 events)
  private combatEvents: CombatEvent[] = [];
  private combatEventsThisTurn: CombatEvent[] = [];
  private static readonly MAX_COMBAT_EVENTS = 50;
  
  // Performance constants
  private static readonly AI_MAX_EXPANSIONS = 3000; // Max nodes to expand in Dijkstra
  
  // Debug flags (parsed from URL query params)
  private debugNoGreenlandDefenders: boolean = false; // Disable Greenland defender spawning (debug/testing)
  private debugNoDefenders: boolean = false; // Disable all defender spawning (debug/testing)
  
  // Win condition constants
  private static readonly MAX_TURNS = 40;
  private static readonly CAPTURE_PCT = 0.75;
  
  // AI stuck detection constants
  private static readonly AI_STUCK_THRESHOLD = 2; // Replan after 2 turns without progress
  private static readonly AI_BLOCKED_TILE_PENALTY = -500; // Heavy penalty for blocked tiles
  private static readonly AI_WAIT_THRESHOLD = -50; // If best move score < this, choose wait instead
  private static readonly AI_PING_PONG_PENALTY_SETTLER = -250; // Penalty for moving back to last position (settlers)
  private static readonly AI_PING_PONG_PENALTY_ARMY = -150; // Penalty for moving back to last position (armies)
  
  // US AI expansion strategy constants
  private static readonly TARGET_SETTLEMENTS_TOTAL = 4; // Target number of settlements before relaxing settler production
  // Removed unused constant MIN_GREENLAND_CITY_SPACING (replaced by US_MIN_GREENLAND_SPACING)
  private static readonly GREENLAND_CONTROL_THRESHOLD = 0.15; // 15% control threshold to relax settler focus
  private static readonly US_MIN_GREENLAND_SPACING = 4; // Minimum spacing for US Greenland settlements (hard constraint)
  // Removed US_NORTH_BIAS - now using direct calculation (-coord.r * 2) in scoring
  // Removed unused constant US_GREENLAND_ONLY_AFTER_BEACHHEAD
  
  // TASK A: Inland settlement preference constants
  private static readonly US_GREENLAND_BEACHHEAD_COASTAL_LIMIT = 2; // First 2 Greenland cities can be coastal
  private static readonly US_MIN_COAST_DISTANCE_AFTER_BEACHHEAD = 2; // Prefer >=2 tiles inland after beachhead
  
  // TASK A: US AI mode switch
  private getUSAIMode(): 'SETTLER_RUSH' | 'DEFAULT' {
    const urlParam = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('usAiMode') : null;
    if (urlParam === 'settlerRush') return 'SETTLER_RUSH';
    // Default to SETTLER_RUSH for now (can change to 'DEFAULT' later)
    return 'SETTLER_RUSH';
  }
  
  // Greenland defender spawning constants
  // TASK A: Defender constants removed (defenders permanently disabled)
  
  // AI decision constants (tunable weights)
  private static readonly AI_ATTACK_KILL_BONUS = 1000; // Huge bonus for killing a unit
  private static readonly AI_ATTACK_DAMAGE_WEIGHT = 50; // Weight for expected damage dealt
  private static readonly AI_SETTLE_BONUS = 800; // Huge bonus for settling Greenland
  private static readonly AI_SETTLE_WORLD_BONUS = 200; // Bonus for settling non-Greenland
  private static readonly AI_DIST_TO_GREENLAND_WEIGHT = -10; // Negative = closer is better
  private static readonly AI_THREATEN_PLAYER_WEIGHT = 30; // Reward moves closer to player units
  private static readonly AI_INTERCEPT_WEIGHT = 40; // Reward intercepting player naval routes
  private static readonly AI_SAFETY_PENALTY = -100; // Penalty for moving into danger
  private static readonly AI_MIN_UNITS_FOR_SETTLER = 3; // Build settler if AI has fewer than this many units
  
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
    
    // TASK A: Parse debug flags from URL query params
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      this.debugNoDefenders = params.has('noDefenders');
      this.debugNoGreenlandDefenders = params.has('noGreenlandDefenders') || this.debugNoDefenders;
      
      // Log once (prioritize noDefenders message)
      if (this.debugNoDefenders) {
        console.log('[DEBUG] noDefenders=1 enabled');
      } else if (this.debugNoGreenlandDefenders) {
        console.log('[DEBUG] noGreenlandDefenders=1 enabled');
      }
    }
    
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
    
    // TASK B: Apply debug unit filters (remove defenders if debug flags enabled)
    this.applyDebugUnitFilters();
      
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

  /**
   * TASK B: Apply debug unit filters (remove defenders if debug flags enabled)
   * Called after initial units are loaded, before first turn
   */
  private applyDebugUnitFilters(): void {
    if (!this.debugNoGreenlandDefenders && !this.debugNoDefenders) {
      return; // No debug flags enabled
    }
    
    // TASK A: All defenders already removed above (permanent removal)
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
        // TASK 4: Check for attack intent (enemy unit at target, adjacent)
        const enemyUnitsAtTarget = this.getUnitsAt(hex).filter(
          (u) => this.selectedUnit && this.isHostile(this.selectedUnit.faction, u.faction)
        );
        const isAdjacent = this.selectedUnit && this.hexDistance(this.selectedUnit.coord, hex) === 1;
        
        if (enemyUnitsAtTarget.length > 0 && this.selectedUnit.type === 'army' && isAdjacent) {
          // TASK 4: Treat as explicit attack action
          console.log(`[GameState] selectHex: ATTACK ACTION - ${this.selectedUnit.faction} ${this.selectedUnit.type} attacking ${enemyUnitsAtTarget[0].faction} ${enemyUnitsAtTarget[0].type} at (${hex.q},${hex.r})`);
          this.performUnitAttack(this.selectedUnit.id, enemyUnitsAtTarget[0].id);
          // Note: updateDisplay() will be called by App.tsx after selectHex returns
          return;
        }
        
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

  // Get tile owner from direct tile ownership or settlements (territory-based ownership)
  getTileOwner(coord: HexCoord): Faction | null {
    const key = `${coord.q},${coord.r}`;
    const tile = this.tiles.get(key);
    
    // First check direct tile ownership (for Greenland land tiles captured by movement)
    if (tile && tile.owner !== null && tile.owner !== undefined) {
      return tile.owner;
    }
    
    // Then check settlements to see if this hex is in their territory
    for (const settlement of this.settlements.values()) {
      if (settlement.ownedHexes.has(key)) {
        return settlement.owner;
      }
    }
    return null;
  }

  /**
   * Check if a tile is playable (not a border tile)
   */
  isPlayableTile(tile: Tile): boolean {
    return tile.isPlayable !== false;
  }

  /**
   * Check if a tile is Greenland land (not ocean, playable, and in Greenland region)
   */
  isGreenlandLand(tile: Tile): boolean {
    return (
      tile.region === 'greenland' &&
      tile.type !== 'ocean' &&
      this.isPlayableTile(tile)
    );
  }

  /**
   * TASK B: Check if two factions are hostile (USA vs Denmark only)
   */
  private isHostile(aFaction: Faction, bFaction: Faction): boolean {
    return (aFaction === 'usa' && bFaction === 'denmark') || 
           (aFaction === 'denmark' && bFaction === 'usa');
  }

  /**
   * TASK D: Count defenders for validation/debugging
   */
  // TASK A: countDefenders removed (defenders permanently disabled)
  private countDefenders(): { greenland: number; local: number } {
    return { greenland: 0, local: 0 };
  }

  /**
   * Get Greenland control statistics for a faction
   */
  getGreenlandControl(faction: Faction): { total: number; owned: number; pct: number } {
    const allTiles = Array.from(this.tiles.values());
    const greenlandLandTiles = allTiles.filter(t => this.isGreenlandLand(t));
    const total = greenlandLandTiles.length;
    const owned = greenlandLandTiles.filter(t => {
      const owner = this.getTileOwner(t.coord);
      return owner === faction;
    }).length;
    const pct = total === 0 ? 0 : owned / total;
    return { total, owned, pct };
  }

  /**
   * Check win conditions and set gameOver state if needed
   */
  private checkWinConditions(): void {
    if (this.gameOver) return; // Already game over
    
    const { pct } = this.getGreenlandControl('usa');
    
    // USA wins if they reach 75% before/at turn 40
    if (pct >= GameState.CAPTURE_PCT && this.turn <= GameState.MAX_TURNS) {
      this.gameOver = {
        winner: 'usa',
        reason: `USA captured ${Math.round(pct * 100)}% of Greenland!`
      };
      return;
    }
    
    // Denmark wins if turn 40 ends and USA is below 75%
    if (this.turn > GameState.MAX_TURNS) {
      this.gameOver = {
        winner: 'denmark',
        reason: `USA only captured ${Math.round(pct * 100)}% of Greenland by turn ${GameState.MAX_TURNS}.`
      };
      return;
    }
  }

  /**
   * Get game over state
   */
  getGameOver(): { winner: Faction; reason: string } | null {
    return this.gameOver;
  }

  /**
   * Check if game is over
   */
  isGameOver(): boolean {
    return this.gameOver !== null;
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

  /**
   * Get combat events (last 20 overall)
   */
  getCombatEvents(): CombatEvent[] {
    return this.combatEvents.slice(-20);
  }

  /**
   * Consume and return combat events from this turn (clears the per-turn list)
   */
  consumeCombatEventsThisTurn(): CombatEvent[] {
    const events = [...this.combatEventsThisTurn];
    this.combatEventsThisTurn = [];
    return events;
  }

  /**
   * Push a combat event to the log
   */
  private pushCombatEvent(e: Omit<CombatEvent, 'id' | 'timestamp'>): void {
    const event: CombatEvent = {
      ...e,
      id: `combat-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
      timestamp: Date.now(),
    };
    
    this.combatEvents.push(event);
    this.combatEventsThisTurn.push(event);
    
    // Cap at MAX_COMBAT_EVENTS
    if (this.combatEvents.length > GameState.MAX_COMBAT_EVENTS) {
      this.combatEvents.shift();
    }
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

  /**
   * Check if a coordinate is within board bounds
   * Returns false if:
   * - r <= -22 (non-playable)
   * - r >= 25 (non-playable)
   * - Outside right half-plane of line (35,-12)->(17,24)
   * - Outside left half-plane of line (-17,-24)->(-38,18)
   */
  private isWithinBoardBounds(c: HexCoord): boolean {
    // Check r cutoffs
    if (c.r <= -22 || c.r >= 25) {
      return false;
    }
    
    // Helper: cross product for half-plane test
    // cross(ax,ay,bx,by,px,py) = (bx-ax)*(py-ay) - (by-ay)*(px-ax)
    function cross(ax: number, ay: number, bx: number, by: number, px: number, py: number): number {
      const abx = bx - ax;
      const aby = by - ay;
      const apx = px - ax;
      const apy = py - ay;
      return abx * apy - aby * apx;
    }
    
    // Define boundary lines
    // Right line: A=(35,-12), B=(17,24)
    const rightLineA = { q: 35, r: -12 };
    const rightLineB = { q: 17, r: 24 };
    
    // Left line: A=(-17,-24), B=(-38,18)
    const leftLineA = { q: -17, r: -24 };
    const leftLineB = { q: -38, r: 18 };
    
    // Use stable inside point (0,0) - should be inside the board
    const insidePoint = { q: 0, r: 0 };
    
    // Compute inside signs for each line
    const insideRightSign = Math.sign(cross(
      rightLineA.q, rightLineA.r,
      rightLineB.q, rightLineB.r,
      insidePoint.q, insidePoint.r
    ));
    const insideLeftSign = Math.sign(cross(
      leftLineA.q, leftLineA.r,
      leftLineB.q, leftLineB.r,
      insidePoint.q, insidePoint.r
    ));
    
    // Check if point is outside right half-plane
    const rightCross = cross(
      rightLineA.q, rightLineA.r,
      rightLineB.q, rightLineB.r,
      c.q, c.r
    );
    if (Math.sign(rightCross) !== insideRightSign) {
      return false;
    }
    
    // Check if point is outside left half-plane
    const leftCross = cross(
      leftLineA.q, leftLineA.r,
      leftLineB.q, leftLineB.r,
      c.q, c.r
    );
    if (Math.sign(leftCross) !== insideLeftSign) {
      return false;
    }
    
    return true;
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
      // Enhanced combat with faction-based damage
      const enemy = enemyUnits[0];
      
      // Record HP before combat
      const attackerHpBefore = unit.health;
      const defenderHpBefore = enemy.health;
      const fromCoord = { ...unit.coord };
      
      // Faction-based damage: USA stronger (4 damage), Denmark (3 damage)
      const attackerDamage = unit.faction === 'usa' ? 4 : 3;
      const counterDamage = 2; // Counterattack is always 2
      
      // Apply damage
      enemy.health -= attackerDamage;
      unit.health -= counterDamage;
      
      // Record HP after combat
      const attackerHpAfter = unit.health;
      const defenderHpAfter = enemy.health;
      
      // Determine who died
      const attackerDied = attackerHpAfter <= 0;
      const defenderDied = defenderHpAfter <= 0;
      
      // Push UNIT_COMBAT event first (before deaths)
      const factionEmoji = unit.faction === 'usa' ? '🇺🇸' : '🇩🇰';
      const enemyEmoji = enemy.faction === 'usa' ? '🇺🇸' : '🇩🇰';
      const unitTypeName = unit.type === 'army' ? 'Army' : 'Settler';
      const enemyTypeName = enemy.type === 'army' ? 'Army' : 'Settler';
      
      this.pushCombatEvent({
        type: 'UNIT_COMBAT',
        turn: this.turn,
        attackerCoord: fromCoord,
        defenderCoord: target,
        attacker: {
          id: unit.id,
          faction: unit.faction,
          unitType: unit.type,
          hpBefore: attackerHpBefore,
          hpAfter: attackerHpAfter,
        },
        defender: {
          id: enemy.id,
          faction: enemy.faction,
          unitType: enemy.type,
          hpBefore: defenderHpBefore,
          hpAfter: defenderHpAfter,
        },
        message: `${factionEmoji} ${unitTypeName} hit ${enemyEmoji} ${enemyTypeName} for ${attackerDamage} (counter ${counterDamage})`,
      });
      
      // Push UNIT_DIED events for deaths (BEFORE removing from arrays)
      if (attackerDied) {
        this.pushCombatEvent({
          type: 'UNIT_DIED',
          turn: this.turn,
          attackerCoord: fromCoord,
          attacker: {
            id: unit.id,
            faction: unit.faction,
            unitType: unit.type,
            hpBefore: attackerHpBefore,
            hpAfter: attackerHpAfter,
          },
          message: `${factionEmoji} ${unitTypeName} died at (${fromCoord.q},${fromCoord.r})`,
        });
      }
      
      if (defenderDied) {
        this.pushCombatEvent({
          type: 'UNIT_DIED',
          turn: this.turn,
          attackerCoord: target,
          attacker: {
            id: enemy.id,
            faction: enemy.faction,
            unitType: enemy.type,
            hpBefore: defenderHpBefore,
            hpAfter: defenderHpAfter,
          },
          message: `${enemyEmoji} ${enemyTypeName} died at (${target.q},${target.r})`,
        });
      }
      
      // Remove dead units AFTER pushing events
      if (attackerDied) {
        this.units = this.units.filter((u) => u.id !== unit.id);
        if (this.selectedUnit?.id === unit.id) {
          this.selectedUnit = null;
        }
      }
      
      if (defenderDied) {
        this.units = this.units.filter((u) => u.id !== enemy.id);
      }
      
      // Only allow move if defender died and attacker survived
      if (defenderDied && !attackerDied) {
        // Find the surviving unit (it may have been removed from array if attackerDied)
        const survivingUnit = this.units.find((u) => u.id === unit.id);
        if (!survivingUnit) {
          console.log('[GameState] moveUnit: attacker not found after combat (should not happen)');
          return false;
        }
        
        // Movement cost already calculated above
        survivingUnit.movementPoints = Math.max(0, survivingUnit.movementPoints - movementCost);
        // Float safety clamp: round to 3 decimal places to avoid precision bugs
        survivingUnit.movementPoints = Math.max(0, Math.round(survivingUnit.movementPoints * 1000) / 1000);
        // Clamp to 0 if slightly negative due to float error
        if (survivingUnit.movementPoints < 0) survivingUnit.movementPoints = 0;
        
        // EMBARK: If moving from land to ocean, force movementPoints to 0 (ends turn)
        if (!fromIsOcean && toIsOcean) {
          if (debugMove) {
            console.log(`[GameState] moveUnit: EMBARK land->ocean: forcing movementPoints=0 (turn ends)`);
          }
          survivingUnit.movementPoints = 0;
        }
        
        // DISEMBARK: If moving from ocean to land, force movementPoints to 0 (ends turn)
        if (fromIsOcean && !toIsOcean) {
          if (debugMove) {
            console.log(`[GameState] moveUnit: DISEMBARK ocean->land: forcing movementPoints=0 (turn ends)`);
          }
          survivingUnit.movementPoints = 0;
        }
        
        survivingUnit.coord = target;
        
        // Check if there's a settlement here to capture
        if (targetTile && targetTile.type === 'city') {
          this.captureSettlement(target, survivingUnit.faction);
        }
        
        // Check if unit actually moved
        const moved = survivingUnit.coord.q !== fromCoord.q || survivingUnit.coord.r !== fromCoord.r;
        if (moved) {
          if (debugMove) {
            console.log(`[GameState] moveUnit: SUCCESS (combat) - unit=${survivingUnit.id}, tile=${currentTile?.type || 'unknown'}->${targetTile.type}, stepsUsed=${stepsUsed}, movementPoints=${movementPointsBefore}->${survivingUnit.movementPoints}, cost=${movementCost}`);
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

    // TASK A: originalTileType removed (defenders permanently disabled)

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
      health: 9, // Base health for settlements
      maxHealth: 9,
      // TASK A: defendersSpawnedTotal removed (defenders permanently disabled)
      lastProducedUnitType: undefined, // Initialize production tracking
    };

    this.settlements.set(settlementKey, settlement);
    console.log('[GameState] settleCity: created settlement with', ownedHexes.size, 'owned hexes at', settler.coord);

    // Remove settler
    this.units = this.units.filter((u) => u.id !== settler.id);
    if (this.selectedUnit?.id === settler.id) {
      this.selectedUnit = null;
      this.selectedHex = null;
    }

    // TASK A: Defenders permanently removed - no spawning

    console.log('[GameState] settleCity: city created at', settler.coord, 'by', settler.faction, 'surrounding tiles converted');
    return true;
  }

  /**
   * TASK A: All defender spawn functions permanently deleted
   */

  /**
   * TASK A: getHexesInRadius kept for potential future use (not currently used after defender removal)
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
   * TASK C: Apply melee attack to a settlement (deterministic)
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
    
    // TASK B: Check hostility
    if (!this.isHostile(attacker.faction, settlement.owner)) {
      console.log('[GameState] attackSettlement: not hostile', attacker.faction, 'vs', settlement.owner);
      return false;
    }
    
    // TASK 4: Record HP before attack
    const attackerHpBefore = attacker.health;
    const settlementHpBefore = settlement.health;
    const ownerBefore = settlement.owner;
    
    // Faction-based damage: USA stronger (4 damage), Denmark (3 damage)
    const attackerDamage = attacker.faction === 'usa' ? 4 : 3;
    const counterattackDamage = 2; // Settlement counterattack
    
    const debugAI = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('debugAI') === '1';
    if (debugAI) {
      console.log('[GameState] attackSettlement: attacker', attackerUnitId, 'damage', attackerDamage, 'vs settlement', settlementId, 'counterattack', counterattackDamage);
    }
    
    // Apply damage
    settlement.health -= attackerDamage;
    attacker.health -= counterattackDamage;
    
    const attackerHpAfter = attacker.health;
    const settlementHpAfter = settlement.health;
    
    if (debugAI) {
      console.log('[GameState] attackSettlement: settlement health', settlementHpAfter, '/', settlement.maxHealth, 'attacker health', attackerHpAfter, '/', attacker.maxHealth);
    }
    
    // Push SETTLEMENT_ATTACK event
    const attackerEmoji = attacker.faction === 'usa' ? '🇺🇸' : '🇩🇰';
    const ownerEmoji = ownerBefore === 'usa' ? '🇺🇸' : '🇩🇰';
    const unitTypeName = attacker.type === 'army' ? 'Army' : 'Settler';
    
    this.pushCombatEvent({
      type: 'SETTLEMENT_ATTACK',
      turn: this.turn,
      attackerCoord: attacker.coord,
      defenderCoord: settlement.coord,
      attacker: {
        id: attacker.id,
        faction: attacker.faction,
        unitType: attacker.type,
        hpBefore: attackerHpBefore,
        hpAfter: attackerHpAfter,
      },
      settlement: {
        id: settlement.id,
        ownerBefore,
        ownerAfter: ownerBefore,
        hpBefore: settlementHpBefore,
        hpAfter: settlementHpAfter,
      },
      message: `${attackerEmoji} ${unitTypeName} attacked ${ownerEmoji} Settlement: -${attackerDamage} HP (retaliation -${counterattackDamage})`,
    });
    
    // Check if attacker died -> push UNIT_DIED
    const attackerDied = attacker.health <= 0;
    if (attackerDied) {
      this.pushCombatEvent({
        type: 'UNIT_DIED',
        turn: this.turn,
        attackerCoord: attacker.coord,
        attacker: {
          id: attacker.id,
          faction: attacker.faction,
          unitType: attacker.type,
          hpBefore: attackerHpBefore,
          hpAfter: attackerHpAfter,
        },
        message: `${attackerEmoji} ${unitTypeName} died at (${attacker.coord.q},${attacker.coord.r})`,
      });
      
      if (debugAI) {
        console.log('[GameState] attackSettlement: attacker destroyed!', attackerUnitId);
      }
      this.units = this.units.filter(u => u.id !== attackerUnitId);
      if (this.selectedUnit?.id === attackerUnitId) {
        this.selectedUnit = null;
        this.selectedHex = null;
      }
    }
    
    // Check if settlement reaches <=0: decide capture vs destroy
    const settlementDestroyed = settlement.health <= 0;
    if (settlementDestroyed) {
      // Rule: If attacker survives, capture; otherwise destroy
      if (!attackerDied) {
        // Capture by attacker faction
        const ownerAfter = attacker.faction;
        settlement.owner = ownerAfter;
        
        this.pushCombatEvent({
          type: 'SETTLEMENT_CAPTURED',
          turn: this.turn,
          attackerCoord: attacker.coord,
          defenderCoord: settlement.coord,
          attacker: {
            id: attacker.id,
            faction: attacker.faction,
            unitType: attacker.type,
            hpBefore: attackerHpBefore,
            hpAfter: attackerHpAfter,
          },
          settlement: {
            id: settlement.id,
            ownerBefore,
            ownerAfter,
            hpBefore: settlementHpBefore,
            hpAfter: 0,
          },
          message: `🏰 ${ownerEmoji} Settlement captured by ${attackerEmoji} ${unitTypeName} at (${settlement.coord.q},${settlement.coord.r})`,
        });
        
        // Reset settlement health after capture
        settlement.health = settlement.maxHealth;
      } else {
        // Destroyed (attacker died)
        const settlementKey = `${settlement.coord.q},${settlement.coord.r}`;
        this.settlements.delete(settlementKey);
        
        // Convert tile back to land
        const tile = this.getTile(settlement.coord);
        if (tile) {
          tile.type = 'land';
          tile.owner = null;
        }
        
        this.pushCombatEvent({
          type: 'SETTLEMENT_DESTROYED',
          turn: this.turn,
          attackerCoord: attacker.coord,
          defenderCoord: settlement.coord,
          settlement: {
            id: settlement.id,
            ownerBefore,
            ownerAfter: undefined,
            hpBefore: settlementHpBefore,
            hpAfter: 0,
          },
          message: `🏰 ${ownerEmoji} Settlement destroyed at (${settlement.coord.q},${settlement.coord.r})`,
        });
      }
    }
    
    return true;
  }

  /**
   * TASK C: Apply melee attack to a unit (deterministic)
   */
  attackUnit(attackerUnitId: string, defenderUnitId: string): boolean {
    const attacker = this.units.find(u => u.id === attackerUnitId);
    const defender = this.units.find(u => u.id === defenderUnitId);
    
    if (!attacker || !defender) {
      console.log('[GameState] attackUnit: unit not found', { attacker: !!attacker, defender: !!defender });
      return false;
    }
    
    // TASK B: Check hostility
    if (!this.isHostile(attacker.faction, defender.faction)) {
      console.log('[GameState] attackUnit: not hostile', attacker.faction, 'vs', defender.faction);
      return false;
    }
    
    // TASK C: Deterministic combat - army attack damage 4, counterattack 2
    const attackerDamage = attacker.type === 'army' ? 4 : 2;
    const defenderDamage = defender.type === 'army' ? 2 : 1; // Counterattack
    
    const debugAI = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('debugAI') === '1';
    if (debugAI) {
      console.log('[GameState] attackUnit: attacker', attackerUnitId, 'damage', attackerDamage, 'vs defender', defenderUnitId, 'damage', defenderDamage);
      console.log('[GameState] attackUnit: before - attacker hp', attacker.health, '/', attacker.maxHealth, 'defender hp', defender.health, '/', defender.maxHealth);
    }
    
    // Apply damage
    defender.health -= attackerDamage;
    attacker.health -= defenderDamage;
    
    if (debugAI) {
      console.log('[GameState] attackUnit: after - attacker hp', attacker.health, '/', attacker.maxHealth, 'defender hp', defender.health, '/', defender.maxHealth);
    }
    
    // Remove units if destroyed
    if (defender.health <= 0) {
      if (debugAI) {
        console.log('[GameState] attackUnit: defender destroyed!', defenderUnitId);
      }
      this.units = this.units.filter(u => u.id !== defenderUnitId);
      if (this.selectedUnit?.id === defenderUnitId) {
        this.selectedUnit = null;
        this.selectedHex = null;
      }
    }
    
    if (attacker.health <= 0) {
      if (debugAI) {
        console.log('[GameState] attackUnit: attacker destroyed!', attackerUnitId);
      }
      this.units = this.units.filter(u => u.id !== attackerUnitId);
      if (this.selectedUnit?.id === attackerUnitId) {
        this.selectedUnit = null;
        this.selectedHex = null;
      }
    }
    
    return true;
  }

  /**
   * TASK 4: Perform explicit unit attack (for clear attack intent)
   */
  performUnitAttack(attackerId: string, defenderId: string): boolean {
    const attacker = this.units.find(u => u.id === attackerId);
    const defender = this.units.find(u => u.id === defenderId);
    
    if (!attacker || !defender) {
      console.log('[GameState] performUnitAttack: unit not found', { attacker: !!attacker, defender: !!defender });
      return false;
    }
    
    // Check hostility
    if (!this.isHostile(attacker.faction, defender.faction)) {
      console.log('[GameState] performUnitAttack: not hostile', attacker.faction, 'vs', defender.faction);
      return false;
    }
    
    // Check adjacency
    const dist = this.hexDistance(attacker.coord, defender.coord);
    if (dist !== 1) {
      console.log('[GameState] performUnitAttack: units not adjacent', dist);
      return false;
    }
    
    // Check attacker is army
    if (attacker.type !== 'army') {
      console.log('[GameState] performUnitAttack: attacker is not an army', attacker.type);
      return false;
    }
    
    // Record HP before combat
    const attackerHpBefore = attacker.health;
    const defenderHpBefore = defender.health;
    const attackerCoord = { ...attacker.coord };
    const defenderCoord = { ...defender.coord };
    
    // Faction-based damage: USA stronger (4 damage), Denmark (3 damage)
    const attackerDamage = attacker.faction === 'usa' ? 4 : 3;
    const counterDamage = 2; // Counterattack is always 2
    
    // Apply damage
    defender.health -= attackerDamage;
    attacker.health -= counterDamage;
    
    // Record HP after combat
    const attackerHpAfter = attacker.health;
    const defenderHpAfter = defender.health;
    
    // Determine who died
    const attackerDied = attackerHpAfter <= 0;
    const defenderDied = defenderHpAfter <= 0;
    
    // Push UNIT_COMBAT event first
    const attackerEmoji = attacker.faction === 'usa' ? '🇺🇸' : '🇩🇰';
    const defenderEmoji = defender.faction === 'usa' ? '🇺🇸' : '🇩🇰';
    const attackerTypeName = attacker.type === 'army' ? 'Army' : 'Settler';
    const defenderTypeName = defender.type === 'army' ? 'Army' : 'Settler';
    
    this.pushCombatEvent({
      type: 'UNIT_COMBAT',
      turn: this.turn,
      attackerCoord,
      defenderCoord,
      attacker: {
        id: attacker.id,
        faction: attacker.faction,
        unitType: attacker.type,
        hpBefore: attackerHpBefore,
        hpAfter: attackerHpAfter,
      },
      defender: {
        id: defender.id,
        faction: defender.faction,
        unitType: defender.type,
        hpBefore: defenderHpBefore,
        hpAfter: defenderHpAfter,
      },
      message: `${attackerEmoji} ${attackerTypeName} hit ${defenderEmoji} ${defenderTypeName} for ${attackerDamage} (counter ${counterDamage})`,
    });
    
    // Push UNIT_DIED events for deaths (BEFORE removing from arrays)
    if (attackerDied) {
      this.pushCombatEvent({
        type: 'UNIT_DIED',
        turn: this.turn,
        attackerCoord,
        attacker: {
          id: attacker.id,
          faction: attacker.faction,
          unitType: attacker.type,
          hpBefore: attackerHpBefore,
          hpAfter: attackerHpAfter,
        },
        message: `${attackerEmoji} ${attackerTypeName} died at (${attackerCoord.q},${attackerCoord.r})`,
      });
    }
    
    if (defenderDied) {
      this.pushCombatEvent({
        type: 'UNIT_DIED',
        turn: this.turn,
        attackerCoord: defenderCoord,
        attacker: {
          id: defender.id,
          faction: defender.faction,
          unitType: defender.type,
          hpBefore: defenderHpBefore,
          hpAfter: defenderHpAfter,
        },
        message: `${defenderEmoji} ${defenderTypeName} died at (${defenderCoord.q},${defenderCoord.r})`,
      });
    }
    
    // Remove dead units AFTER pushing events
    if (attackerDied) {
      this.units = this.units.filter((u) => u.id !== attacker.id);
      if (this.selectedUnit?.id === attacker.id) {
        this.selectedUnit = null;
        this.selectedHex = null;
      }
    }
    
    if (defenderDied) {
      this.units = this.units.filter((u) => u.id !== defender.id);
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

  /**
   * AI-only settle constraints (more restrictive than human rules)
   * Prevents US AI from settling in Canada/irrelevant land after first Greenland settlement
   */
  private canAISettleHere(unit: Unit, aiFaction: Faction): boolean {
    const debugAI = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('debugAI') === '1';
    
    // Base check: must be a settler and pass normal canSettle rules
    if (unit.type !== 'settler') {
      return false;
    }
    
    if (!this.canSettle(unit)) {
      if (debugAI) {
        console.log(`[AI] canAISettleHere: ${unit.id} failed base canSettle check`);
      }
      return false;
    }
    
    const tile = this.getTile(unit.coord);
    if (!tile) return false;
    
    // US AI has special constraints
    if (aiFaction === 'usa') {
      const usAIMode = this.getUSAIMode();
      
      // TASK C: SETTLER_RUSH mode: only opening settle + Greenland
      if (usAIMode === 'SETTLER_RUSH') {
        const usSettlements = Array.from(this.settlements.values()).filter(s => s.owner === 'usa');
        
        if (usSettlements.length === 0) {
          // Opening settle: allow only on usaHome or US region
          const allowed = tile.type === 'usaHome' || tile.region === 'usa';
          if (debugAI) {
            console.log(`[AI] canAISettleHere (SETTLER_RUSH): ${unit.id} - Opening settle: allowed=${allowed}, tile.type=${tile.type}, tile.region=${tile.region}`);
          }
          return allowed;
        } else {
          // After opening: only Greenland, with spacing enforcement
          if (tile.region !== 'greenland' || tile.type === 'ocean') {
            if (debugAI) {
              console.log(`[AI] canAISettleHere (SETTLER_RUSH): ${unit.id} - Not Greenland land, tile.region=${tile.region}, tile.type=${tile.type}`);
            }
            return false;
          }
          
          // TASK A: Enforce spacing for US Greenland settlements
          const usGreenlandSettlements = Array.from(this.settlements.values()).filter(s => {
            if (s.owner !== 'usa') return false;
            const settlementTile = this.getTile(s.coord);
            return settlementTile && settlementTile.region === 'greenland';
          });
          
          // TASK C: Prevent coast settling after beachhead
          if (usGreenlandSettlements.length >= GameState.US_GREENLAND_BEACHHEAD_COASTAL_LIMIT) {
            const coastDistance = this.computeGreenlandCoastDistance();
            const tileKey = `${unit.coord.q},${unit.coord.r}`;
            const coastDist = coastDistance.get(tileKey) ?? 0;
            
            // TASK C: Disallow coast settling (coastDist === 0) after beachhead
            if (coastDist === 0) {
              if (debugAI) {
                console.log(`[AI] canAISettleHere (SETTLER_RUSH): ${unit.id} - REJECTED: coast settling after beachhead (coastDist=0, settlements=${usGreenlandSettlements.length})`);
              }
              return false;
            }
          }
          
          if (usGreenlandSettlements.length > 0) {
            let minDist = Infinity;
            for (const existing of usGreenlandSettlements) {
              const dist = this.hexDistance(unit.coord, existing.coord);
              if (dist < minDist) {
                minDist = dist;
              }
            }
            
            // TASK A: Enforce minimum distance >= 4
            if (minDist < 4) {
              if (debugAI) {
                console.log(`[AI] canAISettleHere (SETTLER_RUSH): ${unit.id} - REJECTED: minDist=${minDist.toFixed(1)} < 4`);
              }
              return false;
            }
          }
          
          if (debugAI) {
            console.log(`[AI] canAISettleHere (SETTLER_RUSH): ${unit.id} - After opening: allowed=true, tile.region=${tile.region}, minDist=${usGreenlandSettlements.length > 0 ? '>=4' : 'N/A (first settlement)'}`);
          }
          return true;
        }
      }
      
      // DEFAULT mode: original logic
      // Count US home settlements (where tile.type is usaHome OR city was originally usaHome)
      const usHomeSettlements = Array.from(this.settlements.values()).filter(s => {
        if (s.owner !== 'usa') return false;
        const settlementTile = this.getTile(s.coord);
        if (!settlementTile) return false;
        // Check if it's a home tile (either still usaHome or was converted to city)
        return settlementTile.type === 'usaHome' || 
               (settlementTile.type === 'city' && this.wasOriginallyHomeTile(s.coord, 'usa'));
      });
      
      // Check if US has any Greenland settlement
      const hasGreenlandSettlement = this.hasUSGreenlandSettlement();
      
      if (debugAI) {
        console.log(`[AI] canAISettleHere: US home settlements=${usHomeSettlements.length}, hasGreenland=${hasGreenlandSettlement}, tile.region=${tile.region}, tile.type=${tile.type}`);
      }
      
      // Phase 1: Need 2nd home city AND no Greenland settlement yet
      // Allow any tile in US homeland region (not just usaHome type)
      if (usHomeSettlements.length < 2 && !hasGreenlandSettlement) {
        // Allow tiles in US region (usa) that are not ocean or city
        const allowed = tile.region === 'usa' && tile.type !== 'ocean' && tile.type !== 'city';
        if (debugAI && !allowed) {
          console.log(`[AI] canAISettleHere: ${unit.id} - Phase 1: only US homeland region allowed, got region=${tile.region}, type=${tile.type}`);
        }
        return allowed;
      } else {
        // Phase 2+: Only allow Greenland settlements, with spacing enforcement
        if (tile.region !== 'greenland' || tile.type === 'ocean') {
          if (debugAI) {
            console.log(`[AI] canAISettleHere: ${unit.id} - Phase 2+: not Greenland land, got region=${tile.region}, type=${tile.type}`);
          }
          return false;
        }
        
        // TASK A: Enforce spacing for US Greenland settlements (DEFAULT mode too)
        const usGreenlandSettlements = Array.from(this.settlements.values()).filter(s => {
          if (s.owner !== 'usa') return false;
          const settlementTile = this.getTile(s.coord);
          return settlementTile && settlementTile.region === 'greenland';
        });
        
        // TASK C: Prevent coast settling after beachhead (DEFAULT mode too)
        if (usGreenlandSettlements.length >= GameState.US_GREENLAND_BEACHHEAD_COASTAL_LIMIT) {
          const coastDistance = this.computeGreenlandCoastDistance();
          const tileKey = `${unit.coord.q},${unit.coord.r}`;
          const coastDist = coastDistance.get(tileKey) ?? 0;
          
          // TASK C: Disallow coast settling (coastDist === 0) after beachhead
          if (coastDist === 0) {
            if (debugAI) {
              console.log(`[AI] canAISettleHere: ${unit.id} - REJECTED: coast settling after beachhead (coastDist=0, settlements=${usGreenlandSettlements.length})`);
            }
            return false;
          }
        }
        
        if (usGreenlandSettlements.length > 0) {
          let minDist = Infinity;
          for (const existing of usGreenlandSettlements) {
            const dist = this.hexDistance(unit.coord, existing.coord);
            if (dist < minDist) {
              minDist = dist;
            }
          }
          
          // TASK A: Enforce minimum distance >= 4
          if (minDist < 4) {
            if (debugAI) {
              console.log(`[AI] canAISettleHere: ${unit.id} - REJECTED: minDist=${minDist.toFixed(1)} < 4`);
            }
            return false;
          }
        }
        
        if (debugAI) {
          console.log(`[AI] canAISettleHere: ${unit.id} - Phase 2+: allowed=true, minDist=${usGreenlandSettlements.length > 0 ? '>=4' : 'N/A (first settlement)'}`);
        }
        return true;
      }
    }
    
    // Denmark AI: use existing behavior (no restrictions)
    return true;
  }

  /**
   * Check if a city tile was originally a home tile (before conversion to city)
   * This is a heuristic: if the tile is a city and we can't determine original type,
   * we'll check if it's in the home region by looking at nearby tiles
   */
  private wasOriginallyHomeTile(coord: HexCoord, faction: 'usa' | 'denmark'): boolean {
    const tile = this.getTile(coord);
    if (!tile) return false;
    
    // If it's still a home tile, yes
    if (faction === 'usa' && tile.type === 'usaHome') return true;
    if (faction === 'denmark' && tile.type === 'denmarkHome') return true;
    
    // If it's a city, check neighbors to infer original type
    if (tile.type === 'city') {
      const neighbors = this.getNeighbors(coord);
      for (const neighbor of neighbors) {
        const neighborTile = this.getTile(neighbor);
        if (neighborTile) {
          if (faction === 'usa' && neighborTile.type === 'usaHome') return true;
          if (faction === 'denmark' && neighborTile.type === 'denmarkHome') return true;
        }
      }
    }
    
    return false;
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

    // Find spawn location: city hex if free or only friendly units, else adjacent owned hex
    let spawnCoord: HexCoord | null = null;
    
    // TASK D: Check if city hex is free OR only has friendly units
    const unitsAtCity = this.getUnitsAt(cityCoord);
    if (unitsAtCity.length === 0) {
      spawnCoord = cityCoord;
    } else {
      // TASK D: Allow spawning on city tile if all units are friendly
      const allFriendly = unitsAtCity.every(u => u.faction === settlement.owner);
      if (allFriendly) {
        spawnCoord = cityCoord;
        console.log(`[GameState] produceUnit: spawning on occupied friendly city tile (${cityCoord.q},${cityCoord.r}), unitsAtCity=${unitsAtCity.length}`);
      }
    }
    
    // If city hex is blocked by enemy, try adjacent owned hex
    if (!spawnCoord) {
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
      health: unitType === 'army' ? 6 : 1,
      maxHealth: unitType === 'army' ? 6 : 1,
    };

    this.units.push(newUnit);

    // Reset cooldown to 6 turns (3 turns per side)
    settlement.productionCooldown = 6;
    cityTile.productionCooldown = 6; // Also update tile for rendering
    
    // Track last produced unit type (for alternating production)
    if (unitType === 'settler' || unitType === 'army') {
      settlement.lastProducedUnitType = unitType;
    }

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

  /**
   * Compute cost field from a starting position using Dijkstra with binary heap
   * Returns a Map of tileKey -> minCost from start
   * Respects expansion limit to prevent hangs
   * Tracks performance metrics for debugging
   */
  private computeCostField(_unit: Unit, start: HexCoord, maxCost?: number, trackMetrics?: { calls: number; expansions: number }): Map<string, number> {
    if (trackMetrics) trackMetrics.calls++;
    const startTile = this.getTile(start);
    if (!startTile || startTile.isPlayable === false) {
      return new Map();
    }

    const costs = new Map<string, number>();
    const visited = new Set<string>();
    const heap = new MinHeap<{ coord: HexCoord; cost: number }>();
    
    const startKey = `${start.q},${start.r}`;
    costs.set(startKey, 0);
    heap.push({ coord: start, cost: 0 }, 0);

    let expansions = 0;
    const maxExpansions = GameState.AI_MAX_EXPANSIONS;

    while (!heap.isEmpty() && expansions < maxExpansions) {
      const current = heap.popMin();
      if (!current) break;

      const currentKey = `${current.coord.q},${current.coord.r}`;
      if (visited.has(currentKey)) continue;
      visited.add(currentKey);
      expansions++;
      if (trackMetrics) trackMetrics.expansions++;

      // Stop if we've exceeded maxCost (optional early termination)
      if (maxCost !== undefined && current.cost > maxCost) continue;

      // Get neighbors
      const neighbors = this.getNeighbors(current.coord);
      
      for (const neighbor of neighbors) {
        const neighborKey = `${neighbor.q},${neighbor.r}`;
        if (visited.has(neighborKey)) continue;

        const neighborTile = this.getTile(neighbor);
        if (!neighborTile || neighborTile.isPlayable === false) continue;

        const currentTile = this.getTile(current.coord);
        if (!currentTile) continue;

        // Determine movement cost based on current and neighbor tile types
        let stepCost: number;
        const currentIsOcean = currentTile.type === 'ocean';
        const neighborIsOcean = neighborTile.type === 'ocean';

        if (currentIsOcean && neighborIsOcean) {
          stepCost = 1 / 3;
        } else if (!currentIsOcean && !neighborIsOcean) {
          stepCost = 1;
        } else {
          if (!currentIsOcean && neighborIsOcean) {
            stepCost = 1; // Embark cost
          } else {
            stepCost = 1 / 3; // Ocean step before disembark
          }
        }

        const newCost = current.cost + stepCost;
        const existingCost = costs.get(neighborKey);

        if (existingCost === undefined || newCost < existingCost) {
          costs.set(neighborKey, newCost);
          heap.push({ coord: neighbor, cost: newCost }, newCost);
        }
      }
    }

    return costs;
  }

  /**
   * Get or compute cost field for a unit from a position (with caching)
   */
  private getOrComputeCostField(unit: Unit, from: HexCoord, trackMetrics?: { calls: number; expansions: number }): Map<string, number> {
    const cacheKey = `${this.aiTurnCounter}|${unit.id}|${from.q},${from.r}`;
    
    // Check cache
    const cached = this.travelCostCache.get(cacheKey);
    if (cached) {
      return cached;
    }

    // Compute and cache
    const field = this.computeCostField(unit, from, undefined, trackMetrics);
    this.travelCostCache.set(cacheKey, field);
    return field;
  }

  /**
   * Estimate travel cost (in movement points) from one hex to another
   * Uses cached cost fields when available to avoid redundant Dijkstra runs
   */
  private estimateTravelCost(unit: Unit, from: HexCoord, to: HexCoord): number {
    // If same hex, cost is 0
    if (from.q === to.q && from.r === to.r) {
      return 0;
    }

    const fromTile = this.getTile(from);
    const toTile = this.getTile(to);
    if (!fromTile || !toTile) {
      return Infinity; // Invalid tiles
    }

    // Check if tiles are playable
    if (fromTile.isPlayable === false || toTile.isPlayable === false) {
      return Infinity;
    }

    // Try to get cost from cached field (no metrics tracking here to avoid overhead)
    const field = this.getOrComputeCostField(unit, from);
    const toKey = `${to.q},${to.r}`;
    const cost = field.get(toKey);
    
    if (cost !== undefined) {
      return cost;
    }

    // If not in cache (e.g., beyond expansion limit), return high cost
    return 1000;
  }

  /**
   * Check if US has any Greenland settlements
   */
  private hasUSGreenlandSettlement(): boolean {
    return this.getUSGreenlandSettlements().length > 0;
  }

  /**
   * Get all US Greenland settlements
   */
  private getUSGreenlandSettlements(): Settlement[] {
    return Array.from(this.settlements.values()).filter(s => {
      if (s.owner !== 'usa') return false;
      const tile = this.getTile(s.coord);
      return tile && this.isGreenlandLand(tile);
    });
  }

  // Capture a settlement (city) - flips ownership and all its territory
  captureSettlement(coord: HexCoord, faction: Faction): void {
    const settlement = this.getSettlement(coord);
    if (!settlement) {
      console.log('[GameState] captureSettlement: no settlement at', coord);
      return;
    }

    // Log settlement capture event
    const ownerBefore = settlement.owner;
    const hpBefore = settlement.health;
    
    console.log('[GameState] captureSettlement: capturing settlement at', coord, 'from', ownerBefore, 'to', faction);
    
    // Find capturing unit (if any)
    const capturingUnit = this.getUnitsAt(coord).find(u => u.faction === faction);
    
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
    
    // Log capture event
    const ownerEmoji = ownerBefore === 'usa' ? '🇺🇸' : '🇩🇰';
    const newOwnerEmoji = faction === 'usa' ? '🇺🇸' : '🇩🇰';
    
    this.pushCombatEvent({
      type: 'SETTLEMENT_CAPTURED',
      turn: this.turn,
      attackerCoord: capturingUnit ? capturingUnit.coord : coord,
      defenderCoord: coord,
      settlement: {
        id: settlement.id,
        ownerBefore,
        ownerAfter: faction,
        hpBefore,
        hpAfter: settlement.health,
      },
      message: `🏰 ${ownerEmoji} Settlement captured by ${newOwnerEmoji} at (${coord.q},${coord.r})`,
    });
  }

  private captureTile(coord: HexCoord, faction: Faction): void {
    const tile = this.getTile(coord);
    if (!tile) return;
    
    // Check if there's a settlement here that can be captured
    if (tile.type === 'city') {
      const settlement = this.getSettlement(coord);
      if (settlement && settlement.owner !== faction) {
        this.captureSettlement(coord, faction);
      }
    }
    
    // Capture Greenland land tiles when units move onto them
    if (this.isGreenlandLand(tile) && tile.type !== 'city') {
      const key = `${coord.q},${coord.r}`;
      const existingTile = this.tiles.get(key);
      if (existingTile) {
        existingTile.owner = faction;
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
    // TASK A: Clear coast distance cache when map loads (will be recomputed on first use)
    this.greenlandCoastDistance = null;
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
    
    // TASK 1: Compute land extents dynamically (no hard-coded r cutoffs)
    // Find all non-ocean tiles (these define the "board")
    const landLikeTiles = mapData.tiles.filter(t => t.terrain !== 'ocean');
    const landRValues = landLikeTiles.map(t => t.r);
    const landQValues = landLikeTiles.map(t => t.q);
    const minLandR = landRValues.length > 0 ? Math.min(...landRValues) : minR;
    const maxLandR = landRValues.length > 0 ? Math.max(...landRValues) : maxR;
    const minLandQ = landQValues.length > 0 ? Math.min(...landQValues) : (mapData.tiles.length > 0 ? Math.min(...mapData.tiles.map(t => t.q)) : 0);
    const maxLandQ = landQValues.length > 0 ? Math.max(...landQValues) : (mapData.tiles.length > 0 ? Math.max(...mapData.tiles.map(t => t.q)) : 0);
    
    // Allow a small OCEAN margin around land (e.g. marginR=3, marginQ=3)
    const MARGIN_R = 3;
    const MARGIN_Q = 3;
    const OCEAN_TOP_CLAMP_R = minLandR - MARGIN_R;
    const OCEAN_BOTTOM_CLAMP_R = maxLandR + MARGIN_R;
    const OCEAN_LEFT_CLAMP_Q = minLandQ - MARGIN_Q;
    const OCEAN_RIGHT_CLAMP_Q = maxLandQ + MARGIN_Q;
    
    const debugAI = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('debugAI') === '1';
    const debugPlayable = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('debugPlayable') === '1';
    if (debugAI || debugPlayable) {
      console.log(`[GameState] loadJsonMap: Land extents: R=[${minLandR}, ${maxLandR}], Q=[${minLandQ}, ${maxLandQ}]`);
      console.log(`[GameState] loadJsonMap: Ocean clamp boundaries: R=[${OCEAN_TOP_CLAMP_R}, ${OCEAN_BOTTOM_CLAMP_R}], Q=[${OCEAN_LEFT_CLAMP_Q}, ${OCEAN_RIGHT_CLAMP_Q}]`);
    }
    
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
      // Check if coordinate is within board bounds (r cutoffs and diagonal half-planes)
      const isWithinBounds = this.isWithinBoardBounds(coord);
      const isNonPlayable = isBorderTile || !isWithinBounds;
      
      if (isNonPlayable && (debugAI || debugPlayable)) {
        if (!isWithinBounds) {
          console.log(`[GameState] loadJsonMap: Marking out-of-bounds tile (${tileData.q},${tileData.r}) as non-playable`);
        }
      }
      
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
        isPlayable: !isNonPlayable, // Mark border tiles and out-of-bounds tiles as non-playable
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
      console.log(`[GameState] loadJsonMap: Marked ${nonPlayableCount} tiles as non-playable (border + off-board)`);
      console.log(`[GameState] loadJsonMap: Created ${this.tiles.size} total tiles (${playableCount} playable, ${nonPlayableCount} non-playable)`);
      
      if (playableCount === 0) {
        throw new Error(`All tiles marked as non-playable! Non-playable: ${nonPlayableCount}, playable: ${playableCount}. Check BORDER_TOP_R_THRESHOLD (${BORDER_TOP_R_THRESHOLD}) vs actual map range (minR=${minR}, maxR=${maxR}).`);
      }
    }
    
    // TASK 1: Debug logging for Greenland land tiles
    if (debugPlayable) {
      const greenlandLandTiles = Array.from(this.tiles.values()).filter(t => 
        t.region === 'greenland' && t.type !== 'ocean'
      );
      const greenlandLandPlayable = greenlandLandTiles.filter(t => t.isPlayable !== false);
      console.log(`[GameState] loadJsonMap: Greenland land tiles: ${greenlandLandTiles.length} total, ${greenlandLandPlayable.length} playable`);
      if (greenlandLandPlayable.length > 0) {
        const sample = greenlandLandPlayable.slice(0, 5).map(t => `(${t.coord.q},${t.coord.r})`).join(', ');
        console.log(`[GameState] loadJsonMap: Sample playable Greenland land tiles: ${sample}${greenlandLandPlayable.length > 5 ? '...' : ''}`);
      }
      // Check for incorrectly marked non-playable Greenland tiles
      const greenlandNonPlayable = greenlandLandTiles.filter(t => t.isPlayable === false);
      if (greenlandNonPlayable.length > 0) {
        console.warn(`[GameState] loadJsonMap: WARNING: ${greenlandNonPlayable.length} Greenland land tiles incorrectly marked non-playable!`);
        const sample = greenlandNonPlayable.slice(0, 5).map(t => `(${t.coord.q},${t.coord.r})`).join(', ');
        console.warn(`[GameState] loadJsonMap: Sample: ${sample}${greenlandNonPlayable.length > 5 ? '...' : ''}`);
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
    
    // Greenland bounds check logging
    const params = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : new URLSearchParams();
    if (params.has('debugGreenland')) {
      // Cross product helper for half-plane test
      function cross(A: HexCoord, B: HexCoord, P: HexCoord): number {
        return (B.q - A.q) * (P.r - A.r) - (B.r - A.r) * (P.q - A.q);
      }
      
      // Get all tiles with region==='greenland'
      const allTiles = Array.from(this.tiles.values());
      const greenlandTiles = allTiles.filter(t => t.region === 'greenland');
      const totalGreenland = greenlandTiles.length;
      
      // Count r violations
      const rLow = greenlandTiles.filter(t => t.coord.r <= -22).length;
      const rHigh = greenlandTiles.filter(t => t.coord.r >= 25).length;
      
      // Define boundary lines
      const rightLineA: HexCoord = { q: 35, r: -12 };
      const rightLineB: HexCoord = { q: 17, r: 24 };
      const leftLineA: HexCoord = { q: -17, r: -24 };
      const leftLineB: HexCoord = { q: -38, r: 18 };
      
      // Pick inside point (0,0) - should be inside the board
      const insidePoint: HexCoord = { q: 0, r: 0 };
      
      // Compute inside signs
      const insideSignRight = Math.sign(cross(rightLineA, rightLineB, insidePoint));
      const insideSignLeft = Math.sign(cross(leftLineA, leftLineB, insidePoint));
      
      // Count violations
      const outsideRight = greenlandTiles.filter(t => 
        Math.sign(cross(rightLineA, rightLineB, t.coord)) !== insideSignRight
      ).length;
      
      const outsideLeft = greenlandTiles.filter(t => 
        Math.sign(cross(leftLineA, leftLineB, t.coord)) !== insideSignLeft
      ).length;
      
      console.log('[GameState] GREENLAND_BOUNDS_COUNTS', {
        totalGreenland,
        rLow,
        rHigh,
        outsideRight,
        outsideLeft
      });
    }
    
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
          const coord = { q, r };
          
          // Skip if outside board bounds (r cutoffs and diagonal half-planes)
          if (!this.isWithinBoardBounds(coord)) {
            continue;
          }
          
          const key = `${q},${r}`;
          if (!this.tiles.has(key)) {
            // Check if this is a border tile (top 3 rows) - use original input minR
            const isBorderTile = r <= oceanFillBorderThreshold;
            const isNonPlayable = isBorderTile;
            
            this.tiles.set(key, {
              coord,
              type: 'ocean',
              owner: null,
              isPlayable: !isNonPlayable, // Mark border tiles as non-playable
            });
            oceanTilesCreated++;
            
            // Only add playable tiles to mapBounds
            if (!isNonPlayable) {
              this.mapBounds.push(coord);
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
          health: unitData.type === 'army' ? 6 : 1,
          maxHealth: unitData.type === 'army' ? 6 : 1,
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
          health: 9,
          maxHealth: 9,
          // TASK A: defendersSpawnedTotal removed (defenders permanently disabled)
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
    
    // TASK A: Permanently remove all defenders on load
    const beforeCount = this.units.length;
    this.units = this.units.filter(u => {
      // TASK A: Defenders removed - only allow valid factions
      return u.faction === 'usa' || u.faction === 'denmark';
    });
    if (beforeCount !== this.units.length) {
      console.log(`[GameState] Removed ${beforeCount - this.units.length} invalid units on load (permanent defender removal)`);
    }
    
    // TASK: Debug Greenland tile accounting
    const debugGreenland = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('debugGreenland') === '1';
    if (debugGreenland) {
      this.debugGreenlandTileAccounting();
    }
    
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
        health: 6,
        maxHealth: 6,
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
        health: 6,
        maxHealth: 6,
      });
    }
  }

  endTurn(): void {
    const debugMove = typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('debugMove');
    
    // Check win conditions after USA turn ends
    const wasUSATurn = this.currentFactionTurn === 'usa' || 
                       (this.currentFactionTurn === null && this.turn % 2 === 1);
    
    // Switch to the other faction's turn
    if (this.currentFactionTurn && this.settings) {
      const aiFaction = this.getAIFaction();
      // If it was the player's turn, switch to AI
      // If it was the AI's turn, switch back to player (increment turn)
      const previousFaction = this.currentFactionTurn;
      this.currentFactionTurn = this.currentFactionTurn === this.settings.faction ? aiFaction : this.settings.faction;
      
      // Increment turn when switching from AI back to player (one full turn cycle)
      if (previousFaction === aiFaction && this.currentFactionTurn === this.settings.faction) {
    this.turn++;
      }
    } else {
      // Fallback: increment turn and use old logic
      this.turn++;
    }
    
    // Check win conditions after USA turn ends or at turn 40
    if (wasUSATurn || this.turn > GameState.MAX_TURNS) {
      this.checkWinConditions();
    }
    
    // Check for Greenland defender reinforcements when it becomes US's turn
    // This happens when the turn switches TO USA (either player or AI)
    const isNowUSTurn = this.currentFactionTurn === 'usa' || 
                        (this.currentFactionTurn === null && this.turn % 2 === 1);
    if (isNowUSTurn) {
    // TASK A: Defender reinforcements permanently disabled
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
  /**
   * Get Greenland objective tiles (targets for AI to capture/settle)
   */
  private getGreenlandObjectiveTiles(): HexCoord[] {
    const allTiles = Array.from(this.tiles.values());
    const greenlandTiles = allTiles.filter(t => this.isGreenlandLand(t));
    
    // Prioritize: coastal tiles (adjacent to ocean), then any Greenland land
    const coastal: HexCoord[] = [];
    const inland: HexCoord[] = [];
    
    for (const tile of greenlandTiles) {
      const neighbors = this.getNeighbors(tile.coord);
      const hasOceanNeighbor = neighbors.some(n => {
        const neighborTile = this.getTile(n);
        return neighborTile?.type === 'ocean';
      });
      
      if (hasOceanNeighbor) {
        coastal.push(tile.coord);
      } else {
        inland.push(tile.coord);
      }
    }
    
    // Return coastal first (strategic), then inland
    return [...coastal, ...inland];
  }

  /**
   * Choose target for US settler based on expansion phase
   */
  private chooseUSSettlerTarget(unit: Unit, greenlandObjectives: HexCoord[], playerUnits: Unit[], debugAI: boolean): HexCoord | null {
    const expansionPhase = this.getUSAExpansionPhase();
    
    if (debugAI) {
      console.log(`[AI] US Settler ${unit.id} target selection: phase=${expansionPhase}`);
    }
    
    if (expansionPhase === 'HOME_2ND_CITY') {
      // TASK 4: Phase 1: Find best US homeland settle tile (region === 'usa', not just type === 'usaHome')
      // Also ensure tiles are playable (getTile returns non-null)
      const usHomeTiles = Array.from(this.tiles.values()).filter(t => {
        if (t.region !== 'usa' || t.type === 'ocean' || t.type === 'city') return false;
        // Ensure tile is playable (getTile would return it)
        const tileCheck = this.getTile(t.coord);
        return tileCheck !== null && tileCheck.isPlayable !== false;
      });
      
      // Find valid settle locations (not occupied, not a city)
      const validSettleTiles = usHomeTiles.filter(t => {
        const unitsAtTile = this.getUnitsAt(t.coord);
        if (unitsAtTile.length > 0) return false;
        if (this.getSettlement(t.coord)) return false;
        return true;
      });
      
      if (debugAI) {
        console.log(`[AI] Phase 1: Found ${validSettleTiles.length} valid US homeland settle tiles (region='usa')`);
      }
      
      if (validSettleTiles.length > 0) {
        // Pick tile with lowest travel cost
        let bestTile: HexCoord | null = null;
        let bestCost = Infinity;
        for (const tile of validSettleTiles) {
          const cost = this.estimateTravelCost(unit, unit.coord, tile.coord);
          if (cost < bestCost) {
            bestCost = cost;
            bestTile = tile.coord;
          }
        }
        if (bestTile && debugAI) {
          console.log(`[AI]   Phase 1 target: US homeland tile (${bestTile.q},${bestTile.r}), travel cost: ${bestCost.toFixed(2)}`);
        }
        return bestTile;
      }
    } else if (expansionPhase === 'GREENLAND_BEACHHEAD') {
      // Phase 2: Find best Greenland coastal landing/settle tile
      const landingTiles = this.getCandidateLandingTiles(unit, greenlandObjectives, playerUnits);
      if (landingTiles.length > 0) {
        if (debugAI) {
          console.log(`[AI]   Phase 2 target: Greenland beachhead (${landingTiles[0].q},${landingTiles[0].r})`);
        }
        return landingTiles[0]; // Already sorted by score
      }
    } else if (expansionPhase === 'GREENLAND_RUSH' || expansionPhase === 'GREENLAND_LEAPFROG') {
      // TASK B: GREENLAND_RUSH and GREENLAND_LEAPFROG: Enforce spacing and prefer inland after beachhead
      const usGreenlandSettlements = this.getUSGreenlandSettlements();
      const n = usGreenlandSettlements.length; // Number of existing US Greenland settlements
      
      // TASK B: Get coast distance map
      const coastDistance = this.computeGreenlandCoastDistance();
      
      // Get all valid Greenland settle tiles (ensure they're playable)
      const allGreenlandTiles = Array.from(this.tiles.values()).filter(t => {
        if (t.region !== 'greenland' || t.type === 'ocean' || t.type === 'city') return false;
        // Ensure tile is playable (getTile would return it)
        const tileCheck = this.getTile(t.coord);
        return tileCheck !== null && tileCheck.isPlayable !== false;
      });
      
      const validSettleTiles = allGreenlandTiles.filter(t => {
        const unitsAtTile = this.getUnitsAt(t.coord);
        if (unitsAtTile.length > 0) return false;
        if (this.getSettlement(t.coord)) return false;
        return true;
      });
      
      if (validSettleTiles.length > 0) {
        // TASK B: Filter-first approach: enforce spacing and coast distance
        let spacingThreshold = GameState.US_MIN_GREENLAND_SPACING; // Start with preferred minimum (4)
        let coastDistThreshold = n >= GameState.US_GREENLAND_BEACHHEAD_COASTAL_LIMIT 
          ? GameState.US_MIN_COAST_DISTANCE_AFTER_BEACHHEAD 
          : 0; // After beachhead, require >=2 inland; before, allow coast
        let candidates: typeof validSettleTiles = [];
        
        // Relax thresholds until we have candidates
        while (spacingThreshold >= 1 && candidates.length === 0) {
          let coastDistRelax = coastDistThreshold;
          while (coastDistRelax >= 0 && candidates.length === 0) {
            candidates = validSettleTiles.filter(t => {
              // Spacing filter
              if (usGreenlandSettlements.length > 0) {
                let minDistToExisting = Infinity;
                for (const existing of usGreenlandSettlements) {
                  const dist = this.hexDistance(t.coord, existing.coord);
                  if (dist < minDistToExisting) {
                    minDistToExisting = dist;
                  }
                }
                if (minDistToExisting < spacingThreshold) return false;
              }
              
              // Coast distance filter (only after beachhead)
              if (n >= GameState.US_GREENLAND_BEACHHEAD_COASTAL_LIMIT) {
                const tileKey = `${t.coord.q},${t.coord.r}`;
                const coastDist = coastDistance.get(tileKey) ?? 0;
                if (coastDist < coastDistRelax) return false;
              }
              
              return true;
            });
            
            if (candidates.length === 0 && coastDistRelax > 0) {
              coastDistRelax--; // Relax coast distance threshold
            } else {
              break;
            }
          }
          
          if (candidates.length === 0) {
            spacingThreshold--; // Relax spacing threshold
          }
        }
        
        if (candidates.length === 0) {
          // Fallback: use all valid tiles if thresholds can't be met
          candidates = validSettleTiles;
          spacingThreshold = 0;
          coastDistThreshold = 0;
        }
        
        // Score remaining candidates
        const scoredTiles: Array<{ 
          coord: HexCoord; 
          score: number; 
          minDist: number; 
          travelCost: number; 
          newTilesGained: number;
          coastDist: number;
        }> = [];
        
        for (const tile of candidates) {
          // Calculate min distance to existing settlements
          let minDistToExisting = Infinity;
          if (usGreenlandSettlements.length > 0) {
            for (const existing of usGreenlandSettlements) {
              const dist = this.hexDistance(tile.coord, existing.coord);
              if (dist < minDistToExisting) {
                minDistToExisting = dist;
              }
            }
          } else {
            minDistToExisting = Infinity; // No existing settlements
          }
          
          // Travel cost from unit (prefer lower - ocean routes are faster)
          const travelCost = this.estimateTravelCost(unit, unit.coord, tile.coord);
          
          // TASK B: Get coast distance
          const tileKey = `${tile.coord.q},${tile.coord.r}`;
          const coastDist = coastDistance.get(tileKey) ?? 0;
          
          // TASK A: Calculate newTilesGained (tiles in radius-1 that would be converted and aren't already US-owned)
          let newTilesGained = 0;
          const settlementNeighbors = this.getNeighbors(tile.coord);
          const allSettlementTiles = [tile.coord, ...settlementNeighbors];
          
          for (const neighborCoord of allSettlementTiles) {
            const neighborTile = this.getTile(neighborCoord);
            // Only count if tile exists, is playable, and is land/flightPath (settlements convert these)
            if (neighborTile && neighborTile.isPlayable !== false && 
                (neighborTile.type === 'land' || neighborTile.type === 'flightPath')) {
              const owner = this.getTileOwner(neighborCoord);
              // Count tiles that are NOT already US-owned
              if (owner !== 'usa') {
                newTilesGained++;
              }
            }
          }
          
          // Score components (TASK B):
          // 1. NEW TILES GAINED (primary factor - dominates scoring)
          let score = newTilesGained * 1000;
          
          // 2. Inlandness bonus (strong preference for inland after beachhead)
          score += coastDist * 300;
          
          // 3. Spacing from existing settlements (prefer more spacing)
          score += minDistToExisting * 50;
          
          // 4. Northness (prefer lower r values = more north)
          score += (-tile.coord.r) * 2;
          
          // 5. Travel cost as tiebreaker (prefer lower - ocean routes are faster)
          score -= travelCost * 10;
          
          scoredTiles.push({ coord: tile.coord, score, minDist: minDistToExisting, travelCost, newTilesGained, coastDist });
        }
        
        // Sort by score (highest first)
        scoredTiles.sort((a, b) => b.score - a.score);
        
        if (scoredTiles.length > 0) {
          const best = scoredTiles[0];
          if (debugAI) {
            console.log(`[AI]   ${expansionPhase} target: (${best.coord.q},${best.coord.r})`);
            console.log(`[AI]     US Greenland settlements: ${n}`);
            console.log(`[AI]     spacingThreshold: ${spacingThreshold}, minDist: ${best.minDist.toFixed(1)}`);
            console.log(`[AI]     coastDistThreshold: ${coastDistThreshold}, coastDist: ${best.coastDist}`);
            console.log(`[AI]     newTilesGained: ${best.newTilesGained}, travelCost: ${best.travelCost.toFixed(2)}`);
            console.log(`[AI]     final score: ${best.score.toFixed(1)}`);
          }
          return best.coord;
        }
      }
    }
    
    // Fallback: use general Greenland objectives (by travel cost)
    if (greenlandObjectives.length > 0) {
      let bestCost = Infinity;
      let bestTarget: HexCoord | null = null;
      for (const obj of greenlandObjectives) {
        const cost = this.estimateTravelCost(unit, unit.coord, obj);
        if (cost < bestCost) {
          bestCost = cost;
          bestTarget = obj;
        }
      }
      if (bestTarget && debugAI) {
        console.log(`[AI]   Fallback target: Greenland objective (${bestTarget.q},${bestTarget.r}), travel cost: ${bestCost.toFixed(2)}`);
      }
      return bestTarget;
    }
    
    return null;
  }

  /**
   * TASK A: Compute distance to coast for all Greenland land tiles using BFS
   * Coast tiles have distance 0, inland tiles have distance 1, 2, etc.
   * Cached and recomputed only when map loads.
   */
  private computeGreenlandCoastDistance(): Map<string, number> {
    // Return cached result if available
    if (this.greenlandCoastDistance !== null) {
      return this.greenlandCoastDistance;
    }
    
    const coastDistance = new Map<string, number>();
    
    // Step 1: Identify all Greenland land tiles and coast tiles
    const greenlandLandTiles: Array<{ coord: HexCoord; tile: Tile }> = [];
    const coastTiles: HexCoord[] = [];
    
    for (const tile of this.tiles.values()) {
      if (tile.region === 'greenland' && tile.type !== 'ocean' && tile.isPlayable !== false) {
        const tileCheck = this.getTile(tile.coord);
        if (tileCheck !== null) {
          greenlandLandTiles.push({ coord: tile.coord, tile: tileCheck });
          
          // Check if this tile is adjacent to at least one ocean tile (coast tile)
          const neighbors = this.getNeighbors(tile.coord);
          const hasOceanNeighbor = neighbors.some(n => {
            const neighborTile = this.getTile(n);
            return neighborTile && neighborTile.type === 'ocean';
          });
          
          if (hasOceanNeighbor) {
            coastTiles.push(tile.coord);
            const coastKey = `${tile.coord.q},${tile.coord.r}`;
            coastDistance.set(coastKey, 0); // Coast tiles have distance 0
          }
        }
      }
    }
    
    // Step 2: BFS from all coast tiles simultaneously
    const queue: Array<{ coord: HexCoord; distance: number }> = [];
    const visited = new Set<string>();
    
    // Initialize queue with all coast tiles
    for (const coastCoord of coastTiles) {
      const coastKey = `${coastCoord.q},${coastCoord.r}`;
      queue.push({ coord: coastCoord, distance: 0 });
      visited.add(coastKey);
    }
    
    // BFS: expand from coast tiles inward
    while (queue.length > 0) {
      const { coord, distance } = queue.shift()!;
      
      // Check all neighbors
      const neighbors = this.getNeighbors(coord);
      for (const neighbor of neighbors) {
        const neighborKey = `${neighbor.q},${neighbor.r}`;
        
        // Skip if already visited
        if (visited.has(neighborKey)) continue;
        
        // Check if neighbor is a Greenland land tile
        const neighborTile = this.getTile(neighbor);
        if (!neighborTile) continue;
        if (neighborTile.region !== 'greenland' || neighborTile.type === 'ocean' || neighborTile.isPlayable === false) {
          continue;
        }
        
        // Mark as visited and set distance
        visited.add(neighborKey);
        const newDistance = distance + 1;
        coastDistance.set(neighborKey, newDistance);
        
        // Add to queue for further expansion
        queue.push({ coord: neighbor, distance: newDistance });
      }
    }
    
    // Cache the result
    this.greenlandCoastDistance = coastDistance;
    
    return coastDistance;
  }

  /**
   * Debug helper: Explain Greenland tile accounting
   * Called when ?debugGreenland=1 is in URL
   */
  private debugGreenlandTileAccounting(): void {
    console.log('[GameState] ===== GREENLAND TILE ACCOUNTING =====');
    
    // Helper: cross product for half-plane test
    // cross(ax,ay,bx,by,px,py) = (bx-ax)*(py-ay) - (by-ay)*(px-ax)
    function cross(ax: number, ay: number, bx: number, by: number, px: number, py: number): number {
      const abx = bx - ax;
      const aby = by - ay;
      const apx = px - ax;
      const apy = py - ay;
      return abx * apy - aby * apx;
    }
    
    // 1) Compute greenlandLandTiles using the same filter as isGreenlandLand()
    // Filter: tile.region==='greenland' && tile.type!=='ocean' && tile.isPlayable!==false
    const allTiles = Array.from(this.tiles.values());
    const greenlandLandTiles = allTiles.filter(t => 
      t.region === 'greenland' && t.type !== 'ocean' && t.isPlayable !== false
    );
    
    // 2) Log total
    console.log(`[GameState] Total Greenland land tiles (region='greenland' && type!='ocean' && isPlayable!==false): ${greenlandLandTiles.length}`);
    
    // 3) Breakdown by tile.type
    const typeBreakdown: Record<string, number> = {};
    for (const tile of greenlandLandTiles) {
      const type = tile.type || 'undefined';
      typeBreakdown[type] = (typeBreakdown[type] || 0) + 1;
    }
    console.log('[GameState] Breakdown by tile.type:', typeBreakdown);
    
    // 4) Bounds: minQ/maxQ/minR/maxR
    if (greenlandLandTiles.length > 0) {
      const qValues = greenlandLandTiles.map(t => t.coord.q);
      const rValues = greenlandLandTiles.map(t => t.coord.r);
      const minQ = Math.min(...qValues);
      const maxQ = Math.max(...qValues);
      const minR = Math.min(...rValues);
      const maxR = Math.max(...rValues);
      console.log('[GameState] Bounds:', { minQ, maxQ, minR, maxR });
    }
    
    // 5) Sample 10 coords (q, r, type, isPlayable)
    const sampleSize = Math.min(10, greenlandLandTiles.length);
    const samples = greenlandLandTiles.slice(0, sampleSize).map(t => ({
      q: t.coord.q,
      r: t.coord.r,
      type: t.type,
      isPlayable: t.isPlayable,
      region: t.region
    }));
    console.log(`[GameState] Sample ${sampleSize} tiles:`, samples);
    
    // 6) Also log how many tiles have region==='greenland' regardless of type/playable
    const allGreenlandTiles = allTiles.filter(t => t.region === 'greenland');
    console.log(`[GameState] Total tiles with region='greenland' (any type, any playable): ${allGreenlandTiles.length}`);
    
    // 7) Min/max q,r for allGreenland
    if (allGreenlandTiles.length > 0) {
      const allQValues = allGreenlandTiles.map(t => t.coord.q);
      const allRValues = allGreenlandTiles.map(t => t.coord.r);
      const allMinQ = Math.min(...allQValues);
      const allMaxQ = Math.max(...allQValues);
      const allMinR = Math.min(...allRValues);
      const allMaxR = Math.max(...allRValues);
      console.log('[GameState] All Greenland tiles bounds:', { minQ: allMinQ, maxQ: allMaxQ, minR: allMinR, maxR: allMaxR });
    }
    
    // Breakdown of all Greenland tiles by type
    const allGreenlandTypeBreakdown: Record<string, number> = {};
    for (const tile of allGreenlandTiles) {
      const type = tile.type || 'undefined';
      allGreenlandTypeBreakdown[type] = (allGreenlandTypeBreakdown[type] || 0) + 1;
    }
    console.log('[GameState] All Greenland tiles breakdown by type:', allGreenlandTypeBreakdown);
    
    // Breakdown of all Greenland tiles by isPlayable
    const playableBreakdown = {
      playable: allGreenlandTiles.filter(t => t.isPlayable !== false).length,
      nonPlayable: allGreenlandTiles.filter(t => t.isPlayable === false).length,
      undefined: allGreenlandTiles.filter(t => t.isPlayable === undefined).length
    };
    console.log('[GameState] All Greenland tiles breakdown by isPlayable:', playableBreakdown);
    
    // 8) Check for bounds violations
    console.log('[GameState] ===== BOUNDS VIOLATIONS CHECK =====');
    
    // Define boundary lines
    // Right line: A=(35,-12), B=(17,24)
    const rightLineA = { q: 35, r: -12 };
    const rightLineB = { q: 17, r: 24 };
    
    // Left line: A=(-17,-24), B=(-38,18)
    const leftLineA = { q: -17, r: -24 };
    const leftLineB = { q: -38, r: 18 };
    
    // Determine which side is "inside" by testing a known inside point
    // Use centroid of all playable land tiles as reference
    const playableLandTiles = allTiles.filter(t => 
      t.type !== 'ocean' && t.isPlayable !== false
    );
    let insidePoint = { q: 0, r: 0 }; // Default fallback
    if (playableLandTiles.length > 0) {
      const sumQ = playableLandTiles.reduce((sum, t) => sum + t.coord.q, 0);
      const sumR = playableLandTiles.reduce((sum, t) => sum + t.coord.r, 0);
      insidePoint = { q: Math.round(sumQ / playableLandTiles.length), r: Math.round(sumR / playableLandTiles.length) };
    }
    
    // Compute inside signs for each line
    const insideRightSign = Math.sign(cross(
      rightLineA.q, rightLineA.r,
      rightLineB.q, rightLineB.r,
      insidePoint.q, insidePoint.r
    ));
    const insideLeftSign = Math.sign(cross(
      leftLineA.q, leftLineA.r,
      leftLineB.q, leftLineB.r,
      insidePoint.q, insidePoint.r
    ));
    
    console.log(`[GameState] Inside point (centroid of playable land): (${insidePoint.q},${insidePoint.r})`);
    console.log(`[GameState] Inside signs: rightLine=${insideRightSign}, leftLine=${insideLeftSign}`);
    
    // Check violations
    const violations = {
      rLow: [] as Array<{ q: number; r: number; type: string; isPlayable: boolean | undefined }>,
      rHigh: [] as Array<{ q: number; r: number; type: string; isPlayable: boolean | undefined }>,
      outsideRight: [] as Array<{ q: number; r: number; type: string; isPlayable: boolean | undefined }>,
      outsideLeft: [] as Array<{ q: number; r: number; type: string; isPlayable: boolean | undefined }>
    };
    
    for (const tile of allGreenlandTiles) {
      const coord = tile.coord;
      
      // Check r <= -22
      if (coord.r <= -22) {
        violations.rLow.push({ q: coord.q, r: coord.r, type: tile.type || 'undefined', isPlayable: tile.isPlayable });
      }
      
      // Check r >= 25
      if (coord.r >= 25) {
        violations.rHigh.push({ q: coord.q, r: coord.r, type: tile.type || 'undefined', isPlayable: tile.isPlayable });
      }
      
      // Check outside right line
      const rightCross = cross(
        rightLineA.q, rightLineA.r,
        rightLineB.q, rightLineB.r,
        coord.q, coord.r
      );
      if (Math.sign(rightCross) !== insideRightSign) {
        violations.outsideRight.push({ q: coord.q, r: coord.r, type: tile.type || 'undefined', isPlayable: tile.isPlayable });
      }
      
      // Check outside left line
      const leftCross = cross(
        leftLineA.q, leftLineA.r,
        leftLineB.q, leftLineB.r,
        coord.q, coord.r
      );
      if (Math.sign(leftCross) !== insideLeftSign) {
        violations.outsideLeft.push({ q: coord.q, r: coord.r, type: tile.type || 'undefined', isPlayable: tile.isPlayable });
      }
    }
    
    // Log violation counts
    console.log(`[GameState] Violations - r <= -22: ${violations.rLow.length}`);
    console.log(`[GameState] Violations - r >= 25: ${violations.rHigh.length}`);
    console.log(`[GameState] Violations - outside right line (${rightLineA.q},${rightLineA.r})->(${rightLineB.q},${rightLineB.r}): ${violations.outsideRight.length}`);
    console.log(`[GameState] Violations - outside left line (${leftLineA.q},${leftLineA.r})->(${leftLineB.q},${leftLineB.r}): ${violations.outsideLeft.length}`);
    
    // Log sample coordinates for each violation type (first 20)
    const sampleCount = 20;
    if (violations.rLow.length > 0) {
      console.log(`[GameState] Sample r <= -22 violations (first ${Math.min(sampleCount, violations.rLow.length)}):`, 
        violations.rLow.slice(0, sampleCount));
    }
    if (violations.rHigh.length > 0) {
      console.log(`[GameState] Sample r >= 25 violations (first ${Math.min(sampleCount, violations.rHigh.length)}):`, 
        violations.rHigh.slice(0, sampleCount));
    }
    if (violations.outsideRight.length > 0) {
      console.log(`[GameState] Sample outside right line violations (first ${Math.min(sampleCount, violations.outsideRight.length)}):`, 
        violations.outsideRight.slice(0, sampleCount));
    }
    if (violations.outsideLeft.length > 0) {
      console.log(`[GameState] Sample outside left line violations (first ${Math.min(sampleCount, violations.outsideLeft.length)}):`, 
        violations.outsideLeft.slice(0, sampleCount));
    }
    
    console.log('[GameState] ===== END BOUNDS VIOLATIONS CHECK =====');
    console.log('[GameState] ===== END GREENLAND TILE ACCOUNTING =====');
  }

  /**
   * Get candidate landing tiles for naval units approaching Greenland
   * Returns coastal Greenland tiles that are:
   * - Water-adjacent (can disembark)
   * - Not currently occupied
   * - Not immediately surrounded/blocked by enemies
   * - Further from defender concentrations
   * OPTIMIZED: Early filtering to reduce iterations
   */
  private getCandidateLandingTiles(unit: Unit, _greenlandObjectives: HexCoord[], enemyUnits: Unit[]): HexCoord[] {
    // TASK 4: Early filtering - only iterate playable Greenland land tiles
    const greenlandCoastal: Tile[] = [];
    for (const t of this.tiles.values()) {
      // Early filter 1: Must be playable
      const tileCheck = this.getTile(t.coord);
      if (!tileCheck || tileCheck.isPlayable === false) continue;
      
      // Early filter 2: Must be Greenland land (not ocean)
      if (!this.isGreenlandLand(t) || t.type === 'ocean') continue;
      
      // Early filter 3: Must be coastal (adjacent to ocean)
      const neighbors = this.getNeighbors(t.coord);
      const hasOcean = neighbors.some(n => {
        const neighborTile = this.getTile(n);
        return neighborTile?.type === 'ocean';
      });
      if (!hasOcean) continue;
      
      greenlandCoastal.push(t);
    }
    
    // Score each candidate landing tile
    const candidates: Array<{ coord: HexCoord; score: number }> = [];
    
    for (const tile of greenlandCoastal) {
      let score = 0;
      
      // Check if occupied
      const unitsAtTile = this.getUnitsAt(tile.coord);
      if (unitsAtTile.length > 0) {
        continue; // Skip occupied tiles
      }
      
      // Check if settlement exists
      if (this.getSettlement(tile.coord)) {
        continue; // Skip tiles with settlements
      }
      
      // Use cached cost field for travel cost
      const costField = this.getOrComputeCostField(unit, unit.coord);
      const tileKey = `${tile.coord.q},${tile.coord.r}`;
      const travelCostFromUnit = costField.get(tileKey) ?? 1000;
      score -= travelCostFromUnit * 5;
      
      // Distance from enemies (further = better)
      let minEnemyDist = Infinity;
      for (const enemy of enemyUnits) {
        const dist = this.hexDistance(tile.coord, enemy.coord);
        if (dist < minEnemyDist) {
          minEnemyDist = dist;
        }
      }
      if (minEnemyDist < Infinity) {
        score += minEnemyDist * 20; // Prefer landing sites far from enemies
      }
      
      // Check if adjacent tiles are free (important for disembark)
      const neighbors = this.getNeighbors(tile.coord);
      let freeNeighbors = 0;
      for (const neighbor of neighbors) {
        const neighborTile = this.getTile(neighbor);
        if (neighborTile && neighborTile.type !== 'ocean') {
          const unitsAtNeighbor = this.getUnitsAt(neighbor);
          if (unitsAtNeighbor.length === 0 && !this.getSettlement(neighbor)) {
            freeNeighbors++;
          }
        }
      }
      score += freeNeighbors * 30; // Bonus for free adjacent tiles
      
      // Penalty if enemies are adjacent (blocked landing)
      const adjacentEnemies = enemyUnits.filter(e => {
        const dist = this.hexDistance(tile.coord, e.coord);
        return dist <= 1;
      });
      score -= adjacentEnemies.length * 100;
      
      if (score > -1000) { // Only include viable candidates
        candidates.push({ coord: tile.coord, score });
      }
    }
    
    // Sort by score (highest first) and return coords
    candidates.sort((a, b) => b.score - a.score);
    return candidates.map(c => c.coord);
  }

  /**
   * Check if a unit is stuck (not making progress toward target)
   */
  private checkUnitStuck(unit: Unit, target: HexCoord | null): boolean {
    if (!target) return false;
    
    const tracking = this.aiUnitTracking.get(unit.id);
    if (!tracking) return false;
    
    // Check if position changed
    const positionChanged = unit.coord.q !== tracking.lastPosition.q || 
                           unit.coord.r !== tracking.lastPosition.r;
    
    if (!positionChanged) {
      // Unit didn't move - increment stuck counter
      return tracking.turnsWithoutProgress >= GameState.AI_STUCK_THRESHOLD;
    }
    
    // Check if travel cost to target improved
    const currentCost = this.estimateTravelCost(unit, unit.coord, target);
    const lastCost = tracking.lastCostToTarget;
    
    if (lastCost !== null && currentCost >= lastCost) {
      // Cost didn't improve - increment stuck counter
      return tracking.turnsWithoutProgress >= GameState.AI_STUCK_THRESHOLD;
    }
    
    return false; // Unit is making progress
  }

  /**
   * Update unit tracking after a turn
   */
  private updateUnitTracking(unit: Unit, target: HexCoord | null): void {
    const debugAI = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('debugAI') === '1';
    const tracking = this.aiUnitTracking.get(unit.id);
    const positionChanged = !tracking || 
                           unit.coord.q !== tracking.lastPosition.q || 
                           unit.coord.r !== tracking.lastPosition.r;
    
    if (!tracking) {
      // Initialize tracking
      this.aiUnitTracking.set(unit.id, {
        lastPosition: { ...unit.coord },
        prevPosition: null,
        turnsWithoutProgress: 0,
        currentTarget: target,
        lastCostToTarget: target ? this.estimateTravelCost(unit, unit.coord, target) : null,
      });
      return;
    }
    
    // Check for ping-pong oscillation: unit returned to prevPosition (A→B→A)
    const isPingPong = tracking.prevPosition !== null &&
                       unit.coord.q === tracking.prevPosition.q &&
                       unit.coord.r === tracking.prevPosition.r;
    
    if (isPingPong && debugAI) {
      console.log(`[AI] Ping-pong detected for ${unit.id}: returned to prevPosition (${unit.coord.q},${unit.coord.r}) from lastPosition (${tracking.lastPosition.q},${tracking.lastPosition.r})`);
    }
    
    // Update position: prevPosition = lastPosition, lastPosition = current
    const newTracking = {
      lastPosition: { ...unit.coord },
      prevPosition: { ...tracking.lastPosition }, // Save previous position
      turnsWithoutProgress: tracking.turnsWithoutProgress,
      currentTarget: target,
      lastCostToTarget: target ? this.estimateTravelCost(unit, unit.coord, target) : null,
    };
    
    // Check if progress was made
    if (!positionChanged) {
      // Unit didn't move
      newTracking.turnsWithoutProgress = tracking.turnsWithoutProgress + 1;
    } else if (isPingPong) {
      // Ping-pong oscillation detected: treat as no progress
      newTracking.turnsWithoutProgress = tracking.turnsWithoutProgress + 1;
      if (debugAI) {
        console.log(`[AI] Ping-pong treated as no progress for ${unit.id}, turnsWithoutProgress=${newTracking.turnsWithoutProgress}`);
      }
    } else if (target && tracking.lastCostToTarget !== null) {
      const currentCost = this.estimateTravelCost(unit, unit.coord, target);
      if (currentCost >= tracking.lastCostToTarget) {
        // Cost didn't improve
        newTracking.turnsWithoutProgress = tracking.turnsWithoutProgress + 1;
      } else {
        // Progress made - reset counter
        newTracking.turnsWithoutProgress = 0;
      }
    } else {
      // No target or first move - reset counter
      newTracking.turnsWithoutProgress = 0;
    }
    
    this.aiUnitTracking.set(unit.id, newTracking);
  }

  /**
   * Replan target for a stuck unit
   */
  private replanUnitTarget(unit: Unit, greenlandObjectives: HexCoord[], enemyUnits: Unit[], _aiFaction: Faction): HexCoord | null {
    const debugAI = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('debugAI') === '1';
    const tracking = this.aiUnitTracking.get(unit.id);
    const oldTarget = tracking?.currentTarget;
    
    if (debugAI) {
      console.log(`[AI] Replanning target for stuck unit ${unit.id} (${unit.type})`);
      if (oldTarget) {
        console.log(`[AI]   Old target: (${oldTarget.q},${oldTarget.r}), turns stuck: ${tracking?.turnsWithoutProgress || 0}`);
      }
    }
    
    // For settlers: try alternative landing sites (prefer different coastline segment, far from stuck area)
    if (unit.type === 'settler') {
      // Filter for Greenland-only objectives if US is committed
      let candidateObjectives = greenlandObjectives;
      if (unit.faction === 'usa' && this.hasUSGreenlandSettlement()) {
        candidateObjectives = greenlandObjectives.filter(obj => {
          const tile = this.getTile(obj);
          return tile && this.isGreenlandLand(tile);
        });
      }
      
      const landingTiles = this.getCandidateLandingTiles(unit, candidateObjectives, enemyUnits);
      
      if (landingTiles.length > 0) {
        // Pick best landing tile (different from old target, far from current position, different coastline)
        let bestTile: HexCoord | null = null;
        let bestScore = -Infinity;
        
        for (const tile of landingTiles) {
          let score = 0;
          
          // Travel cost from unit (prefer lower cost)
          const travelCost = this.estimateTravelCost(unit, unit.coord, tile);
          score -= travelCost * 20; // Prefer lower travel cost
          
          // Distance from enemies (prefer further) - keep hex distance for enemy proximity
          let minEnemyDist = Infinity;
          for (const enemy of enemyUnits) {
            const dist = this.hexDistance(tile, enemy.coord);
            if (dist < minEnemyDist) {
              minEnemyDist = dist;
            }
          }
          score += minEnemyDist * 30;
          
          // Strongly avoid old target
          if (oldTarget && tile.q === oldTarget.q && tile.r === oldTarget.r) {
            score -= 200; // Heavy penalty for same target
          }
          
          // Prefer targets far from current position (avoid nearby oscillation)
          const distFromCurrent = this.hexDistance(unit.coord, tile);
          if (distFromCurrent <= 2) {
            score -= 100; // Penalty for targets too close to current position
          } else {
            score += distFromCurrent * 5; // Bonus for targets further away
          }
          
          // Prefer different coastline segment (if on Greenland)
          const currentTile = this.getTile(unit.coord);
          if (currentTile && this.isGreenlandLand(currentTile)) {
            // Check if this is a different coastal area (rough heuristic: different q/r quadrant)
            const currentQuadrant = Math.floor(unit.coord.q / 10) * 10 + Math.floor(unit.coord.r / 10) * 10;
            const tileQuadrant = Math.floor(tile.q / 10) * 10 + Math.floor(tile.r / 10) * 10;
            if (tileQuadrant !== currentQuadrant) {
              score += 50; // Bonus for different coastline segment
            }
          }
          
          if (score > bestScore) {
            bestScore = score;
            bestTile = tile;
          }
        }
        
        if (bestTile) {
          if (debugAI) {
            console.log(`[AI]   New target: (${bestTile.q},${bestTile.r}) - alternative landing site (score=${bestScore.toFixed(1)})`);
          }
          // Reset tracking
          const existingTracking = this.aiUnitTracking.get(unit.id);
          this.aiUnitTracking.set(unit.id, {
            lastPosition: { ...unit.coord },
            prevPosition: existingTracking?.lastPosition || null,
            turnsWithoutProgress: 0,
            currentTarget: bestTile,
            lastCostToTarget: this.estimateTravelCost(unit, unit.coord, bestTile),
          });
          return bestTile;
        }
      }
    } else if (unit.type === 'army') {
      // For armies: stop targeting Greenland objective tiles, instead:
      // a) Escort nearest US settler (stay within 2 tiles)
      // b) Target nearest enemy/defender that blocks settlers
      // c) Stage near next US settle target
      
      if (unit.faction === 'usa') {
        // Find nearest US settler
        const usSettlers = this.units.filter(u => u.faction === 'usa' && u.type === 'settler' && u.health > 0);
        if (usSettlers.length > 0) {
          let nearestSettler: Unit | null = null;
          let nearestDist = Infinity;
          for (const settler of usSettlers) {
            const dist = this.hexDistance(unit.coord, settler.coord);
            if (dist < nearestDist) {
              nearestDist = dist;
              nearestSettler = settler;
            }
          }
          
          if (nearestSettler && nearestDist <= 8) {
            // Escort settler: target a tile within 2 hexes of settler
            const settlerNeighbors = this.getNeighbors(nearestSettler.coord);
            const validEscortTiles = settlerNeighbors.filter(n => {
              const tile = this.getTile(n);
              if (!tile || tile.isPlayable === false) return false;
              const unitsAtTile = this.getUnitsAt(n);
              return unitsAtTile.length === 0 && !this.getSettlement(n);
            });
            
            if (validEscortTiles.length > 0) {
              // Pick closest valid escort tile
              let bestEscortTile: HexCoord | null = null;
              let bestEscortDist = Infinity;
              for (const escortTile of validEscortTiles) {
                const dist = this.hexDistance(unit.coord, escortTile);
                if (dist < bestEscortDist) {
                  bestEscortDist = dist;
                  bestEscortTile = escortTile;
                }
              }
              
              if (bestEscortTile) {
                if (debugAI) {
                  console.log(`[AI]   New target: (${bestEscortTile.q},${bestEscortTile.r}) - escorting settler at (${nearestSettler.coord.q},${nearestSettler.coord.r})`);
                }
                const existingTracking = this.aiUnitTracking.get(unit.id);
                this.aiUnitTracking.set(unit.id, {
                  lastPosition: { ...unit.coord },
                  prevPosition: existingTracking?.lastPosition || null,
                  turnsWithoutProgress: 0,
                  currentTarget: bestEscortTile,
                  lastCostToTarget: this.estimateTravelCost(unit, unit.coord, bestEscortTile),
                });
                return bestEscortTile;
              }
            }
          }
        }
        
        // b) Target nearest enemy/defender that blocks settlers
        const usSettlers2 = this.units.filter(u => u.faction === 'usa' && u.type === 'settler' && u.health > 0);
        const blockingEnemies = enemyUnits.filter(e => {
          // Find if any settler is trying to reach Greenland and this enemy is in the way
          const settlerNearby = usSettlers2.some(s => {
            const dist = this.hexDistance(s.coord, e.coord);
            return dist <= 5; // Within range
          });
          return settlerNearby;
        });
        
        if (blockingEnemies.length > 0) {
          // Target nearest blocking enemy
          let nearestEnemy: Unit | null = null;
          let nearestEnemyDist = Infinity;
          for (const enemy of blockingEnemies) {
            const dist = this.hexDistance(unit.coord, enemy.coord);
            if (dist < nearestEnemyDist) {
              nearestEnemyDist = dist;
              nearestEnemy = enemy;
            }
          }
          
          if (nearestEnemy) {
            // Target a tile adjacent to the enemy (for attack)
            const enemyNeighbors = this.getNeighbors(nearestEnemy.coord);
            const validAttackTiles = enemyNeighbors.filter(n => {
              const tile = this.getTile(n);
              if (!tile || tile.isPlayable === false) return false;
              const unitsAtTile = this.getUnitsAt(n);
              return unitsAtTile.length === 0 && !this.getSettlement(n);
            });
            
            if (validAttackTiles.length > 0) {
              // Pick closest valid attack tile
              let bestAttackTile: HexCoord | null = null;
              let bestAttackDist = Infinity;
              for (const attackTile of validAttackTiles) {
                const dist = this.hexDistance(unit.coord, attackTile);
                if (dist < bestAttackDist) {
                  bestAttackDist = dist;
                  bestAttackTile = attackTile;
                }
              }
              
              if (bestAttackTile) {
                if (debugAI) {
                  console.log(`[AI]   New target: (${bestAttackTile.q},${bestAttackTile.r}) - targeting blocker at (${nearestEnemy.coord.q},${nearestEnemy.coord.r})`);
                }
                const existingTracking2 = this.aiUnitTracking.get(unit.id);
                this.aiUnitTracking.set(unit.id, {
                  lastPosition: { ...unit.coord },
                  prevPosition: existingTracking2?.lastPosition || null,
                  turnsWithoutProgress: 0,
                  currentTarget: bestAttackTile,
                  lastCostToTarget: this.estimateTravelCost(unit, unit.coord, bestAttackTile),
                });
                return bestAttackTile;
              }
            }
          }
        }
        
        // c) Stage near next US settle target (if we can find one)
        const usSettlers3 = this.units.filter(u => u.faction === 'usa' && u.type === 'settler' && u.health > 0);
        if (usSettlers3.length > 0) {
          // Find settler's target
          for (const settler of usSettlers3) {
            const settlerTracking = this.aiUnitTracking.get(settler.id);
            const settlerTarget = settlerTracking?.currentTarget;
            if (settlerTarget) {
              // Stage near settler's target (within 3 hexes)
              const stagingNeighbors = this.getNeighbors(settlerTarget);
              const validStagingTiles: HexCoord[] = [];
              for (const neighbor of stagingNeighbors) {
                const tile = this.getTile(neighbor);
                if (!tile || tile.isPlayable === false) continue;
                const unitsAtTile = this.getUnitsAt(neighbor);
                if (unitsAtTile.length === 0 && !this.getSettlement(neighbor)) {
                  validStagingTiles.push(neighbor);
                }
              }
              
              if (validStagingTiles.length > 0) {
                // Pick closest valid staging tile
                let bestStagingTile: HexCoord | null = null;
                let bestStagingDist = Infinity;
                for (const stagingTile of validStagingTiles) {
                  const dist = this.hexDistance(unit.coord, stagingTile);
                  if (dist < bestStagingDist) {
                    bestStagingDist = dist;
                    bestStagingTile = stagingTile;
                  }
                }
                
                if (bestStagingTile) {
                  if (debugAI) {
                    console.log(`[AI]   New target: (${bestStagingTile.q},${bestStagingTile.r}) - staging near settler target (${settlerTarget.q},${settlerTarget.r})`);
                  }
                  const existingTracking3 = this.aiUnitTracking.get(unit.id);
                  this.aiUnitTracking.set(unit.id, {
                    lastPosition: { ...unit.coord },
                    prevPosition: existingTracking3?.lastPosition || null,
                    turnsWithoutProgress: 0,
                    currentTarget: bestStagingTile,
                    lastCostToTarget: this.estimateTravelCost(unit, unit.coord, bestStagingTile),
                  });
                  return bestStagingTile;
                }
              }
            }
          }
        }
      }
    }
    
    // Fallback: pick a different Greenland objective
    if (greenlandObjectives.length > 0) {
      // Filter out old target and pick a different one
      const alternatives = greenlandObjectives.filter(obj => 
        !oldTarget || obj.q !== oldTarget.q || obj.r !== oldTarget.r
      );
      
      if (alternatives.length > 0) {
        // Pick alternative with lowest travel cost
        let bestAlt: HexCoord | null = null;
        let bestCost = Infinity;
        
        for (const alt of alternatives) {
          const cost = this.estimateTravelCost(unit, unit.coord, alt);
          if (cost < bestCost) {
            bestCost = cost;
            bestAlt = alt;
          }
        }
        
        if (bestAlt) {
          if (debugAI) {
            console.log(`[AI]   New target: (${bestAlt.q},${bestAlt.r}) - alternative Greenland objective`);
          }
          // Reset tracking
          const existingTracking4 = this.aiUnitTracking.get(unit.id);
          this.aiUnitTracking.set(unit.id, {
            lastPosition: { ...unit.coord },
            prevPosition: existingTracking4?.lastPosition || null,
            turnsWithoutProgress: 0,
            currentTarget: bestAlt,
            lastCostToTarget: this.estimateTravelCost(unit, unit.coord, bestAlt),
          });
          return bestAlt;
        }
      }
      
      // If no alternatives, just pick a random one (desperate)
      const randomTarget = greenlandObjectives[Math.floor(this.seededRandom() * greenlandObjectives.length)];
      if (debugAI) {
        console.log(`[AI]   New target: (${randomTarget.q},${randomTarget.r}) - random fallback`);
      }
      const existingTracking5 = this.aiUnitTracking.get(unit.id);
      this.aiUnitTracking.set(unit.id, {
        lastPosition: { ...unit.coord },
        prevPosition: existingTracking5?.lastPosition || null,
        turnsWithoutProgress: 0,
        currentTarget: randomTarget,
        lastCostToTarget: this.estimateTravelCost(unit, unit.coord, randomTarget),
      });
      return randomTarget;
    }
    
    if (debugAI) {
      console.log(`[AI]   No replan target found for unit ${unit.id}`);
    }
    return null;
  }

  /**
   * Score an attack action
   */
  private scoreAttack(unit: Unit, target: Unit): number {
    let score = 0;
    
    // TASK A: Calculate expected damage (defenders removed)
    const attackerStrength = unit.type === 'army' ? 10 : 5; // Army: 10, Settler: 5
    
    const expectedDamage = Math.max(2, Math.min(10, Math.round(12 * attackerStrength / (attackerStrength + 10))));
    const expectedRetaliation = Math.max(1, Math.min(8, Math.round(8 * 10 / (attackerStrength + 10))));
    
    score += GameState.AI_ATTACK_DAMAGE_WEIGHT * expectedDamage;
    score -= GameState.AI_ATTACK_DAMAGE_WEIGHT * expectedRetaliation * 0.5; // Penalty for taking damage
    
    // Huge bonus for killing
    if (target.health <= expectedDamage) {
      score += GameState.AI_ATTACK_KILL_BONUS;
    }
    
    // Bonus for attacking settlers (high value targets)
    if (target.type === 'settler') {
      score += 200;
    }
    
    // Bonus for attacking units on ocean (naval combat)
    const targetTile = this.getTile(target.coord);
    if (targetTile?.type === 'ocean') {
      score += GameState.AI_INTERCEPT_WEIGHT;
    }
    
    return score;
  }

  /**
   * Score a move action
   */
  private scoreMove(unit: Unit, dest: HexCoord, greenlandObjectives: HexCoord[], playerUnits: Unit[], target: HexCoord | null = null): number {
    let score = 0;
    const destTile = this.getTile(dest);
    if (!destTile) return -1000; // Invalid move
    
    // Anti-ping-pong penalty: penalize moving back to last position
    const tracking = this.aiUnitTracking.get(unit.id);
    if (tracking && tracking.lastPosition) {
      const isReturningToLastPosition = dest.q === tracking.lastPosition.q && dest.r === tracking.lastPosition.r;
      if (isReturningToLastPosition) {
        // Only apply penalty if this move does NOT reduce travel cost to target
        let shouldPenalize = true;
        if (target && tracking.lastCostToTarget !== null) {
          const destCostToTarget = this.estimateTravelCost(unit, dest, target);
          if (destCostToTarget < tracking.lastCostToTarget) {
            // Legitimate backtracking that improves cost - don't penalize
            shouldPenalize = false;
          }
        }
        
        if (shouldPenalize) {
          const penalty = unit.type === 'settler' 
            ? GameState.AI_PING_PONG_PENALTY_SETTLER 
            : GameState.AI_PING_PONG_PENALTY_ARMY;
          score += penalty;
          
          const debugAI = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('debugAI') === '1';
          if (debugAI) {
            console.log(`[AI] Reverse-move penalty applied to ${unit.id}: moving back to last position (${dest.q},${dest.r}), penalty=${penalty}`);
          }
        }
      }
    }
    
    // Check if tile is blocked/occupied
    const unitsAtDest = this.getUnitsAt(dest);
    if (unitsAtDest.length > 0) {
      // Check if it's a friendly unit (can't stack)
      const friendlyUnit = unitsAtDest.find(u => u.faction === unit.faction);
      if (friendlyUnit) {
        return GameState.AI_BLOCKED_TILE_PENALTY; // Blocked by friendly unit
      }
    }
    
    // Check if settlement exists (can't move onto city)
    if (this.getSettlement(dest)) {
      const settlement = this.getSettlement(dest);
      if (settlement && settlement.owner !== unit.faction) {
        return GameState.AI_BLOCKED_TILE_PENALTY; // Blocked by enemy settlement
      }
    }
    
    // Travel cost to target (if specified) or Greenland (general)
    if (target) {
      const costToTarget = this.estimateTravelCost(unit, dest, target);
      score += GameState.AI_DIST_TO_GREENLAND_WEIGHT * costToTarget;
    } else {
      // Travel cost to Greenland (lower = better)
      let minCostToGreenland = Infinity;
      for (const obj of greenlandObjectives) {
        const cost = this.estimateTravelCost(unit, dest, obj);
        if (cost < minCostToGreenland) {
          minCostToGreenland = cost;
        }
      }
      score += GameState.AI_DIST_TO_GREENLAND_WEIGHT * minCostToGreenland;
    }
    
    // TASK 2: Add progress bonus for armies (make them advance instead of waiting)
    if (unit.type === 'army') {
      // Compute current and destination cost to target (or closest Greenland objective)
      const currentCostToTarget = target
        ? this.estimateTravelCost(unit, unit.coord, target)
        : (greenlandObjectives.length > 0
          ? Math.min(...greenlandObjectives.map(obj => this.estimateTravelCost(unit, unit.coord, obj)))
          : Infinity);
      const destCostToTarget = target
        ? this.estimateTravelCost(unit, dest, target)
        : (greenlandObjectives.length > 0
          ? Math.min(...greenlandObjectives.map(obj => this.estimateTravelCost(unit, dest, obj)))
          : Infinity);
      
      if (destCostToTarget < currentCostToTarget) {
        // Making progress toward target - add bonus to encourage movement
        score += 200;
        
        const debugAI = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('debugAI') === '1';
        if (debugAI) {
          console.log(`[AI] Army ${unit.id} progress bonus: currentCost=${currentCostToTarget.toFixed(2)}, destCost=${destCostToTarget.toFixed(2)}, bonus=+200`);
        }
      }
    }
    
    // For settlers: prioritize moving toward Greenland much more heavily
    if (unit.type === 'settler') {
      // Settlers should be very focused on reaching Greenland
      // Use travel cost instead of distance
      const currentCost = target 
        ? this.estimateTravelCost(unit, unit.coord, target)
        : (greenlandObjectives.length > 0
          ? Math.min(...greenlandObjectives.map(obj => this.estimateTravelCost(unit, unit.coord, obj)))
          : Infinity);
      const destCost = target
        ? this.estimateTravelCost(unit, dest, target)
        : (greenlandObjectives.length > 0
          ? Math.min(...greenlandObjectives.map(obj => this.estimateTravelCost(unit, dest, obj)))
          : Infinity);
      
      if (destCost < currentCost) {
        // Getting closer to target/Greenland (lower cost) - big bonus
        score += 300;
      }
      
      // US Greenland commitment: after first Greenland settlement, penalize moves away from Greenland
      if (unit.faction === 'usa' && this.hasUSGreenlandSettlement()) {
        // Check if this move increases travel cost to Greenland objectives
        const currentGreenlandCost = greenlandObjectives.length > 0
          ? Math.min(...greenlandObjectives.map(obj => this.estimateTravelCost(unit, unit.coord, obj)))
          : Infinity;
        const destGreenlandCost = greenlandObjectives.length > 0
          ? Math.min(...greenlandObjectives.map(obj => this.estimateTravelCost(unit, dest, obj)))
          : Infinity;
        
        if (destGreenlandCost > currentGreenlandCost) {
          // Moving away from Greenland - heavy penalty unless it's required for embark
          const destTile = this.getTile(dest);
          if (destTile?.type !== 'ocean') {
            // Not embarking - this is bad
            score -= 500;
          } else {
            // Embarking - might be necessary, but still penalize if it increases Greenland cost significantly
            score -= (destGreenlandCost - currentGreenlandCost) * 50;
          }
        }
      }
      // Don't threaten player units as settlers (they can't attack)
      // But still apply safety penalty
    } else {
      // Threaten player units (move closer to them) - only for armies
      for (const playerUnit of playerUnits) {
        const dist = this.hexDistance(dest, playerUnit.coord);
        score += GameState.AI_THREATEN_PLAYER_WEIGHT / (dist + 1); // Closer = higher score
      }
    }
    
    // Safety check: penalty for moving into danger
    // For settlers, reduce the penalty (they need to move even if risky)
    const nearbyEnemies = playerUnits.filter(u => {
      const dist = this.hexDistance(dest, u.coord);
      return dist <= 2; // Within attack range
    });
    if (nearbyEnemies.length > 0) {
      if (unit.type === 'army') {
        score += GameState.AI_SAFETY_PENALTY * nearbyEnemies.length;
      } else if (unit.type === 'settler') {
        // Settlers get a smaller penalty - they should still try to move toward Greenland
        score += (GameState.AI_SAFETY_PENALTY * nearbyEnemies.length) * 0.3;
      }
    }
    
    // Heavy penalty if enemies are adjacent (blocked landing for settlers)
    const adjacentEnemies = playerUnits.filter(u => {
      const dist = this.hexDistance(dest, u.coord);
      return dist === 1;
    });
    if (adjacentEnemies.length > 0 && unit.type === 'settler') {
      score += GameState.AI_BLOCKED_TILE_PENALTY * 0.5; // Very bad for settlers
    }
    
    // Bonus for moving to Greenland land tiles
    if (this.isGreenlandLand(destTile)) {
      score += 100;
      // Extra bonus for settlers reaching Greenland
      if (unit.type === 'settler') {
        score += 200;
      }
    }
    
    // Bonus for coastal Greenland tiles (strategic)
    if (this.isGreenlandLand(destTile)) {
      const neighbors = this.getNeighbors(dest);
      const hasOcean = neighbors.some(n => {
        const t = this.getTile(n);
        return t?.type === 'ocean';
      });
      if (hasOcean) {
        score += 50;
      }
    }
    
    // Bonus for settlers moving onto ocean (embarking toward Greenland)
    if (unit.type === 'settler' && destTile.type === 'ocean') {
      // Check if this ocean move reduces travel cost to Greenland
      const currentCost = target
        ? this.estimateTravelCost(unit, unit.coord, target)
        : (greenlandObjectives.length > 0
          ? Math.min(...greenlandObjectives.map(obj => this.estimateTravelCost(unit, unit.coord, obj)))
          : Infinity);
      const destCost = target
        ? this.estimateTravelCost(unit, dest, target)
        : (greenlandObjectives.length > 0
          ? Math.min(...greenlandObjectives.map(obj => this.estimateTravelCost(unit, dest, obj)))
          : Infinity);
      if (destCost < currentCost) {
        score += 200; // Embarking is good if it reduces travel cost (ocean is faster)
      }
    }
    
    return score;
  }

  /**
   * Score a settle action
   */
  private scoreSettle(unit: Unit, _greenlandObjectives: HexCoord[], aiFaction: Faction): number {
    if (unit.type !== 'settler') return -1000;
    
    const tile = this.getTile(unit.coord);
    if (!tile) return -1000;
    
    // US AI: heavily penalize non-Greenland settlements after first Greenland settlement
    if (aiFaction === 'usa') {
      const isGreenland = this.isGreenlandLand(tile);
      const hasGreenlandSettlement = this.hasUSGreenlandSettlement();
      
      // Count US home settlements (in US homeland region, not just usaHome type)
      const usHomeSettlements = Array.from(this.settlements.values()).filter(s => {
        if (s.owner !== 'usa') return false;
        const settlementTile = this.getTile(s.coord);
        if (!settlementTile) return false;
        return settlementTile.region === 'usa';
      });
      
      // Phase 1: Need 2nd home city AND no Greenland settlement yet
      const isPhase1 = usHomeSettlements.length < 2 && !hasGreenlandSettlement;
      
      if (isPhase1) {
        // Phase 1: Allow settlements in US homeland region (not just usaHome type)
        if (tile.region === 'usa' && tile.type !== 'ocean' && tile.type !== 'city') {
          return GameState.AI_SETTLE_WORLD_BONUS;
        }
        // Block everything else in Phase 1
        return -9999;
      } else {
        // Phase 2+: Only Greenland allowed
        if (isGreenland) {
          return GameState.AI_SETTLE_BONUS;
        }
        // Huge penalty for non-Greenland settlements
        return -9999;
      }
    }
    
    // Denmark AI: use existing logic
    const isGreenland = this.isGreenlandLand(tile);
    if (isGreenland) {
      return GameState.AI_SETTLE_BONUS;
    }
    
    return GameState.AI_SETTLE_WORLD_BONUS;
  }

  /**
   * Choose best action for a unit
   */
  private chooseUnitAction(unit: Unit, greenlandObjectives: HexCoord[], playerUnits: Unit[], _playerSettlements: Settlement[], aiFaction: Faction): {
    action: 'attack' | 'move' | 'settle' | 'wait';
    target?: HexCoord;
    score: number;
  } {
    const debugAI = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('debugAI') === '1';
    
    // Get current target from tracking
    const tracking = this.aiUnitTracking.get(unit.id);
    let currentTarget = tracking?.currentTarget || null;
    
    // Check if unit is stuck and needs replanning
    if (currentTarget && this.checkUnitStuck(unit, currentTarget)) {
      const newTarget = this.replanUnitTarget(unit, greenlandObjectives, playerUnits, aiFaction);
      if (newTarget) {
        currentTarget = newTarget;
      }
    }
    
    // If no target, pick one based on US expansion phase
    if (!currentTarget) {
      if (unit.type === 'settler' && unit.faction === 'usa') {
        currentTarget = this.chooseUSSettlerTarget(unit, greenlandObjectives, playerUnits, debugAI);
      } else if (greenlandObjectives.length > 0) {
        // For non-US settlers or armies: prefer landing sites or closest objective
        if (unit.type === 'settler') {
          const landingTiles = this.getCandidateLandingTiles(unit, greenlandObjectives, playerUnits);
          if (landingTiles.length > 0) {
            currentTarget = landingTiles[0]; // Already sorted by score
          } else {
            // Fallback to closest Greenland objective
            let bestDist = Infinity;
            for (const obj of greenlandObjectives) {
              const dist = this.hexDistance(unit.coord, obj);
              if (dist < bestDist) {
                bestDist = dist;
                currentTarget = obj;
              }
            }
          }
        } else {
          // For armies: pick closest Greenland objective
          let bestDist = Infinity;
          for (const obj of greenlandObjectives) {
            const dist = this.hexDistance(unit.coord, obj);
            if (dist < bestDist) {
              bestDist = dist;
              currentTarget = obj;
            }
          }
        }
      }
      
      // Initialize tracking with new target
      if (currentTarget) {
        const existingTracking6 = this.aiUnitTracking.get(unit.id);
        this.aiUnitTracking.set(unit.id, {
          lastPosition: { ...unit.coord },
          prevPosition: existingTracking6?.lastPosition || null,
          turnsWithoutProgress: 0,
          currentTarget,
          lastCostToTarget: this.estimateTravelCost(unit, unit.coord, currentTarget),
        });
      }
    }
    
    const actions: Array<{ action: 'attack' | 'move' | 'settle' | 'wait'; target?: HexCoord; score: number }> = [];
    
    // TASK C: SETTLER_RUSH mode - Priority 0: Settle immediately if possible
    const usAIMode = this.getUSAIMode();
    
    if (unit.type === 'settler' && unit.faction === 'usa' && aiFaction === 'usa' && usAIMode === 'SETTLER_RUSH') {
      if (this.canAISettleHere(unit, aiFaction)) {
        const currentTile = this.getTile(unit.coord);
        if (debugAI) {
          console.log(`[AI] US settler ${unit.id} (SETTLER_RUSH): Priority 0 SETTLE at (${unit.coord.q},${unit.coord.r}), tile.type=${currentTile?.type}, tile.region=${currentTile?.region}`);
        }
        return { action: 'settle', target: unit.coord, score: 99999 };
      }
    }
    
    // TASK 3: Force US to settle immediately on starting square (usaHome tile) - DEFAULT mode only
    if (unit.type === 'settler' && unit.faction === 'usa' && aiFaction === 'usa' && usAIMode === 'DEFAULT') {
      const currentTile = this.getTile(unit.coord);
      if (currentTile && (currentTile.type === 'usaHome' || (currentTile.region === 'usa' && this.getUSAExpansionPhase() === 'HOME_2ND_CITY'))) {
        // Check if we can settle here
        if (this.canAISettleHere(unit, aiFaction)) {
          if (debugAI) {
            console.log(`[AI] US settler ${unit.id} forced opening settle at (${unit.coord.q},${unit.coord.r}) - on usaHome or US region in opening phase`);
          }
          // Return settle action immediately with very high score
          return { action: 'settle', target: unit.coord, score: 9999 };
        }
      }
    }
    
    // TASK D: Priority 1 for military units: Attack adjacent hostile units
    if (unit.type === 'army') {
      // Find all hostile units (not just playerUnits - check all units)
      const allUnits = this.units.filter(u => u.health > 0);
      const adjacentHostiles = allUnits.filter(u => {
        if (!this.isHostile(unit.faction, u.faction)) return false;
        const dist = this.hexDistance(unit.coord, u.coord);
        return dist === 1;
      });
      
      if (adjacentHostiles.length > 0) {
        // Attack the first adjacent hostile unit
        const target = adjacentHostiles[0];
        if (debugAI) {
          console.log(`[AI] ${unit.id} (${unit.type}): Priority 1 ATTACK adjacent hostile ${target.id} at (${target.coord.q},${target.coord.r})`);
        }
        return { action: 'attack', target: target.coord, score: 10000 };
      }
      
      // Also check for adjacent hostile settlements
      const allSettlements = Array.from(this.settlements.values());
      const adjacentHostileSettlements = allSettlements.filter(s => {
        if (!this.isHostile(unit.faction, s.owner)) return false;
        const dist = this.hexDistance(unit.coord, s.coord);
        return dist === 1;
      });
      
      if (adjacentHostileSettlements.length > 0) {
        const target = adjacentHostileSettlements[0];
        if (debugAI) {
          console.log(`[AI] ${unit.id} (${unit.type}): Priority 1 ATTACK adjacent hostile settlement ${target.id} at (${target.coord.q},${target.coord.r})`);
        }
        return { action: 'attack', target: target.coord, score: 10000 };
      }
    }
    
    // Legacy: Check for immediate attacks (adjacent enemies) for non-military units
    const adjacentEnemies = playerUnits.filter(u => {
      if (!this.isHostile(unit.faction, u.faction)) return false;
      const dist = this.hexDistance(unit.coord, u.coord);
      return dist === 1;
    });
    
    for (const enemy of adjacentEnemies) {
      const attackScore = this.scoreAttack(unit, enemy);
      actions.push({ action: 'attack', target: enemy.coord, score: attackScore });
    }
    
    // Priority 2: Check if settler can settle (use AI-only constraints)
    // TASK F: Add debug logs for SETTLER_RUSH mode
    if (unit.type === 'settler' && unit.faction === 'usa' && aiFaction === 'usa' && usAIMode === 'SETTLER_RUSH') {
      const currentTile = this.getTile(unit.coord);
      const canSettle = this.canAISettleHere(unit, aiFaction);
      if (debugAI) {
        console.log(`[AI] Settler ${unit.id} (SETTLER_RUSH): mode=${usAIMode}, canAISettleHere=${canSettle}, tile.type=${currentTile?.type}, tile.region=${currentTile?.region}`);
      }
    }
    
    if (unit.type === 'settler' && this.canAISettleHere(unit, aiFaction)) {
      // Additional check: ensure there's at least one free adjacent tile after settling
      const neighbors = this.getNeighbors(unit.coord);
      const hasFreeNeighbor = neighbors.some(n => {
        const tile = this.getTile(n);
        if (!tile || tile.type === 'ocean') return false;
        const unitsAtNeighbor = this.getUnitsAt(n);
        return unitsAtNeighbor.length === 0 && !this.getSettlement(n);
      });
      
      if (hasFreeNeighbor || this.isGreenlandLand(this.getTile(unit.coord)!)) {
        // Safe to settle - has free neighbor or already in Greenland
        let settleScore = this.scoreSettle(unit, greenlandObjectives, aiFaction);
        // TASK 2: US settlers on Greenland get huge settle bonus
        if (unit.faction === 'usa' && this.isGreenlandLand(this.getTile(unit.coord)!)) {
          settleScore = 9999; // Absolute priority for settling on Greenland
          if (debugAI) {
            console.log(`[AI] Settler ${unit.id} FORCED SETTLE on Greenland at (${unit.coord.q},${unit.coord.r}), score=${settleScore}`);
          }
        }
        actions.push({ action: 'settle', target: unit.coord, score: settleScore });
        if (debugAI && settleScore < 9999) {
          console.log(`[AI] Settler ${unit.id} can settle at (${unit.coord.q},${unit.coord.r}), score=${settleScore}`);
        }
      } else if (debugAI) {
        console.log(`[AI] Settler ${unit.id} cannot settle - no free adjacent tiles (deadlock risk)`);
      }
    } else if (unit.type === 'settler' && debugAI) {
      const tile = this.getTile(unit.coord);
      const canSettleBase = this.canSettle(unit);
      const canAISettle = this.canAISettleHere(unit, aiFaction);
      if (canSettleBase && !canAISettle) {
        // TASK B: Debug log when base canSettle passes but AI constraint fails
        const usGreenlandSettlements = Array.from(this.settlements.values()).filter(s => {
          if (s.owner !== 'usa') return false;
          const settlementTile = this.getTile(s.coord);
          return settlementTile && settlementTile.region === 'greenland';
        });
        let minDist = Infinity;
        if (usGreenlandSettlements.length > 0) {
          for (const existing of usGreenlandSettlements) {
            const dist = this.hexDistance(unit.coord, existing.coord);
            if (dist < minDist) minDist = dist;
          }
        }
        console.log(`[AI] Settler ${unit.id} REJECTED settle at (${unit.coord.q},${unit.coord.r}) - canSettle=${canSettleBase}, canAISettleHere=${canAISettle}, minDist=${minDist.toFixed(1)}, reason=spacing constraint`);
      } else {
        console.log(`[AI] Settler ${unit.id} cannot settle at (${unit.coord.q},${unit.coord.r}) - canSettle=${canSettleBase}, canAISettleHere=${canAISettle}, tile.region=${tile?.region}, tile.type=${tile?.type}`);
      }
    }
    
    // Priority 3: Evaluate moves
    const reachable = this.getReachableHexes(unit);
    const validReachable = reachable.filter(hex => {
      const tile = this.getTile(hex);
      return tile !== null && tile.isPlayable !== false;
    });
    
    // TASK C: SETTLER_RUSH mode - Priority 1: Force landing on Greenland land
    if (unit.type === 'settler' && unit.faction === 'usa' && aiFaction === 'usa' && usAIMode === 'SETTLER_RUSH') {
      const currentTile = this.getTile(unit.coord);
      if (currentTile && currentTile.type === 'ocean') {
        // Find reachable Greenland land tiles (must be playable)
        const greenlandLandReachable = validReachable.filter(hex => {
          const tile = this.getTile(hex);
          if (!tile) {
            if (debugAI) {
              console.log(`[AI] Settler ${unit.id} (SETTLER_RUSH): Skipping landing candidate (${hex.q},${hex.r}) - getTile() returned null (non-playable)`);
            }
            return false;
          }
          return tile.region === 'greenland' && tile.type !== 'ocean' && tile.isPlayable !== false;
        });
        
        if (greenlandLandReachable.length > 0) {
          // Choose best landing hex by spacing and northness
          let bestHex: HexCoord | null = null;
          let bestScore = -Infinity;
          
          for (const hex of greenlandLandReachable) {
            const tile = this.getTile(hex);
            if (!tile) continue;
            
            // Maximize distance from existing US Greenland settlements
            const usGreenlandSettlements = this.getUSGreenlandSettlements();
            let minDistToExisting = Infinity;
            for (const settlement of usGreenlandSettlements) {
              const dist = this.hexDistance(hex, settlement.coord);
              if (dist < minDistToExisting) minDistToExisting = dist;
            }
            
            // Northness bias (lower r = more north)
            const northnessBonus = -hex.r * 10;
            
            // Score: spacing + northness
            let score = minDistToExisting * 20 + northnessBonus;
            
            if (score > bestScore) {
              bestScore = score;
              bestHex = hex;
            }
          }
          
          if (bestHex) {
            const tile = this.getTile(bestHex);
            if (tile && debugAI) {
              console.log(`[AI] Settler ${unit.id} (SETTLER_RUSH): Priority 1 LAND_ON_GREENLAND: target=(${bestHex.q},${bestHex.r}), tile.playable=${tile.isPlayable}, tile.type=${tile.type}, getTile()=${tile ? 'OK' : 'NULL'}`);
            }
            // Return move with very high score (beats ocean shuffling)
            return { action: 'move', target: bestHex, score: 50000 };
          }
        }
      }
      
      // TASK C: Priority 2: If on Greenland land but cannot settle, replan to different coastal landing
      if (currentTile && currentTile.region === 'greenland' && currentTile.type !== 'ocean') {
        if (!this.canAISettleHere(unit, aiFaction)) {
          // Find different coastal landing tile far away
          const allGreenlandCoastal = Array.from(this.tiles.values()).filter(t => {
            if (!this.isGreenlandLand(t) || t.type === 'city') return false;
            const tileCheck = this.getTile(t.coord);
            if (!tileCheck || tileCheck.isPlayable === false) return false;
            
            // Must be coastal
            const neighbors = this.getNeighbors(t.coord);
            return neighbors.some(n => {
              const nTile = this.getTile(n);
              return nTile && nTile.type === 'ocean';
            });
          });
          
          // Prefer far from current position
          let bestLanding: HexCoord | null = null;
          let maxDist = -1;
          for (const tile of allGreenlandCoastal) {
            const dist = this.hexDistance(unit.coord, tile.coord);
            if (dist > maxDist && dist > 2) { // Must be at least 2 hexes away
              maxDist = dist;
              bestLanding = tile.coord;
            }
          }
          
          if (bestLanding) {
            // Allow moving back onto ocean to reach it
            const oceanReachable = validReachable.filter(hex => {
              const tile = this.getTile(hex);
              return tile && tile.type === 'ocean';
            });
            
            if (oceanReachable.length > 0) {
              // Find ocean tile that gets us closer to bestLanding
              let bestOcean: HexCoord | null = null;
              let minCostToLanding = Infinity;
              for (const oceanHex of oceanReachable) {
                const cost = this.estimateTravelCost(unit, oceanHex, bestLanding);
                if (cost < minCostToLanding) {
                  minCostToLanding = cost;
                  bestOcean = oceanHex;
                }
              }
              
              if (bestOcean) {
                if (debugAI) {
                  console.log(`[AI] Settler ${unit.id} (SETTLER_RUSH): Priority 2 REPLAN - moving to ocean (${bestOcean.q},${bestOcean.r}) to reach new landing (${bestLanding.q},${bestLanding.r})`);
                }
                return { action: 'move', target: bestOcean, score: 30000 };
              }
            }
          }
        }
      }
    }
    
    // TASK 2: US settlers on ocean must force landing on Greenland land (DEFAULT mode)
    if (unit.type === 'settler' && unit.faction === 'usa' && aiFaction === 'usa' && usAIMode === 'DEFAULT') {
      const currentTile = this.getTile(unit.coord);
      if (currentTile && currentTile.type === 'ocean') {
        // Find reachable Greenland land tiles
        const greenlandLandReachable = validReachable.filter(hex => {
          const tile = this.getTile(hex);
          return tile && tile.region === 'greenland' && tile.type !== 'ocean' && tile.isPlayable !== false;
        });
        
        if (greenlandLandReachable.length > 0) {
          // Score each Greenland land tile for landing
          for (const hex of greenlandLandReachable) {
            const tile = this.getTile(hex);
            if (!tile) continue;
            
            // Prefer coastal (has ocean neighbor), far from existing US Greenland settlements, north-biased
            const neighbors = this.getNeighbors(hex);
            const hasOceanNeighbor = neighbors.some(n => {
              const nTile = this.getTile(n);
              return nTile && nTile.type === 'ocean';
            });
            
            const usGreenlandSettlements = this.getUSGreenlandSettlements();
            let minDistToExisting = Infinity;
            for (const settlement of usGreenlandSettlements) {
              const dist = this.hexDistance(hex, settlement.coord);
              if (dist < minDistToExisting) minDistToExisting = dist;
            }
            
            // Northness bias (lower r = more north)
            const northnessBonus = -hex.r * 10;
            
            // Landing bonus: huge for coastal, still large for inland
            let landingBonus = hasOceanNeighbor ? 2000 : 1500;
            landingBonus += Math.min(minDistToExisting * 50, 500); // Spacing bonus
            landingBonus += northnessBonus;
            
            const baseMoveScore = this.scoreMove(unit, hex, greenlandObjectives, playerUnits, currentTarget);
            const totalScore = baseMoveScore + landingBonus;
            
            actions.push({ action: 'move', target: hex, score: totalScore });
            
            if (debugAI) {
              console.log(`[AI] Settler ${unit.id} LAND_ON_GREENLAND: target=(${hex.q},${hex.r}), tile.playable=${tile.isPlayable}, tile.type=${tile.type}, landingBonus=${landingBonus.toFixed(0)}, totalScore=${totalScore.toFixed(1)}`);
            }
          }
        }
      }
    }
    
    // TASK 3: US armies on ocean should prefer landing on Greenland land
    if (unit.type === 'army' && unit.faction === 'usa' && aiFaction === 'usa') {
      const currentTile = this.getTile(unit.coord);
      if (currentTile && currentTile.type === 'ocean') {
        // Find reachable Greenland land tiles
        const greenlandLandReachable = validReachable.filter(hex => {
          const tile = this.getTile(hex);
          return tile && tile.region === 'greenland' && tile.type !== 'ocean' && tile.isPlayable !== false;
        });
        
        if (greenlandLandReachable.length > 0) {
          // Add landing bonus for armies (smaller than settlers but still strong)
          for (const hex of greenlandLandReachable) {
            const baseMoveScore = this.scoreMove(unit, hex, greenlandObjectives, playerUnits, currentTarget);
            const landingBonus = 500; // Encourage landing
            actions.push({ action: 'move', target: hex, score: baseMoveScore + landingBonus });
          }
        }
      }
      
      // TASK D: Military units seek and destroy hostile units/settlements
      // Find all hostile units and settlements
      const allUnits = this.units.filter(u => u.health > 0);
      const hostileUnits = allUnits.filter(u => this.isHostile(unit.faction, u.faction));
      const allSettlements = Array.from(this.settlements.values());
      const hostileSettlements = allSettlements.filter(s => this.isHostile(unit.faction, s.owner));
      
      // Priority 2: Pick target - nearest enemy settler OR enemy army within radius 10
      let bestTarget: HexCoord | null = null;
      let bestTargetCost = Infinity;
      const SEARCH_RADIUS = 10;
      
      // Find nearest enemy settler or army within radius
      for (const hostile of hostileUnits) {
        if (hostile.type === 'settler' || hostile.type === 'army') {
          const dist = this.hexDistance(unit.coord, hostile.coord);
          if (dist <= SEARCH_RADIUS) {
            const cost = this.estimateTravelCost(unit, unit.coord, hostile.coord);
            if (cost < bestTargetCost && cost !== Infinity) {
              bestTargetCost = cost;
              bestTarget = hostile.coord;
            }
          }
        }
      }
      
      // If no nearby enemy units, find nearest enemy settlement in Greenland
      if (!bestTarget) {
        const greenlandHostileSettlements = hostileSettlements.filter(s => {
          const tile = this.getTile(s.coord);
          return tile && tile.region === 'greenland';
        });
        
        for (const settlement of greenlandHostileSettlements) {
          const cost = this.estimateTravelCost(unit, unit.coord, settlement.coord);
          if (cost < bestTargetCost && cost !== Infinity) {
            bestTargetCost = cost;
            bestTarget = settlement.coord;
          }
        }
      }
      
      // If still no target, find nearest enemy settlement anywhere
      if (!bestTarget) {
        for (const settlement of hostileSettlements) {
          const cost = this.estimateTravelCost(unit, unit.coord, settlement.coord);
          if (cost < bestTargetCost && cost !== Infinity) {
            bestTargetCost = cost;
            bestTarget = settlement.coord;
          }
        }
      }
      
      if (bestTarget) {
        // Move toward target using strict cost decrease
        const costField = this.computeCostField(unit, unit.coord);
        const targetKey = `${bestTarget.q},${bestTarget.r}`;
        const currentCost = costField.get(targetKey) ?? Infinity;
        
        if (currentCost === Infinity) {
          // Target unreachable - replan
          if (debugAI) {
            console.log(`[AI] ${unit.id} (${unit.type}): target unreachable, replanning`);
          }
          // Will fall through to default move logic
        } else {
          // Find neighbor that strictly decreases cost
          let bestNeighbor: HexCoord | null = null;
          let bestNeighborCost = currentCost;
          
          for (const hex of validReachable) {
            const hexKey = `${hex.q},${hex.r}`;
            const hexCost = costField.get(hexKey);
            if (hexCost !== undefined && hexCost < bestNeighborCost) {
              bestNeighborCost = hexCost;
              bestNeighbor = hex;
            }
          }
          
          if (bestNeighbor) {
            if (debugAI) {
              console.log(`[AI] ${unit.id} (${unit.type}): moving toward target (${bestTarget.q},${bestTarget.r}), cost ${currentCost.toFixed(2)} -> ${bestNeighborCost.toFixed(2)}`);
            }
            return { action: 'move', target: bestNeighbor, score: 1000 };
          } else {
            if (debugAI) {
              console.log(`[AI] ${unit.id} (${unit.type}): cannot decrease cost to target, waiting`);
            }
            return { action: 'wait', score: 0 };
          }
        }
      }
    }
    
    // Score each reachable move (using current target if available)
    for (const hex of validReachable) {
      // Skip if we already added this hex with special bonuses above
      const alreadyAdded = actions.some(a => a.action === 'move' && a.target && a.target.q === hex.q && a.target.r === hex.r);
      if (!alreadyAdded) {
        const moveScore = this.scoreMove(unit, hex, greenlandObjectives, playerUnits, currentTarget);
        actions.push({ action: 'move', target: hex, score: moveScore });
      }
    }
    
    // Always add HOLD action (even when moves exist)
    // TASK 2: Set wait score to small negative to encourage movement when progress exists
    actions.push({ action: 'wait', score: -25 });
    
    // Sort by score (highest first) and pick best
    actions.sort((a, b) => b.score - a.score);
    const best = actions[0];
    
    // If best action is move and score is below threshold, choose wait instead
    if (best.action === 'move' && best.score < GameState.AI_WAIT_THRESHOLD) {
      if (debugAI) {
        console.log(`[AI] ${unit.id}: best move score (${best.score.toFixed(1)}) below WAIT_THRESHOLD (${GameState.AI_WAIT_THRESHOLD}), choosing HOLD`);
      }
      return { action: 'wait', score: 0 };
    }
    
    if (debugAI) {
      const tracking = this.aiUnitTracking.get(unit.id);
      const turnsStuck = tracking?.turnsWithoutProgress || 0;
      const targetInfo = currentTarget ? `target=(${currentTarget.q},${currentTarget.r})` : 'no target';
      console.log(`[AI] Unit ${unit.id} (${unit.type}): best action=${best.action}, score=${best.score.toFixed(1)}, ${targetInfo}, stuck=${turnsStuck}`);
      if (actions.length > 1) {
        console.log(`[AI]   Top 3 actions:`, actions.slice(0, 3).map(a => `${a.action}@${a.target ? `${a.target.q},${a.target.r}` : 'here'}:${a.score.toFixed(1)}`));
      }
    }
    
    return best;
  }

  /**
   * Count units of a faction (optionally filtered by type)
   */
  private countFactionUnits(faction: Faction, unitType?: UnitType): number {
    return this.units.filter(u => {
      if (u.faction !== faction || u.health <= 0) return false;
      if (unitType && u.type !== unitType) return false;
      return true;
    }).length;
  }

  /**
   * Count settlements of a faction
   */
  private countFactionSettlements(faction: Faction): number {
    return Array.from(this.settlements.values()).filter(s => s.owner === faction).length;
  }

  /**
   * Get US AI expansion phase
   */
  private getUSAExpansionPhase(): 'OPENING_SETTLE' | 'HOME_2ND_CITY' | 'GREENLAND_BEACHHEAD' | 'GREENLAND_LEAPFROG' | 'GREENLAND_RUSH' {
    const usAIMode = this.getUSAIMode();
    
    // TASK B: SETTLER_RUSH mode bypasses 2 homeland settlements requirement
    if (usAIMode === 'SETTLER_RUSH') {
      const usSettlements = Array.from(this.settlements.values()).filter(s => s.owner === 'usa');
      if (usSettlements.length === 0) {
        return 'OPENING_SETTLE';
      }
      return 'GREENLAND_RUSH';
    }
    
    // DEFAULT mode: original logic
    const usSettlements = Array.from(this.settlements.values()).filter(s => s.owner === 'usa');
    const usGreenlandSettlements = usSettlements.filter(s => {
      const tile = this.getTile(s.coord);
      return tile && this.isGreenlandLand(tile);
    });
    
    // Count only homeland settlements (region === 'usa' or type was usaHome)
    const usHomelandSettlements = usSettlements.filter(s => {
      const tile = this.getTile(s.coord);
      if (!tile) return false;
      // Check if it's in US region OR was originally a usaHome tile
      return tile.region === 'usa' || this.wasOriginallyHomeTile(s.coord, 'usa');
    });
    
    // Phase 1: Need up to 2 homeland settlements (including starting one)
    if (usHomelandSettlements.length < 2) {
      return 'HOME_2ND_CITY';
    }
    
    // Phase 2: Need first Greenland settlement
    if (usGreenlandSettlements.length === 0) {
      return 'GREENLAND_BEACHHEAD';
    }
    
    // Phase 3: Leapfrog expansion (after 2 homeland + at least 1 Greenland)
    return 'GREENLAND_LEAPFROG';
  }

  /**
   * Choose production for an AI city
   */
  private chooseCityProduction(settlement: Settlement, aiFaction: Faction): UnitType | null {
    const debugAI = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('debugAI') === '1';
    
    // TASK E: Check if enemy unit is within 6 tiles - force military
    const allUnits = this.units.filter(u => u.health > 0);
    const hostileUnits = allUnits.filter(u => this.isHostile(aiFaction, u.faction));
    const nearbyEnemies = hostileUnits.filter(u => {
      const dist = this.hexDistance(settlement.coord, u.coord);
      return dist <= 6;
    });
    
    if (nearbyEnemies.length > 0) {
      if (debugAI) {
        console.log(`[AI] City ${settlement.id}: FORCE military (${nearbyEnemies.length} enemy units within 6 tiles)`);
      }
      return 'army';
    }
    
    // TASK E: Alternate settler/military by lastProducedUnitType
    const lastProduced = settlement.lastProducedUnitType;
    if (lastProduced === undefined) {
      // First production: produce settler
      if (debugAI) {
        console.log(`[AI] City ${settlement.id}: First production - settler`);
      }
      return 'settler';
    } else if (lastProduced === 'settler') {
      // Last was settler, produce army
      if (debugAI) {
        console.log(`[AI] City ${settlement.id}: Alternating - producing army (last was settler)`);
      }
      return 'army';
    } else {
      // Last was army, produce settler
      if (debugAI) {
        console.log(`[AI] City ${settlement.id}: Alternating - producing settler (last was army)`);
      }
      return 'settler';
    }
    
    // US AI has special expansion strategy (legacy - may be overridden above)
    if (aiFaction === 'usa') {
      return this.chooseUSCityProduction(settlement, debugAI);
    }
    
    // Denmark AI uses original logic (legacy - may be overridden above)
    const aiUnits = this.units.filter(u => u.faction === aiFaction && u.health > 0);
    const aiSettlers = aiUnits.filter(u => u.type === 'settler');
    const playerUnits = this.units.filter(u => this.isHostile(aiFaction, u.faction) && u.health > 0);
    
    // Count Greenland control
    const greenlandControl = this.getGreenlandControl(aiFaction);
    const playerFaction = this.settings?.faction || 'usa'; // If AI is not USA, player must be USA
    const playerGreenlandControl = this.getGreenlandControl(playerFaction);
    
    // Decision logic
    // 1. If very few units, build army
    if (aiUnits.length < GameState.AI_MIN_UNITS_FOR_SETTLER) {
      if (debugAI) {
        console.log(`[AI] City ${settlement.id}: building army (only ${aiUnits.length} units)`);
      }
      return 'army';
    }
    
    // 2. If no settler and behind on Greenland, build settler
    if (aiSettlers.length === 0 && greenlandControl.pct < playerGreenlandControl.pct) {
      if (debugAI) {
        console.log(`[AI] City ${settlement.id}: building settler (none available, behind on Greenland)`);
      }
      return 'settler';
    }
    
    // 3. If player is threatening (close units), prioritize army
    const nearbyEnemiesDenmark = playerUnits.filter(u => {
      const dist = this.hexDistance(settlement.coord, u.coord);
      return dist <= 5;
    });
    if (nearbyEnemiesDenmark.length > 0) {
      if (debugAI) {
        console.log(`[AI] City ${settlement.id}: building army (${nearbyEnemiesDenmark.length} nearby enemies)`);
      }
      return 'army';
    }
    
    // 4. Default: build settler if we have few, otherwise army
    if (aiSettlers.length < 2) {
      if (debugAI) {
        console.log(`[AI] City ${settlement.id}: building settler (only ${aiSettlers.length} settlers)`);
      }
      return 'settler';
    }
    
    if (debugAI) {
      console.log(`[AI] City ${settlement.id}: building army (default)`);
    }
    return 'army';
  }

  /**
   * US-specific city production strategy
   */
  private chooseUSCityProduction(settlement: Settlement, debugAI: boolean): UnitType | null {
    // TASK C: US Greenland cities must always produce settlers (exponential growth)
    const settlementTile = this.getTile(settlement.coord);
    if (settlementTile && settlementTile.region === 'greenland') {
      if (debugAI) {
        console.log(`[AI] US City ${settlement.id} (Greenland): Producing settler (exponential expansion)`);
      }
      return 'settler';
    }
    
    const usAIMode = this.getUSAIMode();
    
    // TASK D: SETTLER_RUSH mode - always produce settlers
    if (usAIMode === 'SETTLER_RUSH') {
      if (debugAI) {
        console.log(`[AI] US City ${settlement.id} (SETTLER_RUSH): Producing settler (settlers only mode)`);
      }
      return 'settler';
    }
    
    // DEFAULT mode: original logic
    const settlerCount = this.countFactionUnits('usa', 'settler');
    const settlementCount = this.countFactionSettlements('usa');
    const greenlandControl = this.getGreenlandControl('usa');
    const expansionPhase = this.getUSAExpansionPhase();
    
    if (debugAI) {
      console.log(`[AI] US City ${settlement.id} production decision:`);
      console.log(`[AI]   Phase: ${expansionPhase}, Settlers: ${settlerCount}, Settlements: ${settlementCount}, Greenland control: ${(greenlandControl.pct * 100).toFixed(1)}%`);
      console.log(`[AI]   lastProducedUnitType: ${settlement.lastProducedUnitType || 'undefined'}`);
    }
    
    // CRITICAL: Never let settler count drop to 0
    if (settlerCount === 0) {
      if (debugAI) {
        console.log(`[AI]   OVERRIDE: No settlers alive, must produce settler`);
      }
      return 'settler';
    }
    
    // Check if we've reached target settlements or Greenland control threshold
    const reachedTarget = settlementCount >= GameState.TARGET_SETTLEMENTS_TOTAL || 
                         greenlandControl.pct >= GameState.GREENLAND_CONTROL_THRESHOLD;
    
    if (!reachedTarget) {
      // Maintain settler pipeline: alternate settler/army per city
      const lastProduced = settlement.lastProducedUnitType;
      
      if (lastProduced === undefined) {
        // First production -> produce settler (for exponential expansion)
        if (debugAI) {
          console.log(`[AI]   First production: producing settler (lastProduced=${lastProduced})`);
        }
        return 'settler';
      } else if (lastProduced === 'settler') {
        // Last was settler -> produce army
        if (debugAI) {
          console.log(`[AI]   Alternating: last was settler, producing army`);
        }
        return 'army';
      } else {
        // Last was army -> produce settler
        if (debugAI) {
          console.log(`[AI]   Alternating: last was army, producing settler`);
        }
        return 'settler';
      }
    } else {
      // Reached target - can relax, but still maintain some settlers
      if (settlerCount < 2) {
        if (debugAI) {
          console.log(`[AI]   Target reached but only ${settlerCount} settlers, producing settler`);
        }
        return 'settler';
      }
      
      // Default to army when we have enough settlers
      if (debugAI) {
        console.log(`[AI]   Target reached, producing army (default)`);
      }
      const chosenUnitType = 'army';
      if (debugAI) {
        console.log(`[AI] US City ${settlement.id}: chosen unitType=${chosenUnitType}`);
      }
      return chosenUnitType;
    }
  }

  async executeAITurn(opts?: {
    onBeforeUnitAct?: (unitId: string, coord: HexCoord) => Promise<void> | void;
    onAfterUnitAct?: (unitId: string, coord: HexCoord) => Promise<void> | void;
  }): Promise<void> {
    const debugAI = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('debugAI') === '1';
    
    // TASK 5: Performance timing
    const startTime = performance.now();
    const perfMetrics = { calls: 0, expansions: 0 };
    
    // TASK 2: Increment turn counter and clear cache for new turn
    this.aiTurnCounter++;
    this.travelCostCache.clear();
    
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
    
    if (debugAI) {
      console.log(`[AI] ===== AI TURN START (${aiFaction}) =====`);
      console.log(`[AI] Turn counter: ${this.aiTurnCounter}, Cache cleared`);
      
      // TASK D: Log defender counts
      const defenderCounts = this.countDefenders();
      console.log('[DEBUG] defender counts', defenderCounts);
      
      // Log US expansion phase if US AI
      if (aiFaction === 'usa') {
        const expansionPhase = this.getUSAExpansionPhase();
        const settlerCount = this.countFactionUnits('usa', 'settler');
        const settlementCount = this.countFactionSettlements('usa');
        const greenlandControl = this.getGreenlandControl('usa');
        console.log(`[AI] US Expansion Phase: ${expansionPhase}`);
        console.log(`[AI] US Status: ${settlerCount} settlers, ${settlementCount} settlements, ${(greenlandControl.pct * 100).toFixed(1)}% Greenland control`);
      }
    }
    
    // TASK D: Also log defender counts when debugSpawns is enabled
    const debugSpawns = typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('debugSpawns');
    if (debugSpawns) {
      const defenderCounts = this.countDefenders();
      console.log('[DEBUG] defender counts', defenderCounts);
    }
    
    // Get Greenland objectives
    const greenlandObjectives = this.getGreenlandObjectiveTiles();
    if (debugAI) {
      console.log(`[AI] Greenland objectives: ${greenlandObjectives.length} tiles`);
    }
    
    // Get player units and settlements
    const playerFaction = this.settings?.faction || (aiFaction === 'usa' ? 'denmark' : 'usa');
    const playerUnits = this.units.filter(u => u.faction === playerFaction && u.health > 0);
    const playerSettlements = Array.from(this.settlements.values()).filter(s => s.owner === playerFaction);
    
    // Get AI units and settlements
    const aiUnits = this.units.filter(u => u.faction === aiFaction && u.health > 0);
    const aiSettlements = Array.from(this.settlements.values()).filter(s => s.owner === aiFaction);
    const aiSettlers = aiUnits.filter(u => u.type === 'settler');
    const aiArmies = aiUnits.filter(u => u.type === 'army');
    
    // Always log AI turn start for debugging
    console.log(`[AI] ===== AI TURN START (${aiFaction.toUpperCase()}) =====`);
    console.log(`[AI] Current player: ${currentPlayer}, Human player: ${this.settings?.faction || 'unknown'}, Is AI turn: ${currentPlayer === aiFaction}`);
    console.log(`[AI] Greenland objectives: ${greenlandObjectives.length} tiles`);
    
    // TASK F: Log unit counts by faction/type
    const usaUnits = this.units.filter(u => u.faction === 'usa' && u.health > 0);
    const usaSettlers = usaUnits.filter(u => u.type === 'settler');
    const usaArmies = usaUnits.filter(u => u.type === 'army');
    const denmarkUnits = this.units.filter(u => u.faction === 'denmark' && u.health > 0);
    const denmarkSettlers = denmarkUnits.filter(u => u.type === 'settler');
    const denmarkArmies = denmarkUnits.filter(u => u.type === 'army');
    
    console.log(`[AI] Unit counts: USA=${usaUnits.length} (settlers=${usaSettlers.length}, armies=${usaArmies.length}), Denmark=${denmarkUnits.length} (settlers=${denmarkSettlers.length}, armies=${denmarkArmies.length})`);
    console.log(`[AI] AI units: ${aiUnits.length} total (${aiSettlers.length} settlers, ${aiArmies.length} armies)`);
    console.log(`[AI] AI settlements: ${aiSettlements.length}`);
    console.log(`[AI] Player units: ${playerUnits.length}, Player settlements: ${playerSettlements.length}`);
    
    // Log settler positions
    if (aiSettlers.length > 0) {
      console.log(`[AI] Settlers:`, aiSettlers.map(s => `${s.id} at (${s.coord.q},${s.coord.r}) mp=${s.movementPoints.toFixed(2)}`));
    }
    
    // Handle city production first
    for (const settlement of aiSettlements) {
      const cooldown = settlement.productionCooldown ?? 0;
      if (cooldown === 0) {
        const unitType = this.chooseCityProduction(settlement, aiFaction);
        if (unitType) {
          const produced = this.produceUnit(settlement.coord, unitType);
          if (produced) {
            console.log(`[AI] City ${settlement.id} produced ${unitType}`);
          }
        }
      } else if (debugAI) {
        console.log(`[AI] City ${settlement.id} on cooldown: ${cooldown} turns`);
      }
    }
    
    // Filter units that can act
    const aiUnitsCanAct = this.units.filter(
      (u) => u.faction === aiFaction && u.health > 0 && u.movementPoints > 0
    );
    
    console.log(`[AI] Processing ${aiUnitsCanAct.length} units that can act`);
    const settlersCanAct = aiSettlers.filter((s: Unit) => s.movementPoints > 0);
    if (aiSettlers.length > 0) {
      console.log(`[AI] Settlers that can act: ${settlersCanAct.length}/${aiSettlers.length}`);
    }
    
    if (debugAI) {
      console.log(`[AI] Processing ${aiUnitsCanAct.length} units`);
    }

    // Process each unit that can act
    for (const aiUnit of aiUnitsCanAct) {
      // Call before callback
      await opts?.onBeforeUnitAct?.(aiUnit.id, { ...aiUnit.coord });

      // Log unit info for settlers
      if (aiUnit.type === 'settler') {
        const canSettleNow = this.canSettle(aiUnit);
        const distToGreenland = greenlandObjectives.length > 0 
          ? Math.min(...greenlandObjectives.map(obj => this.hexDistance(aiUnit.coord, obj)))
          : Infinity;
        console.log(`[AI] Settler ${aiUnit.id} at (${aiUnit.coord.q},${aiUnit.coord.r}): canSettle=${canSettleNow}, distToGreenland=${distToGreenland}, mp=${aiUnit.movementPoints.toFixed(2)}`);
      }

      // Choose best action for this unit
      const bestAction = this.chooseUnitAction(aiUnit, greenlandObjectives, playerUnits, playerSettlements, aiFaction);
      
      // Update tracking before action
      const tracking = this.aiUnitTracking.get(aiUnit.id);
      const currentTarget = tracking?.currentTarget || null;
      
      let actionTaken = false;
      
      if (bestAction.action === 'attack' && bestAction.target) {
        // TASK C: Attack unit or settlement
        const debugAI = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('debugAI') === '1';
        
        // Check if target is a unit
        const enemyUnit = this.units.find(u => 
          u.coord.q === bestAction.target!.q && u.coord.r === bestAction.target!.r &&
          this.isHostile(aiUnit.faction, u.faction)
        );
        
        if (enemyUnit) {
          // Attack unit
          if (debugAI) {
            console.log(`[AI] ${aiUnit.id} attacking unit ${enemyUnit.id} at (${bestAction.target.q},${bestAction.target.r})`);
          }
          this.attackUnit(aiUnit.id, enemyUnit.id);
        } else {
          // Check if target is a settlement
          const enemySettlement = Array.from(this.settlements.values()).find(s =>
            s.coord.q === bestAction.target!.q && s.coord.r === bestAction.target!.r &&
            this.isHostile(aiUnit.faction, s.owner)
          );
          
          if (enemySettlement) {
            // Attack settlement
            if (debugAI) {
              console.log(`[AI] ${aiUnit.id} attacking settlement ${enemySettlement.id} at (${bestAction.target.q},${bestAction.target.r})`);
            }
            this.attackSettlement(aiUnit.id, enemySettlement.id);
            actionTaken = true;
          }
        }
      } else if (bestAction.action === 'settle' && aiUnit.type === 'settler') {
        // Settle immediately
        console.log(`[AI] Settler ${aiUnit.id} attempting to settle at (${aiUnit.coord.q},${aiUnit.coord.r})`);
        const settled = this.settleCity(aiUnit);
        if (settled) {
          actionTaken = true;
          console.log(`[AI] Settler ${aiUnit.id} successfully settled!`);
        } else {
          console.log(`[AI] Settler ${aiUnit.id} failed to settle (check canSettle logic)`);
        }
      } else if (bestAction.action === 'move' && bestAction.target) {
        // Move toward target
        const fromCoord = { ...aiUnit.coord };
        const moved = this.moveUnit(aiUnit, bestAction.target);
        if (moved) {
          actionTaken = true;
          if (aiUnit.type === 'settler') {
            console.log(`[AI] Settler ${aiUnit.id} moved from (${fromCoord.q},${fromCoord.r}) to (${aiUnit.coord.q},${aiUnit.coord.r}), score=${bestAction.score.toFixed(1)}`);
          }
        } else {
          if (aiUnit.type === 'settler') {
            console.log(`[AI] Settler ${aiUnit.id} failed to move to (${bestAction.target.q},${bestAction.target.r})`);
          }
        }
      }
      
      if (!actionTaken) {
        if (aiUnit.type === 'settler') {
          console.log(`[AI] Settler ${aiUnit.id} took no action (wait), best action was: ${bestAction.action}, score=${bestAction.score.toFixed(1)}`);
        } else if (debugAI) {
          console.log(`[AI] Unit ${aiUnit.id} took no action (wait)`);
        }
      }

      // Get unit after action (in case it moved or was removed)
      const unitAfter = this.units.find(u => u.id === aiUnit.id);
      const finalCoord = unitAfter ? unitAfter.coord : aiUnit.coord;
      
      // Update tracking after action
      if (unitAfter) {
        this.updateUnitTracking(unitAfter, currentTarget);
      }

      // Call after callback
      await opts?.onAfterUnitAct?.(aiUnit.id, finalCoord);
    }
    
    // Clean up tracking for units that no longer exist
    for (const unitId of this.aiUnitTracking.keys()) {
      if (!this.units.find(u => u.id === unitId)) {
        this.aiUnitTracking.delete(unitId);
      }
    }
    
    // TASK 5: Performance timing logs
    const endTime = performance.now();
    const duration = endTime - startTime;
    
    console.log(`[AI] ===== AI TURN END (${aiFaction.toUpperCase()}) =====`);
    if (debugAI) {
      console.log(`[AI] ===== AI TURN END =====`);
      console.log(`[AI] Performance: ${duration.toFixed(2)}ms total`);
      console.log(`[AI] Cost field computations: ${perfMetrics.calls}`);
      console.log(`[AI] Total expansions: ${perfMetrics.expansions}`);
      console.log(`[AI] Cache size: ${this.travelCostCache.size}`);
    }
  }

  /**
   * TASK A: Local defenders permanently removed - function deleted
   */
}
