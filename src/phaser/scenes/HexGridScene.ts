import { Scene } from 'phaser';
import { HexCoord, Tile, Unit, Faction, CombatEvent } from '../../game/gameState';
import { axialToPixel, pixelToAxial } from '../../hex/hexMath';
import { classifyTerrain } from '../../game/map/classifyTerrain';
import { CameraDirector, Side } from '../camera/CameraDirector';
import { preloadUnitAssets, getUnitTextureKey, getSettlementTextureKey, UnitDisplayMode } from '../assets/unitAssets';
import { getUnitVisualConfig } from '../assets/unitVisualConfig';
import { logBoot } from '../../utils/bootLogger';

// Pan duration constants (matching CameraDirector)
const PAN_DURATION_TURN = 900;
const PAN_DURATION_UNIT = 650;

export class HexGridScene extends Scene {
  // BASE_URL helper for Vite public assets
  private static readonly BASE = (import.meta as any).env?.BASE_URL ?? '/';
  private static readonly baseUrl = HexGridScene.BASE.endsWith('/') ? HexGridScene.BASE : HexGridScene.BASE + '/';
  private static publicUrl(path: string): string {
    return HexGridScene.baseUrl + path.replace(/^\/+/, '');
  }

  private hexSize: number | null = null; // Must be set from map layout, no default
  private hexGraphics: Map<string, Phaser.GameObjects.Graphics> = new Map();
  private cityLabels: Map<string, Phaser.GameObjects.Text> = new Map();
  private settlementSprites: Map<string, Phaser.GameObjects.Sprite> = new Map();
  private unitContainers: Map<string, Phaser.GameObjects.Container> = new Map();
  private unitHitZones: Map<string, Phaser.GameObjects.Zone> = new Map();
  private unitOutlineSprites: Map<string, Phaser.GameObjects.Sprite> = new Map();
  private unitSelectionRings: Map<string, Phaser.GameObjects.Graphics> = new Map();
  private unitGroundingShadows: Map<string, Phaser.GameObjects.Graphics> = new Map();
  private unitBaseRings: Map<string, Phaser.GameObjects.Graphics> = new Map();
  // Glide animation tracking
  private unitLastHex: Map<string, string> = new Map(); // "q,r" format
  private unitTweens: Map<string, Phaser.Tweens.Tween> = new Map();
  // Movement SFX tracking (to prevent duplicate plays)
  private lastMoveSfxKeyByUnit: Map<string, string> = new Map();
  // Unit sprite tracking for land/ocean switching
  private unitLastDisplayMode: Map<string, 'land' | 'ocean'> = new Map();
  private unitSprite: Map<string, Phaser.GameObjects.Sprite> = new Map();
  private reachableHighlightGraphics: Map<string, Phaser.GameObjects.Graphics> = new Map();
  private ownershipHighlightGraphics: Map<string, Phaser.GameObjects.Graphics> = new Map();
  private territoryHighlightGraphics: Map<string, Phaser.GameObjects.Graphics> = new Map();
  private selectedHex: HexCoord | null = null;
  private selectedUnit: Unit | null = null;
  private selectedUnitId: string | null = null;
  private reachableHexes: HexCoord[] = [];
  private tiles: Tile[] = [];
  private units: Unit[] = [];
  private offsetX: number = 400;
  private offsetY: number = 300;
  private backgroundImage: Phaser.GameObjects.Image | null = null;
  private imageData: ImageData | null = null; // For color sampling
  private imageSamplingConfig: { scale: number; offsetX: number; offsetY: number; imgWidth: number; imgHeight: number } | null = null;
  private gridBoundsGraphics: Phaser.GameObjects.Graphics | null = null;
  private startPositionGraphics: Phaser.GameObjects.Graphics | null = null; // For visual aid
  private mapOverlayImage: Phaser.GameObjects.Image | null = null; // For gameplay map overlay
  private hasFittedCamera: boolean = false; // Track if camera has been fitted to map
  private cameraFitRetryCount: number = 0; // Track retry attempts for deferred camera fitting
  private userHasMovedCamera: boolean = false; // Track if user has manually moved camera
  private hasInitialFit: boolean = false; // Track if initial camera fit has completed
  private hasEmittedReady: boolean = false; // Track if boot:ready has been emitted
  private debugMap: boolean = false; // Debug mode flag
  private debugGrid: boolean = false; // Debug grid overlay flag
  private debugGridGraphics: Phaser.GameObjects.Graphics | null = null; // Debug grid graphics layer
  private debugMarkers: Phaser.GameObjects.Graphics[] = []; // Debug marker graphics
  private tileByKey: Map<string, Tile> = new Map(); // Fast lookup: "q,r" -> Tile (playable only, for interactivity)
  private tileByKeyAll: Map<string, Tile> = new Map(); // ALL tiles (land + ocean, playable + non-playable) for terrain/display decisions
  private tileByKeyPlayable: Map<string, Tile> = new Map(); // Only playable tiles (for click restrictions)
  private hoverOutlineGraphics: Phaser.GameObjects.Graphics | null = null; // Reusable hover outline
  private currentHoverHex: { q: number; r: number } | null = null; // Currently hovered hex
  private redrawScheduled: boolean = false; // Track if redraw is already scheduled (coalesces multiple calls)
  private debugHitAreas: boolean = false; // Debug flag: show unit hit areas visually
  private unitHitAreaGraphics: Map<string, Phaser.GameObjects.Graphics> = new Map(); // Debug graphics for unit hit areas
  private debugTerrain: boolean = false; // Debug flag: show terrain classification overlay
  private terrainDebugGfx: Phaser.GameObjects.Graphics | null = null; // Persistent terrain debug overlay (calibration mode)
  private gameplayTerrainDebugGfx: Phaser.GameObjects.Graphics | null = null; // Persistent terrain debug overlay (gameplay mode)
  private hoverDebugGfx: Phaser.GameObjects.Graphics | null = null; // Hover outline for terrain debug
  private debugRegion: boolean = false; // Debug flag: show region overlay
  private regionDebugGfx: Phaser.GameObjects.Graphics | null = null; // Persistent region debug overlay (calibration mode)
  private gameplayRegionDebugGfx: Phaser.GameObjects.Graphics | null = null; // Persistent region debug overlay (gameplay mode)
  private isDraggingRegion: boolean = false; // Track if we're currently dragging to paint regions
  private debugClick: boolean = false; // Debug flag: enable debug click mode (?debugClick=1)
  private debugClickOutline: Phaser.GameObjects.Graphics | null = null; // Reusable graphics for debug click outline
  private lastPaintedHexKey: string | null = null; // Last hex painted in current drag session
  private _onTilePointerDown: ((pointer: Phaser.Input.Pointer, currentlyOver: Phaser.GameObjects.GameObject[]) => void) | null = null; // Stored handler to prevent double-binding
  private _onTilePointerMove: ((pointer: Phaser.Input.Pointer) => void) | null = null; // Stored handler to prevent double-binding
  private isCalibrationMode: boolean = false; // Track if we're in calibration mode
  private calibrationPreviewMode: 'color' | 'terrain' | 'manual' | 'region' = 'color'; // Calibration preview mode
  private calibrationOceanThreshold: number = 25; // Ocean classification threshold for calibration
  private manualTerrainMap: Map<string, 'ocean' | 'land'> = new Map(); // Manual terrain assignments: "q,r" -> terrain
  private regionMap: Map<string, string> = new Map(); // Region assignments: "q,r" -> region
  private cameraDirector: CameraDirector | null = null; // Cinematic camera controller
  private isDraggingCamera: boolean = false; // Track manual camera drag
  private isPanningCandidate: boolean = false; // Track if pointerdown might become a pan
  private panStartScreen: { x: number; y: number } | null = null; // Screen position where pan started
  private panStartWorld: { x: number; y: number } | null = null; // World position where pan started
  private lastPointerScreen: { x: number; y: number } | null = null; // Last pointer screen position for delta calculation
  private wasDraggingCamera: boolean = false; // Track if we were dragging during this pointer session (to suppress clicks)
  private spaceKey: Phaser.Input.Keyboard.Key | null = null; // Space key (kept for backward compatibility, but not required)
  
  // TASK 6: Combat visual effects
  private combatFxGraphics?: Phaser.GameObjects.Graphics;
  private combatFxTimer?: Phaser.Time.TimerEvent;

  public getBackgroundImage(): Phaser.GameObjects.Image | null {
    return this.backgroundImage;
  }

  public setImageDataForSampling(imageData: ImageData, imgWidth: number, imgHeight: number, scale: number, offsetX: number, offsetY: number): void {
    this.imageData = imageData;
    this.imageSamplingConfig = { scale, offsetX, offsetY, imgWidth, imgHeight };
    console.log('[calibrateMap] setImageDataForSampling', { imgWidth, imgHeight, scale, offsetX, offsetY });
    this.scheduleRedraw(); // Redraw to apply sampled colors
  }

  public setCalibrationPreviewMode(mode: 'color' | 'terrain' | 'manual' | 'region', oceanThreshold: number = -9): void {
    this.calibrationPreviewMode = mode;
    this.calibrationOceanThreshold = oceanThreshold;
    console.log('[calibrateMap] setCalibrationPreviewMode', { mode, oceanThreshold });
    this.scheduleRedraw(); // Redraw to apply preview mode
  }
  
  public setRegionMap(regionMap: Map<string, string>): void {
    this.regionMap = new Map(regionMap);
    this.scheduleRedraw(); // Redraw to show updated regions
  }
  
  public getRegionMap(): Map<string, string> {
    return new Map(this.regionMap);
  }

  public setManualTerrain(q: number, r: number, terrain: 'ocean' | 'land' | null): void {
    const key = `${q},${r}`;
    if (terrain === null) {
      this.manualTerrainMap.delete(key);
    } else {
      this.manualTerrainMap.set(key, terrain);
    }
    this.scheduleRedraw(); // Redraw to show updated terrain
  }

  public getManualTerrain(q: number, r: number): 'ocean' | 'land' | null {
    const key = `${q},${r}`;
    return this.manualTerrainMap.get(key) || null;
  }

  public clearManualTerrain(): void {
    this.manualTerrainMap.clear();
    this.redraw();
  }

  public drawGridBounds(qMin: number, qMax: number, rMin: number, rMax: number): void {
    // Remove old bounds graphics
    if (this.gridBoundsGraphics) {
      this.gridBoundsGraphics.destroy();
      this.gridBoundsGraphics = null;
    }

    // Calculate corner positions
    const corners = [
      { q: qMin, r: rMin },
      { q: qMax, r: rMin },
      { q: qMax, r: rMax },
      { q: qMin, r: rMax },
    ];
    
    if (this.hexSize === null) {
      console.warn('[HexGridScene] Cannot draw grid bounds: hexSize not set');
      return;
    }
    const hexSize = this.hexSize; // Type narrowing
    const pixels = corners.map(c => axialToPixel(c.q, c.r, hexSize, this.offsetX, this.offsetY));
    
    // Draw bounding box outline
    const graphics = this.add.graphics();
    graphics.setDepth(5); // Above hexes but below selection highlights
    graphics.lineStyle(2, 0x00ff00, 0.8); // Green outline
    graphics.strokeRect(
      Math.min(...pixels.map(p => p.x)) - this.hexSize,
      Math.min(...pixels.map(p => p.y)) - this.hexSize,
      Math.max(...pixels.map(p => p.x)) - Math.min(...pixels.map(p => p.x)) + this.hexSize * 2,
      Math.max(...pixels.map(p => p.y)) - Math.min(...pixels.map(p => p.y)) + this.hexSize * 2
    );
    this.gridBoundsGraphics = graphics;
  }

  public drawStartPositions(usaStarts: Array<{ q: number; r: number }>, denmarkStarts: Array<{ q: number; r: number }>): void {
    // Remove old start position graphics
    if (this.startPositionGraphics) {
      this.startPositionGraphics.destroy();
      this.startPositionGraphics = null;
    }

    if (this.hexSize === null) {
      console.warn('[HexGridScene] Cannot draw start positions: hexSize not set');
      return;
    }

    const graphics = this.add.graphics();
    graphics.setDepth(15); // Above hexes and bounds but below selection highlights

    // Draw USA start positions with red and black outline
    usaStarts.forEach(start => {
      const { x, y } = this.axialToPixel(start.q, start.r);
      const points = this.getHexPoints(x, y);
      
      // Draw black outer outline (thick)
      graphics.lineStyle(4, 0x000000, 1.0);
      graphics.beginPath();
      graphics.moveTo(points[0].x, points[0].y);
      for (let i = 1; i < points.length; i++) {
        graphics.lineTo(points[i].x, points[i].y);
      }
      graphics.closePath();
      graphics.strokePath();
      
      // Draw red inner outline (thinner)
      graphics.lineStyle(2, 0xff0000, 1.0);
      graphics.beginPath();
      graphics.moveTo(points[0].x, points[0].y);
      for (let i = 1; i < points.length; i++) {
        graphics.lineTo(points[i].x, points[i].y);
      }
      graphics.closePath();
      graphics.strokePath();
    });

    // Draw Denmark start positions with red and black outline
    denmarkStarts.forEach(start => {
      const { x, y } = this.axialToPixel(start.q, start.r);
      const points = this.getHexPoints(x, y);
      
      // Draw black outer outline (thick)
      graphics.lineStyle(4, 0x000000, 1.0);
      graphics.beginPath();
      graphics.moveTo(points[0].x, points[0].y);
      for (let i = 1; i < points.length; i++) {
        graphics.lineTo(points[i].x, points[i].y);
      }
      graphics.closePath();
      graphics.strokePath();
      
      // Draw red inner outline (thinner)
      graphics.lineStyle(2, 0xff0000, 1.0);
      graphics.beginPath();
      graphics.moveTo(points[0].x, points[0].y);
      for (let i = 1; i < points.length; i++) {
        graphics.lineTo(points[i].x, points[i].y);
      }
      graphics.closePath();
      graphics.strokePath();
    });

    this.startPositionGraphics = graphics;
  }

  constructor() {
    super({ key: 'HexGridScene' });
    // Check for debug mode from URL param
    const urlParams = new URLSearchParams(window.location.search);
    this.debugMap = urlParams.get('debugMap') === '1';
    this.debugGrid = urlParams.has('debugGrid');
    this.debugHitAreas = urlParams.has('debugHitAreas');
    this.debugTerrain = urlParams.get('debugTerrain') === '1';
    this.debugRegion = urlParams.get('debugRegion') === '1';
    
    // In calibration mode, always show hex tiles
    this.isCalibrationMode = urlParams.get('calibrateMap') === '1';
    if (this.isCalibrationMode) {
      this.debugMap = true;
    }
  }

  public setMapData(tiles: Tile[], units: Unit[]): void {
    if (this.hexSize === null) {
      throw new Error('hexSize must be set before calling setMapData(). Use updateHexSize() first.');
    }
    
    console.log('[HexGridScene] setMapData(): Received map data', {
      tilesCount: tiles.length,
      unitsCount: units.length,
      hexSize: this.hexSize,
    });
    
    console.log('[HexGridScene] setMapData(): Received map data', {
      tilesCount: tiles.length,
      unitsCount: units.length,
      hexSize: this.hexSize,
    });
    
    // Filter out non-playable tiles (border tiles, etc.) for rendering
    this.tiles = tiles.filter(t => t.isPlayable !== false);
    this.units = units;
    this.hasFittedCamera = false; // Reset so camera fits on new map
    
    // Build lookup maps: ALL tiles (for terrain/display) and PLAYABLE tiles (for interactivity)
    const keyForTile = (t: Tile) => `${t.coord.q},${t.coord.r}`;
    this.tileByKeyAll = new Map(tiles.map(t => [keyForTile(t), t]));
    this.tileByKeyPlayable = new Map(tiles.filter(t => t.isPlayable !== false).map(t => [keyForTile(t), t]));
    // Keep tileByKey as alias for playable (for backward compatibility with click handlers)
    this.tileByKey = this.tileByKeyPlayable;
    
    // Emit boot status: rendering tiles
    this.emitBootStatus('Rendering tiles…');
    
    // Initialize CameraDirector if not already done
    if (!this.cameraDirector && this.hexSize !== null) {
      this.cameraDirector = new CameraDirector(
        this,
        this.cameras.main,
        this.hexSize,
        this.offsetX,
        this.offsetY,
        () => this.tiles,
        () => this.units
      );
      
      // Set camera world bounds based on map extents
      this.updateCameraBounds();
    } else if (this.cameraDirector) {
      // Update bounds if camera director already exists
      this.updateCameraBounds();
    }
    
    // Log hex configuration once when map is set
    if (tiles.length > 0) {
      const firstTile = tiles[0];
      const secondTile = tiles.length > 1 ? tiles[1] : null;
      const thirdTile = tiles.length > 2 ? tiles[2] : null;
      
      const originPixel = this.axialToPixel(0, 0);
      const firstTilePixel = this.axialToPixel(firstTile.coord.q, firstTile.coord.r);
      const secondTilePixel = secondTile ? this.axialToPixel(secondTile.coord.q, secondTile.coord.r) : null;
      const thirdTilePixel = thirdTile ? this.axialToPixel(thirdTile.coord.q, thirdTile.coord.r) : null;
      
      // Check if origin hex exists
      const originHex = tiles.find(t => t.coord.q === 0 && t.coord.r === 0);
      
      const logData: any = {
        hexSize: this.hexSize,
        baseOffsetX: this.offsetX,
        baseOffsetY: this.offsetY,
        tileCount: tiles.length,
        debugMode: this.debugMap,
      };
      
      if (originHex) {
        logData.originHex = { q: 0, r: 0, pixel: { x: originPixel.x, y: originPixel.y } };
      } else {
        logData.originHex = { q: 0, r: 0, pixel: { x: originPixel.x, y: originPixel.y }, note: 'not in map' };
      }
      
      logData.firstTile = { q: firstTile.coord.q, r: firstTile.coord.r, pixel: { x: firstTilePixel.x, y: firstTilePixel.y } };
      if (secondTile) {
        logData.secondTile = { q: secondTile.coord.q, r: secondTile.coord.r, pixel: { x: secondTilePixel!.x, y: secondTilePixel!.y } };
      }
      if (thirdTile) {
        logData.thirdTile = { q: thirdTile.coord.q, r: thirdTile.coord.r, pixel: { x: thirdTilePixel!.x, y: thirdTilePixel!.y } };
      }
      
      // Log overlay config if present
      if (this.mapOverlayImage) {
        logData.overlay = {
          scale: (this.mapOverlayImage as any).scaleX || 'unknown',
          offsetX: this.mapOverlayImage.x - this.offsetX,
          offsetY: this.mapOverlayImage.y - this.offsetY,
          position: { x: this.mapOverlayImage.x, y: this.mapOverlayImage.y },
        };
      }
      
      console.log('[HexGridScene] Map configuration:', logData);
      
      // Log region counts if debugRegion is enabled
      if (this.debugRegion) {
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
        let oceanCount = 0;
        
        for (const tile of tiles) {
          if (tile.type === 'ocean') {
            oceanCount++;
          } else if (tile.region) {
            regionCounts[tile.region] = (regionCounts[tile.region] || 0) + 1;
          } else {
            regionCounts.unassignedLand++;
          }
        }
        
        console.log('[HexGridScene] Region counts from tiles:', {
          ...regionCounts,
          ocean: oceanCount,
          totalTiles: tiles.length,
        });
      }
    }
    
    this.redraw();
  }

  public updateHexSize(newHexSize: number): void {
    if (typeof newHexSize !== 'number' || !Number.isFinite(newHexSize) || newHexSize <= 0) {
      throw new Error(`Invalid hexSize: ${newHexSize}. Must be a positive finite number.`);
    }
    this.hexSize = newHexSize;
    this.redraw();
  }

  public updateOffsets(newOffsetX: number, newOffsetY: number): void {
    this.offsetX = newOffsetX;
    this.offsetY = newOffsetY;
    this.redraw();
  }

  public setMapOverlay(overlay: { src: string; scale: number; offsetX: number; offsetY: number; opacity: number } | null): void {
    // Remove existing overlay
    if (this.mapOverlayImage) {
      this.mapOverlayImage.destroy();
      this.mapOverlayImage = null;
    }

    if (!overlay) {
      return;
    }

    console.log('[HexGridScene] Setting map overlay:', overlay);
    this.emitBootStatus('Loading overlay texture…');

    // Check if texture is already loaded
    const textureKey = 'map-overlay';
    if (this.textures.exists(textureKey)) {
      // Texture already loaded, create image immediately
      this.createOverlayImage(overlay, textureKey);
    } else {
      // Load texture first, then create image
      this.load.image(textureKey, overlay.src);
      this.load.once('filecomplete-image-' + textureKey, () => {
        this.emitBootStatus('Overlay texture loaded');
        this.createOverlayImage(overlay, textureKey);
      });
      this.load.once('loaderror', (file: Phaser.Loader.File) => {
        const errorMsg = `Overlay load error: ${file.key} from ${overlay.src}`;
        this.emitBootError(errorMsg);
        // Fallback to tile bounds
        this.fitCameraToTilesBounds();
        this.emitBootStatus('Camera fitted');
        // BUG FIX: Emit boot:ready after error fallback
        this.emitBootReadyOnce();
      });
      this.load.start();
    }
  }

  private createOverlayImage(overlay: { src: string; scale: number; offsetX: number; offsetY: number; opacity: number }, textureKey: string): void {
    // Checkpoint: Overlay image creation started
    this.emitBootStatus('Overlay image created');
    
    // Check if texture exists - if not, fallback immediately
    if (!this.textures.exists(textureKey)) {
      const errorMsg = `Overlay texture missing: ${textureKey}`;
      console.error('[HexGridScene]', errorMsg);
      this.game?.events.emit('boot:error', errorMsg);
      // Fallback to tile bounds instead of hanging
      this.emitBootStatus('Overlay missing; fitted to tiles');
      this.fitCameraToTilesBounds();
      this.emitBootStatus('Camera fitted');
      // BUG FIX: Emit boot:ready after fallback fit
      this.emitBootReadyOnce();
      return;
    }
    
    // Validate texture dimensions
    const texture = this.textures.get(textureKey);
    if (!texture || !texture.source || texture.source[0]) {
      const source = texture?.source?.[0];
      if (!source || source.width <= 0 || source.height <= 0) {
        const errorMsg = `Overlay texture invalid dimensions: ${textureKey}`;
        console.error('[HexGridScene]', errorMsg);
        this.game?.events.emit('boot:error', errorMsg);
        this.emitBootStatus('Overlay invalid; fitted to tiles');
        this.fitCameraToTilesBounds();
        this.emitBootStatus('Camera fitted');
        // BUG FIX: Emit boot:ready after fallback fit
        this.emitBootReadyOnce();
        return;
      }
    }

    // Compute final position in the same coordinate space as hex grid
    // Match calibration background: position = baseOffset + overlayOffset, origin = (0.5, 0.5)
    const finalX = this.offsetX + overlay.offsetX;
    const finalY = this.offsetY + overlay.offsetY;

    // Create image at depth 0 (behind everything)
    this.mapOverlayImage = this.add.image(
      finalX,
      finalY,
      textureKey
    );
    
    // Set origin to center (0.5, 0.5) to match calibration background
    this.mapOverlayImage.setOrigin(0.5, 0.5);
    
    // Apply scale (same as calibration)
    this.mapOverlayImage.setScale(overlay.scale);
    
    // Set opacity to 1.0 for gameplay (overlay is primary visible board)
    this.mapOverlayImage.setAlpha(1.0);
    
    // Set depth to 0 (behind hex tiles which are at depth 1)
    this.mapOverlayImage.setDepth(0);
    
    // EMERGENCY FIX: Make it non-interactive so clicks pass through
    this.mapOverlayImage.disableInteractive();
    // Double-check it's disabled
    if (this.mapOverlayImage.input) {
      this.mapOverlayImage.input.enabled = false;
    }
    
    this.events.emit('scene-progress', 'Loading textures');
    
    console.log('[HexGridScene] Map overlay created:', {
      baseOffsets: { offsetX: this.offsetX, offsetY: this.offsetY },
      overlayOffsets: { offsetX: overlay.offsetX, offsetY: overlay.offsetY },
      finalPosition: { x: finalX, y: finalY },
      scale: overlay.scale,
      opacity: 1.0, // Always 1.0 for gameplay
      depth: this.mapOverlayImage.depth,
      origin: '0.5, 0.5',
    });
    
    // Force layout refresh and fit camera after overlay is ready
    this.emitBootStatus('Fitting camera…');
    
    // Force a layout/scale refresh without user interaction
    if (this.scale && typeof (this.scale as any).refresh === 'function') {
      (this.scale as any).refresh();
    }
    window.dispatchEvent(new Event('resize'));
    
    // Defer camera fitting with retry limit
    if (!this.hasFittedCamera) {
      this.cameraFitRetryCount = 0;
      const overlayCreateTime = performance.now();
      this.time.delayedCall(0, () => {
        const overlayTime = performance.now() - overlayCreateTime;
        console.log(`[HexGridScene] Overlay image creation took ${overlayTime.toFixed(2)}ms`);
        this.fitCameraToOverlaySafe();
      });
    }
  }
  
  /**
   * Fit camera to overlay safely with retries (non-blocking)
   */
  private fitCameraToOverlaySafe(): void {
    if (this.hasInitialFit) {
      return;
    }
    
    const MAX_RETRIES = 30;
    const RETRY_DELAY = 16; // ~1 frame at 60fps
    
    // Try overlay first
    const overlayBounds = this.computeOverlayWorldBounds();
    const camera = this.cameras.main;
    const viewportWidth = camera.width;
    const viewportHeight = camera.height;
    
    // Check if conditions are met
    const overlayValid = overlayBounds && 
        Number.isFinite(overlayBounds.width) && overlayBounds.width > 0 &&
        Number.isFinite(overlayBounds.height) && overlayBounds.height > 0;
    const cameraValid = viewportWidth > 0 && viewportHeight > 0;
    
    if (overlayValid && cameraValid) {
      // All conditions met - fit to overlay
      const cameraFitStartTime = performance.now();
      this.fitCameraToOverlay();
      const cameraFitTime = performance.now() - cameraFitStartTime;
      console.log(`[HexGridScene] Camera fit took ${cameraFitTime.toFixed(2)}ms`);
      this.hasFittedCamera = true;
      this.hasInitialFit = true;
      this.emitBootStatus('Camera fitted');
      // Center camera on player start after fitting
      this.focusCameraOnPlayerStart();
      // BUG FIX: Emit boot:ready after successful camera fit
      this.emitBootReadyOnce();
      return;
    }
    
    // Conditions not met - retry or fallback
    this.cameraFitRetryCount++;
    if (this.cameraFitRetryCount < MAX_RETRIES) {
      // Emit progress heartbeat
      this.emitBootStatus(`Fitting camera… (retry ${this.cameraFitRetryCount}/${MAX_RETRIES})`);
      this.time.delayedCall(RETRY_DELAY, () => this.fitCameraToOverlaySafe());
      return;
    }
    
    // Max retries reached - fallback to tiles
    if (!overlayValid) {
      this.emitBootStatus('Overlay missing; fitted to tiles');
    } else {
      this.emitBootStatus('Camera size not ready; fitted to tiles');
    }
    const cameraFitStartTime = performance.now();
    this.fitCameraToTilesBounds();
    const cameraFitTime = performance.now() - cameraFitStartTime;
    console.log(`[HexGridScene] Camera fit (fallback) took ${cameraFitTime.toFixed(2)}ms`);
    this.emitBootStatus('Camera fitted');
    // Center camera on player start after fitting
    this.focusCameraOnPlayerStart();
    // BUG FIX: Emit boot:ready after fallback camera fit
    this.emitBootReadyOnce();
  }
  
  /**
   * Get player start hex from units or settlements
   */
  private getPlayerStartHex(playerFaction: 'usa' | 'denmark'): HexCoord | null {
    if (!this.units || this.units.length === 0) {
      return null;
    }
    
    // Find starting units for the player faction
    const playerUnits = this.units.filter(u => u.faction === playerFaction);
    
    if (playerUnits.length > 0) {
      // Use first unit's position (can be enhanced to use average if multiple units)
      return { q: playerUnits[0].coord.q, r: playerUnits[0].coord.r };
    }
    
    // Fallback: check for starting settlements (if settlements are stored in scene)
    // For now, return null if no units found
    return null;
  }
  
  /**
   * Focus camera on player start position
   */
  private focusCameraOnPlayerStart(): void {
    const debugCamera = new URLSearchParams(window.location.search).get('debugCamera') === '1';
    
    // Get player faction from registry
    const playerFaction = this.game.registry.get('playerFaction') as 'usa' | 'denmark' | undefined;
    
    if (!playerFaction) {
      if (debugCamera) {
        console.log('[HexGridScene] focusCameraOnPlayerStart: No player faction in registry, skipping');
      }
      return;
    }
    
    if (this.hexSize === null) {
      if (debugCamera) {
        console.log('[HexGridScene] focusCameraOnPlayerStart: hexSize is null, skipping');
      }
      return;
    }
    
    // Get player start hex
    const startHex = this.getPlayerStartHex(playerFaction);
    
    if (!startHex) {
      if (debugCamera) {
        console.log('[HexGridScene] focusCameraOnPlayerStart: No start hex found for faction', playerFaction);
      }
      return;
    }
    
    // Convert hex to world coordinates
    const worldPos = this.axialToPixel(startHex.q, startHex.r);
    
    if (debugCamera) {
      console.log('[HexGridScene] focusCameraOnPlayerStart:', {
        playerFaction,
        startHex: { q: startHex.q, r: startHex.r },
        worldPos: { x: worldPos.x, y: worldPos.y },
      });
    }
    
    // Center camera on player start (maintains current zoom)
    this.cameras.main.centerOn(worldPos.x, worldPos.y);
    
    this.emitBootStatus(`Camera centered on ${playerFaction} start`);
  }
  
  /**
   * Fit camera to tile bounds (fallback when overlay is missing)
   */
  private fitCameraToTilesBounds(): void {
    if (this.tiles.length === 0 || this.hexSize === null) {
      console.warn('[HexGridScene] Cannot fit to tiles: no tiles or hexSize');
      return;
    }
    
    // Compute bounds from all tile coordinates
    const coords = this.tiles.map(t => t.coord);
    const pixels = coords.map(c => this.axialToPixel(c.q, c.r));
    
    const minX = Math.min(...pixels.map(p => p.x));
    const maxX = Math.max(...pixels.map(p => p.x));
    const minY = Math.min(...pixels.map(p => p.y));
    const maxY = Math.max(...pixels.map(p => p.y));
    
    // Add padding (one hex size on each side)
    const pad = this.hexSize;
    const boundsX = minX - pad;
    const boundsY = minY - pad;
    const boundsWidth = (maxX - minX) + 2 * pad;
    const boundsHeight = (maxY - minY) + 2 * pad;
    
    // Validate bounds
    if (!Number.isFinite(boundsWidth) || boundsWidth <= 0 ||
        !Number.isFinite(boundsHeight) || boundsHeight <= 0) {
      console.warn('[HexGridScene] Invalid tile bounds computed');
      return;
    }
    
    const camera = this.cameras.main;
    const viewportWidth = camera.width;
    const viewportHeight = camera.height;
    
    if (viewportWidth <= 0 || viewportHeight <= 0) {
      console.warn('[HexGridScene] Camera viewport not ready for tile bounds fit');
      return;
    }
    
    // Compute zoom to fit bounds
    const zoomX = viewportWidth / boundsWidth;
    const zoomY = viewportHeight / boundsHeight;
    const computedZoom = Math.min(zoomX, zoomY);
    
    // Make camera start 4x more zoomed-in
    const desiredZoom = computedZoom * 4;
    const MIN_ZOOM = 0.1;
    const MAX_ZOOM = 4.5;
    const zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, desiredZoom));
    
    // Center camera on bounds
    const centerX = boundsX + boundsWidth / 2;
    const centerY = boundsY + boundsHeight / 2;
    
    camera.setZoom(zoom);
    camera.centerOn(centerX, centerY);
    
    // Set camera bounds
    camera.setBounds(boundsX, boundsY, boundsWidth, boundsHeight);
    
    // Set camera bounds for CameraDirector
    if (this.cameraDirector) {
      this.cameraDirector.setWorldBounds({
        x: boundsX,
        y: boundsY,
        width: boundsWidth,
        height: boundsHeight,
      });
    }
    
    this.hasFittedCamera = true;
    this.hasInitialFit = true;
  }
  
  /**
   * Emit boot:ready exactly once
   */
  private emitBootReady(): void {
    if (this.hasEmittedReady) {
      return;
    }
    
    this.hasEmittedReady = true;
    this.emitBoot('READY');
    this.game?.events.emit('boot:ready');
  }

  public setBackgroundImage(imagePath: string, scale: number, offsetX: number, offsetY: number): void {
    // Remove existing background image if any
    if (this.backgroundImage) {
      this.backgroundImage.destroy();
      this.backgroundImage = null;
    }

    // Check if image is already loaded
    if (this.textures.exists('calibration-bg')) {
      // Image already loaded, just create it
      const img = this.add.image(this.offsetX + offsetX, this.offsetY + offsetY, 'calibration-bg');
      img.setDepth(0); // Behind hex grid (hexes are at depth 1+)
      img.setScale(scale);
      img.setAlpha(0.6);
      img.setOrigin(0.5, 0.5);
      this.backgroundImage = img;
    } else {
      // Load the image first
      this.load.image('calibration-bg', imagePath);
      this.load.once('complete', () => {
        const img = this.add.image(this.offsetX + offsetX, this.offsetY + offsetY, 'calibration-bg');
        img.setDepth(0); // Behind hex grid (hexes are at depth 1+)
        img.setScale(scale);
        img.setAlpha(0.6);
        img.setOrigin(0.5, 0.5);
        this.backgroundImage = img;
      });
      this.load.start();
    }
  }

  public updateBackgroundImage(scale: number, offsetX: number, offsetY: number): void {
    if (this.backgroundImage) {
      this.backgroundImage.setScale(scale);
      this.backgroundImage.setX(this.offsetX + offsetX);
      this.backgroundImage.setY(this.offsetY + offsetY);
    }
  }

  public setAnchorMode(
    enabled: boolean,
    onHexClick?: (q: number, r: number) => void,
    onImageClick?: (imgX: number, imgY: number) => void
  ): void {
    // Remove existing listeners
    this.input.off('pointerdown');
    
    // EMERGENCY FIX: Only make background image interactive in calibration mode
    if (this.backgroundImage) {
      if (enabled) {
        this.backgroundImage.setInteractive();
      } else {
        // EMERGENCY FIX: Explicitly disable when not in calibration mode
        this.backgroundImage.disableInteractive();
        return;
      }
    }
    
    if (!enabled) return;

    // Make background image interactive if it exists (only if enabled)
    if (this.backgroundImage) {
      this.backgroundImage.on('pointerdown', (pointer: Phaser.Input.Pointer) => {
        if (!this.backgroundImage || !onImageClick) return;
        
        // Get click position in game coordinates
        const gameX = pointer.x;
        const gameY = pointer.y;
        
        // Get image position and scale
        const imgX = this.backgroundImage.x;
        const imgY = this.backgroundImage.y;
        const imgScale = this.backgroundImage.scaleX;
        
        // Get image texture dimensions
        const texture = this.textures.get('calibration-bg');
        if (!texture) return;
        const imgWidth = texture.source[0].width;
        const imgHeight = texture.source[0].height;
        
        // Convert game coordinates to image pixel coordinates
        // Image is centered at (imgX, imgY) with origin 0.5, 0.5
        // Image pixel (0,0) is at (imgX - imgWidth*scale/2, imgY - imgHeight*scale/2)
        const imgPixelX = (gameX - imgX + (imgWidth * imgScale / 2)) / imgScale;
        const imgPixelY = (gameY - imgY + (imgHeight * imgScale / 2)) / imgScale;
        
        console.log('[HexGridScene] Image clicked:', {
          gameX,
          gameY,
          imgX,
          imgY,
          imgScale,
          imgWidth,
          imgHeight,
          imgPixelX,
          imgPixelY,
        });
        
        onImageClick(imgPixelX, imgPixelY);
      });
    }

    // Listen for hex clicks (these are already handled by hex-clicked events)
    // We'll need to intercept them in the gameConfig or handle them here
    if (onHexClick) {
      // Store the callback for hex clicks
      (this as any).anchorHexClickCallback = onHexClick;
    } else {
      delete (this as any).anchorHexClickCallback;
    }
  }

  /**
   * Emit boot status message
   */
  private emitBoot(msg: string): void {
    this.game?.events.emit('boot:status', msg);
    console.log('[BOOT]', msg);
  }
  
  /**
   * Emit boot status (helper for consistency)
   */
  private emitBootStatus(msg: string): void {
    this.game?.events.emit('boot:status', msg);
    console.log('[BOOT]', msg);
  }
  
  /**
   * Emit boot:ready exactly once
   */
  private emitBootReadyOnce(): void {
    if (this.hasEmittedReady) {
      return;
    }
    this.hasEmittedReady = true;
    this.emitBootStatus('READY');
    this.game?.events.emit('boot:ready');
  }
  
  /**
   * Emit boot:error with helpful message
   */
  private emitBootError(err: unknown): void {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[BOOT ERROR]', message);
    this.game?.events.emit('boot:error', message);
  }

  /**
   * Preload all SFX files using BASE_URL-safe paths
   */
  private preloadSfx() {
    const debugSfx = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('debugSfx') === '1';
    
    const sfxConfig = [
      { key: 'sfx-move-sea', file: 'sfx/sfx-move-sea.mp3' },
      { key: 'sfx-move-land-greenland', file: 'sfx/sfx-move-land-greenland.mp3' },
      { key: 'sfx-move-land-world', file: 'sfx/sfx-move-land-world.mp3' },
    ];
    
    sfxConfig.forEach(({ key, file }) => {
      const url = HexGridScene.publicUrl(file);
      if (debugSfx) {
        console.log(`[SFX] loading ${key} from ${url}`);
      }
      this.load.audio(key, url);
    });
  }

  preload() {
    const debugSfx = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('debugSfx') === '1';
    
    // Add loader diagnostics (only when ?debugSfx=1)
    if (debugSfx) {
      this.load.on('complete', () => {
        const keys = this.cache.audio.getKeys();
        console.log('[SFX] loaded keys:', keys);
        // Verify all 3 SFX keys exist
        const expectedKeys = ['sfx-move-sea', 'sfx-move-land-greenland', 'sfx-move-land-world'];
        expectedKeys.forEach(key => {
          const exists = this.cache.audio.exists(key);
          console.log(`[SFX] ${key} exists: ${exists}`);
        });
      });
      this.load.on('loaderror', (file: any) => {
        console.error('[SFX] loaderror', file?.key, file?.src);
      });
      this.load.on('filecomplete', (key: string) => {
        if (key?.startsWith('sfx-')) {
          const exists = this.cache.audio.exists(key);
          console.log(`[SFX] filecomplete ${key}, exists: ${exists}`);
        }
      });
    }

    // Emit boot status for React overlay
    this.game?.events.emit('boot:status', 'Loading audio…');

    // Preload all SFX files
    this.preloadSfx();
    
    this.emitBoot('Preloading textures…');
    
    // Preload unit and settlement assets
    preloadUnitAssets(this);
    
    // Wire up loader progress events
    this.load.on('progress', (progress: number) => {
      const percent = Math.round(progress * 100);
      this.emitBoot(`Loading assets ${percent}%`);
      this.game?.events.emit('boot:progress', {
        phase: 'assets',
        progress: progress,
        message: `Loading assets ${percent}%`,
      });
    });
    
    this.load.once('complete', () => {
      this.emitBoot('Assets loaded');
      this.game?.events.emit('boot:progress', {
        phase: 'assets',
        progress: 1,
        message: 'Assets loaded',
      });
    });
  }

  create() {
    this.emitBoot('Creating tiles');
    this.game?.events.emit('boot:phase', { step: 1, total: 6, message: 'Creating tiles' });
    
    // Debug log for SFX existence (only when ?debugSfx=1)
    const debugSfx = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('debugSfx') === '1';
    if (debugSfx) {
      console.log('[SFX] exists after create:', {
        'sfx-move-land-world': this.cache.audio.exists('sfx-move-land-world'),
        'sfx-move-land-greenland': this.cache.audio.exists('sfx-move-land-greenland'),
        'sfx-move-sea': this.cache.audio.exists('sfx-move-sea'),
        allKeys: this.cache.audio.getKeys()
      });
    }
    
    // Unlock audio on first interaction (to avoid browser autoplay restrictions)
    this.input.once('pointerdown', () => {
      const sm: any = this.sound;
      if (debugSfx) {
        console.log('[SFX] audio unlocked', { locked: sm.locked, state: sm.context?.state });
      }
      
      // Attempt to unlock audio context
      try {
        if (sm.locked && typeof sm.unlock === 'function') {
          sm.unlock();
        }
      } catch (e) {
        if (debugSfx) console.warn('[SFX] unlock error', e);
      }
      
      try {
        if (sm.context && typeof sm.context.resume === 'function') {
          const p = sm.context.resume();
          // If resume returns a promise, avoid unhandled rejections
          if (p && typeof (p as any).catch === 'function') {
            (p as Promise<any>).catch((e) => {
              if (debugSfx) console.warn('[SFX] audio resume failed', e);
            });
          }
        }
      } catch (e) {
        if (debugSfx) console.warn('[SFX] audio resume threw', e);
      }
      
      if (debugSfx) {
        console.log('[SFX] audio unlocked/resumed', { locked: sm.locked, state: sm.context?.state });
      }
    });
    
    // Set up resize hook - re-run safe fit once after first real resize event
    let hasHandledFirstResize = false;
    this.scale.on('resize', () => {
      if (!hasHandledFirstResize && !this.userHasMovedCamera && !this.hasFittedCamera) {
        hasHandledFirstResize = true;
        this.cameraFitRetryCount = 0;
        this.time.delayedCall(0, () => this.fitCameraToOverlaySafe());
      }
    });
    
    // Set up camera
    this.cameras.main.setBackgroundColor(0x1a1a2e);
    
    // 2) BUG FIX: Temporarily disable Phaser "topOnly" input filtering
    // setTopOnly(true) prevents global pointerdown handlers from firing when there's no interactive object
    // Since we removed per-tile hit areas and rely on global handler + coordinate conversion, we need setTopOnly(false)
    // This allows the global handler to fire even when clicking empty tiles (no interactive object at that position)
    // Units will still receive clicks because they're interactive and have higher depth
    // TODO: Re-enable topOnly ONLY after we identify what was swallowing clicks
    this.input.setTopOnly(false);
    
    const DEBUG_INPUT = new URLSearchParams(window.location.search).get('debugInput') === '1';
    if (DEBUG_INPUT) {
      console.log('[HexGridScene] DEBUG_INPUT enabled - setTopOnly(false) to allow tile clicks');
      // Log all pointerdown events at the scene level
      this.input.on('pointerdown', (pointer: Phaser.Input.Pointer, currentlyOver: Phaser.GameObjects.GameObject[]) => {
        console.log('[HexGridScene] DEBUG INPUT - pointerdown (scene level):', {
          worldX: pointer.worldX.toFixed(2),
          worldY: pointer.worldY.toFixed(2),
          currentlyOverCount: currentlyOver?.length || 0,
          currentlyOver: currentlyOver?.map((obj: any) => ({
            type: obj.type || 'unknown',
            name: obj.name || 'unnamed',
            depth: obj.depth || 0,
            active: obj.active !== false,
            visible: obj.visible !== false,
            hasInput: !!obj.input,
            inputEnabled: obj.input?.enabled !== false,
            hasHitArea: !!obj.input?.hitArea,
          })) || [],
        });
      });
    }
    
    // Global pointer up handler to stop drag painting and camera panning
    const onPointerUp = () => {
      const debugPan = new URLSearchParams(window.location.search).get('debugPan') === '1';
      
      if (this.isDraggingCamera && debugPan) {
        console.log('[CAMERA] pan ended');
      }
      
      // Reset wasDraggingCamera after a short delay to allow click handlers to check it
      const wasDragging = this.wasDraggingCamera;
      this.isDraggingRegion = false;
      this.lastPaintedHexKey = null;
      this.isDraggingCamera = false;
      this.isPanningCandidate = false;
      this.panStartScreen = null;
      this.panStartWorld = null;
      this.lastPointerScreen = null;
      
      // Reset wasDraggingCamera after handlers have had a chance to check it
      this.time.delayedCall(10, () => {
        this.wasDraggingCamera = false;
      });
    };
    
    // Remove existing handler if present
    this.input.off('pointerup', onPointerUp);
    this.input.on('pointerup', onPointerUp);
    
    // Setup Space key for pan modifier (kept for backward compatibility, but not required)
    this.spaceKey = this.input.keyboard?.addKey(Phaser.Input.Keyboard.KeyCodes.SPACE) || null;
    
    // Setup manual camera controls (drag and zoom)
    this.setupCameraControls();
    
    // Setup global tile input handler (replaces per-tile polygons)
    this.setupTileInput();
    
    // Log debug flags on scene creation
    console.log('[HexGridScene] Scene created with debug flags:', {
      debugMap: this.debugMap,
      debugGrid: this.debugGrid,
      debugHitAreas: this.debugHitAreas,
    });
    
    // Initial diagnostics
    console.log('[HexGridScene] create(): Scene initialized', {
      tilesCount: this.tiles.length,
      unitsCount: this.units.length,
      overlayExists: !!this.mapOverlayImage,
      hexSize: this.hexSize,
    });
  }

  /**
   * Setup manual camera controls (click+drag to pan, wheel to zoom)
   */
  private setupCameraControls(): void {
    const camera = this.cameras.main;
    const debugPan = new URLSearchParams(window.location.search).get('debugPan') === '1';
    const PAN_THRESHOLD = 6; // Pixels of movement before panning starts

    // Mouse wheel zoom with clamping
    this.input.on('wheel', (_pointer: Phaser.Input.Pointer, _gameObjects: any[], _deltaX: number, deltaY: number, _deltaZ: number) => {
      // Cancel cinematic if user manually zooms
      if (this.cameraDirector && this.cameraDirector.isActive()) {
        this.cameraDirector.cancelCinematic();
      }

      const zoomDelta = -deltaY * 0.001;
      const MIN_ZOOM = 0.1;
      const MAX_ZOOM = 4.5;
      const newZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, camera.zoom + zoomDelta));
      camera.setZoom(newZoom);
      this.userHasMovedCamera = true; // Mark that user has manually moved camera
    });

    // Pan controls: click+drag (with threshold) OR right-click drag
    // Store handler to prevent double-binding
    const onCameraPointerDown = (pointer: Phaser.Input.Pointer, currentlyOver: Phaser.GameObjects.GameObject[]) => {
      // Right-click always starts panning immediately
      if (pointer.rightButtonDown()) {
        if (debugPan) console.log('[CAMERA] pan started (right-click)');
        this.isDraggingCamera = true;
        this.wasDraggingCamera = true;
        this.userHasMovedCamera = true;
        this.panStartScreen = { x: pointer.x, y: pointer.y };
        this.panStartWorld = { x: pointer.worldX, y: pointer.worldY };
        this.lastPointerScreen = { x: pointer.x, y: pointer.y };
        
        // Cancel cinematic if user manually drags
        if (this.cameraDirector && this.cameraDirector.isActive()) {
          this.cameraDirector.cancelCinematic();
        }
        return;
      }

      // Left-click: check if we're over a unit first
      if (pointer.leftButtonDown()) {
        const overUnit = currentlyOver?.some((go: any) => 
          go.getData?.('kind') === 'unit' || (go.name || '').startsWith('unit-')
        );
        
        // If over a unit, don't start pan candidate - let unit click handle it
        if (overUnit) {
          if (debugPan) console.log('[CAMERA] pan candidate blocked (over unit)');
          return;
        }
        
        // Start pan candidate (will become pan if moved beyond threshold)
        if (debugPan) console.log('[CAMERA] pan candidate start');
        this.isPanningCandidate = true;
        this.wasDraggingCamera = false; // Reset flag
        this.panStartScreen = { x: pointer.x, y: pointer.y };
        this.panStartWorld = { x: pointer.worldX, y: pointer.worldY };
        this.lastPointerScreen = { x: pointer.x, y: pointer.y };
      }
    };

    // Remove existing handler if present
    this.input.off('pointerdown', onCameraPointerDown);
    this.input.on('pointerdown', onCameraPointerDown);

    // Pan on pointer move
    const onCameraPointerMove = (pointer: Phaser.Input.Pointer) => {
      if (pointer.isDown) {
        // Check if pan candidate should become active pan
        if (this.isPanningCandidate && this.panStartScreen && this.lastPointerScreen) {
          const dx = pointer.x - this.panStartScreen.x;
          const dy = pointer.y - this.panStartScreen.y;
          const distance = Math.sqrt(dx * dx + dy * dy);
          
          if (distance > PAN_THRESHOLD) {
            // Threshold exceeded - start panning
            if (debugPan) console.log('[CAMERA] pan started (threshold exceeded)', { distance: distance.toFixed(1) });
            this.isDraggingCamera = true;
            this.wasDraggingCamera = true;
            this.isPanningCandidate = false;
            this.userHasMovedCamera = true;
            
            // Cancel cinematic if user manually drags
            if (this.cameraDirector && this.cameraDirector.isActive()) {
              this.cameraDirector.cancelCinematic();
            }
          }
        }
        
        // Perform panning if active
        if (this.isDraggingCamera && this.lastPointerScreen) {
          // Calculate screen delta and convert to world delta
          const screenDeltaX = pointer.x - this.lastPointerScreen.x;
          const screenDeltaY = pointer.y - this.lastPointerScreen.y;
          
          // Convert screen delta to world delta (accounting for zoom)
          const worldDeltaX = screenDeltaX / camera.zoom;
          const worldDeltaY = screenDeltaY / camera.zoom;
          
          camera.scrollX -= worldDeltaX;
          camera.scrollY -= worldDeltaY;
          
          this.lastPointerScreen = { x: pointer.x, y: pointer.y };
        }
      }
    };

    // Remove existing handler if present
    this.input.off('pointermove', onCameraPointerMove);
    this.input.on('pointermove', onCameraPointerMove);
  }

  /**
   * Setup global tile input handler (replaces per-tile polygons)
   * CRITICAL FIX: Always bind handlers, guard at runtime if hexSize is null
   */
  private setupTileInput(): void {
    // Always create reusable hover outline graphics (even if hexSize is null)
    if (!this.hoverOutlineGraphics) {
      this.hoverOutlineGraphics = this.add.graphics();
      this.hoverOutlineGraphics.setDepth(12); // Above tiles, below units
    }

    // Prevent double-binding: remove existing handlers if they exist
    if (this._onTilePointerDown) {
      this.input.off('pointerdown', this._onTilePointerDown);
    }
    if (this._onTilePointerMove) {
      this.input.off('pointermove', this._onTilePointerMove);
    }

    // DEBUG flag (shared across methods)
    const DEBUG_INPUT = new URLSearchParams(window.location.search).get('debugInput') === '1';

    // UNIFIED CLICK PIPELINE: Single handler routes all clicks (units and tiles) based on hex coordinates
    console.log('[HexGridScene] setupTileInput: registering unified click handler', {
      hexSize: this.hexSize,
      debugClick: this.debugClick,
    });
    
    // Store handler function to prevent double-binding
    this._onTilePointerDown = (pointer: Phaser.Input.Pointer, currentlyOver: Phaser.GameObjects.GameObject[]) => {
      // RAW POINTER DEBUGGING (behind debugClick flag)
      if (this.debugClick) {
        console.log('[RAW POINTERDOWN]', {
          world: `(${pointer.worldX.toFixed(1)},${pointer.worldY.toFixed(1)})`,
          screen: `(${pointer.x},${pointer.y})`,
          over: currentlyOver?.length || 0,
        });
      }
      
      // Runtime guard: check hexSize inside handler
      if (this.hexSize === null) {
        if (this.debugClick) {
          console.warn('[TILE HANDLER] hexSize is null, cannot compute hex coordinates');
        }
        return;
      }
      
      // Ignore camera-drag gestures
      // Check if we were dragging camera (suppress click if we were)
      if (this.wasDraggingCamera || this.isDraggingCamera) {
        if (this.debugClick) {
          console.log('[TILE HANDLER] ignoring click (was dragging camera)');
        }
        return;
      }
      
      // Also ignore right-click (always pans)
      if (pointer.rightButtonDown()) {
        return;
      }

      // UNIFIED PIPELINE: Always compute clicked hex coordinates first
      const { q, r } = pixelToAxial(
        pointer.worldX,
        pointer.worldY,
        this.hexSize!,
        this.offsetX,
        this.offsetY
      );
      const key = `${q},${r}`;
      
      // DEBUG CLICK MODE: Always handle debug clicks, even if tile is missing or unit is over pointer
      if (this.debugClick) {
        // Use tileByKeyAll for terrain info (shows ocean/land even if non-playable)
        const tileAll = this.tileByKeyAll.get(key);
        // Use tileByKeyPlayable to check if clickable
        const tilePlayable = this.tileByKeyPlayable.get(key);
        
        // Draw visible outline on clicked hex (even if tile is missing)
        this.drawDebugClickOutline(q, r);
        
        // Log tile info with consistent prefix (use tileByKeyAll for terrain, show playable status)
        if (!tileAll) {
          console.log(`[debugClick] hex=${q},${r} NO TILE (outside map bounds)`);
        } else {
          console.log(`[debugClick] hex=${q},${r} type=${tileAll.type} terrain=${tileAll.type} owner=${tileAll.owner ?? 'none'} region=${tileAll.region ?? 'none'} playable=${tileAll.isPlayable !== false} clickable=${!!tilePlayable}`);
        }
        
        // Emit Phaser game event with tile info
        this.game.events.emit('debug:tileClick', { 
          q, 
          r, 
          key, 
          hasTile: !!tile, 
          tile: tile ? {
            terrain: tile.type,
            ownerFaction: tile.owner,
            region: tile.region,
            isPlayable: tile.isPlayable !== false,
          } : null
        });
        
        // In debug mode, don't process normal clicks - just show debug info
        return;
      }
      
      // Check if clicked hex exists in tile map
      if (!this.tileByKey.has(key)) {
        // Off-map click - ignore
        return;
      }
      
      // UNIFIED PIPELINE: Check if top object is a unit AND click is on that unit's hex
      const top = currentlyOver?.[0] as any;
      const isUnitTop = top?.getData?.('kind') === 'unit' || (top?.name || '').startsWith('unit-');
      const clickedUnitHex = isUnitTop && 
                            top.getData('unitQ') === q && 
                            top.getData('unitR') === r;
      
      // EXPLICIT DEBUG LOGS
      console.log('[INPUT] down', { 
        q, 
        r, 
        key, 
        top: top?.name || 'none', 
        isUnitTop, 
        clickedUnitHex, 
        overCount: currentlyOver?.length || 0 
      });
      
      // If click is on a unit's own hex, emit unit-clicked and return
      if (clickedUnitHex) {
        const unitId = top.getData('unitId');
        console.log('[INPUT] unit click on own hex', { unitId, q, r });
        this.events.emit('unit-clicked', unitId);
        return;
      }
      
      // Otherwise, treat as tile click (but suppress if we were dragging)
      // Note: wasDraggingCamera is checked at the top of this handler, so we only get here if not dragging
      console.log('[INPUT] forward hex-clicked', { q, r });
      if ((this as any).anchorHexClickCallback) {
        (this as any).anchorHexClickCallback(q, r);
      } else {
        this.events.emit('hex-clicked', q, r);
      }

      // Start drag for region painting (calibration mode, NOT in debugClick mode)
      if (this.calibrationPreviewMode === 'region' && !this.debugClick) {
        this.isDraggingRegion = true;
        this.lastPaintedHexKey = key;
      }
    };
    
    // Bind the stored handler
    this.input.on('pointerdown', this._onTilePointerDown);

    // Handle region painting drag (pointermove while dragging)
    // Store handler function to prevent double-binding
    this._onTilePointerMove = (pointer: Phaser.Input.Pointer) => {
      // Runtime guard: check hexSize inside handler
      if (this.hexSize === null) {
        return;
      }
      
      // Skip if dragging camera
      if (this.isDraggingCamera) {
        return;
      }

      // Region painting drag (only in calibration mode, NOT in debugClick mode)
      if (this.calibrationPreviewMode === 'region' && !this.debugClick && this.isDraggingRegion && pointer.isDown) {
        const { q, r } = pixelToAxial(
          pointer.worldX,
          pointer.worldY,
          this.hexSize!,
          this.offsetX,
          this.offsetY
        );
        const key = `${q},${r}`;
        
        // Only emit if hex changed and tile exists
        if (key !== this.lastPaintedHexKey && this.tileByKey.has(key)) {
          if ((this as any).anchorHexClickCallback) {
            (this as any).anchorHexClickCallback(q, r);
          } else {
            this.events.emit('hex-clicked', q, r);
          }
          this.lastPaintedHexKey = key;
        }
      }

      // Hover outline (when NOT dragging camera)
      if (!this.isDraggingCamera && !this.isDraggingRegion) {
        const { q, r } = pixelToAxial(
          pointer.worldX,
          pointer.worldY,
          this.hexSize!,
          this.offsetX,
          this.offsetY
        );
        const key = `${q},${r}`;
        const tile = this.tileByKey.get(key);

        // Update hover outline
        if (tile && (!this.currentHoverHex || this.currentHoverHex.q !== q || this.currentHoverHex.r !== r)) {
          this.currentHoverHex = { q, r };
          this.drawHoverOutline(q, r);
        } else if (!tile && this.currentHoverHex) {
          // Clear hover when off-map
          this.clearHoverOutline();
          this.currentHoverHex = null;
        }
      }
    };
    
    // Bind the stored handler
    this.input.on('pointermove', this._onTilePointerMove);
  }

  /**
   * Draw hover outline for a hex
   */
  private drawHoverOutline(q: number, r: number): void {
    if (!this.hoverOutlineGraphics || this.hexSize === null) {
      return;
    }

    // Don't show hover if hex is selected
    if (this.selectedHex && this.selectedHex.q === q && this.selectedHex.r === r) {
      return;
    }

    const { x, y } = this.axialToPixel(q, r);
    const points = this.getHexPoints(x, y);

    this.hoverOutlineGraphics.clear();
    this.hoverOutlineGraphics.lineStyle(1, 0xffff00, 1); // Yellow thin outline
    this.hoverOutlineGraphics.beginPath();
    this.hoverOutlineGraphics.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i++) {
      this.hoverOutlineGraphics.lineTo(points[i].x, points[i].y);
    }
    this.hoverOutlineGraphics.closePath();
    this.hoverOutlineGraphics.strokePath();
  }

  /**
   * Clear hover outline
   */
  private clearHoverOutline(): void {
    if (this.hoverOutlineGraphics) {
      this.hoverOutlineGraphics.clear();
    }
  }

  /**
   * Draw debug click outline on a hex (for ?debugClick=1 mode)
   */
  private drawDebugClickOutline(q: number, r: number): void {
    if (this.hexSize === null) {
      return;
    }

    // Create or reuse debug click outline graphics
    if (!this.debugClickOutline) {
      this.debugClickOutline = this.add.graphics();
      this.debugClickOutline.setDepth(30); // Above everything
    }

    const { x, y } = this.axialToPixel(q, r);
    const points = this.getHexPoints(x, y);

    // Draw bright red outline (thick, high visibility)
    this.debugClickOutline.clear();
    this.debugClickOutline.lineStyle(3, 0xff0000, 1.0); // Red, thick, fully opaque
    this.debugClickOutline.beginPath();
    this.debugClickOutline.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i++) {
      this.debugClickOutline.lineTo(points[i].x, points[i].y);
    }
    this.debugClickOutline.closePath();
    this.debugClickOutline.strokePath();
  }

  /**
   * Dev-only assertion helper to verify interactive setup is valid
   */
  private assertInteractiveOK(go: Phaser.GameObjects.GameObject, label: string): void {
    const anyGo = go as any;
    const input = anyGo.input;
    if (input && typeof input.hitAreaCallback !== 'function') {
      console.warn('[InputMisconfig]', label, { 
        type: go.type, 
        name: anyGo.name || 'unnamed',
        hasInput: !!input,
        hitAreaCallback: typeof input.hitAreaCallback,
        input: input 
      });
    }
  }

  private redraw(): void {
    // Clear existing graphics (but NOT units - they are synced, not destroyed)
    this.hexGraphics.forEach((g) => g.destroy());
    this.cityLabels.forEach((l) => l.destroy());
    this.settlementSprites.forEach((s) => s.destroy());
    // UNITS: Do NOT destroy here - they are synced/updated in syncUnits() below
    // this.unitContainers.forEach((c) => c.destroy()); // REMOVED - units are synced, not recreated
    // this.unitHitZones.forEach((z) => z.destroy()); // REMOVED - zones are synced, not recreated
    this.unitHitAreaGraphics.forEach((g) => g.destroy());
    // this.unitOutlineSprites.forEach((s) => s.destroy()); // REMOVED - synced with containers
    // this.unitSelectionRings.forEach((g) => g.destroy()); // REMOVED - synced with containers
    // this.unitGroundingShadows.forEach((g) => g.destroy()); // REMOVED - synced with containers
    // this.unitBaseRings.forEach((g) => g.destroy()); // REMOVED - synced with containers
    this.reachableHighlightGraphics.forEach((g) => g.destroy());
    this.ownershipHighlightGraphics.forEach((g) => g.destroy());
    this.territoryHighlightGraphics.forEach((g) => g.destroy());
    this.debugMarkers.forEach((g) => g.destroy());
    this.hexOutlineGraphics.forEach((g) => g.destroy());
    if (this.gridBoundsGraphics) {
      this.gridBoundsGraphics.destroy();
      this.gridBoundsGraphics = null;
    }
    if (this.debugGridGraphics) {
      this.debugGridGraphics.destroy();
      this.debugGridGraphics = null;
    }
    if (this.terrainDebugGfx) {
      this.terrainDebugGfx.destroy();
      this.terrainDebugGfx = null;
    }
    if (this.hoverDebugGfx) {
      this.hoverDebugGfx.destroy();
      this.hoverDebugGfx = null;
    }
    this.hexGraphics.clear();
    this.cityLabels.clear();
    this.settlementSprites.clear();
    // UNITS: Do NOT clear here - they are synced, not recreated
    // this.unitContainers.clear(); // REMOVED
    // this.unitHitZones.clear(); // REMOVED
    this.unitHitAreaGraphics.clear();
    // this.unitOutlineSprites.clear(); // REMOVED - synced with containers
    // this.unitSelectionRings.clear(); // REMOVED - synced with containers
    this.reachableHighlightGraphics.clear();
    this.ownershipHighlightGraphics.clear();
    this.territoryHighlightGraphics.clear();
    this.debugMarkers = [];
    this.hexOutlineGraphics.clear();

    // Performance logging
    console.time('HexGridScene.redraw');
    const redrawStartTime = performance.now();
    
    // Diagnostics before drawing
    console.log('[HexGridScene] redraw(): Starting redraw', {
      tilesCount: this.tiles.length,
      unitsCount: this.units.length,
      overlayExists: !!this.mapOverlayImage,
      overlayTextureExists: this.mapOverlayImage ? this.textures.exists('map-overlay') : false,
      hexSize: this.hexSize,
    });
    
    if (this.debugRegion && !this.isCalibrationMode) {
      console.log('[HexGridScene] redraw() completed with debugRegion enabled. Region overlay should be visible.');
    }
    
    // Draw settlement sprites
    this.tiles.forEach((tile) => {
      if (tile.type === 'city') {
        const { x, y } = this.axialToPixel(tile.coord.q, tile.coord.r);
        const key = `city-${tile.coord.q},${tile.coord.r}`;
        
        // Draw settlement sprite if owner exists
        if (tile.owner && this.hexSize !== null) {
          // Determine if settlement is in Greenland
          const isInGreenland = tile.region === 'greenland';
          
          // Get settlement texture key (only for usa/denmark settlements)
          if (tile.owner && (tile.owner === 'usa' || tile.owner === 'denmark')) {
            const textureKey = getSettlementTextureKey({
              faction: tile.owner,
              isInGreenland,
            });
            
            // Remove old sprite if exists
            const oldSprite = this.settlementSprites.get(key);
            if (oldSprite) {
              oldSprite.destroy();
            }
            
            // Check if texture is loaded
            if (this.textures.exists(textureKey)) {
              // Create settlement sprite
              const settlementSprite = this.add.sprite(x, y, textureKey);
              settlementSprite.setOrigin(0.5, 0.5);
              settlementSprite.setDepth(4); // Above hex tiles and ownership highlights (depth 3)
              
              // Scale to fit hex size - make settlements much bigger
              const hexHeight = 2 * this.hexSize;
              const targetHeight = 1.5 * hexHeight; // Increased from 0.8 to 1.2 for much bigger settlements
              const spriteHeight = settlementSprite.height || 40;
              const scale = targetHeight / spriteHeight;
              settlementSprite.setScale(scale);
              
              this.settlementSprites.set(key, settlementSprite);
            }
          }
        }
        
        // City label removed - settlement sprites are clear enough
      }
    });

    // Draw hex tiles - optimized for gameplay mode
    const tileDrawStartTime = performance.now();
    const isCalibrationPreview = this.calibrationPreviewMode === 'terrain' || this.calibrationPreviewMode === 'manual' || this.calibrationPreviewMode === 'region';
    const isGameplayMode = !this.debugMap && !isCalibrationPreview;
    
    if (isGameplayMode && this.mapOverlayImage) {
      // PERFORMANCE FIX: In gameplay mode with overlay, batch draw all hex outlines into ONE Graphics object
      // instead of creating one Graphics per tile (saves ~6561 GameObjects)
      const hexGridGraphics = this.add.graphics();
      hexGridGraphics.setDepth(1);
      hexGridGraphics.lineStyle(1, 0x3b332b, 0.35); // Hex grid outline, 1px thick, color #3b332b, 35% opacity
      hexGridGraphics.setBlendMode(Phaser.BlendModes.OVERLAY);
      
      const overlayBounds = this.computeOverlayWorldBounds();
      let drawnCount = 0;
      
      this.tiles.forEach((tile) => {
        const { x, y } = this.axialToPixel(tile.coord.q, tile.coord.r);
        
        // Only draw hexes within overlay bounds (if overlay exists)
        if (overlayBounds) {
          const hexRadius = this.hexSize || 25;
          const padding = hexRadius * 0.5;
          if (x < overlayBounds.x - padding || 
              x > overlayBounds.x + overlayBounds.width + padding ||
              y < overlayBounds.y - padding || 
              y > overlayBounds.y + overlayBounds.height + padding) {
            return; // Skip hexes outside overlay bounds
          }
        }
        
        const points = this.getHexPoints(x, y);
        hexGridGraphics.beginPath();
        hexGridGraphics.moveTo(points[0].x, points[0].y);
        for (let i = 1; i < points.length; i++) {
          hexGridGraphics.lineTo(points[i].x, points[i].y);
        }
        hexGridGraphics.closePath();
        hexGridGraphics.strokePath();
        drawnCount++;
      });
      
      // Store the single batched graphics object
      this.hexGraphics.set('batched-grid', hexGridGraphics);
      console.log(`[HexGridScene] Batched hex grid: ${drawnCount} hexes in 1 Graphics object`);
    } else {
      // Debug/calibration mode: create individual Graphics per tile (needed for per-tile colors/fills)
      this.tiles.forEach((tile) => {
        this.createHex(tile);
      });
    }
    
    const tileDrawTime = performance.now() - tileDrawStartTime;
    console.log(`[HexGridScene] Tile drawing took ${tileDrawTime.toFixed(2)}ms for ${this.tiles.length} tiles`);
    
    // BUG FIX: Emit "Tiles rendered" AFTER tiles are actually drawn, not before
    this.emitBootStatus('Tiles rendered');
      
    // Only log terrain preview status if in terrain mode
      if (this.calibrationPreviewMode === 'terrain') {
        const hasImageData = !!this.imageData;
        const hasImageSamplingConfig = !!this.imageSamplingConfig;
        console.log('[calibrateMap] redraw in terrain mode', { hasImageData, hasImageSamplingConfig, oceanThreshold: this.calibrationOceanThreshold });
        
        if (hasImageData && hasImageSamplingConfig) {
          let oceanCount = 0;
          let landCount = 0;
          this.tiles.forEach((tile) => {
            const sampledColor = this.sampleImageColorAtHex(tile.coord.q, tile.coord.r);
            if (sampledColor) {
              const hex = sampledColor.replace('#', '');
              const rVal = parseInt(hex.substring(0, 2), 16);
              const gVal = parseInt(hex.substring(2, 4), 16);
              const bVal = parseInt(hex.substring(4, 6), 16);
              const terrain = classifyTerrain({ r: rVal, g: gVal, b: bVal }, { oceanThreshold: this.calibrationOceanThreshold });
              if (terrain === 'ocean') {
                oceanCount++;
              } else {
                landCount++;
              }
            } else {
              oceanCount++; // Out of bounds defaults to ocean
            }
          });
          console.log('[calibrateMap] terrain preview counts', { ocean: oceanCount, land: landCount, threshold: this.calibrationOceanThreshold });
        } else {
          console.warn('[calibrateMap] terrain preview mode but imageData or imageSamplingConfig missing!', { hasImageData, hasImageSamplingConfig });
      }
    }
    
    // Draw debug region overlay if enabled (calibration mode only)
    if (this.debugRegion && this.isCalibrationMode) {
      this.drawRegionDebugOverlay();
    }
    
    // Draw gameplay region debug overlay if enabled
    if (this.debugRegion && !this.isCalibrationMode) {
      this.drawGameplayRegionDebugOverlay();
    }

    // Sync units (update existing, create new, remove old) - with glide animations
    this.syncUnits();
    
    // Checkpoint: Units created
    this.emitBoot(`Units created (${this.units.length})`);

    // Draw terrain debug overlay if enabled (calibration mode only - filled hexes)
    if (this.debugTerrain && this.isCalibrationMode) {
      this.drawTerrainDebugOverlay();
    }
    
    // Draw gameplay terrain debug overlay if enabled (thick outlines only)
    if (this.debugTerrain && !this.isCalibrationMode) {
      this.drawGameplayTerrainDebugOverlay();
    }

    // Add debug markers if enabled
    if (this.debugMap) {
      this.drawDebugMarkers();
    }

    // Draw debug grid overlay if enabled
    if (this.debugGrid) {
      this.drawDebugGrid();
    }

    // Camera fitting is now handled by overlay creation (if overlay exists)
    // or can be called manually via fitCameraToOverlay()
    // Legacy tile-based fitting is disabled when overlay is present
    
    // Performance logging
    const redrawTotalTime = performance.now() - redrawStartTime;
    console.timeEnd('HexGridScene.redraw');
    const objectCount = this.children.list.length;
    console.log(`[HexGridScene] redraw() complete: ${objectCount} GameObjects in ${redrawTotalTime.toFixed(2)}ms`);
    
    // DEBUG: Log interactive objects after redraw
    const DEBUG_INPUT = new URLSearchParams(window.location.search).get('debugInput') === '1';
    if (DEBUG_INPUT) {
      // List all interactive objects sorted by depth
      const interactiveObjects: Array<{ obj: any; depth: number; name: string; type: string }> = [];
      this.children.list.forEach((child: any) => {
        if (child.input && child.input.enabled !== false) {
          interactiveObjects.push({
            obj: child,
            depth: child.depth || 0,
            name: child.name || 'unnamed',
            type: child.type || 'unknown',
          });
        }
      });
      interactiveObjects.sort((a, b) => b.depth - a.depth); // Sort by depth descending
      console.log(`[HexGridScene] Interactive objects after redraw (top 20 by depth):`, 
        interactiveObjects.slice(0, 20).map(item => ({
          type: item.type,
          name: item.name,
          depth: item.depth,
          hasHitArea: !!item.obj.input?.hitArea,
        }))
      );
      
      // Check overlay and background image interactivity
      if (this.mapOverlayImage) {
        console.log('[HexGridScene] mapOverlayImage interactivity:', {
          hasInput: !!this.mapOverlayImage.input,
          inputEnabled: this.mapOverlayImage.input?.enabled !== false,
          depth: this.mapOverlayImage.depth,
        });
      }
      if (this.backgroundImage) {
        console.log('[HexGridScene] backgroundImage interactivity:', {
          hasInput: !!this.backgroundImage.input,
          inputEnabled: this.backgroundImage.input?.enabled !== false,
          depth: this.backgroundImage.depth,
        });
      }
    }
    
    // Clear hover outline on redraw
    this.clearHoverOutline();
    this.currentHoverHex = null;
    
    // Reset redraw scheduled flag
    this.redrawScheduled = false;
    
    // BUG FIX: Ensure boot completes even if overlay is never set
    // This guarantees boot:ready fires after tiles and units are rendered
    this.maybeFinishBootAfterRedraw();
  }
  
  /**
   * Check if boot can be completed after redraw (independent of overlay)
   * BUG FIX: Makes boot completion independent of overlay path
   */
  private maybeFinishBootAfterRedraw(): void {
    // Don't emit if already emitted
    if (this.hasEmittedReady) {
      return;
    }
    
    // Don't emit if no tiles (map not loaded yet)
    if (this.tiles.length === 0) {
      return;
    }
    
    // If camera hasn't been fitted yet, fit to tiles as fallback
    if (!this.hasInitialFit && !this.hasFittedCamera) {
      this.emitBootStatus('Fitting camera to tiles (fallback)');
      this.fitCameraToTilesBounds();
      this.hasInitialFit = true;
      this.hasFittedCamera = true;
    }
    
    // Emit boot:ready now that tiles and units are rendered
    this.emitBootReadyOnce();
  }
  
  /**
   * Schedule a redraw on the next animation frame (coalesces multiple calls)
   * BUG FIX: Prevents blocking the main thread during boot with multiple redraws
   */
  private scheduleRedraw(): void {
    if (this.redrawScheduled) {
      return; // Already scheduled, skip
    }
    this.redrawScheduled = true;
    requestAnimationFrame(() => {
      this.redraw();
    });
  }

  // REMOVED: createHexHitArea() - per-tile hit polygons removed for performance
  // Using global tile input handler (setupTileInput) instead

  private createHex(tile: Tile): void {
    if (this.hexSize === null) {
      throw new Error('hexSize not set. Cannot create hex.');
    }
    
    const { q, r } = tile.coord;
    const { x, y } = this.axialToPixel(q, r);
    const key = `${q},${r}`;
    
    const graphics = this.add.graphics();
    this.hexGraphics.set(key, graphics);
    graphics.setDepth(1); // Hex tiles below units
    
    this.drawHexTile(graphics, x, y, tile);
  }

  private hexOutlineGraphics: Map<string, Phaser.GameObjects.Graphics> = new Map();

  private drawHexOutline(x: number, y: number, color: number, lineWidth: number): void {
    if (this.hexSize === null) {
      console.warn('[HexGridScene] drawHexOutline: hexSize is null');
      return;
    }
    
    const key = `${x},${y}`;
    // Remove existing outline for this position
    this.clearHexOutline(key);
    
    const graphics = this.add.graphics();
    graphics.setDepth(25); // Above everything (units are at 20, so this is above them)
    graphics.lineStyle(lineWidth, color, 1);
    
    const points = this.getHexPoints(x, y);
    graphics.beginPath();
    graphics.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i++) {
      graphics.lineTo(points[i].x, points[i].y);
    }
    graphics.closePath();
    graphics.strokePath();
    
    this.hexOutlineGraphics.set(key, graphics);
    
    // Log only in debug mode to avoid spam
    if (this.debugHitAreas) {
      console.log(`[HexGridScene] drawHexOutline: created outline at (${x.toFixed(1)}, ${y.toFixed(1)}), color=0x${color.toString(16)}, lineWidth=${lineWidth}, depth=25`);
    }
  }

  private clearHexOutline(key: string): void {
    const graphics = this.hexOutlineGraphics.get(key);
    if (graphics) {
      graphics.destroy();
      this.hexOutlineGraphics.delete(key);
    }
  }

  public sampleImageColorAtHex(q: number, r: number): string | null {
    if (!this.imageData || !this.imageSamplingConfig) return null;
    if (this.hexSize === null) return null;

    // Get hex center in game pixel coordinates (uses same hexSize as rendering)
    const { x: gameX, y: gameY } = axialToPixel(q, r, this.hexSize, this.offsetX, this.offsetY);

    // Convert to image pixel coordinates
    // Image is centered at (offsetX + imageOffsetX, offsetY + imageOffsetY)
    // Image pixel (0,0) is at (offsetX + imageOffsetX - imgWidth*scale/2, offsetY + imageOffsetY - imgHeight*scale/2)
    const imgPixelX = (gameX - this.offsetX - this.imageSamplingConfig.offsetX + (this.imageSamplingConfig.imgWidth * this.imageSamplingConfig.scale / 2)) / this.imageSamplingConfig.scale;
    const imgPixelY = (gameY - this.offsetY - this.imageSamplingConfig.offsetY + (this.imageSamplingConfig.imgHeight * this.imageSamplingConfig.scale / 2)) / this.imageSamplingConfig.scale;

    // Check bounds
    const imgX = Math.floor(imgPixelX);
    const imgY = Math.floor(imgPixelY);
    
    if (imgX < 0 || imgX >= this.imageSamplingConfig.imgWidth || imgY < 0 || imgY >= this.imageSamplingConfig.imgHeight) {
      return null; // Out of bounds
    }

    // Sample pixel from ImageData
    const index = (imgY * this.imageSamplingConfig.imgWidth + imgX) * 4;
    const red = this.imageData.data[index];
    const green = this.imageData.data[index + 1];
    const blue = this.imageData.data[index + 2];

    // Convert to hex string
    const hex = `#${[red, green, blue].map(x => {
      const hex = Math.round(x).toString(16);
      return hex.length === 1 ? '0' + hex : hex;
    }).join('')}`;

    return hex;
  }

  private getTileColor(tile: Tile): number {
    const { q, r } = tile.coord;
    
    // In manual mode, use manually assigned terrain
    if (this.calibrationPreviewMode === 'manual') {
      const manualTerrain = this.getManualTerrain(q, r);
      if (manualTerrain) {
        return manualTerrain === 'ocean' ? 0x1e5bff : 0x8b5a2b;
      }
      // If no manual assignment, show as neutral gray
      return 0x95a5a6;
    }
    
    // In calibration mode with terrain preview, classify and use terrain colors
    if (this.calibrationPreviewMode === 'terrain' && this.imageData && this.imageSamplingConfig) {
      const sampledColor = this.sampleImageColorAtHex(q, r);
      if (sampledColor) {
        // Extract RGB from hex string
        const hex = sampledColor.replace('#', '');
        const rVal = parseInt(hex.substring(0, 2), 16);
        const gVal = parseInt(hex.substring(2, 4), 16);
        const bVal = parseInt(hex.substring(4, 6), 16);
        
        // Classify terrain using shared classifier
        const terrain = classifyTerrain({ r: rVal, g: gVal, b: bVal }, { oceanThreshold: this.calibrationOceanThreshold });
        
        // Return terrain colors (high alpha for visibility)
        if (terrain === 'ocean') {
          return 0x1e5bff; // Blue for ocean
        } else {
          return 0x8b5a2b; // Brown for land
        }
      }
      // Fall back to default ocean color if out of bounds
      return 0x1e5bff; // Blue (ocean)
    }
    
    // In calibration mode with color preview, try to sample color from image first
    if (this.imageData && this.imageSamplingConfig) {
      const sampledColor = this.sampleImageColorAtHex(tile.coord.q, tile.coord.r);
      if (sampledColor) {
        const hex = sampledColor.replace('#', '');
        return parseInt(hex, 16);
      }
      // Fall back to default ocean color if out of bounds
      return 0x34495e; // Dark blue-gray (ocean)
    }

    // If tile has a sampled color, use it (for land/ocean only)
    if (tile.color && (tile.type === 'land' || tile.type === 'ocean')) {
      // Convert hex string to number (remove # and parse)
      const hex = tile.color.replace('#', '');
      return parseInt(hex, 16);
    }
    
    // Otherwise use default colors
    switch (tile.type) {
      case 'ocean':
        return 0x34495e; // Dark blue-gray
      case 'land':
        if (tile.owner === 'denmark') return 0xe74c3c; // Red
        if (tile.owner === 'usa') return 0x3498db; // Blue
        return 0x95a5a6; // Neutral gray
      case 'denmarkHome':
        return 0xc0392b; // Dark red
      case 'usaHome':
        return 0x2980b9; // Dark blue
      case 'flightPath':
        if (tile.owner === 'denmark') return 0xe67e22; // Orange-red when Denmark owns
        if (tile.owner === 'usa') return 0x3498db; // Blue when USA owns
        return 0xf39c12; // Orange/yellow for neutral flight path
      case 'city':
        if (tile.owner === 'denmark') return 0xc0392b; // Dark red
        if (tile.owner === 'usa') return 0x2980b9; // Dark blue
        return 0x95a5a6; // Neutral (shouldn't happen)
      default:
        return 0x95a5a6;
    }
  }

  private drawHexTile(
    graphics: Phaser.GameObjects.Graphics,
    x: number,
    y: number,
    tile: Tile,
    isSelected: boolean = false,
    isReachable: boolean = false
  ): void {
    // In gameplay mode (non-debug), don't draw fills - overlay is primary visual
    // But always draw black outlines to show the hex grid
    const isCalibrationPreview = this.calibrationPreviewMode === 'terrain' || this.calibrationPreviewMode === 'manual' || this.calibrationPreviewMode === 'region';
    const isGameplayMode = !this.debugMap && !isCalibrationPreview && !isSelected && !isReachable;
    
    const points = this.getHexPoints(x, y);
    
    // In normal gameplay mode, draw black outlines only (no fills)
    // But only if the hex is within the map overlay bounds (if overlay exists)
    if (isGameplayMode) {
      // Check if hex is within overlay bounds (if overlay exists)
      if (this.mapOverlayImage) {
        const overlayBounds = this.computeOverlayWorldBounds();
        if (overlayBounds) {
          // Check if hex center is within overlay bounds (with small padding for hexes on the edge)
          const hexRadius = this.hexSize || 25;
          const padding = hexRadius * 0.5; // Small padding to include hexes partially on the edge
          if (x < overlayBounds.x - padding || 
              x > overlayBounds.x + overlayBounds.width + padding ||
              y < overlayBounds.y - padding || 
              y > overlayBounds.y + overlayBounds.height + padding) {
            return; // Hex is outside overlay bounds, don't draw
          }
        }
      }
      
      graphics.lineStyle(1, 0x3b332b, 0.35); // Hex grid outline, 1px thick, color #3b332b, 35% opacity
      graphics.setBlendMode(Phaser.BlendModes.OVERLAY); // Overlay blend mode
      graphics.beginPath();
      graphics.moveTo(points[0].x, points[0].y);
      for (let i = 1; i < points.length; i++) {
        graphics.lineTo(points[i].x, points[i].y);
      }
      graphics.closePath();
      graphics.strokePath();
      return; // Skip the rest for normal gameplay mode
    }
    
    // In terrain preview mode, use solid terrain colors with distinct fills and outlines
    if (this.calibrationPreviewMode === 'terrain' && this.imageData && this.imageSamplingConfig && !isSelected && !isReachable) {
      // Check for manual terrain override first
      const manualTerrain = this.getManualTerrain(tile.coord.q, tile.coord.r);
      let terrain: 'ocean' | 'land' | null = null;
      
      if (manualTerrain) {
        // Use manual override
        terrain = manualTerrain;
      } else {
        // Determine terrain from sampled color
        const sampledColor = this.sampleImageColorAtHex(tile.coord.q, tile.coord.r);
        if (sampledColor) {
          const hex = sampledColor.replace('#', '');
          const rVal = parseInt(hex.substring(0, 2), 16);
          const gVal = parseInt(hex.substring(2, 4), 16);
          const bVal = parseInt(hex.substring(4, 6), 16);
          terrain = classifyTerrain({ r: rVal, g: gVal, b: bVal }, { oceanThreshold: this.calibrationOceanThreshold });
        }
      }
      
      // Use solid terrain colors - fill first, then stroke
      if (terrain === 'ocean') {
        graphics.fillStyle(0x1e5bff, 0.6); // Blue fill, alpha 0.6
        graphics.lineStyle(1, 0x0b2a8f, 1); // Darker blue outline
      } else {
        graphics.fillStyle(0x8b5a2b, 0.5); // Brown fill, alpha 0.5
        graphics.lineStyle(1, 0x4a2f14, 1); // Dark brown outline
      }
      
      graphics.beginPath();
      graphics.moveTo(points[0].x, points[0].y);
      for (let i = 1; i < points.length; i++) {
        graphics.lineTo(points[i].x, points[i].y);
      }
      graphics.closePath();
      graphics.fillPath(); // Fill first
      graphics.strokePath(); // Then stroke
    } else if (this.calibrationPreviewMode === 'region' && !isSelected && !isReachable) {
      // Region mode: draw terrain at 50% opacity first, then region on top
      const key = `${tile.coord.q},${tile.coord.r}`;
      const region = this.regionMap.get(key);
      
      // First, draw terrain background at 50% opacity
      const manualTerrain = this.getManualTerrain(tile.coord.q, tile.coord.r);
      let terrainColor: number;
      if (manualTerrain === 'ocean') {
        terrainColor = 0x1e5bff; // Blue
      } else if (manualTerrain === 'land') {
        terrainColor = 0x8b5a2b; // Brown
      } else {
        // Determine terrain from sampled color
        const sampledColor = this.sampleImageColorAtHex(tile.coord.q, tile.coord.r);
        if (sampledColor) {
          const hex = sampledColor.replace('#', '');
          const rVal = parseInt(hex.substring(0, 2), 16);
          const gVal = parseInt(hex.substring(2, 4), 16);
          const bVal = parseInt(hex.substring(4, 6), 16);
          const terrain = classifyTerrain({ r: rVal, g: gVal, b: bVal }, { oceanThreshold: this.calibrationOceanThreshold });
          terrainColor = terrain === 'ocean' ? 0x1e5bff : 0x8b5a2b;
        } else {
          terrainColor = 0x1e5bff; // Default to ocean
        }
      }
      
      // Draw terrain background at 50% opacity
      graphics.fillStyle(terrainColor, 0.5);
      graphics.beginPath();
      graphics.moveTo(points[0].x, points[0].y);
      for (let i = 1; i < points.length; i++) {
        graphics.lineTo(points[i].x, points[i].y);
      }
      graphics.closePath();
      graphics.fillPath();
      
      // Then draw region color on top if assigned
      if (region) {
        const regionColors: Record<string, number> = {
          usa: 0xff0000,
          canada: 0xff6600,
          europe: 0x0000ff,
          denmark: 0xff00ff,
          greenland: 0x00ff00,
          africa: 0xffff00,
          centralAmerica: 0xff00aa,
        };
        const regionColor = regionColors[region] || 0x95a5a6;
        graphics.fillStyle(regionColor, 0.7); // Region at 70% opacity on top of 50% terrain
        graphics.beginPath();
        graphics.moveTo(points[0].x, points[0].y);
        for (let i = 1; i < points.length; i++) {
          graphics.lineTo(points[i].x, points[i].y);
        }
        graphics.closePath();
        graphics.fillPath();
      }
      
      // Draw outline
      graphics.lineStyle(1, 0x2c3e50, 0.8);
      graphics.beginPath();
      graphics.moveTo(points[0].x, points[0].y);
      for (let i = 1; i < points.length; i++) {
        graphics.lineTo(points[i].x, points[i].y);
      }
      graphics.closePath();
      graphics.strokePath();
    } else {
      // Normal mode: use computed color
      const baseColor = this.getTileColor(tile);
      const color = isSelected ? 0xf39c12 : isReachable ? 0x2ecc71 : baseColor;
      const lineWidth = isSelected ? 3 : isReachable ? 2 : 1;
      const lineColor = isSelected ? 0xf39c12 : isReachable ? 0x27ae60 : 0x2c3e50;
      
      graphics.lineStyle(lineWidth, lineColor, 1);
      
      // Fill in debug mode or calibration preview modes
      if (this.debugMap || this.calibrationPreviewMode !== 'color') {
        // In terrain/manual preview modes, use higher alpha for visibility
        const alpha = (this.calibrationPreviewMode === 'terrain' || this.calibrationPreviewMode === 'manual') ? 0.9 : (tile.type === 'ocean' ? 0.6 : 0.8);
        graphics.fillStyle(color, alpha);
      }
      
      graphics.beginPath();
      graphics.moveTo(points[0].x, points[0].y);
      for (let i = 1; i < points.length; i++) {
        graphics.lineTo(points[i].x, points[i].y);
      }
      graphics.closePath();
      
      // Fill in debug mode or calibration preview modes
      if (this.debugMap || this.calibrationPreviewMode !== 'color') {
        graphics.fillPath();
      }
      graphics.strokePath();
    }
    
    // Settlement sprites are drawn separately in redraw() method
    // This method only draws hex tile graphics, not city markers
  }

  /**
   * Calculate hex distance between two hex coordinates
   */
  private hexDistance(coord1: { q: number; r: number }, coord2: { q: number; r: number }): number {
    const dq = coord2.q - coord1.q;
    const dr = coord2.r - coord1.r;
    return (Math.abs(dq) + Math.abs(dq + dr) + Math.abs(dr)) / 2;
  }

  /**
   * Sync units: update existing, create new, remove old - with glide animations
   */
  private syncUnits(): void {
    if (this.hexSize === null) {
      console.warn('[HexGridScene] Cannot sync units: hexSize not set');
      return;
    }

    const debugGlide = typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('debugGlide');
    const currentUnitIds = new Set<string>();

    // Sync each unit in state
    this.units.forEach((unit) => {
      if (unit.health <= 0) return;

      currentUnitIds.add(unit.id);
      const key = `unit-${unit.id}`;
      const newHexKey = `${unit.coord.q},${unit.coord.r}`;
      const oldHexKey = this.unitLastHex.get(unit.id);

      // Compute desired world position
      const { x, y } = this.axialToPixel(unit.coord.q, unit.coord.r);

      const container = this.unitContainers.get(key);
      const zone = this.unitHitZones.get(key);

      if (!container) {
        // Unit doesn't exist - create it instantly
        if (debugGlide) {
          console.log('[GLIDE] Creating new unit', unit.id, 'at', newHexKey);
        }
        this.createUnit(unit);
      } else {
        // Unit exists - check if position changed
        if (oldHexKey !== newHexKey) {
          // Position changed - start glide animation
          // Stop any existing tween
          const existingTween = this.unitTweens.get(unit.id);
          if (existingTween) {
            existingTween.stop();
            this.unitTweens.delete(unit.id);
          }

          // Calculate distance for duration
          const oldCoord = oldHexKey ? (() => {
            const [q, r] = oldHexKey.split(',').map(Number);
            return { q, r };
          })() : { q: unit.coord.q, r: unit.coord.r };
          const steps = this.hexDistance(oldCoord, unit.coord);
          // Fixed 1 second (1000ms) duration for all unit glides
          const duration = 1000;

          if (debugGlide) {
            console.log('[GLIDE]', unit.id, oldHexKey, '->', newHexKey, 'duration', duration, 'steps', steps);
          }

          // Tween container position
          const tween = this.tweens.add({
            targets: container,
            x,
            y,
            duration,
            ease: 'Sine.easeInOut',
            onComplete: () => {
              // Ensure final position is exact
              container.x = x;
              container.y = y;
              this.unitTweens.delete(unit.id);
            },
          });
          this.unitTweens.set(unit.id, tween);

          // Also tween zone position (hit area)
          if (zone) {
            this.tweens.add({
              targets: zone,
              x,
              y,
              duration,
              ease: 'Sine.easeInOut',
              onComplete: () => {
                zone.x = x;
                zone.y = y;
              },
            });
          }

          // Update last hex
          this.unitLastHex.set(unit.id, newHexKey);
        }
        // If position didn't change, do nothing (no teleport, no tween)
      }
    });

    // Cleanup removed units
    this.unitContainers.forEach((container, key) => {
      const unitId = key.replace('unit-', '');
      if (!currentUnitIds.has(unitId)) {
        // Unit no longer exists - destroy it
        const tween = this.unitTweens.get(unitId);
        if (tween) {
          tween.stop();
          this.unitTweens.delete(unitId);
        }
        container.destroy();
        this.unitContainers.delete(key);
        this.unitLastHex.delete(unitId);

        // Clean up sprite tracking maps
        this.unitSprite.delete(unitId);
        this.unitLastDisplayMode.delete(unitId);

        // Also clean up related objects
        const zone = this.unitHitZones.get(key);
        if (zone) {
          zone.destroy();
          this.unitHitZones.delete(key);
        }
        const outline = this.unitOutlineSprites.get(key);
        if (outline) {
          outline.destroy();
          this.unitOutlineSprites.delete(key);
        }
        const ring = this.unitSelectionRings.get(key);
        if (ring) {
          ring.destroy();
          this.unitSelectionRings.delete(key);
        }
        const shadow = this.unitGroundingShadows.get(key);
        if (shadow) {
          shadow.destroy();
          this.unitGroundingShadows.delete(key);
        }
        const baseRing = this.unitBaseRings.get(key);
        if (baseRing) {
          baseRing.destroy();
          this.unitBaseRings.delete(key);
        }
        const hitAreaGfx = this.unitHitAreaGraphics.get(key);
        if (hitAreaGfx) {
          hitAreaGfx.destroy();
          this.unitHitAreaGraphics.delete(key);
        }
      }
    });
  }

  /**
   * Determine unit display mode based on current tile terrain
   */
  private getUnitDisplayMode(unit: Unit): UnitDisplayMode {
    const key = `${unit.coord.q},${unit.coord.r}`;
    const tile = this.tileByKeyAll.get(key);
    if (!tile) {
      console.warn(`[HexGridScene] getUnitDisplayMode: tile not found at (${unit.coord.q}, ${unit.coord.r}), defaulting to land`);
      return 'land';
    }
    if (tile.type === 'ocean') {
      return 'ocean';
    }
    return 'land';
  }

  /**
   * Create unit visuals once (assumes unit does not exist yet)
   */
  private createUnit(unit: Unit): void {
    if (unit.health <= 0) return;

    if (this.hexSize === null) {
      console.warn('[HexGridScene] Cannot create unit: hexSize not set');
      return;
    }

    const { x, y } = this.axialToPixel(unit.coord.q, unit.coord.r);
    const key = `unit-${unit.id}`;
    
    // This function assumes the unit does not exist yet - no cleanup needed
    
    // Determine display mode (land vs ocean)
    const displayMode = this.getUnitDisplayMode(unit);
    
    // Get texture key for unit sprite
    const textureKey = getUnitTextureKey({
      faction: unit.faction,
      unitType: unit.type,
      displayMode,
    });
    
    // Check if texture is loaded
    if (!this.textures.exists(textureKey)) {
      console.warn(`[HexGridScene] Unit texture not loaded: ${textureKey}, falling back to graphics`);
      // Fallback to old graphics rendering if texture not loaded
    const container = this.add.container(x, y);
    this.unitContainers.set(key, container);
      this.drawUnitFallback(unit, container);
      return;
    }
    
    // Get visual config for this unit type
    const visualConfig = getUnitVisualConfig(textureKey);
    
    // Compute scale to fit hex size
    const hexHeight = 2 * this.hexSize;
    const targetHeight = 1.5 * hexHeight;
    const sourceImage = this.textures.get(textureKey).getSourceImage();
    const baseSpriteHeight = sourceImage.height || 30;
    const scale = targetHeight / baseSpriteHeight;
    
    // Create container at hex center
    const container = this.add.container(x, y);
    this.unitContainers.set(key, container);
    // Depth will be set to 1000 after making it interactive (see below)
    
    // Get sprite dimensions for shadow/ring calculations
    const spriteWidth = sourceImage.width || 40;
    const spriteHeight = sourceImage.height || 30;
    const baseWidth = spriteWidth * scale * visualConfig.hitAreaWidth;
    const baseHeight = spriteHeight * scale * visualConfig.hitAreaHeight;
    const baseY = 0; // Base is at origin (container center)
    
    // Create grounding shadow (elliptical, below everything)
    const shadow = this.add.graphics();
    shadow.setDepth(7); // Below sprites but above hex tiles
    const shadowColor = 0x2c1810; // Dark brown
    const shadowOpacity = 0.25; // 25% opacity
    // Shadow is slightly larger and offset downward
    const shadowWidth = baseWidth * 1.2;
    const shadowHeight = baseHeight * 0.8;
    const shadowOffsetY = baseHeight * 0.15; // Slight downward offset
    shadow.fillStyle(shadowColor, shadowOpacity);
    shadow.fillEllipse(0, baseY + shadowOffsetY, shadowWidth, shadowHeight);
    container.add(shadow);
    this.unitGroundingShadows.set(key, shadow);
    
    // Create subtle base ring (always visible, brighter when selected)
    const baseRing = this.add.graphics();
    baseRing.setDepth(8); // Below sprites but above shadow
    const isSelected = this.selectedUnitId === unit.id;
    const ringOpacity = isSelected ? 0.3 : 0.12; // Brighter when selected
    // Determine ring color based on faction
    let ringColor = 0x3498db; // Default blue
    if (unit.faction === 'denmark') {
      ringColor = 0xe74c3c; // Red for Denmark
    } else if (unit.faction === 'greenland') {
      ringColor = 0x27ae60; // Green for Greenland
    } else if (unit.faction.startsWith('locals-')) {
      ringColor = 0xf39c12; // Orange for local defenders
    }
    baseRing.lineStyle(1, ringColor, ringOpacity);
    baseRing.strokeEllipse(0, baseY, baseWidth, baseHeight);
    container.add(baseRing);
    this.unitBaseRings.set(key, baseRing);
    
    // Create outline/shadow sprite (behind main sprite)
    const outlineSprite = this.add.sprite(0, 0, textureKey);
    outlineSprite.setOrigin(visualConfig.originX, visualConfig.originY);
    outlineSprite.setScale(scale * visualConfig.outlineScale);
    outlineSprite.setTint(0x000000); // Black tint for shadow
    outlineSprite.setAlpha(visualConfig.outlineAlpha);
    outlineSprite.setDepth(9); // Behind main sprite
    container.add(outlineSprite);
    this.unitOutlineSprites.set(key, outlineSprite);
    
    // Create main sprite with base-anchored origin
    const sprite = this.add.sprite(0, 0, textureKey);
    sprite.setOrigin(visualConfig.originX, visualConfig.originY);
    sprite.setScale(scale);
    sprite.setDepth(10);
    container.add(sprite);
    
    // Store sprite and display mode for land/ocean switching
    this.unitSprite.set(key, sprite);
    this.unitLastDisplayMode.set(unit.id, displayMode);
    
    // Selection ring is now handled by base ring (brightness changes when selected)
    // Keep selectionRings map for cleanup but don't create separate selection ring
    
    // Create hit area matching brass base (ellipse at bottom of sprite)
    // No need to check for oldZone - createUnit assumes unit doesn't exist
    
    // Compute hit area dimensions based on sprite and config (reuse baseWidth/baseHeight from above)
    const hitAreaWidth = baseWidth;
    const hitAreaHeight = baseHeight;
    
    // EMERGENCY FIX: Container is NOT interactive - only the zone is
    container.setDepth(1000);
    // Ensure container is NOT interactive
    if (container.input) {
      container.disableInteractive();
    }
    
    // EMERGENCY FIX: Shrink unit hit area to <= 0.8 * hexSize to prevent overlap with neighboring tiles
    const maxHitSize = (this.hexSize || 25) * 0.8;
    const baseW = Math.min(maxHitSize, hitAreaWidth);
    const baseH = Math.min(maxHitSize, hitAreaHeight);
    
    // Create zone as child of container so it moves with the unit during tweens
    // Zone position is relative to container (0, 0 since container is at unit position)
    const zone = this.add.zone(0, 0, baseW, baseH);
    zone.setDepth(20); // Above hex tiles and unit containers
    container.add(zone); // Add zone to container so it moves with unit
    
    // Use elliptical hit area centered at zone position (x, y)
    // Phaser Ellipse width/height are full dimensions, not radius
    const ellipse = new Phaser.Geom.Ellipse(0, 0, baseW, baseH);
    zone.setInteractive(ellipse, Phaser.Geom.Ellipse.Contains);
    if (zone.input) {
      zone.input.cursor = 'pointer';
    }
    this.assertInteractiveOK(zone, `unit-hit-zone-${key}`);
    
    // Tag zone as unit for tile input handler detection (with unit coord for hex comparison)
    zone.setName(`unit-${unit.id}`);
    zone.setData('kind', 'unit');
    zone.setData('unitId', unit.id);
    zone.setData('unitQ', unit.coord.q);
    zone.setData('unitR', unit.coord.r);
    
    // Unit click handler on zone (only interactive element)
    // UNIFIED PIPELINE: Emit unit-clicked but do NOT stop propagation - let global handler decide
    zone.on('pointerdown', (pointer: Phaser.Input.Pointer) => {
      // Suppress unit click if we were dragging camera
      if (this.wasDraggingCamera || this.isDraggingCamera) {
        console.log('[HexGridScene] UNIT ZONE click suppressed (was dragging camera)', unit.id);
        return;
      }
      
      // UNIFIED PIPELINE: Remove stopPropagation - global handler will route correctly
      // Just emit unit-clicked for selection; global handler will check if click is on unit's hex
      console.log('[HexGridScene] UNIT ZONE clicked', unit.id, { 
        unitQ: unit.coord.q, 
        unitR: unit.coord.r 
      });
      // Emit unit-clicked but don't block - global handler will route based on hex coords
      this.events.emit('unit-clicked', unit.id);
      // DO NOT call event.stopPropagation() - let global handler process the click
    });
    this.unitHitZones.set(key, zone);
    
    // Draw debug hit area visual if enabled
    if (this.debugHitAreas) {
      const oldDebugGraphics = this.unitHitAreaGraphics.get(key);
      if (oldDebugGraphics) oldDebugGraphics.destroy();
      
      const debugGraphics = this.add.graphics();
      debugGraphics.setDepth(21);
      debugGraphics.lineStyle(2, 0x00ff00, 1);
      debugGraphics.strokeEllipse(0, baseY, hitAreaWidth, hitAreaHeight);
      container.add(debugGraphics); // Add to container so it moves with unit
      this.unitHitAreaGraphics.set(key, debugGraphics);
    }
    
    // Store last hex position after creation
    this.unitLastHex.set(unit.id, `${unit.coord.q},${unit.coord.r}`);
  }
  
  /**
   * Refresh unit selection visual (base ring opacity) without recreating the unit
   */
  private refreshUnitSelectionVisual(unit: Unit): void {
    const key = `unit-${unit.id}`;
    const baseRing = this.unitBaseRings.get(key);
    if (!baseRing) return;

    const baseWidth = (baseRing as any)._baseWidth ?? 40;
    const baseHeight = (baseRing as any)._baseHeight ?? 30;
    const isSelected = this.selectedUnitId === unit.id;
    const ringOpacity = isSelected ? 0.3 : 0.12;
    // Determine ring color based on faction
    const ringColor =
      unit.faction === 'denmark' ? 0xe74c3c :
      unit.faction === 'greenland' ? 0x27ae60 :
      unit.faction.startsWith('locals-') ? 0xf39c12 :
      0x3498db;

    baseRing.clear();
    baseRing.lineStyle(1, ringColor, ringOpacity);
    baseRing.strokeEllipse(0, 0, baseWidth, baseHeight);
  }
  
  /**
   * Safe SFX playback helper - never blocks gameplay
   */
  private playSfx(key: string, volume = 0.6): void {
    const debugSfx = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('debugSfx') === '1';
    if (!this.cache.audio.exists(key)) {
      if (debugSfx) {
        console.warn('[SFX] missing key (skipping)', { key, keys: this.cache.audio.getKeys() });
      }
      return; // IMPORTANT: do not affect movement
    }
    this.sound.play(key, { volume });
    if (debugSfx) {
      console.log('[SFX] play', key);
    }
  }

  /**
   * Called when a unit successfully moves - plays appropriate SFX based on destination
   * 
   * Rules:
   * - If destination terrain is ocean → play sfx-move-sea
   * - If destination terrain is land AND region is greenland → play sfx-move-land-greenland
   * - If destination terrain is land AND region is NOT greenland → play sfx-move-land-world
   */
  public onUnitMoved(unitId: string, destCoord: HexCoord): void {
    const destKey = `${destCoord.q},${destCoord.r}`;
    // Use tileByKeyAll for terrain detection (includes all tiles, not just playable)
    const tile = this.tileByKeyAll.get(destKey);
    if (!tile) return;

    const terrain = (tile.type ?? '').toLowerCase();
    const region = (tile.region ?? '').toLowerCase();
    const isOcean = terrain === 'ocean' || terrain === 'sea' || terrain === 'water';
    const isGreenland = region === 'greenland';

    // Choose SFX based on destination terrain and region
    if (isOcean) {
      this.playSfx('sfx-move-sea');
    } else if (isGreenland) {
      this.playSfx('sfx-move-land-greenland');
    } else {
      this.playSfx('sfx-move-land-world');
    }
  }

  /**
   * Play movement SFX if conditions are met (land tile, not Greenland)
   * @deprecated Use onUnitMoved instead
   */
  private maybePlayMoveSfx(unitId: string, destTile: Tile | undefined, destKey: string): void {
    const debugSfx = typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('debugSfx');
    
    if (!destTile) {
      if (debugSfx) {
        console.log('[SFX]', { unitId, destKey, tileType: undefined, region: undefined, played: false, reason: 'no tile' });
      }
      return;
    }

    const isOcean = destTile.type === 'ocean';
    const region = (destTile.region ?? '').toLowerCase();
    const isGreenland = region === 'greenland';

    // For now we ONLY play world-land
    if (isOcean) {
      if (debugSfx) {
        console.log('[SFX]', { unitId, destKey, tileType: destTile.type, region: destTile.region, played: false, reason: 'ocean' });
      }
      return;
    }
    if (isGreenland) {
      if (debugSfx) {
        console.log('[SFX]', { unitId, destKey, tileType: destTile.type, region: destTile.region, played: false, reason: 'greenland' });
      }
      return;
    }

    // Dedupe so repeated update passes don't replay
    const last = this.lastMoveSfxKeyByUnit.get(unitId);
    const sig = `world-land@${destKey}`;
    if (last === sig) {
      if (debugSfx) {
        console.log('[SFX]', { unitId, destKey, tileType: destTile.type, region: destTile.region, played: false, reason: 'duplicate' });
      }
      return;
    }
    this.lastMoveSfxKeyByUnit.set(unitId, sig);

    if (debugSfx) {
      console.log('[SFX]', { unitId, destKey, tileType: destTile.type, region: destTile.region, played: true });
    }

    this.sound.play('sfx-move-land-world', { volume: 0.4 });
  }

  /**
   * Destroy all visuals for a unit (cleanup helper)
   */
  private destroyUnitVisual(unitId: string): void {
    const key = `unit-${unitId}`;

    // Stop and remove tween
    this.unitTweens.get(unitId)?.stop();
    this.unitTweens.delete(unitId);
    this.unitLastHex.delete(unitId);

    // Destroy container (this will destroy all children including zone, sprites, etc.)
    this.unitContainers.get(key)?.destroy();
    this.unitContainers.delete(key);

    // Destroy hit zone (if not already destroyed by container)
    this.unitHitZones.get(key)?.destroy();
    this.unitHitZones.delete(key);

    // Destroy other related objects
    this.unitOutlineSprites.get(key)?.destroy();
    this.unitOutlineSprites.delete(key);

    this.unitSelectionRings.get(key)?.destroy();
    this.unitSelectionRings.delete(key);

    this.unitGroundingShadows.get(key)?.destroy();
    this.unitGroundingShadows.delete(key);

    this.unitBaseRings.get(key)?.destroy();
    this.unitBaseRings.delete(key);

    this.unitHitAreaGraphics.get(key)?.destroy();
    this.unitHitAreaGraphics.delete(key);
    
    // Clean up sprite tracking maps
    this.unitSprite.delete(unitId);
    this.unitLastDisplayMode.delete(unitId);
  }

  /**
   * Fallback unit rendering using graphics (if sprite textures not loaded)
   */
  private drawUnitFallback(unit: Unit, container: Phaser.GameObjects.Container): void {
    if (this.hexSize === null) return;
    
    const baseWidth = 40;
    const baseHeight = 30;
    const hexHeight = 2 * this.hexSize;
    const targetHeight = 0.9 * hexHeight;
    const scale = targetHeight / baseHeight;
    
    // Draw unit background
    const bg = this.add.graphics();
    bg.fillStyle(unit.faction === 'denmark' ? 0xe74c3c : unit.faction === 'greenland' ? 0x27ae60 : 0x3498db, 0.9);
    bg.fillRoundedRect(-baseWidth / 2, -baseHeight / 2, baseWidth, baseHeight, 4);
    if (this.selectedUnitId === unit.id) {
      bg.lineStyle(3, 0xff0000, 1);
    } else {
      bg.lineStyle(2, 0x2c3e50, 1);
    }
    bg.strokeRoundedRect(-baseWidth / 2, -baseHeight / 2, baseWidth, baseHeight, 4);
    container.add(bg);
    
    // Add unit type label
    const label = this.add.text(5, -8, unit.type.toUpperCase(), {
      fontSize: '10px',
      color: '#ffffff',
      fontFamily: 'Arial',
      fontStyle: 'bold',
    });
    container.add(label);
    
    // Health indicator removed per user request
    
    container.setScale(scale);
    container.setDepth(1000);
    
    // BUG FIX: For fallback units, also use a zone with elliptical hit area (not oversized container)
    // This keeps hit areas consistent between normal and fallback rendering
    // Create zone as child of container so it moves with the unit during tweens
    // BUG FIX: Make fallback unit hit area smaller to avoid overlap with adjacent hexes
    const fallbackBaseW = Math.min((this.hexSize || 25) * 0.9, baseWidth);
    const fallbackBaseH = Math.min((this.hexSize || 25) * 0.65, baseHeight);
    
    const fallbackZone = this.add.zone(0, 0, fallbackBaseW, fallbackBaseH);
    fallbackZone.setDepth(20);
    container.add(fallbackZone); // Add zone to container so it moves with unit
    
    // Use elliptical hit area centered at zone position (x, y)
    const fallbackEllipse = new Phaser.Geom.Ellipse(0, 0, fallbackBaseW, fallbackBaseH);
    fallbackZone.setInteractive(fallbackEllipse, Phaser.Geom.Ellipse.Contains);
    if (fallbackZone.input) {
      fallbackZone.input.cursor = 'pointer';
    }
    
    // Tag zone as unit for tile input handler detection (with unit coord for hex comparison)
    fallbackZone.setName(`unit-${unit.id}`);
    fallbackZone.setData('kind', 'unit');
    fallbackZone.setData('unitId', unit.id);
    fallbackZone.setData('unitQ', unit.coord.q);
    fallbackZone.setData('unitR', unit.coord.r);
    
    // Unit click handler on zone (only interactive element)
    // UNIFIED PIPELINE: Emit unit-clicked but do NOT stop propagation - let global handler decide
    fallbackZone.on('pointerdown', () => {
      // UNIFIED PIPELINE: Remove stopPropagation - global handler will route correctly
      // Just emit unit-clicked for selection; global handler will check if click is on unit's hex
      console.log('[HexGridScene] UNIT ZONE (fallback) clicked', unit.id);
      this.events.emit('unit-clicked', unit.id);
      // DO NOT call event.stopPropagation() - let global handler process the click
    });
    
    // Store zone for cleanup
    this.unitHitZones.set(`unit-${unit.id}`, fallbackZone);
  }

  /**
   * Draw gameplay region debug overlay showing region assignments for all tiles.
   * Only draws when debugRegion flag is enabled via ?debugRegion=1 URL param in gameplay mode.
   * Uses tile.region directly from Tile objects (not calibration regionMap).
   * Ocean: very light blue, land with region: fill by region color, land without region: grey fill.
   */
  private drawGameplayRegionDebugOverlay(): void {
    if (this.hexSize === null) {
      console.warn('[HexGridScene] Cannot draw gameplay region debug overlay: hexSize not set');
      return;
    }

    if (this.tiles.length === 0) {
      console.warn('[HexGridScene] Cannot draw gameplay region debug overlay: no tiles');
      return;
    }

    // Create or reuse graphics layer
    if (!this.gameplayRegionDebugGfx) {
      this.gameplayRegionDebugGfx = this.add.graphics();
      this.gameplayRegionDebugGfx.setDepth(12); // Above map overlay (0) and hex tiles, below units (20)
    }

    // Clear previous drawing
    this.gameplayRegionDebugGfx.clear();

    // Region color mapping (distinct obvious colors)
    const regionColors: Record<string, number> = {
      usa: 0xff0000, // Red
      canada: 0xff6600, // Orange
      europe: 0x0000ff, // Blue
      denmark: 0xff00ff, // Magenta
      greenland: 0x00ff00, // Green
      africa: 0xffff00, // Yellow
      centralAmerica: 0xff00aa, // Pink
    };

    // Count regions for summary log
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
    let oceanCount = 0;

    // Draw region overlay for each tile
    for (const tile of this.tiles) {
      const { x, y } = this.axialToPixel(tile.coord.q, tile.coord.r);
      const points = this.getHexPoints(x, y);

      let fillColor: number;
      let fillAlpha: number = 0.25; // Translucent

      if (tile.type === 'ocean') {
        // Ocean: very light blue or no fill
        fillColor = 0x1e5bff; // Light blue
        fillAlpha = 0.1; // Very light
        oceanCount++;
      } else if (tile.region && regionColors[tile.region]) {
        // Land with region: use region color
        fillColor = regionColors[tile.region];
        fillAlpha = 0.25;
        regionCounts[tile.region] = (regionCounts[tile.region] || 0) + 1;
      } else {
        // Land without region: grey
        fillColor = 0x95a5a6; // Grey
        fillAlpha = 0.25;
        regionCounts.unassignedLand++;
      }

      // Draw filled hex
      this.gameplayRegionDebugGfx.fillStyle(fillColor, fillAlpha);
      this.gameplayRegionDebugGfx.beginPath();
      this.gameplayRegionDebugGfx.moveTo(points[0].x, points[0].y);
      for (let i = 1; i < points.length; i++) {
        this.gameplayRegionDebugGfx.lineTo(points[i].x, points[i].y);
      }
      this.gameplayRegionDebugGfx.closePath();
      this.gameplayRegionDebugGfx.fillPath();

      // Draw thin outline
      this.gameplayRegionDebugGfx.lineStyle(1, 0x2c3e50, 0.6);
      this.gameplayRegionDebugGfx.beginPath();
      this.gameplayRegionDebugGfx.moveTo(points[0].x, points[0].y);
      for (let i = 1; i < points.length; i++) {
        this.gameplayRegionDebugGfx.lineTo(points[i].x, points[i].y);
      }
      this.gameplayRegionDebugGfx.closePath();
      this.gameplayRegionDebugGfx.strokePath();
    }

    console.log('[HexGridScene] Drew gameplay region debug overlay:', {
      ...regionCounts,
      ocean: oceanCount,
      totalTiles: this.tiles.length,
    });
  }

  private getHexPoints(centerX: number, centerY: number): Array<{ x: number; y: number }> {
    if (this.hexSize === null) {
      throw new Error('hexSize not set. Cannot compute hex points.');
    }
    const points: Array<{ x: number; y: number }> = [];
    for (let i = 0; i < 6; i++) {
      const angle = (Math.PI / 3) * i - Math.PI / 6; // Pointy top
      points.push({
        x: centerX + this.hexSize * Math.cos(angle),
        y: centerY + this.hexSize * Math.sin(angle),
      });
    }
    return points;
  }

  /**
   * Draw gameplay terrain debug overlay showing thick outlines for all tiles.
   * Only draws when debugTerrain flag is enabled via ?debugTerrain=1 URL param in gameplay mode.
   * Ocean tiles: blue outline, all other tiles: brown outline.
   */
  private drawGameplayTerrainDebugOverlay(): void {
    if (this.hexSize === null) {
      console.warn('[HexGridScene] Cannot draw gameplay terrain debug overlay: hexSize not set');
      return;
    }

    if (this.tiles.length === 0) {
      console.warn('[HexGridScene] Cannot draw gameplay terrain debug overlay: no tiles');
      return;
    }

    // Create or reuse graphics layer
    if (!this.gameplayTerrainDebugGfx) {
      this.gameplayTerrainDebugGfx = this.add.graphics();
      this.gameplayTerrainDebugGfx.setDepth(15); // Above map overlay and hex tiles, below units
    }

    // Clear previous drawing
    this.gameplayTerrainDebugGfx.clear();

    // Draw thick outlines for each tile
    for (const tile of this.tiles) {
      const { x, y } = this.axialToPixel(tile.coord.q, tile.coord.r);
      const points = this.getHexPoints(x, y);

      // Ocean tiles: blue outline, all others: brown outline
      if (tile.type === 'ocean') {
        this.gameplayTerrainDebugGfx.lineStyle(3, 0x0066ff, 0.9); // Blue, thick, high alpha
      } else {
        this.gameplayTerrainDebugGfx.lineStyle(3, 0x8b5a2b, 0.9); // Brown, thick, high alpha
      }

      // Draw hex outline
      this.gameplayTerrainDebugGfx.beginPath();
      this.gameplayTerrainDebugGfx.moveTo(points[0].x, points[0].y);
      for (let i = 1; i < points.length; i++) {
        this.gameplayTerrainDebugGfx.lineTo(points[i].x, points[i].y);
      }
      this.gameplayTerrainDebugGfx.closePath();
      this.gameplayTerrainDebugGfx.strokePath();
    }

    console.log('[HexGridScene] Drew gameplay terrain debug overlay:', {
      tileCount: this.tiles.length,
      oceanTiles: this.tiles.filter(t => t.type === 'ocean').length,
      nonOceanTiles: this.tiles.filter(t => t.type !== 'ocean').length,
    });
  }

  /**
   * Draw terrain debug overlay showing terrain classification for all tiles.
   * Only draws when debugTerrain flag is enabled via ?debugTerrain=1 URL param.
   */
  private drawTerrainDebugOverlay(): void {
    if (this.hexSize === null) {
      console.warn('[HexGridScene] Cannot draw terrain debug overlay: hexSize not set');
      return;
    }

    if (this.tiles.length === 0) {
      console.warn('[HexGridScene] Cannot draw terrain debug overlay: no tiles');
      return;
    }

    // Create or reuse graphics layer
    if (!this.terrainDebugGfx) {
      this.terrainDebugGfx = this.add.graphics();
      this.terrainDebugGfx.setDepth(5); // Above map overlay (0) but below units (10+)
    }

    // Clear previous drawing
    this.terrainDebugGfx.clear();

    // Terrain color mapping
    // Ocean: blue, Land: brown, Home tiles: special colors but with brown stroke
    const getTerrainColor = (terrain: string): { fill: number; fillAlpha: number; stroke: number; strokeAlpha: number; isLand: boolean } => {
      switch (terrain) {
        case 'ocean':
          return { fill: 0x1e5bff, fillAlpha: 0.25, stroke: 0x0b2a8f, strokeAlpha: 0.9, isLand: false };
        case 'land':
          return { fill: 0x8b5a2b, fillAlpha: 0.22, stroke: 0x4a2f14, strokeAlpha: 0.95, isLand: true };
        case 'usaHome':
          return { fill: 0xff00ff, fillAlpha: 0.25, stroke: 0x4a2f14, strokeAlpha: 0.95, isLand: true }; // Magenta fill, brown stroke
        case 'denmarkHome':
          return { fill: 0xffaa00, fillAlpha: 0.25, stroke: 0x4a2f14, strokeAlpha: 0.95, isLand: true }; // Orange fill, brown stroke
        case 'flightPath':
          return { fill: 0xffff00, fillAlpha: 0.25, stroke: 0x4a2f14, strokeAlpha: 0.95, isLand: true }; // Yellow fill, brown stroke
        case 'city':
          return { fill: 0xcc00cc, fillAlpha: 0.25, stroke: 0x4a2f14, strokeAlpha: 0.95, isLand: true }; // Purple fill, brown stroke
        default:
          // Unknown terrain: treat as land (brown)
          return { fill: 0x8b5a2b, fillAlpha: 0.22, stroke: 0x4a2f14, strokeAlpha: 0.95, isLand: true };
      }
    };

    // Count terrain types for summary log
    let oceanCount = 0;
    let landCount = 0;
    let otherCount = 0;

    // Draw terrain overlay for each tile
    for (const tile of this.tiles) {
      const { x, y } = this.axialToPixel(tile.coord.q, tile.coord.r);
      const colors = getTerrainColor(tile.type);
      const points = this.getHexPoints(x, y);

      // Count terrain types
      if (tile.type === 'ocean') {
        oceanCount++;
      } else if (colors.isLand) {
        landCount++;
      } else {
        otherCount++;
      }

      // Draw filled hex with alpha
      this.terrainDebugGfx.fillStyle(colors.fill, colors.fillAlpha);
      this.terrainDebugGfx.beginPath();
      this.terrainDebugGfx.moveTo(points[0].x, points[0].y);
      for (let i = 1; i < points.length; i++) {
        this.terrainDebugGfx.lineTo(points[i].x, points[i].y);
      }
      this.terrainDebugGfx.closePath();
      this.terrainDebugGfx.fillPath();

      // Draw thick stroke (width 2)
      this.terrainDebugGfx.lineStyle(2, colors.stroke, colors.strokeAlpha);
      this.terrainDebugGfx.beginPath();
      this.terrainDebugGfx.moveTo(points[0].x, points[0].y);
      for (let i = 1; i < points.length; i++) {
        this.terrainDebugGfx.lineTo(points[i].x, points[i].y);
      }
      this.terrainDebugGfx.closePath();
      this.terrainDebugGfx.strokePath();
    }

    console.log(`[HexGridScene] Terrain overlay counts { ocean: ${oceanCount}, land: ${landCount}, other: ${otherCount} }`);
  }

  /**
   * Draw region debug overlay showing region assignments for all tiles.
   * Only draws when debugRegion flag is enabled via ?debugRegion=1 URL param.
   */
  private drawRegionDebugOverlay(): void {
    if (this.hexSize === null) {
      console.warn('[HexGridScene] Cannot draw region debug overlay: hexSize not set');
      return;
    }

    if (this.tiles.length === 0) {
      console.warn('[HexGridScene] Cannot draw region debug overlay: no tiles');
      return;
    }

    // Create or reuse graphics layer
    if (!this.regionDebugGfx) {
      this.regionDebugGfx = this.add.graphics();
      this.regionDebugGfx.setDepth(5); // Above map overlay (0) but below units (10+)
    }

    // Clear previous drawing
    this.regionDebugGfx.clear();

    // Region color mapping
    const regionColors: Record<string, number> = {
      usa: 0xff0000, // Red
      canada: 0xff6600, // Orange
      europe: 0x0000ff, // Blue
      denmark: 0xff00ff, // Magenta
      greenland: 0x00ff00, // Green
      africa: 0xffff00, // Yellow
      centralAmerica: 0xff00aa, // Pink
    };

    // Count regions for summary log
    const regionCounts: Record<string, number> = {
      usa: 0,
      canada: 0,
      europe: 0,
      denmark: 0,
      greenland: 0,
      africa: 0,
      centralAmerica: 0,
    };
    let unassignedLand = 0;
    let oceanCount = 0;

    // Draw region overlay for each tile
    for (const tile of this.tiles) {
      const { x, y } = this.axialToPixel(tile.coord.q, tile.coord.r);
      const key = `${tile.coord.q},${tile.coord.r}`;
      const region = this.regionMap.get(key);
      const points = this.getHexPoints(x, y);

      let fillColor: number;
      let fillAlpha: number = 0.4; // Translucent

      if (tile.type === 'ocean') {
        fillColor = 0x1e5bff; // Blue for ocean
        oceanCount++;
      } else if (region && regionColors[region]) {
        fillColor = regionColors[region];
        regionCounts[region] = (regionCounts[region] || 0) + 1;
      } else {
        fillColor = 0x95a5a6; // Gray for unassigned land
        unassignedLand++;
      }

      // Draw filled hex with alpha
      this.regionDebugGfx.fillStyle(fillColor, fillAlpha);
      this.regionDebugGfx.beginPath();
      this.regionDebugGfx.moveTo(points[0].x, points[0].y);
      for (let i = 1; i < points.length; i++) {
        this.regionDebugGfx.lineTo(points[i].x, points[i].y);
      }
      this.regionDebugGfx.closePath();
      this.regionDebugGfx.fillPath();

      // Draw thin outline
      this.regionDebugGfx.lineStyle(1, 0x2c3e50, 0.8);
      this.regionDebugGfx.beginPath();
      this.regionDebugGfx.moveTo(points[0].x, points[0].y);
      for (let i = 1; i < points.length; i++) {
        this.regionDebugGfx.lineTo(points[i].x, points[i].y);
      }
      this.regionDebugGfx.closePath();
      this.regionDebugGfx.strokePath();
    }

    console.log('[HexGridScene] Region overlay counts', {
      ...regionCounts,
      unassignedLand,
      ocean: oceanCount,
    });
  }

  /**
   * Draw hover outline for terrain debug mode.
   */
  private drawHoverDebugOutline(x: number, y: number): void {
    if (this.hexSize === null) return;

    // Create or reuse hover graphics
    if (!this.hoverDebugGfx) {
      this.hoverDebugGfx = this.add.graphics();
      this.hoverDebugGfx.setDepth(6); // Just above terrain debug overlay
    }

    // Clear and redraw
    this.hoverDebugGfx.clear();
    this.hoverDebugGfx.lineStyle(4, 0xffffff, 1); // Thick white outline

    const points = this.getHexPoints(x, y);
    this.hoverDebugGfx.beginPath();
    this.hoverDebugGfx.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i++) {
      this.hoverDebugGfx.lineTo(points[i].x, points[i].y);
    }
    this.hoverDebugGfx.closePath();
    this.hoverDebugGfx.strokePath();
  }

  private axialToPixel(q: number, r: number): { x: number; y: number } {
    if (this.hexSize === null) {
      throw new Error('hexSize not set. Call updateHexSize() before rendering.');
    }
    return axialToPixel(q, r, this.hexSize, this.offsetX, this.offsetY);
  }

  /**
   * Draw debug grid overlay showing all clickable hex tiles.
   * Only draws when debugGrid flag is enabled via ?debugGrid=1 URL param.
   */
  private drawDebugGrid(): void {
    if (this.hexSize === null) {
      console.warn('[HexGridScene] Cannot draw debug grid: hexSize not set');
      return;
    }

    if (this.tiles.length === 0) {
      console.warn('[HexGridScene] Cannot draw debug grid: no tiles');
      return;
    }

    // Create or reuse graphics layer
    if (!this.debugGridGraphics) {
      this.debugGridGraphics = this.add.graphics();
      this.debugGridGraphics.setDepth(2); // Above overlay (0) but below units (10+)
    }

    // Clear previous drawing
    this.debugGridGraphics.clear();

    // Two-pass outline for maximum visibility:
    // 1. Thick black outline (creates contrast on any background)
    // 2. Thinner red outline (high-contrast color)
    const blackWidth = 4;
    const blackAlpha = 0.9;
    const redWidth = 2;
    const redAlpha = 1.0;
    const redColor = 0xff0000;

    // Draw outline for each tile
    let drawnCount = 0;
    for (const tile of this.tiles) {
      // Use the SAME coordinate function used for hit areas
      const { x, y } = this.axialToPixel(tile.coord.q, tile.coord.r);
      
      // Get hex corner points (same method used for hit areas)
      const points = this.getHexPoints(x, y);
      
      // First pass: thick black outline
      this.debugGridGraphics.lineStyle(blackWidth, 0x000000, blackAlpha);
      this.debugGridGraphics.beginPath();
      this.debugGridGraphics.moveTo(points[0].x, points[0].y);
      for (let i = 1; i < points.length; i++) {
        this.debugGridGraphics.lineTo(points[i].x, points[i].y);
      }
      this.debugGridGraphics.closePath();
      this.debugGridGraphics.strokePath();
      
      // Second pass: thinner red outline on top
      this.debugGridGraphics.lineStyle(redWidth, redColor, redAlpha);
      this.debugGridGraphics.beginPath();
      this.debugGridGraphics.moveTo(points[0].x, points[0].y);
      for (let i = 1; i < points.length; i++) {
        this.debugGridGraphics.lineTo(points[i].x, points[i].y);
      }
      this.debugGridGraphics.closePath();
      this.debugGridGraphics.strokePath();
      
      drawnCount++;
    }

    console.log(`[HexGridScene] Debug grid enabled: drew ${drawnCount} hex outlines`);
    console.log(`[HexGridScene] Debug grid style: width=${redWidth} (red) / ${blackWidth} (black), alpha=${redAlpha} (red) / ${blackAlpha} (black), color=0x${redColor.toString(16)}`);
  }

  private drawDebugMarkers(): void {
    if (this.hexSize === null || this.tiles.length === 0) return;
    
    // Find origin hex if it exists
    const originHex = this.tiles.find(t => t.coord.q === 0 && t.coord.r === 0);
    const firstTile = this.tiles[0];
    const secondTile = this.tiles.length > 1 ? this.tiles[1] : null;
    
    // Draw marker for origin (0,0)
    const originPixel = this.axialToPixel(0, 0);
    const originMarker = this.add.graphics();
    originMarker.fillStyle(0xff0000, 1); // Red circle
    originMarker.fillCircle(originPixel.x, originPixel.y, 5);
    originMarker.setDepth(30);
    this.debugMarkers.push(originMarker);
    
    // Draw marker for first tile
    const firstPixel = this.axialToPixel(firstTile.coord.q, firstTile.coord.r);
    const firstMarker = this.add.graphics();
    firstMarker.fillStyle(0x00ff00, 1); // Green circle
    firstMarker.fillCircle(firstPixel.x, firstPixel.y, 5);
    firstMarker.setDepth(30);
    this.debugMarkers.push(firstMarker);
    
    // Draw marker for second tile if available
    if (secondTile) {
      const secondPixel = this.axialToPixel(secondTile.coord.q, secondTile.coord.r);
      const secondMarker = this.add.graphics();
      secondMarker.fillStyle(0x0000ff, 1); // Blue circle
      secondMarker.fillCircle(secondPixel.x, secondPixel.y, 5);
      secondMarker.setDepth(30);
      this.debugMarkers.push(secondMarker);
    }
  }

  /**
   * Compute overlay world bounds in world coordinates.
   * Returns a Phaser.Geom.Rectangle representing the overlay's display bounds.
   */
  private computeOverlayWorldBounds(): Phaser.Geom.Rectangle | null {
    if (!this.mapOverlayImage) {
      return null;
    }

    // Get display dimensions (accounts for scale)
    const displayWidth = this.mapOverlayImage.displayWidth;
    const displayHeight = this.mapOverlayImage.displayHeight;
    
    // Since origin is (0.5, 0.5), top-left corner is at (x - displayWidth/2, y - displayHeight/2)
    const x = this.mapOverlayImage.x - displayWidth / 2;
    const y = this.mapOverlayImage.y - displayHeight / 2;
    
    return new Phaser.Geom.Rectangle(x, y, displayWidth, displayHeight);
  }


  /**
   * Try to fit camera with deferred retry mechanism.
   * Only fits when overlay is ready and camera viewport is valid.
   */
  private tryFitCameraDeferred(): void {
    const MAX_RETRIES = 5;
    
    // Refresh scale if available
    if (this.scale && typeof (this.scale as any).refresh === 'function') {
      (this.scale as any).refresh();
    }
    
    // Try on next tick
    this.time.delayedCall(0, () => {
      if (this.tryFitCamera()) {
        // Success - camera fitted
        this.hasFittedCamera = true;
        this.cameraFitRetryCount = 0;
        
        logBoot('Camera fit complete');
        
        // Set camera bounds for CameraDirector
        if (this.cameraDirector) {
          const bounds = this.computeOverlayWorldBounds();
          if (bounds) {
            const padX = bounds.width * 0.05;
            const padY = bounds.height * 0.05;
            this.cameraDirector.setWorldBounds({
              x: bounds.x - padX,
              y: bounds.y - padY,
              width: bounds.width + 2 * padX,
              height: bounds.height + 2 * padY,
            });
          }
        }
        
        // Emit ready event for React to show canvas
        this.events.emit('camera-ready');
      } else {
        // Failed - retry if we haven't exceeded max retries
        this.cameraFitRetryCount++;
        if (this.cameraFitRetryCount < MAX_RETRIES) {
          this.time.delayedCall(50, () => {
            this.tryFitCameraDeferred();
          });
        } else {
          console.warn('[HexGridScene] Failed to fit camera after', MAX_RETRIES, 'retries');
          // Still emit ready event to avoid blocking UI
          this.events.emit('camera-ready');
        }
      }
    });
  }

  /**
   * Attempt to fit camera. Returns true if successful, false if conditions not met.
   */
  private tryFitCamera(): boolean {
    const bounds = this.computeOverlayWorldBounds();
    if (!bounds) {
      return false;
    }

    const camera = this.cameras.main;
    const viewportWidth = camera.width;
    const viewportHeight = camera.height;
    
    // Check if camera viewport is valid
    if (viewportWidth <= 0 || viewportHeight <= 0) {
      return false;
    }
    
    // Check if overlay bounds are valid
    if (bounds.width <= 0 || bounds.height <= 0) {
      return false;
    }
    
    // All conditions met - fit camera
    this.fitCameraToOverlay();
    return true;
  }

  /**
   * Fit camera to overlay bounds (overlay is source-of-truth for camera fit).
   * Assumes all preconditions are met (overlay exists, camera viewport valid, etc.)
   */
  private fitCameraToOverlay(): void {
    const bounds = this.computeOverlayWorldBounds();
    if (!bounds) {
      console.warn('[HexGridScene] Cannot fit camera to overlay: overlay not created');
      return;
    }

    const camera = this.cameras.main;
    const viewportWidth = camera.width;
    const viewportHeight = camera.height;

    // Compute padding as percentage of overlay size (5%)
    const padX = bounds.width * 0.05;
    const padY = bounds.height * 0.05;

    // Compute zoom to fit bounds with padding
    const zoomX = viewportWidth / (bounds.width + 2 * padX);
    const zoomY = viewportHeight / (bounds.height + 2 * padY);
    const computedZoom = Math.min(zoomX, zoomY);

    // Make camera start 4x more zoomed-in than fit-to-screen
    const desiredZoom = computedZoom * 4;

    // Clamp zoom to reasonable limits (increased MAX_ZOOM to allow 4x zoom)
    const MIN_ZOOM = 0.1;
    const MAX_ZOOM = 4.5;
    const zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, desiredZoom));

    // Set camera bounds with padding
    camera.setBounds(
      bounds.x - padX,
      bounds.y - padY,
      bounds.width + 2 * padX,
      bounds.height + 2 * padY
    );

    // Center camera on bounds
    camera.centerOn(bounds.centerX, bounds.centerY);

    // Set zoom
    camera.setZoom(zoom);

    console.log('[HexGridScene] Overlay bounds', {
      x: bounds.x,
      y: bounds.y,
      w: bounds.width,
      h: bounds.height,
    }, 'viewport', {
      w: viewportWidth,
      h: viewportHeight,
    }, 'computedZoom', zoom);
  }

  private fitCameraToMap(): void {
    // Legacy function - now redirects to overlay-based fitting if overlay exists
    if (this.mapOverlayImage) {
      this.fitCameraToOverlay();
      return;
    }

    // Fallback to tile-based fitting if no overlay
    if (this.tiles.length === 0) {
      console.warn('[HexGridScene] Cannot fit camera: no tiles');
      return;
    }
    if (this.hexSize === null) {
      console.warn('[HexGridScene] Cannot fit camera: hexSize not set');
      return;
    }

    // Compute world bounds from all tiles
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    for (const tile of this.tiles) {
      const { x, y } = this.axialToPixel(tile.coord.q, tile.coord.r);
      // Hex radius (distance from center to corner)
      const hexRadius = this.hexSize;
      
      // Expand bounds to include hex radius
      minX = Math.min(minX, x - hexRadius);
      maxX = Math.max(maxX, x + hexRadius);
      minY = Math.min(minY, y - hexRadius);
      maxY = Math.max(maxY, y + hexRadius);
    }

    const boundsWidth = maxX - minX;
    const boundsHeight = maxY - minY;
    const boundsCenterX = minX + boundsWidth / 2;
    const boundsCenterY = minY + boundsHeight / 2;

    // Get camera viewport size
    const camera = this.cameras.main;
    const viewportWidth = camera.width;
    const viewportHeight = camera.height;

    // Compute zoom to fit bounds (with 0.95 padding)
    const zoomX = (viewportWidth / boundsWidth) * 0.95;
    const zoomY = (viewportHeight / boundsHeight) * 0.95;
    let zoom = Math.min(zoomX, zoomY);

    // Clamp zoom to reasonable limits
    zoom = Math.max(0.1, Math.min(2.0, zoom));

    // Set camera bounds
    camera.setBounds(minX, minY, boundsWidth, boundsHeight);

    // Center camera on bounds
    camera.centerOn(boundsCenterX, boundsCenterY);

    // Set zoom
    camera.setZoom(zoom);

    console.log('[HexGridScene] Camera fitted to map:', {
      bounds: { minX, maxX, minY, maxY, width: boundsWidth, height: boundsHeight },
      center: { x: boundsCenterX, y: boundsCenterY },
      viewport: { width: viewportWidth, height: viewportHeight },
      zoom,
      tileCount: this.tiles.length,
    });
  }

  /**
   * Add highlights for owned tiles of a specific settlement (additive, doesn't clear existing)
   */
  private addOwnershipHighlights(ownedHexKeys: Set<string>): void {
    if (this.hexSize === null) {
      console.warn('[HexGridScene] Cannot highlight owned tiles: hexSize not set');
      return;
    }
    
    // Draw blue overlay on each owned hex (only if not already highlighted)
    ownedHexKeys.forEach((hexKey) => {
      // Skip if already highlighted
      if (this.ownershipHighlightGraphics.has(hexKey)) {
        return;
      }
      
      const [q, r] = hexKey.split(',').map(Number);
      const { x, y } = this.axialToPixel(q, r);
      const points = this.getHexPoints(x, y);
      
      const graphics = this.add.graphics();
      graphics.setDepth(3); // Above hex tiles but below units
      graphics.fillStyle(0x3498db, 0.3); // Blue with 30% opacity
      graphics.beginPath();
      graphics.moveTo(points[0].x, points[0].y);
      for (let i = 1; i < points.length; i++) {
        graphics.lineTo(points[i].x, points[i].y);
      }
      graphics.closePath();
      graphics.fillPath();
      
      this.ownershipHighlightGraphics.set(hexKey, graphics);
    });
  }

  /**
   * Sync ownership highlights based on all US settlements in Greenland
   * This should be called whenever settlements are created, captured, or tiles are updated
   */
  public syncOwnershipHighlights(settlements: Array<{ coord: HexCoord; owner: Faction; ownedHexes: Set<string> }>): void {
    if (this.hexSize === null) {
      return;
    }

    // Collect all hexes that should be highlighted (US settlements in Greenland)
    const shouldHighlight = new Set<string>();
    const usGreenlandSettlements = settlements.filter(s => {
      // Check if settlement is in Greenland by looking at the tile
      const tile = this.tiles.find(t => t.coord.q === s.coord.q && t.coord.r === s.coord.r);
      return s.owner === 'usa' && tile && tile.region === 'greenland';
    });

    usGreenlandSettlements.forEach(s => {
      s.ownedHexes.forEach(hexKey => shouldHighlight.add(hexKey));
    });

    // Remove highlights for hexes that should no longer be highlighted
    const toRemove: string[] = [];
    this.ownershipHighlightGraphics.forEach((_, hexKey) => {
      if (!shouldHighlight.has(hexKey)) {
        toRemove.push(hexKey);
      }
    });
    toRemove.forEach(hexKey => {
      const graphics = this.ownershipHighlightGraphics.get(hexKey);
      if (graphics) {
        graphics.destroy();
        this.ownershipHighlightGraphics.delete(hexKey);
      }
    });

    // Add highlights for hexes that should be highlighted but aren't yet
    shouldHighlight.forEach(hexKey => {
      if (!this.ownershipHighlightGraphics.has(hexKey)) {
        const [q, r] = hexKey.split(',').map(Number);
        const { x, y } = this.axialToPixel(q, r);
        const points = this.getHexPoints(x, y);
        
        const graphics = this.add.graphics();
        graphics.setDepth(3); // Above hex tiles but below units
        graphics.fillStyle(0x3498db, 0.3); // Blue with 30% opacity
        graphics.beginPath();
        graphics.moveTo(points[0].x, points[0].y);
        for (let i = 1; i < points.length; i++) {
          graphics.lineTo(points[i].x, points[i].y);
        }
        graphics.closePath();
        graphics.fillPath();
        
        this.ownershipHighlightGraphics.set(hexKey, graphics);
      }
    });
  }

  /**
   * Highlight owned tiles for a settlement with blue overlay
   * @deprecated Use syncOwnershipHighlights instead for persistent highlights
   */
  public highlightOwnedTiles(ownedHexKeys: Set<string>): void {
    // For backwards compatibility, just add highlights (additive)
    this.addOwnershipHighlights(ownedHexKeys);
  }

  /**
   * Sync territory highlights: US territory in blue, Denmark territory in red, Greenland in red
   */
  public syncTerritoryHighlights(tiles: Tile[], getTileOwner: (coord: HexCoord) => Faction | null): void {
    if (this.hexSize === null) {
      return;
    }

    // Determine which hexes should be highlighted and with what color
    const shouldHighlight = new Map<string, number>(); // hexKey -> color (0xe74c3c for red, 0x3498db for blue)
    
    tiles.forEach(tile => {
      const hexKey = `${tile.coord.q},${tile.coord.r}`;
      
      // Skip tiles with r <= -22 (not part of the board, shouldn't have overlay)
      if (tile.coord.r <= -22) {
        return;
      }
      
      // Skip tiles with r >= 25 (not part of the board, shouldn't have overlay)
      if (tile.coord.r >= 25) {
        return;
      }
      
      // Skip non-playable tiles (they shouldn't have territory highlights)
      if (tile.isPlayable === false) {
        return;
      }
      
      // Greenland tiles are always red (overrides other colors)
      if (tile.region === 'greenland') {
        shouldHighlight.set(hexKey, 0xe74c3c); // Red
        return;
      }
      
      // All United States region tiles are blue (not just usaHome)
      if (tile.region === 'usa') {
        shouldHighlight.set(hexKey, 0x3498db); // Blue
        return;
      }
      
      // Explicitly handle home tiles
      if (tile.type === 'denmarkHome') {
        shouldHighlight.set(hexKey, 0xe74c3c); // Red
        return;
      }
      if (tile.type === 'usaHome') {
        shouldHighlight.set(hexKey, 0x3498db); // Blue
        return;
      }
      
      // Check tile owner (from getTileOwner or tile.owner)
      const owner = getTileOwner(tile.coord) || tile.owner;
      
      if (owner === 'usa') {
        shouldHighlight.set(hexKey, 0x3498db); // Blue
      } else if (owner === 'denmark') {
        shouldHighlight.set(hexKey, 0xe74c3c); // Red
      }
    });

    // Remove highlights for hexes that should no longer be highlighted
    const toRemove: string[] = [];
    this.territoryHighlightGraphics.forEach((_, hexKey) => {
      if (!shouldHighlight.has(hexKey)) {
        toRemove.push(hexKey);
      }
    });
    toRemove.forEach(hexKey => {
      const graphics = this.territoryHighlightGraphics.get(hexKey);
      if (graphics) {
        graphics.destroy();
        this.territoryHighlightGraphics.delete(hexKey);
      }
    });

    // Add or update highlights for hexes that should be highlighted
    shouldHighlight.forEach((color, hexKey) => {
      // Check if we need to update the color (in case it changed)
      const existingGraphics = this.territoryHighlightGraphics.get(hexKey);
      if (existingGraphics) {
        // Check if color changed
        const existingColor = (existingGraphics as any)._territoryColor;
        if (existingColor === color) {
          return; // No change needed
        }
        // Color changed, destroy and recreate
        existingGraphics.destroy();
        this.territoryHighlightGraphics.delete(hexKey);
      }
      
      const [q, r] = hexKey.split(',').map(Number);
      const { x, y } = this.axialToPixel(q, r);
      const points = this.getHexPoints(x, y);
      
      const graphics = this.add.graphics();
      graphics.setDepth(2.5); // Below ownership highlights (3) but above hex tiles
      graphics.fillStyle(color, 0.3); // 30% opacity
      graphics.beginPath();
      graphics.moveTo(points[0].x, points[0].y);
      for (let i = 1; i < points.length; i++) {
        graphics.lineTo(points[i].x, points[i].y);
      }
      graphics.closePath();
      graphics.fillPath();
      
      // Store color for future comparison
      (graphics as any)._territoryColor = color;
      this.territoryHighlightGraphics.set(hexKey, graphics);
    });
  }

  public highlightHex(hex: HexCoord | null, selectedUnit: Unit | null = null, reachableHexes: HexCoord[] = []): void {
    // Clear previous reachable highlights
    this.reachableHighlightGraphics.forEach((g) => g.destroy());
    this.reachableHighlightGraphics.clear();
    
    // Clear previous selection outline
    if (this.selectedHex) {
      const { x, y } = this.axialToPixel(this.selectedHex.q, this.selectedHex.r);
      this.clearHexOutline(`${x},${y}`);
    }
    
    this.selectedHex = hex;
    this.selectedUnit = selectedUnit;
    this.reachableHexes = reachableHexes;
    
    // Draw reachable hexes (green outline)
    reachableHexes.forEach((reachableHex) => {
      const { x, y } = this.axialToPixel(reachableHex.q, reachableHex.r);
      const graphics = this.add.graphics();
      graphics.setDepth(20);
      graphics.lineStyle(2, 0x2ecc71, 1); // Green
      const points = this.getHexPoints(x, y);
      graphics.beginPath();
      graphics.moveTo(points[0].x, points[0].y);
      for (let i = 1; i < points.length; i++) {
        graphics.lineTo(points[i].x, points[i].y);
      }
      graphics.closePath();
      graphics.strokePath();
      this.reachableHighlightGraphics.set(`${reachableHex.q},${reachableHex.r}`, graphics);
    });
    
    // Draw new selection (orange thicker outline)
    if (hex) {
      const { x, y } = this.axialToPixel(hex.q, hex.r);
      this.drawHexOutline(x, y, 0xff6600, 3); // Orange, thicker
    }
  }

  public updateUnits(units: Unit[]): void {
    this.units = units;
    
    if (this.hexSize === null) {
      console.warn('[HexGridScene] Cannot update units: hexSize not set');
      return;
    }

    // Build set of alive unit IDs
    const aliveUnitIds = new Set<string>();
    units.forEach((u) => {
      if (u.health > 0) {
        aliveUnitIds.add(u.id);
      }
    });

    // Remove units that are no longer alive
    this.unitContainers.forEach((container, key) => {
      const unitId = key.replace('unit-', '');
      if (!aliveUnitIds.has(unitId)) {
        this.destroyUnitVisual(unitId);
        // Also clean up SFX tracking
        this.lastMoveSfxKeyByUnit.delete(unitId);
      }
    });

    // Update each alive unit
    units.forEach((unit) => {
      if (unit.health <= 0) return;

      const key = `unit-${unit.id}`;
      const container = this.unitContainers.get(key);

      if (!container) {
        // Unit doesn't exist - create it
        this.createUnit(unit);
      } else {
        // Unit exists - check if display mode changed (land/ocean switching)
        const desiredMode = this.getUnitDisplayMode(unit);
        const currentMode = this.unitLastDisplayMode.get(unit.id);
        
        if (currentMode !== undefined && currentMode !== desiredMode) {
          // Display mode changed - swap sprite
          const oldSprite = this.unitSprite.get(unit.id);
          if (oldSprite) {
            oldSprite.destroy();
          }
          
          // Get texture key for new display mode
          const textureKey = getUnitTextureKey({
            faction: unit.faction,
            unitType: unit.type,
            displayMode: desiredMode,
          });
          
          // Get visual config
          const visualConfig = getUnitVisualConfig(textureKey);
          
          // Compute scale (same as in createUnit)
          const hexHeight = 2 * (this.hexSize || 25);
          const targetHeight = 1.5 * hexHeight;
          const sourceImage = this.textures.get(textureKey).getSourceImage();
          const baseSpriteHeight = sourceImage.height || 30;
          const scale = targetHeight / baseSpriteHeight;
          
          // Create new sprite
          const newSprite = this.add.sprite(0, 0, textureKey);
          newSprite.setOrigin(visualConfig.originX, visualConfig.originY);
          newSprite.setScale(scale);
          newSprite.setDepth(10);
          
          // Add sprite to container (above base ring, below selection outline if any)
          // Find the base ring to insert after it
          const baseRing = this.unitBaseRings.get(key);
          if (baseRing && container.list.indexOf(baseRing) >= 0) {
            // Insert after base ring
            const baseRingIndex = container.list.indexOf(baseRing);
            container.list.splice(baseRingIndex + 1, 0, newSprite);
          } else {
            // Fallback: add to end (will be above base ring)
            container.add(newSprite);
          }
          
          // Store new sprite and mode
          this.unitSprite.set(unit.id, newSprite);
          this.unitLastDisplayMode.set(unit.id, desiredMode);
        }
        
        // Check if position changed
        const { x: newX, y: newY } = this.axialToPixel(unit.coord.q, unit.coord.r);
        const nextHex = `${unit.coord.q},${unit.coord.r}`;
        const prevHex = this.unitLastHex.get(unit.id);

        if (prevHex !== nextHex) {
          // Position changed - start tween
          // Stop any existing tween and ensure it's deleted
          const existing = this.unitTweens.get(unit.id);
          if (existing) {
            existing.stop();
            this.unitTweens.delete(unit.id);
          }

          // SFX is now handled by onUnitMoved() called from App.tsx after move succeeds
          // Do NOT play SFX here - it would trigger on every updateUnits call

          const duration = 350; // Short duration for smooth glide
          const tween = this.tweens.add({
            targets: container,
            x: newX,
            y: newY,
            duration,
            ease: 'Sine.easeInOut',
            onComplete: () => {
              // Ensure final position is exact
              container.x = newX;
              container.y = newY;
              this.unitTweens.delete(unit.id);
            },
          });
          this.unitTweens.set(unit.id, tween);
          // Set immediately to prevent retrigger loops
          this.unitLastHex.set(unit.id, nextHex);
        } else {
          // Same hex - ensure position matches (no tween)
          // BUT: don't snap if a tween is currently active (would cancel the glide)
          const isTweening = this.unitTweens.has(unit.id);
          const debugGlide = typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('debugGlide');
          
          if (!isTweening) {
            container.x = newX;
            container.y = newY;
          } else if (debugGlide) {
            console.log('[GLIDE] skip snap; tween active for', unit.id);
          }
        }
      }

      // Always refresh selection visual
      this.refreshUnitSelectionVisual(unit);
    });
  }

  public setSelectedUnitId(unitId: string | null): void {
    this.selectedUnitId = unitId;
    // refresh unit outlines without disturbing tiles/highlights
    this.updateUnits(this.units);
  }

  public updateTiles(tiles: Tile[]): void {
    // Filter out non-playable tiles (border tiles, etc.) for rendering
    this.tiles = tiles.filter(t => t.isPlayable !== false);
    // Rebuild lookup maps: ALL tiles (for terrain/display) and PLAYABLE tiles (for interactivity)
    const keyForTile = (t: Tile) => `${t.coord.q},${t.coord.r}`;
    this.tileByKeyAll = new Map(tiles.map(t => [keyForTile(t), t]));
    this.tileByKeyPlayable = new Map(tiles.filter(t => t.isPlayable !== false).map(t => [keyForTile(t), t]));
    // Keep tileByKey as alias for playable (for backward compatibility with click handlers)
    this.tileByKey = this.tileByKeyPlayable;
    // Redraw tiles
    this.hexGraphics.forEach((g) => g.destroy());
    this.cityLabels.forEach((l) => l.destroy());
    this.settlementSprites.forEach((s) => s.destroy());
    this.hexGraphics.clear();
    this.cityLabels.clear();
    this.settlementSprites.clear();
    
    // Draw terrain debug overlay if enabled
    if (this.debugTerrain) {
      this.drawTerrainDebugOverlay();
    }
    
    tiles.forEach((t) => {
      this.createHex(t);
      // Draw settlement sprite if it's a city
      if (t.type === 'city' && this.hexSize !== null) {
        const { x, y } = this.axialToPixel(t.coord.q, t.coord.r);
        const key = `city-${t.coord.q},${t.coord.r}`;
        
        // Draw settlement sprite if owner exists and is a valid settlement faction
        if (t.owner && (t.owner === 'usa' || t.owner === 'denmark')) {
          const isInGreenland = t.region === 'greenland';
          const textureKey = getSettlementTextureKey({
            faction: t.owner,
            isInGreenland,
          });
          
          if (this.textures.exists(textureKey)) {
            const settlementSprite = this.add.sprite(x, y, textureKey);
            settlementSprite.setOrigin(0.5, 0.5);
            settlementSprite.setDepth(4); // Above hex tiles and ownership highlights (depth 3)
            
            const hexHeight = 2 * this.hexSize;
            const targetHeight = 1.2 * hexHeight; // Increased from 0.8 to 1.2 for much bigger settlements
            const spriteHeight = settlementSprite.height || 40;
            const scale = targetHeight / spriteHeight;
            settlementSprite.setScale(scale);
            
            this.settlementSprites.set(key, settlementSprite);
          }
        }
        
        // City label removed - settlement sprites are clear enough
      }
    });
    
    // Redraw reachable highlights if needed
    if (this.selectedHex && this.reachableHexes.length > 0) {
      this.highlightHex(this.selectedHex, this.selectedUnit, this.reachableHexes);
    }
  }

  /**
   * Public API for camera control - focus on a side at game start
   */
  public focusOnSide(faction: Faction, animate: boolean = true): void {
    if (!this.cameraDirector) return;
    const side: Side = faction === 'usa' ? 'US' : 'DK';
    this.cameraDirector.focusOnSide(side, { animate });
  }

  /**
   * Public API for camera control - play turn swap animation
   */
  public playTurnSwap(faction: Faction): void {
    if (!this.cameraDirector) return;
    const side: Side = faction === 'usa' ? 'US' : 'DK';
    this.cameraDirector.playTurnSwap(side);
  }

  /**
   * Public API for camera control - focus on event (battle, settlement, war)
   */
  public playEventFocus(kind: 'battle' | 'settlement' | 'war', coord: HexCoord, returnToFaction?: Faction): void {
    if (!this.cameraDirector) return;
    const worldPoint = this.cameraDirector.hexToWorldPoint(coord);
    const returnToSide: Side | undefined = returnToFaction ? (returnToFaction === 'usa' ? 'US' : 'DK') : undefined;
    this.cameraDirector.playEventFocus(kind, worldPoint.x, worldPoint.y, { returnToSide });
  }

  /**
   * Pan to faction's units (centroid) - pan only, no zoom
   */
  public async panToFactionUnits(faction: Faction, duration: number = PAN_DURATION_TURN): Promise<void> {
    if (!this.cameraDirector) return;
    const side: Side = faction === 'usa' ? 'US' : 'DK';
    const urlParams = new URLSearchParams(window.location.search);
    if (urlParams.get('debugCam') === '1') {
      console.log('[HexGridScene] panToFactionUnits', { faction, side, duration });
    }
    await this.cameraDirector.focusOnSideAsync(side, { duration });
  }

  /**
   * Pan to a hex coordinate - pan only, no zoom
   */
  public async panToCoord(coord: HexCoord, duration: number = PAN_DURATION_UNIT): Promise<void> {
    if (!this.cameraDirector) return;
    const worldPoint = this.cameraDirector.hexToWorldPoint(coord);
    const urlParams = new URLSearchParams(window.location.search);
    if (urlParams.get('debugCam') === '1') {
      console.log('[HexGridScene] panToCoord', { coord, worldPoint, duration });
    }
    await this.cameraDirector.focusOnWorldPointAsync(worldPoint.x, worldPoint.y, { duration });
  }

  /**
   * Legacy API: Focus on faction's units (deprecated - use panToFactionUnits)
   */
  public async focusOnFactionUnits(faction: Faction, duration: number = 700, _zoom?: number): Promise<void> {
    await this.panToFactionUnits(faction, duration);
  }

  /**
   * Legacy API: Focus on a hex coordinate (deprecated - use panToCoord)
   */
  public async focusOnCoord(coord: HexCoord, duration: number = 650, _zoom?: number): Promise<void> {
    await this.panToCoord(coord, duration);
  }

  /**
   * Pan turn swap - pan to next faction's units (pan only, no zoom)
   */
  public async panTurnSwap(faction: Faction): Promise<void> {
    if (!this.cameraDirector) return;
    const side: Side = faction === 'usa' ? 'US' : 'DK';
    await this.cameraDirector.playTurnSwapAsync(side);
  }

  /**
   * Legacy API: Play turn swap animation (deprecated - use panTurnSwap)
   */
  public async playTurnSwapAsync(faction: Faction): Promise<void> {
    await this.panTurnSwap(faction);
  }

  /**
   * Utility: Sleep helper
   */
  public sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  /**
   * Get CameraDirector instance (for advanced control if needed)
   */
  public getCameraDirector(): CameraDirector | null {
    return this.cameraDirector;
  }

  /**
   * Update camera world bounds based on map extents
   */
  private updateCameraBounds(): void {
    if (!this.cameraDirector || this.tiles.length === 0 || this.hexSize === null) {
      return;
    }

    // Compute world bounds from all tiles
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    for (const tile of this.tiles) {
      const { x, y } = this.axialToPixel(tile.coord.q, tile.coord.r);
      const hexRadius = this.hexSize;
      
      minX = Math.min(minX, x - hexRadius);
      maxX = Math.max(maxX, x + hexRadius);
      minY = Math.min(minY, y - hexRadius);
      maxY = Math.max(maxY, y + hexRadius);
    }

    const boundsWidth = maxX - minX;
    const boundsHeight = maxY - minY;

    // Set bounds with padding
    const padding = this.hexSize * 2;
    this.cameraDirector.setWorldBounds({
      x: minX - padding,
      y: minY - padding,
      width: boundsWidth + 2 * padding,
      height: boundsHeight + 2 * padding,
    });
  }

  /**
   * TASK 6: Show combat visual effects (pulsing red rings around combatants)
   */
  public showCombatFx(events: CombatEvent[]): void {
    if (!events || events.length === 0) return;
    
    // Get the most recent event
    const event = events[events.length - 1];
    
    // Clear any existing combat FX
    if (this.combatFxGraphics) {
      this.combatFxGraphics.destroy();
      this.combatFxGraphics = undefined;
    }
    if (this.combatFxTimer) {
      this.combatFxTimer.remove();
      this.combatFxTimer = undefined;
    }
    
    if (!this.hexSize) return; // Can't draw without hex size
    
    // Create graphics for combat FX
    this.combatFxGraphics = this.add.graphics();
    this.combatFxGraphics.setDepth(1000); // Above units
    
    // Draw pulsing red rings at attacker and defender coords
    const drawPulsingRing = (coord: HexCoord, color: number = 0xff0000) => {
      const pixel = axialToPixel(coord.q, coord.r, this.hexSize!, this.offsetX, this.offsetY);
      const radius = this.hexSize! * 0.8;
      
      // Draw outer ring
      this.combatFxGraphics!.lineStyle(3, color, 1);
      this.combatFxGraphics!.strokeCircle(pixel.x, pixel.y, radius);
      
      // Draw inner ring
      this.combatFxGraphics!.lineStyle(2, color, 0.7);
      this.combatFxGraphics!.strokeCircle(pixel.x, pixel.y, radius * 0.6);
    };
    
    // Draw at attacker coord
    if (event.attackerCoord) {
      drawPulsingRing(event.attackerCoord);
    }
    
    // Draw at defender coord if present
    if (event.defenderCoord) {
      drawPulsingRing(event.defenderCoord);
    }
    
    // Animate fade out
    let alpha = 1;
    const fadeOut = () => {
      if (!this.combatFxGraphics) return;
      
      alpha -= 0.05;
      if (alpha <= 0) {
        this.combatFxGraphics.destroy();
        this.combatFxGraphics = undefined;
        if (this.combatFxTimer) {
          this.combatFxTimer.remove();
          this.combatFxTimer = undefined;
        }
        return;
      }
      
      this.combatFxGraphics.clear();
      this.combatFxGraphics.setAlpha(alpha);
      
      // Redraw with new alpha
      if (event.attackerCoord) {
        drawPulsingRing(event.attackerCoord);
      }
      if (event.defenderCoord) {
        drawPulsingRing(event.defenderCoord);
      }
    };
    
    // Fade out over ~1000ms (20 frames at 50ms each)
    this.combatFxTimer = this.time.addEvent({
      delay: 50,
      callback: fadeOut,
      repeat: 20,
    });
  }
}
