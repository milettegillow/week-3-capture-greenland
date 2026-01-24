import { axialToPixel, HexCoord } from '../hex/hexMath';
import { JsonMap, JsonMapTile } from '../game/map/mapTypes';
import { TileType } from '../game/gameState';
import { classifyTerrain, ClassifyTerrainOptions } from '../game/map/classifyTerrain';

const MAX_TILES = 40000;
const CHUNK_SIZE = 100; // Process N tiles before yielding to browser

export interface RasterToHexConfig {
  qMin: number;
  qMax: number;
  rMin: number;
  rMax: number;
  hexSize: number;
  offsetX: number;
  offsetY: number;
  imgScale: number;
  imgOffsetX: number;
  imgOffsetY: number;
  imagePath: string;
  oceanThreshold?: number; // Optional: threshold for ocean classification (default: -9, range: -50 to 100, lower = more ocean)
}

/**
 * Convert world coordinates to image pixel coordinates.
 * Uses the same transform as the overlay sprite in gameplay/calibration:
 * - Overlay is positioned at (offsetX + imgOffsetX, offsetY + imgOffsetY) with origin (0.5, 0.5)
 * - Overlay is scaled by imgScale
 */
function worldToImagePixel(
  xWorld: number,
  yWorld: number,
  imgWidth: number,
  imgHeight: number,
  config: RasterToHexConfig
): { px: number; py: number } {
  // Overlay position in world space (center of image)
  const overlayWorldX = config.offsetX + config.imgOffsetX;
  const overlayWorldY = config.offsetY + config.imgOffsetY;
  
  // Top-left corner of image in world space (accounting for origin 0.5, 0.5)
  const topLeftWorldX = overlayWorldX - (imgWidth * config.imgScale) / 2;
  const topLeftWorldY = overlayWorldY - (imgHeight * config.imgScale) / 2;
  
  // Convert world coords to image pixel coords
  const px = (xWorld - topLeftWorldX) / config.imgScale;
  const py = (yWorld - topLeftWorldY) / config.imgScale;
  
  return { px, py };
}

/**
 * Sample pixel color from image at given pixel coordinates.
 */
function samplePixelColor(
  imageData: ImageData,
  imgWidth: number,
  x: number,
  y: number
): { r: number; g: number; b: number } | null {
  const imgX = Math.floor(x);
  const imgY = Math.floor(y);
  
  if (imgX < 0 || imgX >= imgWidth || imgY < 0 || imgY >= imageData.height) {
    return null; // Out of bounds
  }
  
  const index = (imgY * imgWidth + imgX) * 4;
  return {
    r: imageData.data[index],
    g: imageData.data[index + 1],
    b: imageData.data[index + 2],
  };
}

/**
 * Convert RGB to hex color string.
 */
function rgbToHex(r: number, g: number, b: number): string {
  return `#${[r, g, b].map(x => {
    const hex = Math.round(x).toString(16);
    return hex.length === 1 ? '0' + hex : hex;
  }).join('')}`;
}

/**
 * Heuristic: determine terrain type from pixel color.
 * Uses shared classifier function.
 */
function guessTerrainFromColor(r: number, g: number, b: number, oceanThreshold: number = -9): TileType {
  return classifyTerrain({ r, g, b }, { oceanThreshold });
}

/**
 * Load image and convert to ImageData.
 */
async function loadImageData(imagePath: string): Promise<{ imageData: ImageData; width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('Could not get canvas context'));
        return;
      }
      ctx.drawImage(img, 0, 0);
      const imageData = ctx.getImageData(0, 0, img.width, img.height);
      resolve({ imageData, width: img.width, height: img.height });
    };
    img.onerror = () => reject(new Error(`Failed to load image: ${imagePath}`));
    img.src = imagePath;
  });
}

/**
 * Generate hex map from raster image.
 * Chunks processing to prevent browser freeze.
 */
export async function generateHexMapFromRaster(
  config: RasterToHexConfig,
  onProgress?: (processed: number, total: number) => void
): Promise<JsonMap> {
  console.time('[rasterToHexMap] total');
  
  // Validate bounds
  const qRange = config.qMax - config.qMin + 1;
  const rRange = config.rMax - config.rMin + 1;
  const totalTiles = qRange * rRange;
  
  if (totalTiles > MAX_TILES) {
    throw new Error(
      `Map would have ${totalTiles} tiles (max ${MAX_TILES}). ` +
      `Reduce qMin/qMax/rMin/rMax range.`
    );
  }
  
  console.log('[rasterToHexMap] Generating map:', {
    qRange,
    rRange,
    totalTiles,
    hexSize: config.hexSize,
    imgScale: config.imgScale,
  });
  
  // Load image
  console.time('[rasterToHexMap] load image');
  const { imageData, width: imgWidth, height: imgHeight } = await loadImageData(config.imagePath);
  console.timeEnd('[rasterToHexMap] load image');
  console.log('[rasterToHexMap] Image loaded:', { imgWidth, imgHeight });
  
  // Debug flag for sampling logs
  const DEBUG_SAMPLE = new URLSearchParams(window.location.search).has('debugSample');
  
  // Pre-compute overlay transform for debug logging
  const overlayWorldX = config.offsetX + config.imgOffsetX;
  const overlayWorldY = config.offsetY + config.imgOffsetY;
  const topLeftWorldX = overlayWorldX - (imgWidth * config.imgScale) / 2;
  const topLeftWorldY = overlayWorldY - (imgHeight * config.imgScale) / 2;
  
  if (DEBUG_SAMPLE) {
    console.log('[rasterToHexMap] Overlay transform:', {
      overlayWorld: { x: overlayWorldX, y: overlayWorldY },
      topLeftWorld: { x: topLeftWorldX, y: topLeftWorldY },
      imgScale: config.imgScale,
      imgSize: { width: imgWidth, height: imgHeight },
    });
  }
  
  // Generate tiles
  console.time('[rasterToHexMap] generate tiles');
  const tiles: JsonMapTile[] = [];
  let processed = 0;
  let oceanCount = 0;
  let landCount = 0;
  let debugSampleCount = 0; // Track how many debug samples we've logged
  
  for (let q = config.qMin; q <= config.qMax; q++) {
    for (let r = config.rMin; r <= config.rMax; r++) {
      // Convert hex coord to pixel coord (world space)
      const { x: xWorld, y: yWorld } = axialToPixel(
        q,
        r,
        config.hexSize,
        config.offsetX,
        config.offsetY
      );
      
      // Convert world coordinates to image pixel coordinates
      const { px, py } = worldToImagePixel(xWorld, yWorld, imgWidth, imgHeight, config);
      
      // Sample pixel color
      const color = samplePixelColor(imageData, imgWidth, px, py);
      
      // Use oceanThreshold from config (default: -9)
      const oceanThreshold = config.oceanThreshold ?? -9;
      
      // Debug logging (only first few samples to avoid spam)
      if (DEBUG_SAMPLE && debugSampleCount < 3) {
        const terrain = color ? guessTerrainFromColor(color.r, color.g, color.b, oceanThreshold) : 'ocean';
        console.log(`[rasterToHexMap] Sample ${debugSampleCount + 1}:`, {
          q,
          r,
          world: { x: xWorld, y: yWorld },
          imagePixel: { px: Math.round(px), py: Math.round(py) },
          rgb: color ? { r: color.r, g: color.g, b: color.b } : null,
          terrain,
          oceanThreshold,
        });
        debugSampleCount++;
      }
      
      if (color) {
        const hexColor = rgbToHex(color.r, color.g, color.b);
        const terrain = guessTerrainFromColor(color.r, color.g, color.b, oceanThreshold);
        
        // Count terrain types
        if (terrain === 'ocean') {
          oceanCount++;
        } else {
          landCount++;
        }
        
        // Always write color when sampling succeeds
        tiles.push({
          q,
          r,
          terrain,
          color: hexColor,
        });
      } else {
        // Out of bounds - default to ocean
        oceanCount++;
        tiles.push({
          q,
          r,
          terrain: 'ocean',
        });
      }
      
      processed++;
      
      // Yield to browser every CHUNK_SIZE tiles
      if (processed % CHUNK_SIZE === 0) {
        await new Promise(resolve => requestAnimationFrame(resolve));
        if (onProgress) {
          onProgress(processed, totalTiles);
        }
      }
    }
  }
  
  console.timeEnd('[rasterToHexMap] generate tiles');
  const oceanThreshold = config.oceanThreshold ?? -9;
  console.log('[rasterToHexMap] terrain counts', { oceanCount, landCount, total: tiles.length, oceanThreshold });
  
  const map: JsonMap = {
    layout: {
      hexOrientation: 'pointy',
      hexSize: config.hexSize,
    },
    tiles,
  };
  
  console.timeEnd('[rasterToHexMap] total');
  return map;
}
