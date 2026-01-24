import { Scene } from 'phaser';
import { HexCoord, Tile, Unit } from '../../game/gameState';
import { axialToPixel } from '../../hex/hexMath';
import { classifyTerrain } from '../../game/map/classifyTerrain';

export class HexGridScene extends Scene {
  private hexSize: number | null = null; // Must be set from map layout, no default
  private hexGraphics: Map<string, Phaser.GameObjects.Graphics> = new Map();
  private cityLabels: Map<string, Phaser.GameObjects.Text> = new Map();
  private unitContainers: Map<string, Phaser.GameObjects.Container> = new Map();
  private unitHitZones: Map<string, Phaser.GameObjects.Zone> = new Map();
  private reachableHighlightGraphics: Map<string, Phaser.GameObjects.Graphics> = new Map();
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
  private debugMap: boolean = false; // Debug mode flag
  private debugGrid: boolean = false; // Debug grid overlay flag
  private debugGridGraphics: Phaser.GameObjects.Graphics | null = null; // Debug grid graphics layer
  private debugMarkers: Phaser.GameObjects.Graphics[] = []; // Debug marker graphics
  private hexHitZones: Map<string, Phaser.GameObjects.Polygon> = new Map(); // Polygon GameObjects for tile hit areas
  private unitScaleLogged: boolean = false; // Track if unit scale has been logged (to avoid spam)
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
  private lastPaintedHexKey: string | null = null; // Last hex painted in current drag session
  private isCalibrationMode: boolean = false; // Track if we're in calibration mode
  private calibrationPreviewMode: 'color' | 'terrain' | 'manual' | 'region' = 'color'; // Calibration preview mode
  private calibrationOceanThreshold: number = 25; // Ocean classification threshold for calibration
  private manualTerrainMap: Map<string, 'ocean' | 'land'> = new Map(); // Manual terrain assignments: "q,r" -> terrain
  private regionMap: Map<string, string> = new Map(); // Region assignments: "q,r" -> region

  public getBackgroundImage(): Phaser.GameObjects.Image | null {
    return this.backgroundImage;
  }

  public setImageDataForSampling(imageData: ImageData, imgWidth: number, imgHeight: number, scale: number, offsetX: number, offsetY: number): void {
    this.imageData = imageData;
    this.imageSamplingConfig = { scale, offsetX, offsetY, imgWidth, imgHeight };
    console.log('[calibrateMap] setImageDataForSampling', { imgWidth, imgHeight, scale, offsetX, offsetY });
    this.redraw(); // Redraw to apply sampled colors
  }

  public setCalibrationPreviewMode(mode: 'color' | 'terrain' | 'manual' | 'region', oceanThreshold: number = -9): void {
    this.calibrationPreviewMode = mode;
    this.calibrationOceanThreshold = oceanThreshold;
    console.log('[calibrateMap] setCalibrationPreviewMode', { mode, oceanThreshold });
    this.redraw(); // Redraw to apply preview mode
  }
  
  public setRegionMap(regionMap: Map<string, string>): void {
    this.regionMap = new Map(regionMap);
    this.redraw(); // Redraw to show updated regions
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
    this.redraw(); // Redraw to show updated terrain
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
    const pixels = corners.map(c => axialToPixel(c.q, c.r, this.hexSize, this.offsetX, this.offsetY));
    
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
    
    this.tiles = tiles;
    this.units = units;
    this.hasFittedCamera = false; // Reset so camera fits on new map
    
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

    // Check if texture is already loaded
    const textureKey = 'map-overlay';
    if (this.textures.exists(textureKey)) {
      // Texture already loaded, create image immediately
      this.createOverlayImage(overlay, textureKey);
    } else {
      // Load texture first, then create image
      this.load.image(textureKey, overlay.src);
      this.load.once('filecomplete-image-' + textureKey, () => {
        this.createOverlayImage(overlay, textureKey);
      });
      this.load.start();
    }
  }

  private createOverlayImage(overlay: { src: string; scale: number; offsetX: number; offsetY: number; opacity: number }, textureKey: string): void {
    if (!this.textures.exists(textureKey)) {
      console.error('[HexGridScene] Texture not loaded:', textureKey);
      return;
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
    
    // Make it non-interactive so clicks pass through
    this.mapOverlayImage.disableInteractive();
    
    console.log('[HexGridScene] Map overlay created:', {
      baseOffsets: { offsetX: this.offsetX, offsetY: this.offsetY },
      overlayOffsets: { offsetX: overlay.offsetX, offsetY: overlay.offsetY },
      finalPosition: { x: finalX, y: finalY },
      scale: overlay.scale,
      opacity: 1.0, // Always 1.0 for gameplay
      depth: this.mapOverlayImage.depth,
      origin: '0.5, 0.5',
    });
    
    // Fit camera to overlay after it's created
    if (!this.hasFittedCamera) {
      this.fitCameraToOverlay();
      this.hasFittedCamera = true;
    }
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
    
    if (!enabled) return;

    // Make background image interactive if it exists
    if (this.backgroundImage) {
      this.backgroundImage.setInteractive();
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

  create() {
    // Set up camera
    this.cameras.main.setBackgroundColor(0x1a1a2e);
    
    // Note: setTopOnly(true) means only the topmost interactive object receives clicks
    // This is fine - units (depth 20) are above tiles (depth 10), so units get clicks when present
    // When no unit is present, tile zones (depth 10) will receive clicks
    this.input.setTopOnly(true);
    
    // Global pointer up handler to stop drag painting
    this.input.on('pointerup', () => {
      this.isDraggingRegion = false;
      this.lastPaintedHexKey = null;
    });
    
    // Log debug flags on scene creation
    console.log('[HexGridScene] Scene created with debug flags:', {
      debugMap: this.debugMap,
      debugGrid: this.debugGrid,
      debugHitAreas: this.debugHitAreas,
    });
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
    // Clear existing graphics
    this.hexGraphics.forEach((g) => g.destroy());
    this.cityLabels.forEach((l) => l.destroy());
    this.unitContainers.forEach((c) => c.destroy());
    this.unitHitZones.forEach((z) => z.destroy());
    this.unitHitAreaGraphics.forEach((g) => g.destroy());
    this.hexHitZones.forEach((poly) => {
      // Clean up debug outline if it exists
      if ((poly as any).debugOutline) {
        (poly as any).debugOutline.destroy();
      }
      poly.destroy();
    });
    this.reachableHighlightGraphics.forEach((g) => g.destroy());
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
    this.unitContainers.clear();
    this.unitHitZones.clear();
    this.unitHitAreaGraphics.clear();
    this.hexHitZones.clear();
    this.reachableHighlightGraphics.clear();
    this.debugMarkers = [];
    this.hexOutlineGraphics.clear();
    // Reset unit scale logging flag so it logs again after redraw
    this.unitScaleLogged = false;

    // Create interactive hit areas for all tiles (invisible but clickable)
    this.tiles.forEach((tile) => {
      this.createHexHitArea(tile);
    });
    
    const hitAreaCount = this.hexHitZones.size;
    console.log(`[HexGridScene] Created ${hitAreaCount} tile hit areas with Polygon.Contains (tiles: ${this.tiles.length})`);
    
    if (this.debugRegion && !this.isCalibrationMode) {
      console.log('[HexGridScene] redraw() completed with debugRegion enabled. Region overlay should be visible.');
    }
    
    // Draw city labels
    this.tiles.forEach((tile) => {
      // Draw city label if it's a city
      if (tile.type === 'city') {
        const { x, y } = this.axialToPixel(tile.coord.q, tile.coord.r);
        const key = `city-${tile.coord.q},${tile.coord.r}`;
        const label = this.add.text(x, y + this.hexSize! * 0.35, 'City', {
          fontSize: '10px',
          color: '#ffffff',
          fontFamily: 'Arial',
          fontStyle: 'bold',
          backgroundColor: '#2c3e50',
          padding: { x: 4, y: 2 },
        });
        label.setOrigin(0.5, 0);
        label.setDepth(5);
        this.cityLabels.set(key, label);
      }
    });

    // Draw hex tiles in debug mode or calibration preview modes
    if (this.debugMap || this.calibrationPreviewMode !== 'color') {
      this.tiles.forEach((tile) => {
        this.createHex(tile);
      });
      
      // Log terrain preview status if in terrain mode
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
    }
    
    // Draw debug region overlay if enabled (calibration mode only)
    if (this.debugRegion && this.isCalibrationMode) {
      this.drawRegionDebugOverlay();
    }
    
    // Draw gameplay region debug overlay if enabled
    if (this.debugRegion && !this.isCalibrationMode) {
      this.drawGameplayRegionDebugOverlay();
    }

    // Draw all units
    this.units.forEach((unit) => {
      if (unit.health > 0) {
        this.drawUnit(unit);
      }
    });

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
  }

  private createHexHitArea(tile: Tile): void {
    if (this.hexSize === null) {
      throw new Error('hexSize not set. Cannot create hex hit area.');
    }
    
    const { q, r } = tile.coord;
    const { x, y } = this.axialToPixel(q, r);
    const key = `${q},${r}`;
    
    // Create hex polygon points as flat array: [x1, y1, x2, y2, ...]
    // Points are in LOCAL coordinates relative to polygon position (x, y)
    const localPoints = this.getHexPoints(0, 0);
    const pts = localPoints.flatMap(p => [p.x, p.y]);
    
    // Verify polygon points
    if (pts.length !== 12) {
      console.error(`[HexGridScene] Polygon points incorrect: expected 12, got ${pts.length} for q=${q}, r=${r}`);
    }
    
    // Create invisible polygon GameObject for hit detection
    // Position at (x, y) which is the hex center
    // Fill color 0x000000 (black) with alpha 0 (invisible)
    const polyObj = this.add.polygon(x, y, pts, 0x000000, 0);
    
    // Set depth below units (units are at depth 20) but above overlay
    polyObj.setDepth(10);
    
    // Set interactive with polygon hit area and correct callback
    const polygon = new Phaser.Geom.Polygon(pts);
    polyObj.setInteractive(polygon, Phaser.Geom.Polygon.Contains);
    this.assertInteractiveOK(polyObj, `tile-hit-polygon-${key}`);
    
    // Debug visual: if debugHitAreas is enabled, make polygon slightly visible
    if (this.debugHitAreas) {
      polyObj.setFillStyle(0xff0000, 0.12); // Red fill with 12% opacity
      // Add outline using Graphics overlay for debug
      const debugOutline = this.add.graphics();
      debugOutline.setDepth(11); // Just above polygon
      debugOutline.lineStyle(2, 0xff0000, 1);
      // Draw hex outline at polygon position
      const worldPoints = localPoints.map(p => ({ x: x + p.x, y: y + p.y }));
      debugOutline.beginPath();
      debugOutline.moveTo(worldPoints[0].x, worldPoints[0].y);
      for (let i = 1; i < worldPoints.length; i++) {
        debugOutline.lineTo(worldPoints[i].x, worldPoints[i].y);
      }
      debugOutline.closePath();
      debugOutline.strokePath();
      // Store reference for cleanup
      (polyObj as any).debugOutline = debugOutline;
    }
    
    // Store tile coord on polygon for click handler
    (polyObj as any).tileCoord = { q, r };
    (polyObj as any).tileKey = key;
    
    // Log polygon construction for debugging (only first few to avoid spam)
    if (this.hexHitZones.size < 5) {
      console.log(`[HexGridScene] Created tile hit polygon: q=${q}, r=${r}, key=${key}, pts.length=${pts.length}, debugHitAreas=${this.debugHitAreas}`);
    }
    
    // Hover highlight (only if not selected)
    polyObj.on('pointerover', () => {
      console.log(`[HexGridScene] tile pointerover: q=${q}, r=${r}, debugHitAreas=${this.debugHitAreas}`);
      // Only show hover if this hex is not currently selected
      if (!this.selectedHex || this.selectedHex.q !== q || this.selectedHex.r !== r) {
        if (this.debugHitAreas) {
          // Debug mode: thick red outline to show hit area
          console.log(`[HexGridScene] Drawing debug hit area outline for q=${q}, r=${r}`);
          this.drawHexOutline(x, y, 0xff0000, 3); // Red thick outline (lineWidth 3, alpha 1)
        } else {
          // Normal mode: yellow thin outline
          this.drawHexOutline(x, y, 0xffff00, 1); // Yellow thin outline
        }
      }
    });
    
    polyObj.on('pointerout', () => {
      // Only clear if not selected (selection outline is managed by highlightHex)
      if (!this.selectedHex || this.selectedHex.q !== q || this.selectedHex.r !== r) {
        this.clearHexOutline(`${x},${y}`);
      }
      
      // Draw hover outline for terrain debug mode
      if (this.debugTerrain) {
        this.drawHoverDebugOutline(x, y);
      }
    });
    
    polyObj.on('pointerout', () => {
      // Only clear if not selected (selection outline is managed by highlightHex)
      if (!this.selectedHex || this.selectedHex.q !== q || this.selectedHex.r !== r) {
        this.clearHexOutline(`${x},${y}`);
      }
      
      // Clear hover debug outline
      if (this.debugTerrain && this.hoverDebugGfx) {
        this.hoverDebugGfx.clear();
      }
    });
    
    // Click handler with drag support for region painting
    polyObj.on('pointerdown', () => {
      console.log('[HexGridScene] TILE POINTERDOWN', { q, r, key, calibrationMode: this.calibrationPreviewMode, hasAnchorCallback: !!(this as any).anchorHexClickCallback });
      
      // Enhanced click diagnostics
      const tile = this.tiles.find(t => t.coord.q === q && t.coord.r === r);
      const terrain = tile?.type || 'unknown';
      const passable = terrain !== 'ocean';
      const hasTile = !!tile;
      console.log('[HexGridScene] tile-clicked', { q, r, terrain, passable, hasTile });
      
      // Log region info if debugRegion is enabled
      if (this.debugRegion && tile) {
        console.log('[HexGridScene] tile', { q, r, type: tile.type, region: tile.region });
      }
      
      // Clear hover outline (selection will be drawn by highlightHex)
      this.clearHexOutline(`${x},${y}`);
      
      // Check if anchor mode is active (only in anchor mode, not in manual/terrain/region mode)
      if ((this as any).anchorHexClickCallback) {
        console.log('[HexGridScene] forwarding to anchorHexClickCallback');
        (this as any).anchorHexClickCallback(q, r);
      } else {
        console.log('[HexGridScene] emitting hex-clicked event:', { q, r });
        this.events.emit('hex-clicked', q, r);
        // Start drag for region painting
        if (this.calibrationPreviewMode === 'region') {
          this.isDraggingRegion = true;
          this.lastPaintedHexKey = key;
        }
      }
    });
    
    // Support drag painting in region mode
    polyObj.on('pointermove', () => {
      if (this.calibrationPreviewMode === 'region' && this.isDraggingRegion && this.input.activePointer && this.input.activePointer.isDown && this.lastPaintedHexKey !== key) {
        // Only paint if we haven't painted this hex in this drag session
        console.log('[HexGridScene] drag painting hex:', { q, r, key });
        this.events.emit('hex-clicked', q, r);
        this.lastPaintedHexKey = key;
      }
    });
    
    this.hexHitZones.set(key, polyObj);
  }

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
    // Only draw outlines in debug mode, calibration preview modes, or for selection/reachability
    const isCalibrationPreview = this.calibrationPreviewMode === 'terrain' || this.calibrationPreviewMode === 'manual' || this.calibrationPreviewMode === 'region';
    if (!this.debugMap && !isCalibrationPreview && !isSelected && !isReachable) {
      return; // Skip drawing invisible tiles
    }
    
    const points = this.getHexPoints(x, y);
    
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
    
    // Draw city marker if it's a city
    if (tile.type === 'city') {
      // Draw flag pole
      graphics.lineStyle(2, 0x2c3e50, 1);
      graphics.lineBetween(x, y - this.hexSize * 0.6, x, y - this.hexSize * 0.3);
      
      // Draw flag
      const flagColor = tile.owner === 'denmark' ? 0xe74c3c : 0x3498db;
      graphics.fillStyle(flagColor, 1);
      graphics.fillRect(x, y - this.hexSize * 0.5, this.hexSize * 0.3, this.hexSize * 0.2);
    }
  }

  private drawUnit(unit: Unit): void {
    if (unit.health <= 0) return;

    if (this.hexSize === null) {
      console.warn('[HexGridScene] Cannot draw unit: hexSize not set');
      return;
    }

    const { x, y } = this.axialToPixel(unit.coord.q, unit.coord.r);
    const key = `unit-${unit.id}`;
    
    // Remove old unit container if exists
    const oldContainer = this.unitContainers.get(key);
    if (oldContainer) {
      oldContainer.destroy();
    }
    
    const container = this.add.container(x, y);
    this.unitContainers.set(key, container);
    container.setDepth(10);
    
    // Base unit size (reference dimensions before scaling)
    const baseWidth = 40;
    const baseHeight = 30;
    
    // Compute target size based on hexSize
    // For pointy-top hexes: width ≈ sqrt(3) * hexSize, height ≈ 2 * hexSize
    // Target: unit should fit exactly inside one hex (slightly smaller to ensure it fits)
    // Use 0.9x hex height as target to ensure unit fits nicely within hex boundaries
    const hexHeight = 2 * this.hexSize; // Height of pointy-top hex
    const targetHeight = 0.9 * hexHeight; // Unit height = 0.9 * hex height (fits exactly inside)
    const hexWidth = Math.sqrt(3) * this.hexSize; // Width of pointy-top hex
    const targetWidth = 0.9 * hexWidth; // Unit width = 0.9 * hex width (fits exactly inside)
    
    // Compute scale factor from base size to target size
    // Use height as primary dimension to ensure unit fits vertically
    const scale = targetHeight / baseHeight;
    
    // Log scaling computation (once per unit type to avoid spam)
    if (!this.unitScaleLogged) {
      console.log('[HexGridScene] Unit scale computed:', {
        hexSize: this.hexSize,
        hexHeight,
        hexWidth,
        targetHeight,
        targetWidth,
        baseHeight,
        baseWidth,
        scale,
      });
      this.unitScaleLogged = true;
    }
    
    // Draw unit background (rectangle) - use base dimensions, will be scaled
    const bg = this.add.graphics();
    const bgWidth = baseWidth;
    const bgHeight = baseHeight;
    bg.fillStyle(unit.faction === 'denmark' ? 0xe74c3c : 0x3498db, 0.9);
    bg.fillRoundedRect(-bgWidth / 2, -bgHeight / 2, bgWidth, bgHeight, 4);
    // Selected unit gets a clear red outline
    if (this.selectedUnitId === unit.id) {
      bg.lineStyle(3, 0xff0000, 1);
    } else {
      bg.lineStyle(2, 0x2c3e50, 1);
    }
    bg.strokeRoundedRect(-bgWidth / 2, -bgHeight / 2, bgWidth, bgHeight, 4);
    container.add(bg);
    
    // Draw flag emoji or colored rectangle (centered on unit)
    const flagColor = unit.faction === 'denmark' ? 0xff0000 : 0x0000ff;
    const flagRect = this.add.graphics();
    const flagWidth = 10;
    const flagHeight = 8;
    // Center flag: x = -width/2, y = -height/2
    const flagX = -flagWidth / 2;
    const flagY = -flagHeight / 2;
    flagRect.fillStyle(flagColor, 1);
    flagRect.fillRect(flagX, flagY, flagWidth, flagHeight);
    if (unit.faction === 'usa') {
      // Simple USA flag pattern (white stripes)
      flagRect.fillStyle(0xffffff, 1);
      flagRect.fillRect(flagX, flagY, flagWidth, 2);
      flagRect.fillRect(flagX, flagY + flagHeight - 2, flagWidth, 2);
    }
    container.add(flagRect);
    
    // Add unit type label
    const label = this.add.text(5, -8, unit.type.toUpperCase(), {
      fontSize: '10px',
      color: '#ffffff',
      fontFamily: 'Arial',
      fontStyle: 'bold',
    });
    container.add(label);
    
    // Add health indicator for army
    if (unit.type === 'army') {
      const healthText = this.add.text(5, 5, `HP: ${unit.health}/${unit.maxHealth}`, {
        fontSize: '8px',
        color: '#ffffff',
        fontFamily: 'Arial',
      });
      container.add(healthText);
    }
    
    // Add settler icon
    if (unit.type === 'settler') {
      const settlerIcon = this.add.text(-12, 8, '🏠', {
        fontSize: '12px',
      });
      container.add(settlerIcon);
    }
    
    // Scale the entire container to fit hex size
    container.setScale(scale);
    
    // Robust hit target: a Zone on top (containers can be flaky for input)
    // Use a small circular hit area based on hexSize so it doesn't steal clicks from adjacent tiles
    const oldZone = this.unitHitZones.get(key);
    if (oldZone) oldZone.destroy();
    
    // Compute hit radius based on hexSize (small enough to not interfere with adjacent tile clicks)
    const hitRadius = this.hexSize * 0.6; // 60% of hexSize for clickable area
    
    // Create zone at unit position (hex center)
    const zone = this.add.zone(x, y, hitRadius * 2, hitRadius * 2);
    zone.setDepth(20); // Above hex tiles (depth 1) and unit containers (depth 10)
    
    // Use circular hit area centered at (0, 0) relative to zone (zone is at hex center)
    const circle = new Phaser.Geom.Circle(0, 0, hitRadius);
    zone.setInteractive(circle, Phaser.Geom.Circle.Contains);
    if (zone.input) {
      zone.input.cursor = 'pointer';
    }
    this.assertInteractiveOK(zone, `unit-hit-zone-${key}`);
    
    // Log hit area info once per unit
    console.log(`[HexGridScene] unit hitArea radius=${hitRadius.toFixed(2)} hexSize=${this.hexSize} unitId=${unit.id}`);
    
    zone.on('pointerdown', (pointer: Phaser.Input.Pointer, localX: number, localY: number, event: Phaser.Types.Input.EventData) => {
      console.log('[HexGridScene] unit-clicked:', unit.id, 'at', unit.coord);
      // Stop propagation so hex doesn't also fire
      event.stopPropagation();
      this.events.emit('unit-clicked', unit.id);
    });
    this.unitHitZones.set(key, zone);
    
    // Draw debug hit area visual if enabled
    if (this.debugHitAreas) {
      const oldDebugGraphics = this.unitHitAreaGraphics.get(key);
      if (oldDebugGraphics) oldDebugGraphics.destroy();
      
      const debugGraphics = this.add.graphics();
      debugGraphics.setDepth(21); // Above unit hit zones
      debugGraphics.lineStyle(2, 0x00ff00, 1); // Bright green circle
      debugGraphics.strokeCircle(x, y, hitRadius);
      this.unitHitAreaGraphics.set(key, debugGraphics);
    }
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
   * Fit camera to overlay bounds (overlay is source-of-truth for camera fit).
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

    // Clamp zoom to reasonable limits
    const zoom = Math.max(0.1, Math.min(2.0, computedZoom));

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
    // Redraw all units
    this.unitContainers.forEach((c) => c.destroy());
    this.unitHitZones.forEach((z) => z.destroy());
    this.unitHitAreaGraphics.forEach((g) => g.destroy());
    this.unitContainers.clear();
    this.unitHitZones.clear();
    this.unitHitAreaGraphics.clear();
    units.forEach((u) => {
      if (u.health > 0) {
        this.drawUnit(u);
      }
    });
  }

  public setSelectedUnitId(unitId: string | null): void {
    this.selectedUnitId = unitId;
    // refresh unit outlines without disturbing tiles/highlights
    this.updateUnits(this.units);
  }

  public updateTiles(tiles: Tile[]): void {
    this.tiles = tiles;
    // Redraw tiles
    this.hexGraphics.forEach((g) => g.destroy());
    this.cityLabels.forEach((l) => l.destroy());
    this.hexGraphics.clear();
    this.cityLabels.clear();
    
    // Draw terrain debug overlay if enabled
    if (this.debugTerrain) {
      this.drawTerrainDebugOverlay();
    }
    
    tiles.forEach((t) => {
      this.createHex(t);
      // Draw city label if it's a city
      if (t.type === 'city') {
        const { x, y } = this.axialToPixel(t.coord.q, t.coord.r);
        const key = `city-${t.coord.q},${t.coord.r}`;
        const label = this.add.text(x, y + this.hexSize * 0.35, 'City', {
          fontSize: '10px',
          color: '#ffffff',
          fontFamily: 'Arial',
          fontStyle: 'bold',
          backgroundColor: '#2c3e50',
          padding: { x: 4, y: 2 },
        });
        label.setOrigin(0.5, 0);
        label.setDepth(5);
        this.cityLabels.set(key, label);
      }
    });
    
    // Redraw reachable highlights if needed
    if (this.selectedHex && this.reachableHexes.length > 0) {
      this.highlightHex(this.selectedHex, this.selectedUnit, this.reachableHexes);
    }
  }
}
