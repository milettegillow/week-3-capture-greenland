import { Game, Types } from 'phaser';
import { HexGridScene } from './scenes/HexGridScene';

export const createPhaserGame = (
  containerId: string,
  onHexClick: (q: number, r: number) => void
): Game => {
  const config: Types.Core.GameConfig = {
    type: Phaser.AUTO,
    width: 800,
    height: 600,
    parent: containerId,
    backgroundColor: '#2c3e50',
    scene: [HexGridScene],
    physics: {
      default: 'arcade',
      arcade: {
        debug: false,
      },
    },
  };

  const game = new Game(config);
  
  // Attach callback to scene events once scene is ready
  const scene = game.scene.getScene('HexGridScene') as HexGridScene;
  if (scene) {
    // Listen for the scene's ready event or attach directly
    scene.events.on('hex-clicked', (q: number, r: number) => {
      onHexClick(q, r);
    });
  }

  return game;
};
