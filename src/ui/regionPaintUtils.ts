import { HexCoord } from '../hex/hexMath';

/**
 * Calculate hex distance between two hex coordinates (axial).
 */
export function hexDistance(a: HexCoord, b: HexCoord): number {
  return (
    (Math.abs(a.q - b.q) +
      Math.abs(a.q + a.r - b.q - b.r) +
      Math.abs(a.r - b.r)) /
    2
  );
}

/**
 * Get all hex coordinates within a given radius from a center hex.
 */
export function getHexesInRadius(center: HexCoord, radius: number): HexCoord[] {
  const hexes: HexCoord[] = [];
  for (let q = -radius; q <= radius; q++) {
    const r1 = Math.max(-radius, -q - radius);
    const r2 = Math.min(radius, -q + radius);
    for (let r = r1; r <= r2; r++) {
      const hex = { q: center.q + q, r: center.r + r };
      if (hexDistance(center, hex) <= radius) {
        hexes.push(hex);
      }
    }
  }
  return hexes;
}

/**
 * Get neighbors of a hex coordinate.
 */
export function getNeighbors(coord: HexCoord): HexCoord[] {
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
 * Flood fill connected land hexes starting from a seed hex.
 * Returns all connected land hexes (not ocean).
 */
export function floodFillLand(
  seed: HexCoord,
  isLand: (coord: HexCoord) => boolean,
  bounds: { qMin: number; qMax: number; rMin: number; rMax: number }
): HexCoord[] {
  const filled: Set<string> = new Set();
  const queue: HexCoord[] = [seed];
  const result: HexCoord[] = [];

  while (queue.length > 0) {
    const current = queue.shift()!;
    const key = `${current.q},${current.r}`;

    // Skip if already processed
    if (filled.has(key)) continue;

    // Skip if out of bounds
    if (current.q < bounds.qMin || current.q > bounds.qMax ||
        current.r < bounds.rMin || current.r > bounds.rMax) continue;

    // Skip if not land
    if (!isLand(current)) continue;

    // Mark as filled and add to result
    filled.add(key);
    result.push(current);

    // Add neighbors to queue
    const neighbors = getNeighbors(current);
    for (const neighbor of neighbors) {
      const neighborKey = `${neighbor.q},${neighbor.r}`;
      if (!filled.has(neighborKey)) {
        queue.push(neighbor);
      }
    }
  }

  return result;
}
