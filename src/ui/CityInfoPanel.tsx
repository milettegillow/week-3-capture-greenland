import React from 'react';
import { Tile, Faction, GameState, UnitType } from '../game/gameState';

interface CityInfoPanelProps {
  selectedCity: Tile | null;
  gameState: GameState;
  onProduceUnit: (cityCoord: { q: number; r: number }, unitType: UnitType) => void;
}

export const CityInfoPanel: React.FC<CityInfoPanelProps> = ({ selectedCity, gameState, onProduceUnit }) => {
  if (!selectedCity) {
    return null;
  }

  // Get settlement to get owner and cooldown
  const settlement = gameState.getSettlement(selectedCity.coord);
  if (!settlement) {
    return null;
  }

  const factionName = settlement.owner === 'denmark' ? 'Denmark' : 'USA';
  const factionFlag = settlement.owner === 'denmark' ? '🇩🇰' : '🇺🇸';
  const cooldown = settlement.productionCooldown ?? 0;
  const canProduce = cooldown === 0;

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
        {factionFlag} {factionName} City
      </div>
      <div style={{ fontSize: '12px', marginBottom: '10px', color: '#95a5a6' }}>
        Position: ({selectedCity.coord.q}, {selectedCity.coord.r})
      </div>
      <div style={{ fontSize: '12px', marginBottom: '10px' }}>
        Health: {settlement.health} / {settlement.maxHealth}
      </div>
      
      {cooldown > 0 ? (
        <div style={{ fontSize: '12px', marginBottom: '15px', color: '#f39c12' }}>
          Ready to produce in {cooldown} turn{cooldown !== 1 ? 's' : ''}
        </div>
      ) : (
        <div style={{ fontSize: '12px', marginBottom: '15px', color: '#27ae60' }}>
          Ready to Produce
        </div>
      )}

      <div style={{ marginTop: '15px' }}>
        <button
          onClick={(e) => {
            console.log('[CityInfoPanel] clicked produce settler for city', selectedCity.coord, 'cooldown:', cooldown, 'canProduce:', canProduce);
            e.preventDefault();
            e.stopPropagation();
            if (e.nativeEvent && typeof (e.nativeEvent as any).stopImmediatePropagation === 'function') {
              (e.nativeEvent as any).stopImmediatePropagation();
            }
            if (canProduce) {
              onProduceUnit(selectedCity.coord, 'settler');
            }
          }}
          disabled={!canProduce}
          style={{
            width: '100%',
            padding: '8px',
            marginBottom: '8px',
            fontSize: '14px',
            fontWeight: 'bold',
            backgroundColor: canProduce ? '#27ae60' : '#7f8c8d',
            color: 'white',
            border: 'none',
            borderRadius: '4px',
            cursor: canProduce ? 'pointer' : 'not-allowed',
            opacity: canProduce ? 1 : 0.6,
          }}
        >
          Train Settler
        </button>
        <button
          onClick={(e) => {
            console.log('[CityInfoPanel] clicked produce army for city', selectedCity.coord, 'cooldown:', cooldown, 'canProduce:', canProduce);
            e.preventDefault();
            e.stopPropagation();
            if (e.nativeEvent && typeof (e.nativeEvent as any).stopImmediatePropagation === 'function') {
              (e.nativeEvent as any).stopImmediatePropagation();
            }
            if (canProduce) {
              onProduceUnit(selectedCity.coord, 'army');
            }
          }}
          disabled={!canProduce}
          style={{
            width: '100%',
            padding: '8px',
            fontSize: '14px',
            fontWeight: 'bold',
            backgroundColor: canProduce ? '#e74c3c' : '#7f8c8d',
            color: 'white',
            border: 'none',
            borderRadius: '4px',
            cursor: canProduce ? 'pointer' : 'not-allowed',
            opacity: canProduce ? 1 : 0.6,
          }}
        >
          Train Army
        </button>
      </div>
    </div>
  );
};
