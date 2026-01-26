import React from 'react';
import { GameState, TileType, Faction } from '../game/gameState';

interface MapEditorProps {
  gameState: GameState;
  onExport: () => void;
}

const _TERRAIN_CYCLE: TileType[] = ['ocean', 'land', 'denmarkHome', 'usaHome', 'flightPath'];
const _COUNTRY_CYCLE: (Faction | null)[] = [null, 'denmark', 'usa'];

export const MapEditor: React.FC<MapEditorProps> = ({ gameState: _gameState, onExport }) => {
  return (
    <div
      style={{
        position: 'absolute',
        top: '10px',
        right: '10px',
        backgroundColor: 'rgba(0, 0, 0, 0.8)',
        color: 'white',
        padding: '15px',
        borderRadius: '8px',
        zIndex: 3000,
        fontFamily: 'Arial, sans-serif',
        fontSize: '14px',
      }}
    >
      <div style={{ marginBottom: '10px', fontWeight: 'bold' }}>Map Editor Mode</div>
      <div style={{ marginBottom: '10px', fontSize: '12px', opacity: 0.8 }}>
        Click hexes to cycle terrain
      </div>
      <button
        onClick={onExport}
        style={{
          width: '100%',
          padding: '8px',
          backgroundColor: '#27ae60',
          color: 'white',
          border: 'none',
          borderRadius: '4px',
          cursor: 'pointer',
          fontSize: '12px',
        }}
      >
        Export JSON to Clipboard
      </button>
    </div>
  );
};
