import React from 'react';
import { Faction, GameState } from '../game/gameState';

interface GameOverlayProps {
  turn: number;
  currentPlayer: Faction;
  isPlayerTurn: boolean;
  onEndTurn: () => void;
  gameState: GameState;
  playerFaction: Faction;
}

export const GameOverlay: React.FC<GameOverlayProps> = ({ 
  turn, 
  currentPlayer, 
  isPlayerTurn, 
  onEndTurn,
  gameState,
  playerFaction,
}) => {
  const playerName = currentPlayer === 'usa' ? '🇺🇸 USA' : '🇩🇰 Denmark';
  const MAX_TURNS = 40;
  const CAPTURE_PCT = 0.75;
  
  // Get Greenland control stats
  const greenlandControl = gameState.getGreenlandControl('usa');
  const controlPct = Math.round(greenlandControl.pct * 100);
  
  // Determine objective text based on player faction
  const objectiveText = playerFaction === 'usa' 
    ? `Reach ${Math.round(CAPTURE_PCT * 100)}% by Turn ${MAX_TURNS}`
    : `Keep USA below ${Math.round(CAPTURE_PCT * 100)}% until Turn ${MAX_TURNS}`;
  
  return (
    <div
      style={{
        position: 'absolute',
        top: 20,
        left: 20,
        zIndex: 1000,
        backgroundColor: 'rgba(0, 0, 0, 0.7)',
        color: 'white',
        padding: '15px 20px',
        borderRadius: '8px',
        fontFamily: 'Arial, sans-serif',
      }}
    >
      <div style={{ marginBottom: '10px', fontSize: '18px' }}>
        Turn: {turn}/{MAX_TURNS} - {playerName}
      </div>
      <div style={{ marginBottom: '10px', fontSize: '14px' }}>
        Greenland control: {controlPct}% ({greenlandControl.owned}/{greenlandControl.total})
      </div>
      <div style={{ marginBottom: '10px', fontSize: '12px', color: '#95a5a6' }}>
        {objectiveText}
      </div>
      {isPlayerTurn ? (
        <button
          onClick={onEndTurn}
          style={{
            padding: '8px 16px',
            fontSize: '14px',
            backgroundColor: '#3498db',
            color: 'white',
            border: 'none',
            borderRadius: '4px',
            cursor: 'pointer',
          }}
          onMouseOver={(e) => {
            e.currentTarget.style.backgroundColor = '#2980b9';
          }}
          onMouseOut={(e) => {
            e.currentTarget.style.backgroundColor = '#3498db';
          }}
        >
          End Turn
        </button>
      ) : (
        <div style={{ fontSize: '14px', color: '#95a5a6' }}>
          AI thinking...
        </div>
      )}
    </div>
  );
};
