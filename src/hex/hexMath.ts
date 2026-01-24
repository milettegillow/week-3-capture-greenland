/**
 * Shared hex coordinate math utilities.
 * Pointy-top hex grid coordinate conversion.
 * Must match HexGridScene implementation exactly.
 */

export interface HexCoord {
  q: number;
  r: number;
}

/**
 * Convert axial hex coordinates (q, r) to pixel coordinates (x, y).
 * Pointy-top hex orientation.
 * 
 * @param q - Axial q coordinate
 * @param r - Axial r coordinate
 * @param hexSize - Size of hex (radius from center to corner)
 * @param offsetX - X offset for centering
 * @param offsetY - Y offset for centering
 * @returns Pixel coordinates {x, y}
 */
export function axialToPixel(
  q: number,
  r: number,
  hexSize: number = 25,
  offsetX: number = 400,
  offsetY: number = 300
): { x: number; y: number } {
  const x = hexSize * (Math.sqrt(3) * q + (Math.sqrt(3) / 2) * r) + offsetX;
  const y = hexSize * ((3 / 2) * r) + offsetY;
  return { x, y };
}

/**
 * Convert pixel coordinates (x, y) to axial hex coordinates (q, r).
 * Inverse of axialToPixel.
 * 
 * @param x - Pixel x coordinate
 * @param y - Pixel y coordinate
 * @param hexSize - Size of hex (radius from center to corner)
 * @param offsetX - X offset for centering
 * @param offsetY - Y offset for centering
 * @returns Axial hex coordinates {q, r}
 */
export function pixelToAxial(
  x: number,
  y: number,
  hexSize: number = 25,
  offsetX: number = 400,
  offsetY: number = 300
): HexCoord {
  const r = ((2 / 3) * (y - offsetY)) / hexSize;
  const q = ((x - offsetX) / (hexSize * Math.sqrt(3))) - (r / 2);
  
  // Round to nearest hex
  return {
    q: Math.round(q),
    r: Math.round(r),
  };
}
