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
import mapRoomBg from './assets/start/map-room-bg.webp';
import './ui/StartScreen.css';

function App() {
  const phaserRef = useRef<HTMLDivElement>(null);
  const gameRef = useRef<Game | null>(null);
  const gameStateRef = useRef<GameState>(new GameState());
  const [gameStarted, setGameStarted] = useState(false);
  const [turn, setTurn] = useState(1);
  const [selectedUnit, setSelectedUnit] = useState<Unit | null>(null);
  const [selectedCity, setSelectedCity] = useState<Tile | null>(null);
  const [gameOver, setGameOver] = useState<{ winner: string; reason: string } | null>(null);
  const [initError, setInitError] = useState<string | null>(null);
  const [bootStatus, setBootStatus] = useState<string>('Initializing…');
  const [isReady, setIsReady] = useState<boolean>(false);
  const [bootError, setBootError] = useState<string | null>(null);
  const [loaderProgress, setLoaderProgress] = useState<number | null>(null);
  const [bootPhase, setBootPhase] = useState<{ step: number; total: number; message: string } | null>(null);
  const [bootStartedAt, setBootStartedAt] = useState<number | null>(null);
  const [lastProgressAt, setLastProgressAt] = useState<number | null>(null);
  const [showDebug, setShowDebug] = useState<boolean>(false);
  const [bootMessages, setBootMessages] = useState<string[]>([]);
  const [flavorPhrase, setFlavorPhrase] = useState<string>('');
  const [tileProgress, setTileProgress] = useState<{ current: number; total: number } | null>(null);
  const flavorIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  
  // Check for editor mode from query param
  const isEditorMode = new URLSearchParams(window.location.search).get('editor') === '1';
  const isCalibrationMode = new URLSearchParams(window.location.search).get('calibrateMap') === '1';

  const handleStartGame = async (settings: GameSettings) => {
    setInitError(null); // Clear any previous error
    setBootError(null);
    setIsReady(false);
    setBootStatus('Initializing…');
    setLoaderProgress(null);
    setBootPhase(null);
    setBootStartedAt(Date.now());
    setLastProgressAt(Date.now());
    setBootMessages([]);
    
    // Initialize flavor phrases - shuffle once
    const phrases = [
      'Sealing envelopes…',
      'Sharpening quills…',
      'Consulting the atlas…',
      'Redrawing borders (in pencil)…',
      'Dispatching telegrams…',
      'Polishing the brass instruments…',
      'Waiting for the map to load (it\'s very large)…',
      'Confirming which land is which…',
    ];
    // Fisher-Yates shuffle
    for (let i = phrases.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [phrases[i], phrases[j]] = [phrases[j], phrases[i]];
    }
    let phraseIndex = 0;
    setFlavorPhrase(phrases[phraseIndex]);
    
    // Rotate flavor phrases every 600-900ms (randomized, avoid repeats)
    if (flavorIntervalRef.current) {
      clearInterval(flavorIntervalRef.current);
    }
    const phraseArray = phrases; // Store in closure
    let lastPhraseIndex = phraseIndex;
    const rotatePhrase = () => {
      // Pick random phrase, but avoid repeating the last one
      let nextIndex;
      do {
        nextIndex = Math.floor(Math.random() * phraseArray.length);
      } while (nextIndex === lastPhraseIndex && phraseArray.length > 1);
      lastPhraseIndex = nextIndex;
      setFlavorPhrase(phraseArray[nextIndex]);
      
      // Schedule next rotation with random delay (600-900ms)
      const delay = 600 + Math.random() * 300;
      flavorIntervalRef.current = setTimeout(rotatePhrase, delay) as any;
    };
    flavorIntervalRef.current = setTimeout(rotatePhrase, 600 + Math.random() * 300) as any;
    
    // Cleanup interval when ready
    const cleanupFlavor = () => {
      if (flavorIntervalRef.current) {
        clearInterval(flavorIntervalRef.current);
        flavorIntervalRef.current = null;
      }
    };
    
    // Set up progress callbacks
    gameStateRef.current.setProgressCallbacks({
      onProgress: (message: string) => {
        console.log('[App] Progress:', message);
        setBootStatus(message);
        setLastProgressAt(Date.now()); // Update progress timestamp
        
        // Parse tile progress from messages like "Building tiles (6000/6561)"
        const tileMatch = message.match(/Building tiles \((\d+)\/(\d+)\)/);
        if (tileMatch) {
          const current = parseInt(tileMatch[1], 10);
          const total = parseInt(tileMatch[2], 10);
          const progress = current / total;
          setTileProgress({ current, total });
          setLastProgressAt(Date.now());
          
          // Emit structured boot:progress event for reliable progress tracking
          if (gameRef.current) {
            gameRef.current.events.emit('boot:progress', {
              phase: 'tiles',
              current,
              total,
              progress,
              message: `Building tiles (${current}/${total})`
            });
          }
        }
        
        setBootMessages(prev => {
          const updated = [...prev, message];
          return updated.slice(-10);
        });
      },
      onReady: () => {
        console.log('[App] GameState ready');
        setBootStatus('Map data loaded');
        setLastProgressAt(Date.now());
      },
      onError: (error: Error) => {
        console.error('[App] GameState error:', error);
        setInitError(error.message);
        setBootError(error.message);
        setLastProgressAt(Date.now());
        cleanupFlavor();
      },
    });
    
    try {
      console.log('[App] handleStartGame: Starting initialization...');
      await gameStateRef.current.initialize(settings);
      console.log('[App] handleStartGame: Initialization complete, setting gameStarted=true');
      setGameStarted(true);
      setTurn(1);
      setSelectedUnit(null);
      setSelectedCity(null);
      setGameOver(null);
      // Keep boot status until Phaser is ready
    } catch (error) {
      console.error('[App] handleStartGame: Error during initialization:', error);
      const errorMessage = error instanceof Error ? error.message : String(error);
      setInitError(errorMessage);
      setBootError(errorMessage);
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
    const winCondition = gameState.getGameOver();
    if (winCondition) {
      setGameOver({ winner: winCondition.winner, reason: winCondition.reason });
    }
    
    // TASK 7: Show combat FX (UI reads directly from gameState)
    const combatEventsThisTurn = gameState.consumeCombatEventsThisTurn();
    if (combatEventsThisTurn.length > 0 && scene) {
      scene.showCombatFx(combatEventsThisTurn);
    }
  };

  useEffect(() => {
    if (!gameStarted) return;
    
    console.log('[App] useEffect: gameStarted=true, setting up Phaser game');
    
    // Wait for DOM to update - use setTimeout to ensure container is rendered
    const setupGame = () => {
      const setupContainer = phaserRef.current || document.getElementById('phaser-container');
      if (!setupContainer) {
        console.log('[App] useEffect: Container not ready yet, retrying in 50ms...');
        setTimeout(setupGame, 50);
        return;
      }
      
      console.log('[App] useEffect: Container ready, initializing Phaser game');

      const gameState = gameStateRef.current;

      const handleHexClick = (q: number, r: number) => {
      // DEBUG CLICK MODE: Log tile info, but only block gameplay if debugOnly is also enabled
      const debugClick = new URLSearchParams(window.location.search).get('debugClick') === '1';
      const debugOnly = new URLSearchParams(window.location.search).get('debugOnly') === '1';
      
      if (debugClick) {
        const hex: HexCoord = { q, r };
        const tile = gameState.getTile(hex);
        if (!tile) {
          console.log(`[debugClick] ${q},${r}: NO TILE`);
        } else {
          console.log(`[debugClick] ${q},${r}: terrain=${tile.type} owner=${tile.owner ?? 'none'} region=${tile.region ?? 'none'} playable=${tile.isPlayable !== false}`);
        }
        // Only return early (block gameplay) if debugOnly is also enabled
        if (debugOnly) {
          return; // Read-only mode: log info but don't allow movement/selection
        }
        // Otherwise, continue with normal gameplay after logging
      }
      
      console.log('[App] handleHexClick: CALLED', {
        q,
        r,
        isPlayerTurn: gameState.isPlayerTurn(),
        editorMode: isEditorMode,
        selectedUnit: gameState.getSelectedUnit()?.id,
        gameOver: !!gameOver,
      });
      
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
      const selectedUnitBefore = gameState.getSelectedUnit();
      const fromCoord = selectedUnitBefore ? { ...selectedUnitBefore.coord } : null;
      
      gameState.selectHex(hex);
      
      // Check if a move succeeded and trigger SFX
      const selectedUnitAfter = gameState.getSelectedUnit();
      if (selectedUnitBefore && selectedUnitAfter && selectedUnitBefore.id === selectedUnitAfter.id) {
        const toCoord = selectedUnitAfter.coord;
        if (fromCoord && (fromCoord.q !== toCoord.q || fromCoord.r !== toCoord.r)) {
          // Unit moved - trigger SFX
          const scene = gameRef.current?.scene.getScene('HexGridScene') as any;
          if (scene && typeof scene.onUnitMoved === 'function') {
            scene.onUnitMoved(selectedUnitAfter.id, toCoord);
          }
        }
      }
      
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

      // Guard against StrictMode double-mount: only create if ref is null
      if (gameRef.current) {
        console.log('[App] useEffect: Game already exists, skipping creation (StrictMode guard)');
        return;
      }

      // Get initial map data
      const tiles = gameState.getTiles();
      const units = gameState.getUnits();
      
      console.log('[App] useEffect: Creating Phaser game with', tiles.length, 'tiles and', units.length, 'units');
      
      // Get map layout from game state
      const mapLayout = gameState.getMapLayout();
      
      setBootStatus('Creating game engine…');
      // Get player faction from gameState settings
      const settings = gameState.getSettings();
      const playerFaction = settings?.faction === 'usa' || settings?.faction === 'denmark' 
        ? settings.faction 
        : undefined;
      gameRef.current = createPhaserGame('phaser-container', handleHexClick, tiles, units, mapLayout, playerFaction);
      console.log('[App] useEffect: Phaser game created with playerFaction:', playerFaction);
      
      // EMERGENCY FIX: Don't hide canvas - it blocks input. Just make it semi-transparent if needed
      // Keep canvas visible so Phaser input works even during loading
      const phaserContainer = phaserRef.current || document.getElementById('phaser-container');
      if (phaserContainer) {
        const canvas = phaserContainer.querySelector('canvas') as HTMLCanvasElement | null;
        if (canvas) {
          // EMERGENCY FIX: Keep canvas visible but semi-transparent during loading
          // This allows input to work while still showing the loading overlay
          canvas.style.opacity = '0.3'; // Semi-transparent instead of hidden
          canvas.style.transition = 'opacity 0.3s ease-in';
          canvas.style.pointerEvents = 'auto'; // Ensure canvas receives pointer events
        }
      }

      // Set up boot event listeners
      const game = gameRef.current;
      
      // Debug click event listener
      game.events.on('debug:tileClick', (payload: { q: number; r: number; key: string; hasTile: boolean; tile: any }) => {
        const t = payload.tile;
        if (!payload.hasTile) {
          console.log(`[DEBUG CLICK] Tile ${payload.key} (${payload.q},${payload.r}): OFF-MAP / MISSING TILE`);
        } else {
          console.log(`[DEBUG CLICK] Tile ${payload.key} (${payload.q},${payload.r}): terrain=${t.terrain} owner=${t.ownerFaction ?? 'none'} region=${t.region ?? 'none'} playable=${t.isPlayable !== false}`);
        }
      });
      
      const handleBootStatus = (msg: string) => {
        console.log('[App] Boot status:', msg);
        setBootStatus(msg);
        setLastProgressAt(Date.now()); // Update progress timestamp
        
        // Parse tile progress from messages like "Building tiles (6000/6561)"
        const tileMatch = msg.match(/Building tiles \((\d+)\/(\d+)\)/);
        if (tileMatch) {
          const current = parseInt(tileMatch[1], 10);
          const total = parseInt(tileMatch[2], 10);
          setTileProgress({ current, total });
          setLastProgressAt(Date.now());
        }
        
        // Add to boot messages
        setBootMessages(prev => {
          const updated = [...prev, msg];
          return updated.slice(-10);
        });
      };
      
      const handleBootProgress = (data: { phase: string; progress: number; message?: string }) => {
        console.log('[App] Boot progress:', data);
        setLastProgressAt(Date.now()); // Update progress timestamp
        if (data.phase === 'assets') {
          setLoaderProgress(data.progress);
        }
        if (data.message) {
          setBootStatus(data.message);
          setLastProgressAt(Date.now());
        }
      };
      
      const handleBootReady = () => {
        console.log('[App] Boot ready');
        setIsReady(true);
        
        // Show canvas when ready
        const readyContainer = document.getElementById('phaser-container');
        if (readyContainer) {
          const canvas = readyContainer.querySelector('canvas') as HTMLCanvasElement | null;
          if (canvas) {
            canvas.style.opacity = '1';
            canvas.style.pointerEvents = 'auto'; // Ensure canvas receives pointer events
          }
        }
      };
      
      const handleBootError = (error: string) => {
        console.error('[App] Boot error:', error);
        setBootError(error);
        setLastProgressAt(Date.now()); // Error is also progress
      };

      // EMERGENCY FIX: 3s fallback timeout - hide loading UI even if boot:ready never fires
      const emergencyTimeout = setTimeout(() => {
        if (!isReady) {
          console.warn('[App] EMERGENCY: boot:ready never fired after 3s, forcing ready state');
          setIsReady(true);
          const emergencyContainer = document.getElementById('phaser-container');
          if (emergencyContainer) {
            const canvas = emergencyContainer.querySelector('canvas') as HTMLCanvasElement | null;
            if (canvas) {
              canvas.style.opacity = '1';
              canvas.style.pointerEvents = 'auto'; // Ensure canvas receives pointer events
            }
          }
        }
      }, 3000);
      
      // Wrap handleBootReady to clear emergency timeout
      const wrappedHandleBootReady = () => {
        clearTimeout(emergencyTimeout);
        handleBootReady();
      };
      
      game.events.on('boot:status', handleBootStatus);
      game.events.on('boot:progress', handleBootProgress);
      game.events.once('boot:ready', wrappedHandleBootReady);
      game.events.on('boot:error', handleBootError);

      // Listen for unit clicks - wait for scene to be ready
      const setupUnitClickHandler = () => {
        const scene = game.scene.getScene('HexGridScene') as HexGridScene;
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
        
        // Player always starts now, so no need to run AI turn on initialization
        // AI will only run after player ends their first turn
      }, 100);
    };
    
    // Add timeout watchdog - "Still loading..." is a heartbeat, not a stuck indicator
    const timeoutId = setTimeout(() => {
      if (!isReady) {
        console.warn('[App] Loading taking longer than expected, showing "Still loading…"');
        setBootStatus('Still loading…');
        setLastProgressAt(Date.now()); // This is a heartbeat, so update progress timestamp
      }
    }, 10000);
    
    // Start setup after a brief delay to ensure DOM is ready
    setTimeout(setupGame, 10);

    // Cleanup on unmount
    return () => {
      clearTimeout(timeoutId);
      if (gameRef.current) {
        console.log('[App] useEffect cleanup: Destroying Phaser game');
        // Remove event listeners
        gameRef.current.events.off('boot:status');
        gameRef.current.events.off('boot:ready');
        gameRef.current.events.off('boot:error');
        // Destroy game
        gameRef.current.destroy(true);
        gameRef.current = null;
        // Reset boot state
        setIsReady(false);
        setBootStatus('Initializing…');
        setBootError(null);
        
        // Reset canvas visibility
        const phaserContainer = document.getElementById('phaser-container');
        if (phaserContainer) {
          const canvas = phaserContainer.querySelector('canvas') as HTMLCanvasElement | null;
          if (canvas) {
            canvas.style.opacity = '0';
          }
        }
      }
    };
  }, [gameStarted]);

  // TODO: Re-add cinematic AI camera after manual camera controls are solid

  const handleEndTurn = () => {
    if (gameOver) return;

    const gameState = gameStateRef.current;
    
    // Only allow ending turn if it's the player's turn
    if (!gameState.isPlayerTurn()) {
      console.log('[App] handleEndTurn: Not player turn, ignoring');
      return;
    }
    
    // End player's turn - this switches to AI's turn
    gameState.endTurn();
    setTurn(gameState.getCurrentTurn());
    setSelectedUnit(null);
    
    // Update display
    updateDisplay();
    
    // Execute AI turn (it's now the AI's turn)
    // TODO: Re-add cinematic AI camera after manual camera controls are solid
    const aiFaction = gameState.getAIFaction();
    console.log(`[App] handleEndTurn: Player turn ended, executing AI turn for ${aiFaction}`);
    
    // Run AI turn without cinematic camera
    gameState.executeAITurn().then(() => {
      updateDisplay();
      // TASK A: Local defenders permanently removed
      return Promise.resolve();
    }).then(() => {
        updateDisplay();
      // End AI turn - this switches back to player's turn
        gameState.endTurn();
        setTurn(gameState.getCurrentTurn());
        updateDisplay();
    });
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
    return (
      <>
        <StartScreen onStart={handleStartGame} />
        {initError && (
          <div
            style={{
              position: 'fixed',
              top: '50%',
              left: '50%',
              transform: 'translate(-50%, -50%)',
              backgroundColor: '#e74c3c',
              color: 'white',
              padding: '20px 30px',
              borderRadius: '8px',
              boxShadow: '0 4px 6px rgba(0, 0, 0, 0.3)',
              zIndex: 10000,
              maxWidth: '600px',
              textAlign: 'center',
            }}
          >
            <h2 style={{ margin: '0 0 15px 0', fontSize: '20px' }}>Map Loading Error</h2>
            <p style={{ margin: '0 0 15px 0', fontSize: '14px', lineHeight: '1.5' }}>{initError}</p>
            <p style={{ margin: '0', fontSize: '12px', opacity: 0.9 }}>
              Please check the browser console for detailed diagnostics.
            </p>
            <button
              onClick={() => setInitError(null)}
              style={{
                marginTop: '15px',
                padding: '8px 16px',
                backgroundColor: 'white',
                color: '#e74c3c',
                border: 'none',
                borderRadius: '4px',
                cursor: 'pointer',
                fontSize: '14px',
                fontWeight: 'bold',
              }}
            >
              Dismiss
            </button>
          </div>
        )}
        {initError && (
          <div
            style={{
              position: 'fixed',
              top: '50%',
              left: '50%',
              transform: 'translate(-50%, -50%)',
              backgroundColor: '#e74c3c',
              color: 'white',
              padding: '20px 30px',
              borderRadius: '8px',
              boxShadow: '0 4px 6px rgba(0, 0, 0, 0.3)',
              zIndex: 10000,
              maxWidth: '600px',
              textAlign: 'center',
            }}
          >
            <h2 style={{ margin: '0 0 15px 0', fontSize: '20px' }}>Map Loading Error</h2>
            <p style={{ margin: '0 0 15px 0', fontSize: '14px', lineHeight: '1.5' }}>{initError}</p>
            <p style={{ margin: '0', fontSize: '12px', opacity: 0.9 }}>
              Please check the browser console for detailed diagnostics.
            </p>
            <button
              onClick={() => setInitError(null)}
              style={{
                marginTop: '15px',
                padding: '8px 16px',
                backgroundColor: 'white',
                color: '#e74c3c',
                border: 'none',
                borderRadius: '4px',
                cursor: 'pointer',
                fontSize: '14px',
                fontWeight: 'bold',
              }}
            >
              Dismiss
            </button>
          </div>
        )}
      </>
    );
  }

  return (
    <div 
      style={{ 
        width: '100vw', 
        height: '100vh', 
        margin: 0, 
        padding: 0, 
        overflow: 'hidden',
        position: 'relative',
      }}
    >
      {/* Background image matching StartScreen */}
      <div 
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          width: '100%',
          height: '100%',
          backgroundImage: `url(${mapRoomBg})`,
          backgroundSize: 'cover',
          backgroundPosition: 'center',
          backgroundRepeat: 'no-repeat',
          zIndex: 0,
        }}
      />
      {/* Overlay matching StartScreen */}
      <div 
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          width: '100%',
          height: '100%',
          background: 'radial-gradient(ellipse at center, rgba(139, 90, 43, 0.3) 0%, rgba(0, 0, 0, 0.6) 70%)',
          boxShadow: 'inset 0 0 200px rgba(0, 0, 0, 0.8)',
          zIndex: 1,
        }}
      />
      <div style={{ position: 'relative', zIndex: 2 }}>
      <h1 className="main-heading">
        Make Greenland Great Again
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
            pointerEvents: 'auto', // EMERGENCY FIX: Ensure container receives pointer events
          }}
        >
          {!isReady && (() => {
            const elapsed = bootStartedAt ? ((Date.now() - bootStartedAt) / 1000).toFixed(1) : '0.0';
            const STUCK_THRESHOLD = 10000; // 10 seconds
            const timeSinceProgress = lastProgressAt ? (Date.now() - lastProgressAt) : 0;
            const shouldShowStuck = !isReady && 
                                    lastProgressAt !== null && 
                                    timeSinceProgress > STUCK_THRESHOLD &&
                                    bootStatus !== 'Still loading…'; // Don't mark "Still loading..." as stuck
            const stuckSeconds = lastProgressAt ? (timeSinceProgress / 1000).toFixed(1) : '0.0';
            
            return (
              <div
                style={{
                  position: 'absolute',
                  top: '50%',
                  left: '50%',
                  transform: 'translate(-50%, -50%)',
                  backgroundColor: 'rgba(26, 26, 46, 0.95)',
                  color: '#ecf0f1',
                  padding: '30px 40px',
                  borderRadius: '12px',
                  boxShadow: '0 4px 12px rgba(0, 0, 0, 0.5)',
                  zIndex: 1000,
                  textAlign: 'center',
                  minWidth: '400px',
                  maxWidth: '500px',
                  pointerEvents: 'none', // EMERGENCY FIX: Don't block pointer events
                  userSelect: 'none', // Prevent text selection
                }}
              >
                <h2 style={{ margin: '0 0 10px 0', fontSize: '24px', fontWeight: 'bold' }}>Loading…</h2>
                
                {/* Flavor phrase */}
                <p style={{ margin: '0 0 15px 0', fontSize: '16px', opacity: 0.85, fontStyle: 'italic' }}>
                  {flavorPhrase}
                </p>
                
                {/* Progress bar (when loader progress or tile progress available) */}
                {(() => {
                  let progress = null;
                  let progressLabel = '';
                  
                  if (tileProgress) {
                    progress = tileProgress.current / tileProgress.total;
                    progressLabel = `${tileProgress.current}/${tileProgress.total} tiles`;
                  } else if (loaderProgress !== null) {
                    progress = loaderProgress;
                    progressLabel = `${Math.round(loaderProgress * 100)}%`;
                  }
                  
                  return progress !== null ? (
                    <div style={{ marginBottom: '15px' }}>
                      <div style={{ 
                        width: '100%', 
                        height: '8px', 
                        backgroundColor: 'rgba(255, 255, 255, 0.2)', 
                        borderRadius: '4px',
                        overflow: 'hidden',
                      }}>
                        <div
                          style={{
                            width: `${progress * 100}%`,
                            height: '100%',
                            backgroundColor: '#3498db',
                            transition: 'width 0.2s ease-out',
                          }}
                        />
                      </div>
                      <p style={{ margin: '5px 0 0 0', fontSize: '12px', opacity: 0.8 }}>
                        {progressLabel}
                      </p>
                    </div>
                  ) : null;
                })()}
                
                {/* Phase progress (when boot phase available) */}
                {bootPhase && (
                  <div style={{ marginBottom: '15px' }}>
                    <p style={{ margin: '0 0 5px 0', fontSize: '13px', opacity: 0.9 }}>
                      Step {bootPhase.step}/{bootPhase.total}
                    </p>
                    <p style={{ margin: '0', fontSize: '12px', opacity: 0.8 }}>
                      {bootPhase.message}
                    </p>
                  </div>
                )}
                
                {/* Real boot status */}
                <p style={{ margin: '10px 0 0 0', fontSize: '13px', opacity: 0.9 }}>
                  {bootStatus}
                </p>
                
                {/* Elapsed time */}
                <p style={{ margin: '10px 0 0 0', fontSize: '11px', opacity: 0.7 }}>
                  Elapsed: {elapsed}s
                </p>
                
                {/* Stuck detection - only show if no progress for threshold AND not "Still loading..." */}
                {shouldShowStuck && (
                  <div style={{ 
                    marginTop: '15px', 
                    padding: '10px', 
                    backgroundColor: 'rgba(231, 76, 60, 0.2)', 
                    borderRadius: '4px' 
                  }}>
                    <p style={{ margin: '0', fontSize: '12px', color: '#e74c3c' }}>
                      Possibly stuck on: {bootStatus} (no progress for {stuckSeconds}s)
                    </p>
                  </div>
                )}
                
                {/* Error */}
                {bootError && (
                  <div style={{ 
                    marginTop: '15px', 
                    padding: '10px', 
                    backgroundColor: 'rgba(231, 76, 60, 0.3)', 
                    borderRadius: '4px' 
                  }}>
                    <p style={{ margin: '0', fontSize: '12px', color: '#e74c3c', fontWeight: 'bold' }}>
                      Error: {bootError}
                    </p>
                  </div>
                )}
                
                {/* Debug toggle */}
                <button
                  onClick={() => setShowDebug(!showDebug)}
                  style={{
                    marginTop: '15px',
                    padding: '6px 12px',
                    backgroundColor: 'rgba(255, 255, 255, 0.1)',
                    color: '#ecf0f1',
                    border: '1px solid rgba(255, 255, 255, 0.2)',
                    borderRadius: '4px',
                    cursor: 'pointer',
                    fontSize: '11px',
                  }}
                >
                  {showDebug ? 'Hide debug' : 'Show debug'}
                </button>
                
                {/* Debug messages */}
                {showDebug && bootMessages.length > 0 && (
                  <div style={{
                    marginTop: '15px',
                    padding: '10px',
                    backgroundColor: 'rgba(0, 0, 0, 0.3)',
                    borderRadius: '4px',
                    maxHeight: '200px',
                    overflowY: 'auto',
                    textAlign: 'left',
                  }}>
                    <p style={{ margin: '0 0 8px 0', fontSize: '11px', fontWeight: 'bold', opacity: 0.8 }}>
                      Boot Messages:
                    </p>
                    {bootMessages.map((msg, idx) => (
                      <p key={idx} style={{ margin: '2px 0', fontSize: '10px', opacity: 0.7, fontFamily: 'monospace' }}>
                        {msg}
                      </p>
                    ))}
                  </div>
                )}
              </div>
            );
          })()}
          <GameOverlay 
            turn={turn} 
            currentPlayer={gameStateRef.current.getCurrentPlayer()} 
            isPlayerTurn={gameStateRef.current.isPlayerTurn()}
            onEndTurn={handleEndTurn} 
            gameState={gameStateRef.current}
            playerFaction={gameStateRef.current.getSettings()?.faction || 'usa'}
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
    </div>
  );
}

export default App;
