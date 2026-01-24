import React, { useState, useEffect, useRef } from 'react';
import { Game } from 'phaser';
import { createPhaserGame } from '../phaser/gameConfig';
import { GameState } from '../game/gameState';
import { generateHexMapFromRaster, RasterToHexConfig } from '../maps/rasterToHexMap';
import { JsonMap } from '../game/map/mapTypes';
import { HexGridScene } from '../phaser/scenes/HexGridScene';
import { axialToPixel, HexCoord } from '../hex/hexMath';
import { classifyTerrain } from '../game/map/classifyTerrain';
import { RegionType } from '../game/map/mapTypes';
import { getHexesInRadius, floodFillLand } from './regionPaintUtils';

export const MapCalibration: React.FC = () => {
  const phaserRef = useRef<HTMLDivElement>(null);
  const gameRef = useRef<Game | null>(null);
  const gameStateRef = useRef<GameState>(new GameState());
  
  const [config, setConfig] = useState<RasterToHexConfig>(() => {
    const initialConfig = {
      qMin: -40,
      qMax: 40,
      rMin: -40,
      rMax: 40,
      hexSize: 7,
      offsetX: 400,
      offsetY: 300,
      imgScale: 0.12,
      imgOffsetX: 0,
      imgOffsetY: 0,
      imagePath: `${import.meta.env.BASE_URL || '/'}maps/world-map.webp`,
    };
    console.log('[MapCalibration] Initializing calibration state (this should only happen once on mount)');
    return initialConfig;
  });
  
  const [generating, setGenerating] = useState(false);
  const [progress, setProgress] = useState({ processed: 0, total: 0 });
  const [generatedMap, setGeneratedMap] = useState<JsonMap | null>(null);
  const [anchorMode, setAnchorMode] = useState(false);
  const [anchorHex, setAnchorHex] = useState<{ q: number; r: number } | null>(null);
  const [anchorImagePoint, setAnchorImagePoint] = useState<{ x: number; y: number } | null>(null);
  const [startPlacementMode, setStartPlacementMode] = useState<'usa' | 'denmark' | null>(null);
  const [usaStarts, setUsaStarts] = useState<Array<{ q: number; r: number }>>([
    { q: -19, r: 16 },
    { q: -18, r: 15 }
  ]);
  const [denmarkStarts, setDenmarkStarts] = useState<Array<{ q: number; r: number }>>([
    { q: 17, r: 6 },
    { q: 17, r: 5 }
  ]);
  const [previewMode, setPreviewMode] = useState<'color' | 'terrain' | 'manual' | 'region'>('color');
  const [oceanThreshold, setOceanThreshold] = useState<number>(-9);
  const [manualTerrain, setManualTerrain] = useState<Map<string, 'ocean' | 'land'>>(new Map()); // Map of "q,r" -> terrain
  const [selectedRegion, setSelectedRegion] = useState<RegionType | 'eraser' | null>(null);
  const [brushSize, setBrushSize] = useState<number>(1);
  const [paintLandOnly, setPaintLandOnly] = useState<boolean>(true);
  const [floodFill, setFloodFill] = useState<boolean>(false);
  const [regionMap, setRegionMap] = useState<Map<string, RegionType>>(new Map()); // Map of "q,r" -> region
  
  // Use refs to access current values in click handler (avoid stale closures)
  const previewModeRef = useRef(previewMode);
  const oceanThresholdRef = useRef(oceanThreshold);
  const selectedRegionRef = useRef(selectedRegion);
  const brushSizeRef = useRef(brushSize);
  const paintLandOnlyRef = useRef(paintLandOnly);
  const floodFillRef = useRef(floodFill);
  const regionMapRef = useRef(regionMap);
  useEffect(() => {
    previewModeRef.current = previewMode;
  }, [previewMode]);
  useEffect(() => {
    oceanThresholdRef.current = oceanThreshold;
  }, [oceanThreshold]);
  useEffect(() => {
    selectedRegionRef.current = selectedRegion;
  }, [selectedRegion]);
  useEffect(() => {
    brushSizeRef.current = brushSize;
  }, [brushSize]);
  useEffect(() => {
    paintLandOnlyRef.current = paintLandOnly;
  }, [paintLandOnly]);
  useEffect(() => {
    floodFillRef.current = floodFill;
  }, [floodFill]);
  useEffect(() => {
    regionMapRef.current = regionMap;
  }, [regionMap]);
  
  // Initialize game state with minimal settings
  useEffect(() => {
    const initGame = async () => {
      await gameStateRef.current.initialize({
        faction: 'usa',
        difficulty: 'normal',
        factCheckMode: true,
      });
    };
    initGame();
  }, []);
  
  // Setup Phaser scene - recreate when bounds change, preserving other calibration state
  useEffect(() => {
    if (!phaserRef.current) return;
    
    console.log('[MapCalibration] Bounds changed, recreating scene with preserved calibration:', {
      qMin: config.qMin,
      qMax: config.qMax,
      rMin: config.rMin,
      rMax: config.rMax,
      hexSize: config.hexSize,
      imgScale: config.imgScale,
      imgOffsetX: config.imgOffsetX,
      imgOffsetY: config.imgOffsetY,
    });
    
    const setupScene = () => {
      // Create a minimal tile set for the calibration range
      const tiles: any[] = [];
      for (let q = config.qMin; q <= config.qMax; q++) {
        for (let r = config.rMin; r <= config.rMax; r++) {
          tiles.push({
            coord: { q, r },
            type: 'land',
            owner: null,
          });
        }
      }
      
      if (gameRef.current) {
        gameRef.current.destroy(true);
      }
      
      // Set up hex click handler for start placement and manual terrain
      // Use refs defined at component level to access current values (avoid stale closures)
      const handleHexClick = (q: number, r: number) => {
        const currentPreviewMode = previewModeRef.current;
        const currentOceanThreshold = oceanThresholdRef.current;
        const currentSelectedRegion = selectedRegionRef.current;
        const currentBrushSize = brushSizeRef.current;
        const currentPaintLandOnly = paintLandOnlyRef.current;
        const currentFloodFill = floodFillRef.current;
        console.log('[MapCalibration] handleHexClick called:', { q, r, previewMode: currentPreviewMode, startPlacementMode });
        
        // Region painting mode
        if (currentPreviewMode === 'region' && currentSelectedRegion) {
          const scene = gameRef.current?.scene.getScene('HexGridScene') as HexGridScene;
          if (scene) {
            const centerHex: HexCoord = { q, r };
            
            // Determine which hexes to paint
            let hexesToPaint: HexCoord[] = [];
            
            if (currentFloodFill) {
              // Flood fill connected landmass
              const isLand = (coord: HexCoord): boolean => {
                const manualTerrain = scene.getManualTerrain(coord.q, coord.r);
                if (manualTerrain !== null) {
                  return manualTerrain === 'land';
                }
                const sampledColor = scene.sampleImageColorAtHex(coord.q, coord.r);
                if (sampledColor) {
                  const hex = sampledColor.replace('#', '');
                  const rVal = parseInt(hex.substring(0, 2), 16);
                  const gVal = parseInt(hex.substring(2, 4), 16);
                  const bVal = parseInt(hex.substring(4, 6), 16);
                  const terrain = classifyTerrain({ r: rVal, g: gVal, b: bVal }, { oceanThreshold: currentOceanThreshold });
                  return terrain === 'land';
                }
                return false;
              };
              
              hexesToPaint = floodFillLand(centerHex, isLand, {
                qMin: config.qMin,
                qMax: config.qMax,
                rMin: config.rMin,
                rMax: config.rMax,
              });
            } else {
              // Brush painting
              hexesToPaint = getHexesInRadius(centerHex, currentBrushSize);
            }
            
            // Apply region to each hex
            const updates = new Map<string, RegionType | undefined>();
            for (const hex of hexesToPaint) {
              const key = `${hex.q},${hex.r}`;
              
              // Check if tile is ocean (skip if paintLandOnly is true)
              const manualTerrain = scene.getManualTerrain(hex.q, hex.r);
              let isOcean = false;
              if (manualTerrain === 'ocean') {
                isOcean = true;
              } else if (manualTerrain === null) {
                const sampledColor = scene.sampleImageColorAtHex(hex.q, hex.r);
                if (sampledColor) {
                  const hexColor = sampledColor.replace('#', '');
                  const rVal = parseInt(hexColor.substring(0, 2), 16);
                  const gVal = parseInt(hexColor.substring(2, 4), 16);
                  const bVal = parseInt(hexColor.substring(4, 6), 16);
                  const terrain = classifyTerrain({ r: rVal, g: gVal, b: bVal }, { oceanThreshold: currentOceanThreshold });
                  isOcean = terrain === 'ocean';
                } else {
                  isOcean = true;
                }
              }
              
              if (currentPaintLandOnly && isOcean) {
                continue;
              }
              
              if (currentSelectedRegion === 'eraser') {
                updates.set(key, undefined);
              } else {
                updates.set(key, currentSelectedRegion);
              }
            }
            
            // Apply updates
            setRegionMap(prev => {
              const newMap = new Map(prev);
              updates.forEach((region, key) => {
                if (region === undefined) {
                  newMap.delete(key);
                } else {
                  newMap.set(key, region);
                }
              });
              // Update scene with new map
              const scene = gameRef.current?.scene.getScene('HexGridScene') as HexGridScene;
              if (scene) {
                scene.setRegionMap(newMap);
              }
              return newMap;
            });
            
            console.log(`[MapCalibration] Painted ${updates.size} hexes with region ${currentSelectedRegion === 'eraser' ? '(erased)' : currentSelectedRegion}`);
          }
          return;
        }
        
        // Manual terrain assignment mode (works in both 'manual' and 'terrain' preview modes)
        if (currentPreviewMode === 'manual' || currentPreviewMode === 'terrain') {
          console.log('[MapCalibration] In manual/terrain mode, processing terrain toggle');
          const scene = gameRef.current?.scene.getScene('HexGridScene') as HexGridScene;
          if (scene) {
            const currentManualTerrain = scene.getManualTerrain(q, r);
            
            // If in terrain mode and no manual override, get the auto-classified terrain
            let currentAutoTerrain: 'ocean' | 'land' | null = null;
            if (currentPreviewMode === 'terrain' && currentManualTerrain === null) {
              const sampledColor = scene.sampleImageColorAtHex(q, r);
              if (sampledColor) {
                const hex = sampledColor.replace('#', '');
                const rVal = parseInt(hex.substring(0, 2), 16);
                const gVal = parseInt(hex.substring(2, 4), 16);
                const bVal = parseInt(hex.substring(4, 6), 16);
                currentAutoTerrain = classifyTerrain({ r: rVal, g: gVal, b: bVal }, { oceanThreshold: currentOceanThreshold });
              }
            }
            
            // Toggle logic: ONLY between 'ocean' and 'land' (no neutral/null option)
            let nextTerrain: 'ocean' | 'land';
            
            // Determine current terrain (manual override takes precedence, else use auto-classified)
            let currentTerrain: 'ocean' | 'land';
            if (currentManualTerrain !== null) {
              // Has manual override: use it
              currentTerrain = currentManualTerrain;
            } else {
              // No manual override: use auto-classified terrain or default to 'land'
              currentTerrain = currentAutoTerrain || 'land';
            }
            
            // Toggle to opposite
            nextTerrain = currentTerrain === 'ocean' ? 'land' : 'ocean';
            
            scene.setManualTerrain(q, r, nextTerrain);
            // Update local state for persistence (always set, never delete - no neutral option)
            setManualTerrain(prev => {
              const newMap = new Map(prev);
              const key = `${q},${r}`;
              newMap.set(key, nextTerrain);
              return newMap;
            });
            console.log(`[MapCalibration] Toggled tile (${q},${r}): ${currentTerrain} -> ${nextTerrain}`);
          }
          return; // Don't process start placement in manual/terrain mode
        }
        
        if (startPlacementMode === 'usa') {
          setUsaStarts(prev => {
            // Allow up to 2 starts, replace if already 2
            if (prev.length >= 2) {
              return [{ q, r }, prev[1]];
            }
            // Check if this hex is already selected
            const exists = prev.some(s => s.q === q && s.r === r);
            if (exists) {
              return prev.filter(s => !(s.q === q && s.r === r));
            }
            return [...prev, { q, r }];
          });
        } else if (startPlacementMode === 'denmark') {
          setDenmarkStarts(prev => {
            // Allow up to 2 starts, replace if already 2
            if (prev.length >= 2) {
              return [{ q, r }, prev[1]];
            }
            // Check if this hex is already selected
            const exists = prev.some(s => s.q === q && s.r === r);
            if (exists) {
              return prev.filter(s => !(s.q === q && s.r === r));
            }
            return [...prev, { q, r }];
          });
        }
      };
      
      gameRef.current = createPhaserGame('phaser-container-calibration', handleHexClick, tiles, []);
      
      // Wait for scene to be ready, then restore all calibration state
      setTimeout(() => {
        const scene = gameRef.current?.scene.getScene('HexGridScene') as HexGridScene;
        if (scene && scene.scene.isActive()) {
          // CRITICAL: Restore hexSize and offsets FIRST (before background image)
          // This ensures the scene uses the correct calibration values, not defaults
          scene.updateHexSize(config.hexSize);
          scene.updateOffsets(config.offsetX, config.offsetY);
          
          // Then set background image with current scale/offsets
          scene.setBackgroundImage(config.imagePath, config.imgScale, config.imgOffsetX, config.imgOffsetY);
          
          // Set up image data for color sampling if available
          if (imageData && imageDimensions) {
            scene.setImageDataForSampling(
              imageData,
              imageDimensions.width,
              imageDimensions.height,
              config.imgScale,
              config.imgOffsetX,
              config.imgOffsetY
            );
          }
          
          // Set calibration preview mode (must be after image data is set)
          scene.setCalibrationPreviewMode(previewMode, oceanThreshold);
          
          // Set up anchor mode if enabled (only if not in start placement mode)
          if (anchorMode && !startPlacementMode) {
            scene.setAnchorMode(true, (q: number, r: number) => {
              console.log('[MapCalibration] Anchor hex clicked:', { q, r });
              setAnchorHex({ q, r });
            }, (imgX: number, imgY: number) => {
              console.log('[MapCalibration] Anchor image clicked:', { imgX, imgY });
              setAnchorImagePoint({ x: imgX, y: imgY });
            });
          } else {
            scene.setAnchorMode(false);
          }
          
          // Draw grid bounds visual aid
          scene.drawGridBounds(config.qMin, config.qMax, config.rMin, config.rMax);
          
          // Draw start position outlines
          scene.drawStartPositions(usaStarts, denmarkStarts);
        }
      }, 200);
    };
    
    const timer = setTimeout(setupScene, 100);
    
    return () => {
      clearTimeout(timer);
      if (gameRef.current) {
        gameRef.current.destroy(true);
        gameRef.current = null;
      }
    };
  }, [config.qMin, config.qMax, config.rMin, config.rMax, startPlacementMode]); // Recreate when bounds or start placement mode changes

  // Update hex size and offsets when they change (without recreating scene)
  useEffect(() => {
    if (!gameRef.current) return;
    
    const updateScene = () => {
      const scene = gameRef.current?.scene.getScene('HexGridScene') as HexGridScene;
      if (scene && scene.scene.isActive()) {
        scene.updateHexSize(config.hexSize);
        scene.updateOffsets(config.offsetX, config.offsetY);
      } else {
        setTimeout(updateScene, 10);
      }
    };
    
    const timer = setTimeout(updateScene, 50);
    return () => clearTimeout(timer);
  }, [config.hexSize, config.offsetX, config.offsetY]);

  // Load image data for color sampling
  const [imageData, setImageData] = useState<ImageData | null>(null);
  const [imageDimensions, setImageDimensions] = useState<{ width: number; height: number } | null>(null);

  useEffect(() => {
    const loadImageData = async () => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = img.width;
        canvas.height = img.height;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(img, 0, 0);
          const data = ctx.getImageData(0, 0, img.width, img.height);
          setImageData(data);
          setImageDimensions({ width: img.width, height: img.height });
          console.log('[MapCalibration] Image data loaded:', { width: img.width, height: img.height });
          
          // Immediately set image data in scene if it exists
          if (gameRef.current) {
            const scene = gameRef.current.scene.getScene('HexGridScene') as HexGridScene;
            if (scene && scene.scene.isActive()) {
              scene.setImageDataForSampling(
                data,
                img.width,
                img.height,
                config.imgScale,
                config.imgOffsetX,
                config.imgOffsetY
              );
            }
          }
        }
      };
      img.onerror = () => {
        console.error('[MapCalibration] Failed to load image for sampling');
      };
      img.src = config.imagePath;
    };
    loadImageData();
  }, [config.imagePath]);

  // Update background image when scale/offsets change and set up anchor mode
  useEffect(() => {
    if (!gameRef.current) return;
    
    const updateImage = () => {
      const scene = gameRef.current?.scene.getScene('HexGridScene') as HexGridScene;
      if (scene && scene.scene.isActive()) {
        scene.updateBackgroundImage(config.imgScale, config.imgOffsetX, config.imgOffsetY);
        
        // Update image data for color sampling
        if (imageData && imageDimensions) {
          scene.setImageDataForSampling(
            imageData,
            imageDimensions.width,
            imageDimensions.height,
            config.imgScale,
            config.imgOffsetX,
            config.imgOffsetY
          );
        }
        
        // Update calibration preview mode
        scene.setCalibrationPreviewMode(previewMode, oceanThreshold);
        
        // Restore manual terrain assignments
        manualTerrain.forEach((terrain, key) => {
          const [q, r] = key.split(',').map(Number);
          scene.setManualTerrain(q, r, terrain);
        });
        
        // Restore region assignments
        scene.setRegionMap(regionMap);
        
        // Enable anchor mode click handlers if anchor mode is active (only if not in start placement mode)
        if (anchorMode && !startPlacementMode) {
          scene.setAnchorMode(true, (q: number, r: number) => {
            console.log('[MapCalibration] Anchor hex clicked:', { q, r });
            setAnchorHex({ q, r });
          }, (imgX: number, imgY: number) => {
            console.log('[MapCalibration] Anchor image clicked:', { imgX, imgY });
            setAnchorImagePoint({ x: imgX, y: imgY });
          });
        } else {
          scene.setAnchorMode(false);
        }
        
        // Update grid bounds visual aid
        scene.drawGridBounds(config.qMin, config.qMax, config.rMin, config.rMax);
        
        // Update start position outlines
        scene.drawStartPositions(usaStarts, denmarkStarts);
      } else {
        setTimeout(updateImage, 10);
      }
    };
    
    const timer = setTimeout(updateImage, 50);
    return () => clearTimeout(timer);
  }, [config.imgScale, config.imgOffsetX, config.imgOffsetY, config.qMin, config.qMax, config.rMin, config.rMax, anchorMode, startPlacementMode, imageData, imageDimensions, usaStarts, denmarkStarts]);

  // Update preview mode and ocean threshold when they change (separate effect for immediate updates)
  useEffect(() => {
    if (!gameRef.current) return;
    
    const updatePreviewMode = () => {
      const scene = gameRef.current?.scene.getScene('HexGridScene') as HexGridScene;
      if (scene && scene.scene.isActive()) {
        scene.setCalibrationPreviewMode(previewMode, oceanThreshold);
      } else {
        setTimeout(updatePreviewMode, 10);
      }
    };
    
    const timer = setTimeout(updatePreviewMode, 50);
    return () => clearTimeout(timer);
  }, [previewMode, oceanThreshold]);

  // Compute image offsets from anchor when both are set
  useEffect(() => {
    if (!anchorHex || !anchorImagePoint) return;

    // Get hex pixel position
    const hexPixel = axialToPixel(
      anchorHex.q,
      anchorHex.r,
      config.hexSize,
      config.offsetX,
      config.offsetY
    );

    // Get image dimensions from the scene
    const scene = gameRef.current?.scene.getScene('HexGridScene') as HexGridScene;
    if (!scene || !scene.getBackgroundImage()) return;

    const texture = scene.textures.get('calibration-bg');
    if (!texture) return;

    const imgWidth = texture.source[0].width;
    const imgHeight = texture.source[0].height;

    // Convert image pixel coordinates to game pixel coordinates
    // Image is centered at (offsetX + imageOffsetX, offsetY + imageOffsetY)
    // Image pixel (0,0) maps to: (offsetX + imageOffsetX - imgWidth*scale/2, offsetY + imageOffsetY - imgHeight*scale/2)
    // We want hexPixel to equal the game pixel position of anchorImagePoint
    const newImgOffsetX = hexPixel.x - config.offsetX + (imgWidth * config.imgScale / 2) - (anchorImagePoint.x * config.imgScale);
    const newImgOffsetY = hexPixel.y - config.offsetY + (imgHeight * config.imgScale / 2) - (anchorImagePoint.y * config.imgScale);

    console.log('[MapCalibration] Computing anchor offsets:', {
      anchorHex,
      anchorImagePoint,
      hexPixel,
      imgWidth,
      imgHeight,
      computedOffsetX: newImgOffsetX,
      computedOffsetY: newImgOffsetY,
    });

    updateConfig({
      imgOffsetX: newImgOffsetX,
      imgOffsetY: newImgOffsetY,
    });
  }, [anchorHex, anchorImagePoint, config.hexSize, config.offsetX, config.offsetY, config.imgScale]);
  
  const handleGenerate = async () => {
    setGenerating(true);
    setProgress({ processed: 0, total: 0 });
    
    try {
      // Include oceanThreshold in config for generation
      const map = await generateHexMapFromRaster(
        { ...config, oceanThreshold },
        (processed, total) => {
          setProgress({ processed, total });
        }
      );
      
      // Apply manual terrain assignments to generated map (works in both 'manual' and 'terrain' modes)
      // Note: We preserve the original sampled color for debugging, only override terrain
      if (manualTerrain.size > 0) {
        manualTerrain.forEach((terrain, key) => {
          const [q, r] = key.split(',').map(Number);
          const tileIndex = map.tiles.findIndex(t => t.q === q && t.r === r);
          if (tileIndex >= 0) {
            map.tiles[tileIndex].terrain = terrain;
            // Preserve original sampled color (optional, for debugging)
            // Color is not overwritten - it remains the sampled pixel color
          }
        });
        console.log(`[MapCalibration] Applied ${manualTerrain.size} manual terrain assignments to generated map`);
      }
      
      // Apply region assignments to generated map
      if (regionMap.size > 0) {
        regionMap.forEach((region, key) => {
          const [q, r] = key.split(',').map(Number);
          const tileIndex = map.tiles.findIndex(t => t.q === q && t.r === r);
          if (tileIndex >= 0) {
            // Only set region if tile is not ocean
            if (map.tiles[tileIndex].terrain !== 'ocean') {
              map.tiles[tileIndex].region = region;
            }
          }
        });
        console.log(`[MapCalibration] Applied ${regionMap.size} region assignments to generated map`);
      }
      
      // Ensure every tile has terrain (safety check)
      let tilesWithoutTerrain = 0;
      map.tiles.forEach(tile => {
        if (!tile.terrain) {
          tilesWithoutTerrain++;
          // Default to land if missing
          tile.terrain = 'land';
        }
      });
      if (tilesWithoutTerrain > 0) {
        console.warn(`[MapCalibration] Found ${tilesWithoutTerrain} tiles without terrain, defaulted to 'land'`);
      }
      
      // Add classification settings to map
      map.classification = {
        oceanThreshold: oceanThreshold,
      };
      
      // Count final terrain distribution
      let oceanCount = 0;
      let landCount = 0;
      let otherCount = 0;
      map.tiles.forEach(tile => {
        if (tile.terrain === 'ocean') {
          oceanCount++;
        } else if (tile.terrain === 'land') {
          landCount++;
        } else {
          otherCount++; // usaHome, denmarkHome, etc.
        }
      });
      
      console.log('[calibrateMap] export counts', { 
        ocean: oceanCount, 
        land: landCount, 
        other: otherCount,
        total: map.tiles.length,
        threshold: oceanThreshold 
      });
      
      // Count region distribution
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
      map.tiles.forEach(tile => {
        if (tile.terrain !== 'ocean') {
          if (tile.region) {
            regionCounts[tile.region] = (regionCounts[tile.region] || 0) + 1;
          } else {
            unassignedLand++;
          }
        }
      });
      
      console.log('[calibrateMap] export region counts', {
        ...regionCounts,
        unassignedLand,
      });
      
      // Add overlay configuration from current calibration state
      // Convert imagePath to a public path (remove BASE_URL if present, ensure it starts with /)
      let overlaySrc = config.imagePath;
      const baseUrl = import.meta.env.BASE_URL || '/';
      if (baseUrl !== '/' && overlaySrc.startsWith(baseUrl)) {
        overlaySrc = overlaySrc.substring(baseUrl.length);
      }
      // Ensure path starts with / for public assets (e.g., /maps/world-map.webp)
      if (!overlaySrc.startsWith('/')) {
        overlaySrc = '/' + overlaySrc;
      }
      
      map.overlay = {
        src: overlaySrc,
        scale: config.imgScale,
        offsetX: config.imgOffsetX,
        offsetY: config.imgOffsetY,
        opacity: 0.5, // Default 50% opacity
      };
      
      console.log('[MapCalibration] Added overlay to map:', map.overlay);
      
      // Add start positions: convert marked hexes to home tiles OR units
      // Option: Mark tiles as home tiles (simpler, works with existing placeInitialUnits)
      if (usaStarts.length >= 2) {
        // Update tiles to usaHome
        for (const start of usaStarts) {
          const tileIndex = map.tiles.findIndex(t => t.q === start.q && t.r === start.r);
          if (tileIndex >= 0) {
            map.tiles[tileIndex].terrain = 'usaHome';
            map.tiles[tileIndex].country = 'usa';
          }
        }
        console.log('[MapCalibration] Set USA start positions:', usaStarts);
      }
      
      if (denmarkStarts.length >= 2) {
        // Update tiles to denmarkHome
        for (const start of denmarkStarts) {
          const tileIndex = map.tiles.findIndex(t => t.q === start.q && t.r === start.r);
          if (tileIndex >= 0) {
            map.tiles[tileIndex].terrain = 'denmarkHome';
            map.tiles[tileIndex].country = 'denmark';
          }
        }
        console.log('[MapCalibration] Set Denmark start positions:', denmarkStarts);
      }
      
      setGeneratedMap(map);
      console.log('[MapCalibration] Generated map with overlay:', map);
    } catch (error) {
      console.error('[MapCalibration] Generation failed:', error);
      alert(`Generation failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setGenerating(false);
    }
  };
  
  const handleDownload = () => {
    if (!generatedMap) return;
    
    const json = JSON.stringify(generatedMap, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'week3-map.json';
    a.click();
    URL.revokeObjectURL(url);
  };
  
  const handleCopy = () => {
    if (!generatedMap) return;
    
    const json = JSON.stringify(generatedMap, null, 2);
    navigator.clipboard.writeText(json).then(() => {
      alert('Map JSON copied to clipboard!');
    }).catch(err => {
      console.error('Failed to copy:', err);
      alert('Failed to copy to clipboard');
    });
  };
  
  const updateConfig = (updates: Partial<RasterToHexConfig>) => {
    setConfig(prev => {
      // Detect if this is a full reset (all keys being replaced)
      const isFullReset = Object.keys(updates).length > 5 && 
        Object.keys(updates).every(key => key in prev);
      if (isFullReset) {
        console.error('[MapCalibration] ERROR: RESET calibration state detected! This should not happen during normal bounds editing.', updates);
      }
      return { ...prev, ...updates };
    });
  };
  
  const qRange = config.qMax - config.qMin + 1;
  const rRange = config.rMax - config.rMin + 1;
  const totalTiles = qRange * rRange;
  
  // Calculate grid extents in pixels for visual aid
  const gridExtents = (() => {
    const corners = [
      { q: config.qMin, r: config.rMin },
      { q: config.qMax, r: config.rMin },
      { q: config.qMin, r: config.rMax },
      { q: config.qMax, r: config.rMax },
    ];
    const pixels = corners.map(c => axialToPixel(c.q, c.r, config.hexSize, config.offsetX, config.offsetY));
    const minX = Math.min(...pixels.map(p => p.x));
    const maxX = Math.max(...pixels.map(p => p.x));
    const minY = Math.min(...pixels.map(p => p.y));
    const maxY = Math.max(...pixels.map(p => p.y));
    return { minX, maxX, minY, maxY, width: maxX - minX, height: maxY - minY };
  })();
  
  return (
    <div style={{ display: 'flex', height: '100vh', fontFamily: 'Arial, sans-serif' }}>
      {/* Control Panel */}
      <div style={{ width: '300px', padding: '20px', backgroundColor: '#1a1a2e', color: 'white', overflowY: 'auto' }}>
        <h2 style={{ marginTop: 0 }}>Map Calibration</h2>
        
        {/* Anchor Mode Toggle */}
        <div style={{ marginBottom: '20px', padding: '10px', backgroundColor: anchorMode ? 'rgba(46, 204, 113, 0.3)' : 'rgba(255,255,255,0.1)', borderRadius: '4px' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={anchorMode}
              onChange={(e) => setAnchorMode(e.target.checked)}
              style={{ width: '20px', height: '20px', cursor: 'pointer' }}
            />
            <span style={{ fontWeight: 'bold' }}>Anchor Mode</span>
          </label>
          {anchorMode && (
            <div style={{ marginTop: '10px', fontSize: '12px', opacity: 0.8 }}>
              <div>1. Click a hex to set anchor hex</div>
              <div>2. Click on the image to set anchor point</div>
              {anchorHex && (
                <div style={{ marginTop: '5px', color: '#2ecc71' }}>
                  ✓ Hex: ({anchorHex.q}, {anchorHex.r})
                </div>
              )}
              {anchorImagePoint && (
                <div style={{ marginTop: '5px', color: '#2ecc71' }}>
                  ✓ Image: ({Math.round(anchorImagePoint.x)}, {Math.round(anchorImagePoint.y)})
                </div>
              )}
            </div>
          )}
        </div>
        
        {/* Start Placement Mode */}
        <div style={{ marginBottom: '20px', padding: '10px', backgroundColor: startPlacementMode ? 'rgba(52, 152, 219, 0.3)' : 'rgba(255,255,255,0.1)', borderRadius: '4px' }}>
          <div style={{ fontWeight: 'bold', marginBottom: '10px' }}>Start Positions</div>
          <div style={{ display: 'flex', gap: '10px', marginBottom: '10px' }}>
            <button
              onClick={() => {
                setStartPlacementMode(startPlacementMode === 'usa' ? null : 'usa');
                if (startPlacementMode !== 'usa') setAnchorMode(false);
              }}
              style={{
                padding: '8px 12px',
                backgroundColor: startPlacementMode === 'usa' ? '#3498db' : '#7f8c8d',
                color: 'white',
                border: 'none',
                borderRadius: '4px',
                cursor: 'pointer',
                flex: 1,
              }}
            >
              {startPlacementMode === 'usa' ? '✓ Set USA' : 'Set USA'}
            </button>
            <button
              onClick={() => {
                setStartPlacementMode(startPlacementMode === 'denmark' ? null : 'denmark');
                if (startPlacementMode !== 'denmark') setAnchorMode(false);
              }}
              style={{
                padding: '8px 12px',
                backgroundColor: startPlacementMode === 'denmark' ? '#3498db' : '#7f8c8d',
                color: 'white',
                border: 'none',
                borderRadius: '4px',
                cursor: 'pointer',
                flex: 1,
              }}
            >
              {startPlacementMode === 'denmark' ? '✓ Set Denmark' : 'Set Denmark'}
            </button>
          </div>
          {startPlacementMode && (
            <div style={{ marginTop: '10px', fontSize: '12px', opacity: 0.8 }}>
              <div>Click hexes to mark start positions (need 2 per faction)</div>
              <div style={{ marginTop: '5px' }}>
                USA: {usaStarts.length}/2 {usaStarts.length >= 2 && <span style={{ color: '#2ecc71' }}>✓</span>}
              </div>
              <div style={{ marginTop: '5px' }}>
                Denmark: {denmarkStarts.length}/2 {denmarkStarts.length >= 2 && <span style={{ color: '#2ecc71' }}>✓</span>}
              </div>
              {usaStarts.length > 0 && (
                <div style={{ marginTop: '5px', fontSize: '11px' }}>
                  USA: {usaStarts.map(s => `(${s.q},${s.r})`).join(', ')}
                </div>
              )}
              {denmarkStarts.length > 0 && (
                <div style={{ marginTop: '5px', fontSize: '11px' }}>
                  Denmark: {denmarkStarts.map(s => `(${s.q},${s.r})`).join(', ')}
                </div>
              )}
            </div>
          )}
        </div>
        
        <div style={{ marginBottom: '20px' }}>
          <label style={{ display: 'block', marginBottom: '5px' }}>Q Range:</label>
          <div style={{ display: 'flex', gap: '10px' }}>
            <input
              type="number"
              value={config.qMin}
              onChange={(e) => updateConfig({ qMin: parseInt(e.target.value) || 0 })}
              style={{ width: '80px', padding: '5px' }}
            />
            <span>to</span>
            <input
              type="number"
              value={config.qMax}
              onChange={(e) => updateConfig({ qMax: parseInt(e.target.value) || 0 })}
              style={{ width: '80px', padding: '5px' }}
            />
          </div>
        </div>
        
        <div style={{ marginBottom: '20px' }}>
          <label style={{ display: 'block', marginBottom: '5px' }}>R Range:</label>
          <div style={{ display: 'flex', gap: '10px' }}>
            <input
              type="number"
              value={config.rMin}
              onChange={(e) => updateConfig({ rMin: parseInt(e.target.value) || 0 })}
              style={{ width: '80px', padding: '5px' }}
            />
            <span>to</span>
            <input
              type="number"
              value={config.rMax}
              onChange={(e) => updateConfig({ rMax: parseInt(e.target.value) || 0 })}
              style={{ width: '80px', padding: '5px' }}
            />
          </div>
        </div>
        
        <div style={{ marginBottom: '20px' }}>
          <label style={{ display: 'block', marginBottom: '5px' }}>Hex Size: {config.hexSize}</label>
          <input
            type="range"
            min="5"
            max="50"
            value={config.hexSize}
            onChange={(e) => updateConfig({ hexSize: parseInt(e.target.value) || 25 })}
            style={{ width: '100%' }}
          />
        </div>
        
        <div style={{ marginBottom: '20px' }}>
          <label style={{ display: 'block', marginBottom: '5px' }}>Image Scale: {config.imgScale.toFixed(2)}</label>
          <input
            type="range"
            min="0.1"
            max="2"
            step="0.01"
            value={config.imgScale}
            onChange={(e) => updateConfig({ imgScale: parseFloat(e.target.value) || 0.5 })}
            style={{ width: '100%' }}
          />
        </div>
        
        <div style={{ marginBottom: '20px' }}>
          <label style={{ display: 'block', marginBottom: '5px' }}>Image Offset X: {config.imgOffsetX}</label>
          <input
            type="range"
            min="-500"
            max="500"
            value={config.imgOffsetX}
            onChange={(e) => updateConfig({ imgOffsetX: parseInt(e.target.value) || 0 })}
            style={{ width: '100%' }}
          />
        </div>
        
        <div style={{ marginBottom: '20px' }}>
          <label style={{ display: 'block', marginBottom: '5px' }}>Image Offset Y: {config.imgOffsetY}</label>
          <input
            type="range"
            min="-500"
            max="500"
            value={config.imgOffsetY}
            onChange={(e) => updateConfig({ imgOffsetY: parseInt(e.target.value) || 0 })}
            style={{ width: '100%' }}
          />
        </div>
        
        {/* Preview Mode Toggle */}
        <div style={{ marginBottom: '20px', padding: '10px', backgroundColor: 'rgba(255,255,255,0.1)', borderRadius: '4px' }}>
          <div style={{ fontWeight: 'bold', marginBottom: '10px' }}>Preview Mode</div>
          <div style={{ display: 'flex', gap: '10px', marginBottom: '10px' }}>
            <button
              onClick={() => setPreviewMode('color')}
              style={{
                padding: '8px 12px',
                backgroundColor: previewMode === 'color' ? '#3498db' : '#7f8c8d',
                color: 'white',
                border: 'none',
                borderRadius: '4px',
                cursor: 'pointer',
                flex: 1,
              }}
            >
              Raw Color
            </button>
            <button
              onClick={() => setPreviewMode('terrain')}
              style={{
                padding: '8px 12px',
                backgroundColor: previewMode === 'terrain' ? '#3498db' : '#7f8c8d',
                color: 'white',
                border: 'none',
                borderRadius: '4px',
                cursor: 'pointer',
                flex: 1,
              }}
            >
              Terrain
            </button>
            <button
              onClick={() => setPreviewMode('manual')}
              style={{
                padding: '8px 12px',
                backgroundColor: previewMode === 'manual' ? '#3498db' : '#7f8c8d',
                color: 'white',
                border: 'none',
                borderRadius: '4px',
                cursor: 'pointer',
                flex: 1,
              }}
            >
              Manual
            </button>
            <button
              onClick={() => setPreviewMode('region')}
              style={{
                padding: '8px 12px',
                backgroundColor: previewMode === 'region' ? '#3498db' : '#7f8c8d',
                color: 'white',
                border: 'none',
                borderRadius: '4px',
                cursor: 'pointer',
                flex: 1,
              }}
            >
              Region
            </button>
          </div>
          {previewMode === 'terrain' && (
            <>
              <div style={{ marginTop: '10px', marginBottom: '5px' }}>
                Ocean Threshold: {oceanThreshold}
              </div>
              <input
                type="range"
                min="-50"
                max="100"
                step="1"
                value={oceanThreshold}
                onChange={(e) => setOceanThreshold(parseInt(e.target.value) || 2)}
                style={{ width: '100%' }}
              />
              <div style={{ fontSize: '11px', opacity: 0.7, marginTop: '5px' }}>
                Lower = more ocean (more sensitive), Higher = less ocean (less sensitive)
              </div>
              <div style={{ fontSize: '11px', opacity: 0.8, marginTop: '10px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '5px' }}>
                  <div style={{ width: '20px', height: '20px', backgroundColor: '#1e5bff', borderRadius: '2px' }}></div>
                  <span>Ocean</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <div style={{ width: '20px', height: '20px', backgroundColor: '#8b5a2b', borderRadius: '2px' }}></div>
                  <span>Land</span>
                </div>
              </div>
            </>
          )}
          {previewMode === 'region' && (
            <>
              <div style={{ marginTop: '10px', marginBottom: '10px' }}>
                <div style={{ fontWeight: 'bold', marginBottom: '5px' }}>Region Palette</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '5px', marginBottom: '10px' }}>
                  {(['usa', 'canada', 'europe', 'denmark', 'greenland', 'africa', 'centralAmerica'] as RegionType[]).map(region => {
                    const colors: Record<RegionType, string> = {
                      usa: '#ff0000',
                      canada: '#ff6600',
                      europe: '#0000ff',
                      denmark: '#ff00ff',
                      greenland: '#00ff00',
                      africa: '#ffff00',
                      centralAmerica: '#ff00aa',
                    };
                    return (
                      <button
                        key={region}
                        onClick={() => setSelectedRegion(region)}
                        style={{
                          padding: '8px',
                          backgroundColor: selectedRegion === region ? colors[region] : '#555',
                          color: 'white',
                          border: selectedRegion === region ? '2px solid white' : '1px solid #777',
                          borderRadius: '4px',
                          cursor: 'pointer',
                          fontSize: '11px',
                        }}
                      >
                        {region}
                      </button>
                    );
                  })}
                  <button
                    onClick={() => setSelectedRegion('eraser')}
                    style={{
                      padding: '8px',
                      backgroundColor: selectedRegion === 'eraser' ? '#333' : '#555',
                      color: 'white',
                      border: selectedRegion === 'eraser' ? '2px solid white' : '1px solid #777',
                      borderRadius: '4px',
                      cursor: 'pointer',
                      fontSize: '11px',
                      gridColumn: 'span 2',
                    }}
                  >
                    Eraser
                  </button>
                </div>
              </div>
              
              <div style={{ marginTop: '10px', marginBottom: '10px' }}>
                <div style={{ fontWeight: 'bold', marginBottom: '5px' }}>Brush Controls</div>
                <div style={{ marginBottom: '5px' }}>
                  Brush Size: {brushSize}
                  <input
                    type="range"
                    min="1"
                    max="3"
                    step="1"
                    value={brushSize}
                    onChange={(e) => setBrushSize(parseInt(e.target.value) || 1)}
                    style={{ width: '100%', marginTop: '5px' }}
                  />
                </div>
                <label style={{ display: 'flex', alignItems: 'center', gap: '5px', marginTop: '5px' }}>
                  <input
                    type="checkbox"
                    checked={paintLandOnly}
                    onChange={(e) => setPaintLandOnly(e.target.checked)}
                  />
                  <span>Paint land only (skip ocean)</span>
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: '5px', marginTop: '5px' }}>
                  <input
                    type="checkbox"
                    checked={floodFill}
                    onChange={(e) => setFloodFill(e.target.checked)}
                  />
                  <span>Flood fill connected landmass</span>
                </label>
              </div>
              
              <div style={{ fontSize: '11px', opacity: '0.8', marginTop: '10px' }}>
                <div style={{ fontWeight: 'bold', marginBottom: '5px' }}>Legend:</div>
                {(['usa', 'canada', 'europe', 'denmark', 'greenland', 'africa', 'centralAmerica'] as RegionType[]).map(region => {
                  const colors: Record<RegionType, string> = {
                    usa: '#ff0000',
                    canada: '#ff6600',
                    europe: '#0000ff',
                    denmark: '#ff00ff',
                    greenland: '#00ff00',
                    africa: '#ffff00',
                    centralAmerica: '#ff00aa',
                  };
                  return (
                    <div key={region} style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '3px' }}>
                      <div style={{ width: '15px', height: '15px', backgroundColor: colors[region], borderRadius: '2px' }}></div>
                      <span>{region}</span>
                    </div>
                  );
                })}
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '5px' }}>
                  <div style={{ width: '15px', height: '15px', backgroundColor: '#1e5bff', borderRadius: '2px' }}></div>
                  <span>Ocean</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <div style={{ width: '15px', height: '15px', backgroundColor: '#95a5a6', borderRadius: '2px' }}></div>
                  <span>Unassigned land</span>
                </div>
              </div>
            </>
          )}
        </div>
        
        <div style={{ marginBottom: '20px', padding: '10px', backgroundColor: 'rgba(255,255,255,0.1)', borderRadius: '4px' }}>
          <div style={{ marginBottom: '5px' }}>Total Tiles: {totalTiles}</div>
          <div style={{ fontSize: '11px', opacity: 0.8, marginTop: '5px' }}>
            Grid Extents (pixels):
            <div style={{ marginLeft: '10px', marginTop: '2px' }}>
              X: {Math.round(gridExtents.minX)} to {Math.round(gridExtents.maxX)} ({Math.round(gridExtents.width)}px)
            </div>
            <div style={{ marginLeft: '10px', marginTop: '2px' }}>
              Y: {Math.round(gridExtents.minY)} to {Math.round(gridExtents.maxY)} ({Math.round(gridExtents.height)}px)
            </div>
          </div>
          {generating && (
            <div style={{ marginTop: '10px' }}>
              <div>Progress: {progress.processed} / {progress.total}</div>
              <div style={{ width: '100%', height: '20px', backgroundColor: 'rgba(0,0,0,0.3)', borderRadius: '4px', marginTop: '5px' }}>
                <div
                  style={{
                    width: `${(progress.processed / progress.total) * 100}%`,
                    height: '100%',
                    backgroundColor: '#27ae60',
                    borderRadius: '4px',
                  }}
                />
              </div>
            </div>
          )}
        </div>
        
        <button
          onClick={handleGenerate}
          disabled={generating}
          style={{
            width: '100%',
            padding: '10px',
            backgroundColor: generating ? '#7f8c8d' : '#27ae60',
            color: 'white',
            border: 'none',
            borderRadius: '4px',
            cursor: generating ? 'not-allowed' : 'pointer',
            marginBottom: '10px',
          }}
        >
          {generating ? 'Generating...' : 'Generate JSON'}
        </button>
        
        {generatedMap && (
          <>
            <button
              onClick={handleDownload}
              style={{
                width: '100%',
                padding: '10px',
                backgroundColor: '#3498db',
                color: 'white',
                border: 'none',
                borderRadius: '4px',
                cursor: 'pointer',
                marginBottom: '10px',
              }}
            >
              Download JSON
            </button>
            <button
              onClick={handleCopy}
              style={{
                width: '100%',
                padding: '10px',
                backgroundColor: '#9b59b6',
                color: 'white',
                border: 'none',
                borderRadius: '4px',
                cursor: 'pointer',
              }}
            >
              Copy JSON to Clipboard
            </button>
          </>
        )}
      </div>
      
      {/* Phaser Canvas */}
      <div style={{ flex: 1, position: 'relative' }}>
        <div
          ref={phaserRef}
          id="phaser-container-calibration"
          style={{ width: '100%', height: '100%' }}
        />
      </div>
    </div>
  );
};
