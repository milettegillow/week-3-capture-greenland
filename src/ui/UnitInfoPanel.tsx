import React from 'react';
import { Unit, Faction, GameState } from '../game/gameState';

interface UnitInfoPanelProps {
  selectedUnit: Unit | null;
  gameState: GameState;
  onSettle: (e?: React.MouseEvent) => void;
}

export const UnitInfoPanel: React.FC<UnitInfoPanelProps> = ({ selectedUnit, gameState, onSettle }) => {
  if (!selectedUnit) {
    return (
      <div
        style={{
          width: '200px',
          backgroundColor: 'rgba(0, 0, 0, 0.7)',
          color: 'white',
          padding: '15px',
          borderRadius: '8px',
          fontFamily: 'Arial, sans-serif',
          flexShrink: 0,
          alignSelf: 'flex-start',
          marginTop: '20px',
        }}
      >
        <div style={{ fontSize: '14px', marginBottom: '10px', fontWeight: 'bold' }}>
          Unit Info
        </div>
        <div style={{ fontSize: '12px', color: '#95a5a6' }}>
          Select a unit to view details
        </div>
      </div>
    );
  }

  const factionName = selectedUnit.faction === 'denmark' ? 'Denmark' : 'USA';
  const factionFlag = selectedUnit.faction === 'denmark' ? '🇩🇰' : '🇺🇸';
  const canSettle = selectedUnit.type === 'settler' && gameState.canSettle(selectedUnit);

  return (
    <div
      style={{
        width: '200px',
        backgroundColor: 'rgba(0, 0, 0, 0.7)',
        color: 'white',
        padding: '15px',
        borderRadius: '8px',
        fontFamily: 'Arial, sans-serif',
        flexShrink: 0,
        alignSelf: 'flex-start',
        marginTop: '20px',
      }}
    >
      <div style={{ fontSize: '16px', marginBottom: '10px', fontWeight: 'bold' }}>
        {factionFlag} {factionName}
      </div>
      <div style={{ fontSize: '14px', marginBottom: '8px' }}>
        Type: <strong>{selectedUnit.type.toUpperCase()}</strong>
      </div>
      <div style={{ fontSize: '12px', marginBottom: '5px' }}>
        Moves: {selectedUnit.movementPoints} / {selectedUnit.maxMovementPoints}
      </div>
      {selectedUnit.type === 'army' && (
        <div style={{ fontSize: '12px', marginBottom: '5px' }}>
          Health: {selectedUnit.health} / {selectedUnit.maxHealth}
        </div>
      )}
      {selectedUnit.type === 'settler' && (
        <button
          onClick={(e) => {
            console.log('[UnitInfoPanel] Settle button clicked, canSettle:', canSettle, 'selectedUnit:', selectedUnit?.id);
            e.preventDefault();
            e.stopPropagation();
            if (e.nativeEvent && typeof (e.nativeEvent as any).stopImmediatePropagation === 'function') {
              (e.nativeEvent as any).stopImmediatePropagation();
            }
            if (canSettle) {
              console.log('[UnitInfoPanel] Calling onSettle callback - NO canvas propagation');
              onSettle(e);
            } else {
              console.log('[UnitInfoPanel] Cannot settle, button disabled');
            }
          }}
          onMouseDown={(e) => {
            // Stop propagation at mousedown level too
            e.preventDefault();
            e.stopPropagation();
            if (e.nativeEvent && typeof (e.nativeEvent as any).stopImmediatePropagation === 'function') {
              (e.nativeEvent as any).stopImmediatePropagation();
            }
          }}
          disabled={!canSettle}
          style={{
            width: '100%',
            padding: '8px',
            marginTop: '10px',
            fontSize: '14px',
            fontWeight: 'bold',
            backgroundColor: canSettle ? '#27ae60' : '#7f8c8d',
            color: 'white',
            border: 'none',
            borderRadius: '4px',
            cursor: canSettle ? 'pointer' : 'not-allowed',
            opacity: canSettle ? 1 : 0.6,
          }}
          onMouseOver={(e) => {
            if (canSettle) {
              e.currentTarget.style.backgroundColor = '#229954';
            }
          }}
          onMouseOut={(e) => {
            if (canSettle) {
              e.currentTarget.style.backgroundColor = '#27ae60';
            }
          }}
        >
          Settle
        </button>
      )}
      <div style={{ fontSize: '10px', color: '#95a5a6', marginTop: '10px' }}>
        Position: ({selectedUnit.coord.q}, {selectedUnit.coord.r})
      </div>
    </div>
  );
};
