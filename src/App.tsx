import React, { useEffect, useRef, useState } from 'react';
import { Game } from 'phaser';
import { createPhaserGame } from './phaser/gameConfig';
import { GameState, HexCoord } from './game/gameState';
import { GameOverlay } from './ui/GameOverlay';
import { HexGridScene } from './phaser/scenes/HexGridScene';

function App() {
  const phaserRef = useRef<HTMLDivElement>(null);
  const gameRef = useRef<Game | null>(null);
  const gameStateRef = useRef<GameState>(new GameState());
  const [turn, setTurn] = useState(1);

  useEffect(() => {
    if (!phaserRef.current) return;

    const gameState = gameStateRef.current;

    const handleHexClick = (q: number, r: number) => {
      const hex: HexCoord = { q, r };
      gameState.selectHex(hex);
      
      // Update Phaser scene highlight
      const scene = gameRef.current?.scene.getScene('HexGridScene') as HexGridScene;
      if (scene) {
        scene.highlightHex(hex);
      }
    };

    gameRef.current = createPhaserGame('phaser-container', handleHexClick);

    // Cleanup on unmount
    return () => {
      if (gameRef.current) {
        gameRef.current.destroy(true);
        gameRef.current = null;
      }
    };
  }, []);

  const handleEndTurn = () => {
    gameStateRef.current.endTurn();
    setTurn(gameStateRef.current.getCurrentTurn());
    
    // Clear selection in Phaser
    const scene = gameRef.current?.scene.getScene('HexGridScene') as HexGridScene;
    if (scene) {
      scene.highlightHex(null);
    }
  };

  return (
    <div style={{ width: '100vw', height: '100vh', margin: 0, padding: 0, overflow: 'hidden' }}>
      <h1
        style={{
          textAlign: 'center',
          margin: '10px 0',
          fontFamily: 'Arial, sans-serif',
          color: '#2c3e50',
        }}
      >
        CAPTURE ~~ICELAND~~ GREENLAND
      </h1>
      <div
        ref={phaserRef}
        id="phaser-container"
        style={{
          width: '800px',
          height: '600px',
          margin: '0 auto',
          position: 'relative',
        }}
      >
        <GameOverlay turn={turn} onEndTurn={handleEndTurn} />
      </div>
    </div>
  );
}

export default App;
