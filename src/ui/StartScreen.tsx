import React, { useState } from 'react';
import { Faction, GameSettings } from '../game/gameState';

export type Difficulty = GameSettings['difficulty'];

interface StartScreenProps {
  onStart: (settings: GameSettings) => void;
}

export const StartScreen: React.FC<StartScreenProps> = ({ onStart }) => {
  const [faction, setFaction] = useState<Faction>('denmark');
  const [difficulty, setDifficulty] = useState<Difficulty>('normal');
  const [factCheckMode, setFactCheckMode] = useState<boolean>(true);

  const handleStart = () => {
    onStart({ faction, difficulty, factCheckMode });
  };

  return (
    <div
      style={{
        width: '100vw',
        height: '100vh',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#1a1a2e',
        color: 'white',
        fontFamily: 'Arial, sans-serif',
      }}
    >
      <h1
        style={{
          fontSize: '48px',
          marginBottom: '40px',
          textAlign: 'center',
          color: '#e74c3c',
        }}
      >
        CAPTURE ~~ICELAND~~ GREENLAND
      </h1>

      <div
        style={{
          backgroundColor: 'rgba(255, 255, 255, 0.1)',
          padding: '40px',
          borderRadius: '12px',
          minWidth: '400px',
        }}
      >
        {/* Faction Selection */}
        <div style={{ marginBottom: '30px' }}>
          <label
            style={{
              display: 'block',
              marginBottom: '15px',
              fontSize: '18px',
              fontWeight: 'bold',
            }}
          >
            Choose Faction:
          </label>
          <div style={{ display: 'flex', gap: '15px' }}>
            <button
              onClick={() => setFaction('denmark')}
              style={{
                flex: 1,
                padding: '15px',
                fontSize: '16px',
                backgroundColor: faction === 'denmark' ? '#e74c3c' : '#34495e',
                color: 'white',
                border: 'none',
                borderRadius: '8px',
                cursor: 'pointer',
                fontWeight: faction === 'denmark' ? 'bold' : 'normal',
              }}
            >
              🇩🇰 Denmark
            </button>
            <button
              onClick={() => setFaction('usa')}
              style={{
                flex: 1,
                padding: '15px',
                fontSize: '16px',
                backgroundColor: faction === 'usa' ? '#3498db' : '#34495e',
                color: 'white',
                border: 'none',
                borderRadius: '8px',
                cursor: 'pointer',
                fontWeight: faction === 'usa' ? 'bold' : 'normal',
              }}
            >
              🇺🇸 USA
            </button>
          </div>
        </div>

        {/* Difficulty Selection */}
        <div style={{ marginBottom: '30px' }}>
          <label
            style={{
              display: 'block',
              marginBottom: '15px',
              fontSize: '18px',
              fontWeight: 'bold',
            }}
          >
            Difficulty:
          </label>
          <div style={{ display: 'flex', gap: '10px' }}>
            {(['easy', 'normal', 'hard'] as Difficulty[]).map((diff) => (
              <button
                key={diff}
                onClick={() => setDifficulty(diff)}
                style={{
                  flex: 1,
                  padding: '12px',
                  fontSize: '14px',
                  backgroundColor: difficulty === diff ? '#27ae60' : '#34495e',
                  color: 'white',
                  border: 'none',
                  borderRadius: '6px',
                  cursor: 'pointer',
                  textTransform: 'capitalize',
                  fontWeight: difficulty === diff ? 'bold' : 'normal',
                }}
              >
                {diff}
              </button>
            ))}
          </div>
        </div>

        {/* Fact-check Mode Toggle */}
        <div style={{ marginBottom: '30px' }}>
          <label
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '10px',
              fontSize: '16px',
              cursor: 'pointer',
            }}
          >
            <input
              type="checkbox"
              checked={factCheckMode}
              onChange={(e) => setFactCheckMode(e.target.checked)}
              style={{
                width: '20px',
                height: '20px',
                cursor: 'pointer',
              }}
            />
            <span>Fact-check mode (default ON)</span>
          </label>
        </div>

        {/* Start Button */}
        <button
          onClick={handleStart}
          style={{
            width: '100%',
            padding: '15px',
            fontSize: '20px',
            fontWeight: 'bold',
            backgroundColor: '#27ae60',
            color: 'white',
            border: 'none',
            borderRadius: '8px',
            cursor: 'pointer',
            transition: 'background-color 0.2s',
          }}
          onMouseOver={(e) => {
            e.currentTarget.style.backgroundColor = '#229954';
          }}
          onMouseOut={(e) => {
            e.currentTarget.style.backgroundColor = '#27ae60';
          }}
        >
          Start Game
        </button>
      </div>
    </div>
  );
};
