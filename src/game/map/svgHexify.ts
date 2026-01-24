import { HexCoord } from '../gameState';

export interface MapRegionMask {
  greenlandHexes: Set<string>; // Set of "q,r" keys
  denmarkHexes: Set<string>;
  usaHexes: Set<string>;
}

// Convert pixel coordinates to axial hex coordinates
// Inverse of: x = hexSize * (sqrt(3) * q + (sqrt(3) / 2) * r) + offsetX
//             y = hexSize * ((3 / 2) * r) + offsetY
function pixelToAxial(
  x: number,
  y: number,
  hexSize: number,
  offsetX: number,
  offsetY: number
): HexCoord {
  // Pointy-top hex conversion (inverse of Phaser scene's axialToPixel)
  const r = ((2 / 3) * (y - offsetY)) / hexSize;
  const q = ((x - offsetX) / (hexSize * Math.sqrt(3))) - (r / 2);
  
  // Round to nearest hex
  const roundedQ = Math.round(q);
  const roundedR = Math.round(r);
  
  return { q: roundedQ, r: roundedR };
}

// Sample points in SVG and convert to hex coordinates
export async function loadMapFromSVG(
  svgPath: string = `${import.meta.env.BASE_URL || '/'}maps/week3-map.svg`,
  hexSize: number = 25,
  offsetX: number = 400,
  offsetY: number = 300,
  sampleStep: number = 5
): Promise<MapRegionMask> {
  console.time('[svgHexify] fetch SVG');
  // Fetch SVG
  const response = await fetch(svgPath);
  if (!response.ok) {
    throw new Error(`Failed to load SVG: ${response.statusText}`);
  }
  const svgText = await response.text();
  console.timeEnd('[svgHexify] fetch SVG');
  
  console.time('[svgHexify] parse SVG');
  // Parse SVG
  const parser = new DOMParser();
  const svgDoc = parser.parseFromString(svgText, 'image/svg+xml');
  const svgElement = svgDoc.documentElement;
  
  // Get viewBox
  const viewBox = svgElement.getAttribute('viewBox');
  if (!viewBox) {
    throw new Error('SVG must have a viewBox attribute');
  }
  
  const [minX, minY, width, height] = viewBox.split(' ').map(Number);
  console.log('[svgHexify] SVG viewBox:', { minX, minY, width, height });
  console.timeEnd('[svgHexify] parse SVG');
  
  // Create a canvas for point-in-path testing
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not get canvas context');
  }
  
  // Extract paths by id
  const greenlandPath = svgDoc.getElementById('greenland');
  const denmarkPath = svgDoc.getElementById('denmark');
  const usaPath = svgDoc.getElementById('usa');
  
  if (!greenlandPath || !denmarkPath || !usaPath) {
    throw new Error('SVG must contain paths with ids: greenland, denmark, usa');
  }
  
  // Get path data
  const greenlandPathData = greenlandPath.getAttribute('d');
  const denmarkPathData = denmarkPath.getAttribute('d');
  const usaPathData = usaPath.getAttribute('d');
  
  if (!greenlandPathData || !denmarkPathData || !usaPathData) {
    throw new Error('All paths must have a "d" attribute');
  }
  
  console.time('[svgHexify] create Path2D objects');
  // Create Path2D objects ONCE (much faster than DOM manipulation)
  const greenlandPath2D = new Path2D(greenlandPathData);
  const denmarkPath2D = new Path2D(denmarkPathData);
  const usaPath2D = new Path2D(usaPathData);
  console.timeEnd('[svgHexify] create Path2D objects');
  
  // Calculate grid dimensions
  const cols = Math.ceil(width / sampleStep);
  const rows = Math.ceil(height / sampleStep);
  const totalPoints = cols * rows;
  console.log('[svgHexify] Grid dimensions:', { cols, rows, totalPoints, sampleStep, hexSize });
  
  // Safety limit: prevent excessive processing
  const MAX_POINTS = 50000; // ~223x223 grid max
  if (totalPoints > MAX_POINTS) {
    throw new Error(`SVG sampling would process ${totalPoints} points (max ${MAX_POINTS}). Increase sampleStep or reduce SVG size.`);
  }
  
  console.time('[svgHexify] terrain classification');
  // Sample points and collect hexes
  const greenlandHexes = new Set<string>();
  const denmarkHexes = new Set<string>();
  const usaHexes = new Set<string>();
  
  // Sample grid points - use Path2D directly (no DOM manipulation!)
  let processedPoints = 0;
  for (let x = minX; x < minX + width; x += sampleStep) {
    for (let y = minY; y < minY + height; y += sampleStep) {
      processedPoints++;
      
      // Test each region using Path2D (much faster)
      if (ctx.isPointInPath(greenlandPath2D, x, y)) {
        const hex = pixelToAxial(x, y, hexSize, offsetX, offsetY);
        greenlandHexes.add(`${hex.q},${hex.r}`);
      }
      if (ctx.isPointInPath(denmarkPath2D, x, y)) {
        const hex = pixelToAxial(x, y, hexSize, offsetX, offsetY);
        denmarkHexes.add(`${hex.q},${hex.r}`);
      }
      if (ctx.isPointInPath(usaPath2D, x, y)) {
        const hex = pixelToAxial(x, y, hexSize, offsetX, offsetY);
        usaHexes.add(`${hex.q},${hex.r}`);
      }
      
      // Yield to browser every 1000 points to prevent freeze
      if (processedPoints % 1000 === 0) {
        await new Promise(resolve => requestAnimationFrame(resolve));
      }
    }
  }
  
  console.log('[svgHexify] Hex counts:', {
    greenland: greenlandHexes.size,
    denmark: denmarkHexes.size,
    usa: usaHexes.size,
    total: greenlandHexes.size + denmarkHexes.size + usaHexes.size,
  });
  console.timeEnd('[svgHexify] terrain classification');
  
  return {
    greenlandHexes,
    denmarkHexes,
    usaHexes,
  };
}
