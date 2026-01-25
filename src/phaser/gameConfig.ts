import { Game, Types } from 'phaser';
import { HexGridScene } from './scenes/HexGridScene';
import { Tile, Unit } from '../game/gameState';

export const createPhaserGame = (
  containerId: string,
  onHexClick: (q: number, r: number) => void,
  tiles: Tile[],
  units: Unit[],
  layout?: { hexOrientation: 'pointy' | 'flat'; hexSize: number } | null,
  playerFaction?: 'usa' | 'denmark'
): Game => {
  const config: Types.Core.GameConfig = {
    type: Phaser.AUTO,
    width: 800,
    height: 600,
    parent: containerId,
    backgroundColor: '#2c3e50',
    scene: [HexGridScene],
    scale: {
      mode: Phaser.Scale.RESIZE,
      autoCenter: Phaser.Scale.CENTER_BOTH,
    },
    physics: {
      default: 'arcade',
      arcade: {
        debug: false,
      },
    },
  };

  const game = new Game(config);
  
  // Store player faction in registry for scene access
  if (playerFaction) {
    game.registry.set('playerFaction', playerFaction);
  }
  
  // Wait for scene to be ready, then set up
  const setupScene = () => {
    const scene = game.scene.getScene('HexGridScene') as HexGridScene;
    if (scene && scene.scene.isActive()) {
      // Apply layout if provided (must be done before setMapData)
      // In calibration mode, layout may not be provided - it will be set later via updateHexSize
      if (layout) {
        scene.updateHexSize(layout.hexSize);
        console.log(`[HexGridScene] Using hexSize=${layout.hexSize} (from JSON layout)`);
      } else {
        // Check if we're in calibration mode - if so, don't require layout yet
        const urlParams = new URLSearchParams(window.location.search);
        const isCalibrationMode = urlParams.get('calibrateMap') === '1';
        if (!isCalibrationMode) {
          throw new Error('Map layout is required. JSON map must include layout.hexSize.');
        }
        // In calibration mode, use a default hexSize temporarily (will be updated by MapCalibration)
        scene.updateHexSize(25);
        console.log(`[HexGridScene] Calibration mode: using temporary hexSize=25 (will be updated)`);
      }
      
      // Listen for hex clicks
      scene.events.on('hex-clicked', (q: number, r: number) => {
        console.log('[gameConfig] forwarding hex-clicked to callback:', q, r);
        onHexClick(q, r);
      });
      
      // Set map data
      scene.setMapData(tiles, units);
    } else {
      // Retry if scene not ready yet
      setTimeout(setupScene, 10);
    }
  };
  
  // Start setup after a brief delay to ensure scene is initialized
  setTimeout(setupScene, 50);

  return game;
};
