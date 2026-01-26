import React from 'react';
import { Faction, GameState, CombatEvent } from '../game/gameState';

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
  
  // TASK 5: Check if combat log should be shown
  const showCombatLog = typeof window !== 'undefined' && (
    new URLSearchParams(window.location.search).get('debugCombat') === '1' ||
    process.env.NODE_ENV === 'development'
  );
  
  // Get combat events from gameState (last 10, newest first)
  const events = gameState.getCombatEvents();
  const recentCombatEvents = events.slice(-10).reverse();
  
  return (
    <>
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
      
      {/* TASK 5: Combat Log Overlay */}
      {showCombatLog && (
        <div
          style={{
            position: 'absolute',
            bottom: 20,
            left: 20,
            zIndex: 1000,
            backgroundColor: 'rgba(0, 0, 0, 0.8)',
            color: 'white',
            padding: '10px 15px',
            borderRadius: '8px',
            fontFamily: 'monospace',
            fontSize: '11px',
            maxWidth: '400px',
            maxHeight: '300px',
            overflowY: 'auto',
          }}
        >
          <div style={{ marginBottom: '8px', fontSize: '12px', fontWeight: 'bold', borderBottom: '1px solid #555', paddingBottom: '4px' }}>
            Combat Log (last 5)
          </div>
          {recentCombatEvents.length === 0 ? (
            <div style={{ color: '#95a5a6', fontStyle: 'italic' }}>No combat events yet</div>
          ) : (
            recentCombatEvents.map((event) => (
              <div
                key={event.id}
                style={{
                  marginBottom: '6px',
                  padding: '4px 0',
                  borderLeft: '2px solid',
                  borderColor: event.type === 'UNIT_DIED' || event.type === 'SETTLEMENT_DESTROYED' 
                    ? '#e74c3c' 
                    : event.type === 'SETTLEMENT_CAPTURED'
                    ? '#3498db'
                    : '#f39c12',
                  paddingLeft: '8px',
                }}
              >
                <div style={{ marginBottom: '2px' }}>{event.message}</div>
                {event.attacker && (
                  <div style={{ fontSize: '10px', color: '#95a5a6', marginLeft: '8px' }}>
                    Attacker: {event.attacker.faction} {event.attacker.unitType} 
                    ({event.attacker.hpAfter}/{event.attacker.hpBefore} HP)
                    {event.attacker.hpAfter < event.attacker.hpBefore && (
                      <span style={{ color: '#e74c3c' }}> -{event.attacker.hpBefore - event.attacker.hpAfter}</span>
                    )}
                  </div>
                )}
                {event.defender && (
                  <div style={{ fontSize: '10px', color: '#95a5a6', marginLeft: '8px' }}>
                    Defender: {event.defender.faction} {event.defender.unitType} 
                    ({event.defender.hpAfter}/{event.defender.hpBefore} HP)
                    {event.defender.hpAfter < event.defender.hpBefore && (
                      <span style={{ color: '#e74c3c' }}> -{event.defender.hpBefore - event.defender.hpAfter}</span>
                    )}
                  </div>
                )}
                {event.settlement && (
                  <div style={{ fontSize: '10px', color: '#95a5a6', marginLeft: '8px' }}>
                    Settlement: {event.settlement.ownerBefore || '?'} → {event.settlement.ownerAfter || '?'}
                    {event.settlement.hpBefore !== undefined && event.settlement.hpAfter !== undefined && (
                      <span> ({event.settlement.hpAfter}/{event.settlement.hpBefore} HP)</span>
                    )}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      )}
    </>
  );
};
