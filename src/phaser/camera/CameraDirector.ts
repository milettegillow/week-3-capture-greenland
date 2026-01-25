import { Scene, Cameras } from 'phaser';
import { HexCoord, Tile, Faction, Unit } from '../../game/gameState';
import { axialToPixel } from '../../hex/hexMath';

export type Side = 'US' | 'DK';

export interface FocusOptions {
  animate?: boolean;
  duration?: number;
}

export interface EventFocusOptions {
  duration?: number;
  returnToSide?: Side;
}

// Constant zoom level - never changes during play
const DEFAULT_ZOOM = 1.6;

// Zoom limits (unified across the game)
const MIN_ZOOM = 0.1;
const MAX_ZOOM = 4.5;

// Pan animation durations (ms)
const PAN_DURATION_TURN = 900;
const PAN_DURATION_UNIT = 650;
const PAN_DURATION_EVENT = 750;

export class CameraDirector {
  private _scene: Scene; // Reserved for future use
  private camera: Cameras.Scene2D.Camera;
  private isCinematicActive: boolean = false;
  private debugMode: boolean = false;
  private noCinematic: boolean = false;
  private hexSize: number;
  private offsetX: number;
  private offsetY: number;
  private getTiles: () => Tile[];
  private getUnits: () => Unit[];
  private worldBounds: { x: number; y: number; width: number; height: number } | null = null;

  constructor(
    scene: Scene,
    camera: Cameras.Scene2D.Camera,
    hexSize: number,
    offsetX: number,
    offsetY: number,
    getTiles: () => Tile[],
    getUnits: () => Unit[]
  ) {
    this._scene = scene;
    this.camera = camera;
    this.hexSize = hexSize;
    this.offsetX = offsetX;
    this.offsetY = offsetY;
    this.getTiles = getTiles;
    this.getUnits = getUnits;

    // Check debug flags
    const urlParams = new URLSearchParams(window.location.search);
    this.debugMode = urlParams.get('debugCam') === '1';
    this.noCinematic = urlParams.get('noCinematic') === '1';

    // Validate getUnits callback
    if (!getUnits || typeof getUnits !== 'function') {
      throw new Error('CameraDirector: getUnits callback is required');
    }

    // Set constant zoom immediately and keep it
    this.camera.setZoom(DEFAULT_ZOOM);
    this.log('CameraDirector initialized with constant zoom', { 
      zoom: DEFAULT_ZOOM, 
      hexSize, 
      offsetX, 
      offsetY, 
      hasGetUnits: !!getUnits 
    });
  }

  /**
   * Set world bounds for camera clamping
   */
  setWorldBounds(bounds: { x: number; y: number; width: number; height: number }): void {
    this.worldBounds = bounds;
    this.camera.setBounds(bounds.x, bounds.y, bounds.width, bounds.height);
    this.log('World bounds set', bounds);
  }

  /**
   * Get the focus point for a side (prefers units centroid, falls back to home tiles, then world center)
   */
  getSideFocusPoint(side: Side): { x: number; y: number; source: string } {
    // Map side to faction
    const faction: Faction = side === 'US' ? 'usa' : 'denmark';
    
    // Prefer units centroid
    const units = this.getUnits().filter(u => u.faction === faction && u.health > 0);
    if (units.length > 0) {
      // Calculate centroid in world space
      let sumX = 0;
      let sumY = 0;
      for (const unit of units) {
        const worldPos = axialToPixel(unit.coord.q, unit.coord.r, this.hexSize, this.offsetX, this.offsetY);
        sumX += worldPos.x;
        sumY += worldPos.y;
      }
      const centroid = {
        x: sumX / units.length,
        y: sumY / units.length,
        source: 'units-centroid' as const,
      };
      this.log(`Side focus point calculated from units`, { 
        side, 
        faction, 
        unitCount: units.length, 
        centroid,
        unitCoords: units.map(u => ({ id: u.id, q: u.coord.q, r: u.coord.r }))
      });
      return centroid;
    }
    
    // Fallback to home tiles
    const tiles = this.getTiles();
    const homeType = side === 'US' ? 'usaHome' : 'denmarkHome';
    const homeTiles = tiles.filter(t => t.type === homeType);
    
    if (homeTiles.length > 0) {
      // Calculate centroid
      let sumQ = 0;
      let sumR = 0;
      for (const tile of homeTiles) {
        sumQ += tile.coord.q;
        sumR += tile.coord.r;
      }
      const avgQ = sumQ / homeTiles.length;
      const avgR = sumR / homeTiles.length;
      const worldPos = axialToPixel(avgQ, avgR, this.hexSize, this.offsetX, this.offsetY);
      this.log(`Side focus point calculated from home tiles`, { side, avgQ, avgR, worldPos, tileCount: homeTiles.length });
      return { ...worldPos, source: 'home-tiles' };
    }
    
    // Final fallback: world center
    this.log(`No units or ${homeType} tiles found, using world center fallback`, { side });
    if (this.worldBounds) {
      return {
        x: this.worldBounds.x + this.worldBounds.width / 2,
        y: this.worldBounds.y + this.worldBounds.height / 2,
        source: 'world-center' as const,
      };
    }
    return { x: this.offsetX, y: this.offsetY, source: 'world-center' };
  }

  /**
   * Core pan helper: pan camera to a world point (no zoom)
   */
  private async panTo(x: number, y: number, duration: number): Promise<void> {
    return new Promise((resolve) => {
      if (this.noCinematic || duration === 0) {
        // Instant snap using centerOn
        this.camera.centerOn(x, y);
        this.log('Pan (instant)', { x, y, source: 'noCinematic or duration=0' });
        resolve();
        return;
      }

      // Cancel any existing pan by stopping follow
      this.camera.stopFollow();

      // Use Phaser's camera.pan() API
      this.camera.pan(x, y, duration, 'Power2', false);

      this.log('Pan started', { x, y, duration });

      // Wait for animation to complete
      setTimeout(() => {
        this.log('Pan complete', { x, y });
        resolve();
      }, duration);
    });
  }

  /**
   * Focus camera on a side (US or DK) - pan only
   */
  async focusOnSideAsync(side: Side, opts: FocusOptions = {}): Promise<void> {
    const point = this.getSideFocusPoint(side);
    const duration = opts.duration ?? PAN_DURATION_TURN;

    this.log('Focus on side (async)', { side, point, duration });

    this.cancelCinematic();
    this.isCinematicActive = true;

    await this.panTo(point.x, point.y, duration);

    this.isCinematicActive = false;
    this.log('Focus on side complete', { side, point });
  }

  /**
   * Focus camera on a world point - pan only
   */
  async focusOnWorldPointAsync(x: number, y: number, opts: FocusOptions = {}): Promise<void> {
    const duration = opts.duration ?? PAN_DURATION_UNIT;

    this.log('Focus on world point (async)', { x, y, duration });

    this.cancelCinematic();
    this.isCinematicActive = true;

    await this.panTo(x, y, duration);

    this.isCinematicActive = false;
    this.log('Focus on world point complete', { x, y });
  }

  /**
   * Play turn swap - pan to next side (no zoom)
   */
  async playTurnSwapAsync(nextSide: Side): Promise<void> {
    this.log('Play turn swap (async) - START', { nextSide });

    const point = this.getSideFocusPoint(nextSide);
    const duration = PAN_DURATION_TURN;

    this.cancelCinematic();
    this.isCinematicActive = true;

    await this.panTo(point.x, point.y, duration);

    this.isCinematicActive = false;
    this.log('Play turn swap (async) - END', { nextSide, point });
  }

  /**
   * Play event focus - pan to event location (no zoom)
   */
  async playEventFocusAsync(kind: 'battle' | 'settlement' | 'war', x: number, y: number, opts: EventFocusOptions = {}): Promise<void> {
    this.log('Play event focus (async)', { kind, x, y });

    if (this.noCinematic) {
      return; // Skip event focus if cinematic disabled
    }

    const duration = opts.duration ?? PAN_DURATION_EVENT;
    const returnToSide = opts.returnToSide;

    this.cancelCinematic();
    this.isCinematicActive = true;

    // Pan to event location
    await this.panTo(x, y, duration * 0.5);

    // Return to active side if specified
    if (returnToSide) {
      const returnPoint = this.getSideFocusPoint(returnToSide);
      await this.panTo(returnPoint.x, returnPoint.y, duration * 0.5);
    }

    this.isCinematicActive = false;
    this.log('Event focus animation complete (async)', { kind });
  }

  /**
   * Sync versions for backward compatibility (fire and forget)
   */
  focusOnSide(side: Side, opts: FocusOptions = {}): void {
    this.focusOnSideAsync(side, opts).catch(() => {
      // Ignore errors in sync version
    });
  }

  focusOnWorldPoint(x: number, y: number, opts: FocusOptions = {}): void {
    this.focusOnWorldPointAsync(x, y, opts).catch(() => {
      // Ignore errors in sync version
    });
  }

  playTurnSwap(nextSide: Side): void {
    this.playTurnSwapAsync(nextSide).catch(() => {
      // Ignore errors in sync version
    });
  }

  playEventFocus(kind: 'battle' | 'settlement' | 'war', x: number, y: number, opts: EventFocusOptions = {}): void {
    this.playEventFocusAsync(kind, x, y, opts).catch(() => {
      // Ignore errors in sync version
    });
  }

  /**
   * Cancel all active cinematic animations
   */
  cancelCinematic(): void {
    // Stop camera pan
    this.camera.stopFollow();
    this.isCinematicActive = false;
  }

  /**
   * Check if cinematic is currently active
   */
  isActive(): boolean {
    return this.isCinematicActive;
  }

  /**
   * Convert hex coordinate to world point
   */
  hexToWorldPoint(coord: HexCoord): { x: number; y: number } {
    return axialToPixel(coord.q, coord.r, this.hexSize, this.offsetX, this.offsetY);
  }

  /**
   * Get constant zoom level
   */
  getZoom(): number {
    return DEFAULT_ZOOM;
  }

  /**
   * Clamp zoom value to min/max (unified across the game)
   */
  clampZoom(zoom: number): number {
    return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));
  }

  /**
   * Debug logging
   */
  private log(message: string, data?: any): void {
    if (this.debugMode) {
      console.log(`[CameraDirector] ${message}`, data || '');
    }
  }
}
