import React from 'react';

interface GameOverlayProps {
  turn: number;
  onEndTurn: () => void;
}

export const GameOverlay: React.FC<GameOverlayProps> = ({ turn, onEndTurn }) => {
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
        Turn: {turn}
      </div>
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
    </div>
  );
};
