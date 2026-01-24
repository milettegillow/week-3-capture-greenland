import React, { useState, useEffect } from 'react';
import { GameSettings } from '../game/gameState';
import './StartScreen.css';
import mapRoomBg from '../assets/start/map-room-bg.webp';
import portraitUs from '../assets/start/portrait-us.webp';
import portraitDenmark from '../assets/start/portrait-denmark.webp';

interface StartScreenProps {
  onStart: (settings: GameSettings) => void;
}

export const StartScreen: React.FC<StartScreenProps> = ({ onStart }) => {
  const [activeCard, setActiveCard] = useState<'usa' | 'denmark' | null>(null);

  const handleCardClick = (faction: 'usa' | 'denmark') => {
    if (activeCard === faction) {
      // Clicking the same card flips it back
      setActiveCard(null);
    } else {
      // Clicking a different card flips it and closes the other
      setActiveCard(faction);
    }
  };

  const handleStart = (faction: 'usa' | 'denmark') => {
    onStart({
      faction,
      difficulty: 'normal',
      factCheckMode: true,
    });
  };

  // Handle keyboard navigation
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setActiveCard(null);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const handleCardKeyDown = (e: React.KeyboardEvent, faction: 'usa' | 'denmark') => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      handleCardClick(faction);
    }
  };

  const handleButtonKeyDown = (e: React.KeyboardEvent, faction: 'usa' | 'denmark') => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      handleStart(faction);
    }
  };

  return (
    <div className="start-screen">
      <div className="start-screen-background" style={{ backgroundImage: `url(${mapRoomBg})` }} />
      <div className="start-screen-overlay" />
      
      <h1 className="main-heading">
        Make <span className="crossed-out-word">
          <span className="replacement-word">Greenland</span>
          <span className="original-word">Iceland</span>
        </span> Great Again
      </h1>
      
      <div className="cards-container">
        {/* USA Card */}
        <div
          className={`card ${activeCard === 'usa' ? 'isFlipped' : ''}`}
          onClick={() => handleCardClick('usa')}
          onKeyDown={(e) => handleCardKeyDown(e, 'usa')}
          tabIndex={0}
          role="button"
          aria-label="United States faction card"
        >
          <div className="cardInner">
            <div className="cardFront">
              <img src={portraitUs} alt="United States" className="portrait" />
            </div>
            <div className="cardBack">
              <div className="cardContent">
                <h2 className="factionTitle">UNITED STATES</h2>
                <p className="factionDescription">
                  A nation of ambition, momentum, and overwhelming presence.
                  The United States approaches Greenland as a strategic opportunity: vast, remote, and rich with possibility.
                </p>
                
                <div className="factionSection">
                  <h3 className="sectionTitle">ADVANTAGES</h3>
                  <ul className="factionList">
                    <li>Strong military capabilities</li>
                    <li>Rapid territorial expansion</li>
                    <li>High early-game pressure</li>
                  </ul>
                </div>
                
                <div className="factionSection">
                  <h3 className="sectionTitle">LIMITATIONS</h3>
                  <ul className="factionList">
                    <li>Diplomatic resistance escalates quickly</li>
                    <li>Control is expensive to maintain</li>
                    <li>Long-term stability is uncertain</li>
                  </ul>
                </div>
                
                <p className="factionTagline">
                  "It’s a very good island. Everyone says so".
                </p>
                
                <button
                  className="ctaButton"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleStart('usa');
                  }}
                  onKeyDown={(e) => handleButtonKeyDown(e, 'usa')}
                  aria-label="Play as the United States"
                >
                  PLAY AS THE UNITED STATES
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Denmark Card */}
        <div
          className={`card ${activeCard === 'denmark' ? 'isFlipped' : ''}`}
          onClick={() => handleCardClick('denmark')}
          onKeyDown={(e) => handleCardKeyDown(e, 'denmark')}
          tabIndex={0}
          role="button"
          aria-label="Denmark faction card"
        >
          <div className="cardInner">
            <div className="cardFront">
              <img src={portraitDenmark} alt="Denmark" className="portrait" />
            </div>
            <div className="cardBack">
              <div className="cardContent">
                <h2 className="factionTitle">DENMARK</h2>
                <p className="factionDescription">
                  A long-standing steward of the North.
                  Denmark approaches Greenland through governance, continuity, and deep historical ties.
                </p>
                
                <div className="factionSection">
                  <h3 className="sectionTitle">ADVANTAGES</h3>
                  <ul className="factionList">
                    <li>Strong diplomatic relationships</li>
                    <li>Local legitimacy and alliances</li>
                    <li>Sustainable long-term control</li>
                  </ul>
                </div>
                
                <div className="factionSection">
                  <h3 className="sectionTitle">LIMITATIONS</h3>
                  <ul className="factionList">
                    <li>Limited military reach</li>
                    <li>Slower early expansion</li>
                    <li>Relies on negotiation over force</li>
                  </ul>
                </div>
                
                <p className="factionTagline">
                  "Someone has to clean up this mess."
                </p>
                
                <button
                  className="ctaButton"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleStart('denmark');
                  }}
                  onKeyDown={(e) => handleButtonKeyDown(e, 'denmark')}
                  aria-label="Play as Denmark"
                >
                  PLAY AS DENMARK
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
