import { useEffect, useRef, useState } from 'react';
import { Game } from 'phaser';
import { createPhaserGame } from './phaser/gameConfig';
import { GameState, HexCoord, GameSettings, Unit } from './game/gameState';
import { GameOverlay } from './ui/GameOverlay';
import { UnitInfoPanel } from './ui/UnitInfoPanel';
import { CityInfoPanel } from './ui/CityInfoPanel';
import { StartScreen } from './ui/StartScreen';
import { HexGridScene } from './phaser/scenes/HexGridScene';
import { Tile } from './game/gameState';
import { MapEditor } from './ui/MapEditor';
import { MapCalibration } from './ui/MapCalibration';

function App() {
  const phaserRef = useRef<HTMLDivElement>(null);
  const gameRef = useRef<Game | null>(null);
  const gameStateRef = useRef<GameState>(new GameState());
  const [gameStarted, setGameStarted] = useState(false);
  const [turn, setTurn] = useState(1);
  const [selectedUnit, setSelectedUnit] = useState<Unit | null>(null);
  const [selectedCity, setSelectedCity] = useState<Tile | null>(null);
  const [gameOver, setGameOver] = useState<{ winner: string; reason: string } | null>(null);
  
  // Check for editor mode from query param
  const isEditorMode = new URLSearchParams(window.location.search).get('editor') === '1';
  const isCalibrationMode = new URLSearchParams(window.location.search).get('calibrateMap') === '1';

  const handleStartGame = async (settings: GameSettings) => {
    try {
      console.log('[App] handleStartGame: Starting initialization...');
      await gameStateRef.current.initialize(settings);
      console.log('[App] handleStartGame: Initialization complete, setting gameStarted=true');
      setGameStarted(true);
      setTurn(1);
      setSelectedUnit(null);
      setSelectedCity(null);
      setGameOver(null);
    } catch (error) {
      console.error('[App] handleStartGame: Error during initialization:', error);
      const errorMessage = error instanceof Error ? error.message : String(error);
      alert(`Map generation failed: ${errorMessage}\n\nPlease check the console for details.`);
      // Don't set gameStarted=true, so user stays on start screen
      setGameStarted(false);
    }
  };

  const updateDisplay = () => {
    const scene = gameRef.current?.scene.getScene('HexGridScene') as HexGridScene;
    if (!scene) return;

    const gameState = gameStateRef.current;
    const currentUnit = gameState.getSelectedUnit();
    const currentCity = gameState.getSelectedCity();
    setSelectedUnit(currentUnit);
    setSelectedCity(currentCity);

    // Update tiles and units
    scene.updateTiles(gameState.getTiles());
    scene.updateUnits(gameState.getUnits());
    scene.setSelectedUnitId(currentUnit?.id ?? null);

    // Update map overlay if present
    const overlay = gameState.getMapOverlay();
    if (overlay) {
      // Ensure overlay src is a full path (prepend BASE_URL if needed)
      // overlay.src should be like "/maps/world-map.webp" from JSON
      let overlaySrc = overlay.src;
      const baseUrl = import.meta.env.BASE_URL || '/';
      if (baseUrl !== '/' && overlaySrc.startsWith('/')) {
        // Prepend BASE_URL (e.g., "/week-3" + "/maps/world-map.webp" = "/week-3/maps/world-map.webp")
        overlaySrc = baseUrl + overlaySrc.substring(1);
      } else if (!overlaySrc.startsWith('http') && !overlaySrc.startsWith('/')) {
        // If no leading slash, prepend BASE_URL
        overlaySrc = baseUrl + overlaySrc;
      }
      scene.setMapOverlay({
        ...overlay,
        src: overlaySrc,
      });
    } else {
      scene.setMapOverlay(null);
    }

    // Update highlights
    if (currentUnit) {
      const reachable = gameState.getReachableHexes(currentUnit);
      scene.highlightHex(currentUnit.coord, currentUnit, reachable);
    } else {
      const selectedHex = gameState.getSelectedHex();
      scene.highlightHex(selectedHex, null, []);
    }

    // Sync ownership highlights for all US settlements in Greenland
    const allSettlements = gameState.getSettlements();
    scene.syncOwnershipHighlights(allSettlements);

    // Sync territory highlights (US in blue, Denmark in red, Greenland in red)
    const allTiles = gameState.getTiles();
    scene.syncTerritoryHighlights(allTiles, (coord: { q: number; r: number }) => gameState.getTileOwner(coord));

    // Check win condition
    const winCondition = gameState.checkWinCondition();
    if (winCondition && winCondition.winner) {
      setGameOver({ winner: winCondition.winner, reason: winCondition.reason });
    }
  };

  useEffect(() => {
    if (!gameStarted) return;
    
    console.log('[App] useEffect: gameStarted=true, setting up Phaser game');
    
    // Wait for DOM to update - use setTimeout to ensure container is rendered
    const setupGame = () => {
      const container = phaserRef.current || document.getElementById('phaser-container');
      if (!container) {
        console.log('[App] useEffect: Container not ready yet, retrying in 50ms...');
        setTimeout(setupGame, 50);
        return;
      }
      
      console.log('[App] useEffect: Container ready, initializing Phaser game');

      const gameState = gameStateRef.current;

      const handleHexClick = (q: number, r: number) => {
      console.log('[App] handleHexClick:', q, r, 'isPlayerTurn:', gameState.isPlayerTurn(), 'editorMode:', isEditorMode);
      
      const hex: HexCoord = { q, r };
      
      // Editor mode: cycle terrain
      if (isEditorMode) {
        gameState.cycleTerrainAtHex(hex);
        updateDisplay();
        return;
      }
      
      if (gameOver) {
        console.log('[App] handleHexClick: game over, ignoring');
        return;
      }
      
      // Only allow interaction on player's turn
      if (!gameState.isPlayerTurn()) {
        console.log('[App] handleHexClick: not player turn, ignoring');
        return;
      }
      
      // Use selectHex which handles both unit selection and movement
      gameState.selectHex(hex);
      
      updateDisplay();
    };

    const handleUnitClick = (unitId: string) => {
      console.log('[App] handleUnitClick:', unitId, 'isPlayerTurn:', gameState.isPlayerTurn());
      if (gameOver) {
        console.log('[App] handleUnitClick: game over, ignoring');
        return;
      }
      
      // Only allow interaction on player's turn
      if (!gameState.isPlayerTurn()) {
        console.log('[App] handleUnitClick: not player turn, ignoring');
        return;
      }

      const unit = gameState.getUnits().find((u) => u.id === unitId);
      console.log('[App] handleUnitClick: found unit:', unit?.id, 'faction:', unit?.faction, 'currentPlayer:', gameState.getCurrentPlayer());
      if (unit && unit.faction === gameState.getCurrentPlayer()) {
        // Toggle selection if clicking the already-selected unit
        if (gameState.getSelectedUnit()?.id === unit.id) {
          console.log('[App] handleUnitClick: deselecting unit');
          gameState.selectUnit(null);
        } else {
          console.log('[App] handleUnitClick: selecting unit');
          gameState.selectUnit(unit);
        }
        updateDisplay();
      } else {
        console.log('[App] handleUnitClick: unit not found or wrong faction');
      }
    };

      // Get initial map data
      const tiles = gameState.getTiles();
      const units = gameState.getUnits();
      
      console.log('[App] useEffect: Creating Phaser game with', tiles.length, 'tiles and', units.length, 'units');

      // Ensure we don't create multiple games
      if (gameRef.current) {
        console.log('[App] useEffect: Destroying existing Phaser game');
        gameRef.current.destroy(true);
      }
      
      // Get map layout from game state
      const mapLayout = gameState.getMapLayout();
      
      gameRef.current = createPhaserGame('phaser-container', handleHexClick, tiles, units, mapLayout);
      console.log('[App] useEffect: Phaser game created');

      // Listen for unit clicks - wait for scene to be ready
      const setupUnitClickHandler = () => {
        const scene = gameRef.current?.scene.getScene('HexGridScene') as HexGridScene;
        if (scene && scene.scene.isActive()) {
          console.log('[App] Setting up unit-clicked handler');
          scene.events.on('unit-clicked', handleUnitClick);
        } else {
          setTimeout(setupUnitClickHandler, 10);
        }
      };
      setTimeout(setupUnitClickHandler, 100);

      // Initial display update
      setTimeout(() => {
        updateDisplay();
        
        // TODO: Re-add initial camera pan after manual camera controls are solid
        
        // Check if it's the AI's turn at game start (e.g., playing as Denmark on turn 1)
        const gameState = gameStateRef.current;
        if (!gameState.isPlayerTurn()) {
          // TODO: Re-add cinematic AI camera after manual camera controls are solid
          // For now, run AI turn without cinematic camera
          setTimeout(() => {
            gameState.executeAITurn().then(() => {
              updateDisplay();
              gameState.endTurn();
              setTurn(gameState.getCurrentTurn());
              updateDisplay();
            });
          }, 500); // Small delay for visual feedback
        }
      }, 100);
    };
    
    // Start setup after a brief delay to ensure DOM is ready
    setTimeout(setupGame, 10);

    // Cleanup on unmount
    return () => {
      if (gameRef.current) {
        console.log('[App] useEffect cleanup: Destroying Phaser game');
        gameRef.current.destroy(true);
        gameRef.current = null;
      }
    };
  }, [gameStarted]);

  // TODO: Re-add cinematic AI camera after manual camera controls are solid

  const handleEndTurn = () => {
    if (gameOver) return;

    const gameState = gameStateRef.current;
    
    // End current turn
    gameState.endTurn();
    setTurn(gameState.getCurrentTurn());
    setSelectedUnit(null);
    
    // Update display
    updateDisplay();
    
    // TODO: Re-add cinematic AI camera after manual camera controls are solid
    // Execute AI turn if it's now the AI's turn
    if (!gameState.isPlayerTurn()) {
      // Run AI turn without cinematic camera
      gameState.executeAITurn().then(() => {
        updateDisplay();
        gameState.endTurn();
        setTurn(gameState.getCurrentTurn());
        updateDisplay();
      });
    }
  };

  const handleExportMap = () => {
    const json = gameStateRef.current.exportMapToJson();
    navigator.clipboard.writeText(json).then(() => {
      alert('Map JSON copied to clipboard!');
    }).catch(err => {
      console.error('Failed to copy to clipboard:', err);
      alert('Failed to copy to clipboard. Check console for JSON.');
      console.log('Map JSON:', json);
    });
  };

  // Calibration mode takes precedence
  if (isCalibrationMode) {
    return <MapCalibration />;
  }
  
  if (!gameStarted) {
    return <StartScreen onStart={handleStartGame} />;
  }

  return (
    <div style={{ width: '100vw', height: '100vh', margin: 0, padding: 0, overflow: 'hidden', backgroundColor: '#1a1a2e' }}>
      <h1
        style={{
          textAlign: 'center',
          margin: '10px 0',
          fontFamily: 'Arial, sans-serif',
          color: '#ecf0f1',
        }}
      >
        CAPTURE GREENLAND
      </h1>
      {isEditorMode && <MapEditor gameState={gameStateRef.current} onExport={handleExportMap} />}
      <div
        style={{
          display: 'flex',
          justifyContent: 'center',
          alignItems: 'flex-start',
          gap: '20px',
          padding: '0 20px',
        }}
      >
        <div
          ref={phaserRef}
          id="phaser-container"
          style={{
            width: '800px',
            height: '600px',
            position: 'relative',
            flexShrink: 0,
          }}
        >
          <GameOverlay 
            turn={turn} 
            currentPlayer={gameStateRef.current.getCurrentPlayer()} 
            isPlayerTurn={gameStateRef.current.isPlayerTurn()}
            onEndTurn={handleEndTurn} 
          />
          {gameOver && (
            <div
              style={{
                position: 'absolute',
                top: '50%',
                left: '50%',
                transform: 'translate(-50%, -50%)',
                backgroundColor: 'rgba(0, 0, 0, 0.9)',
                color: 'white',
                padding: '30px',
                borderRadius: '12px',
                textAlign: 'center',
                zIndex: 2000,
              }}
            >
              <h2 style={{ marginBottom: '15px', fontSize: '24px' }}>
                {gameOver.winner === 'denmark' ? '🇩🇰' : '🇺🇸'} {gameOver.winner.toUpperCase()} Wins!
              </h2>
              <p style={{ marginBottom: '20px', fontSize: '16px' }}>{gameOver.reason}</p>
              <button
                onClick={() => {
                  setGameStarted(false);
                  setGameOver(null);
                }}
                style={{
                  padding: '10px 20px',
                  fontSize: '14px',
                  backgroundColor: '#27ae60',
                  color: 'white',
                  border: 'none',
                  borderRadius: '6px',
                  cursor: 'pointer',
                }}
              >
                New Game
              </button>
            </div>
          )}
        </div>
        {selectedCity ? (
          <CityInfoPanel
            selectedCity={selectedCity}
            gameState={gameStateRef.current}
            onProduceUnit={(cityCoord, unitType) => {
              const city = gameStateRef.current.getTile(cityCoord);
              console.log('[App] onProduceUnit click:', unitType, 'cityCoord:', cityCoord, 'cityOwner:', city?.owner, 'cooldown:', city?.productionCooldown, 'currentPlayer:', gameStateRef.current.getCurrentPlayer());
              const success = gameStateRef.current.produceUnit(cityCoord, unitType);
              if (success) {
                console.log('[App] Production succeeded, updating display');
                updateDisplay();
              } else {
                console.log('[App] Production failed');
              }
            }}
          />
        ) : (
          <UnitInfoPanel 
            selectedUnit={selectedUnit} 
            gameState={gameStateRef.current}
            onSettle={(e?: React.MouseEvent) => {
              if (e) {
                e.preventDefault();
                e.stopPropagation();
                if (e.nativeEvent && typeof (e.nativeEvent as any).stopImmediatePropagation === 'function') {
                  (e.nativeEvent as any).stopImmediatePropagation();
                }
              }
              console.log('[App] onSettle called - using settleSelectedUnit API');
              const gameState = gameStateRef.current;
              const selectedUnit = gameState.getSelectedUnit();
              console.log('[App] onSettle: selectedUnitId:', selectedUnit?.id, 'type:', selectedUnit?.type);
              
              // Get settlement location before settling (unit will be removed)
              const settlementCoord = selectedUnit ? { ...selectedUnit.coord } : null;
              
              // Use the robust API that doesn't require passing coordinates
              const success = gameState.settleSelectedUnit();
              console.log('[App] onSettle: settleSelectedUnit result:', success);
              
              if (success && settlementCoord) {
                console.log('[App] onSettle: settlement succeeded, updating display');
                updateDisplay(); // This will sync ownership highlights automatically via syncOwnershipHighlights
                
                // Focus camera on new settlement
                const scene = gameRef.current?.scene.getScene('HexGridScene') as HexGridScene;
                if (scene) {
                  const currentFaction = gameState.getCurrentPlayer();
                  scene.playEventFocus('settlement', settlementCoord, currentFaction);
                }
              } else {
                console.log('[App] onSettle: settlement failed');
              }
            }}
          />
        )}
      </div>
    </div>
  );
}

export default App;
