import { Scene } from 'phaser';
import { HexCoord } from '../../game/gameState';

export class HexGridScene extends Scene {
  private hexSize: number = 30;
  private hexGraphics: Map<string, Phaser.GameObjects.Graphics> = new Map();
  private selectedHex: HexCoord | null = null;

  constructor() {
    super({ key: 'HexGridScene' });
  }

  create() {
    // Create a grid of hexagons
    const gridRadius = 4;
    
    for (let q = -gridRadius; q <= gridRadius; q++) {
      const r1 = Math.max(-gridRadius, -q - gridRadius);
      const r2 = Math.min(gridRadius, -q + gridRadius);
      for (let r = r1; r <= r2; r++) {
        this.createHex(q, r);
      }
    }
  }

  private createHex(q: number, r: number): void {
    const { x, y } = this.axialToPixel(q, r);
    const key = `${q},${r}`;
    
    const graphics = this.add.graphics();
    this.hexGraphics.set(key, graphics);
    
    this.drawHex(graphics, x, y, false);
    
    // Make hex clickable
    graphics.setInteractive(
      new Phaser.Geom.Circle(x, y, this.hexSize),
      Phaser.Geom.Circle.Contains
    );
    
    graphics.on('pointerdown', () => {
      this.events.emit('hex-clicked', q, r);
    });
    
    graphics.on('pointerover', () => {
      graphics.clear();
      this.drawHex(graphics, x, y, false, 0x3498db);
    });
    
    graphics.on('pointerout', () => {
      graphics.clear();
      const isSelected = this.selectedHex?.q === q && this.selectedHex?.r === r;
      this.drawHex(graphics, x, y, isSelected);
    });
  }

  private drawHex(
    graphics: Phaser.GameObjects.Graphics,
    x: number,
    y: number,
    isSelected: boolean = false,
    hoverColor?: number
  ): void {
    const color = hoverColor || (isSelected ? 0xe74c3c : 0x95a5a6);
    const lineWidth = isSelected ? 3 : 1;
    
    graphics.lineStyle(lineWidth, 0x34495e, 1);
    graphics.fillStyle(color, 0.8);
    
    const points = this.getHexPoints(x, y);
    
    graphics.beginPath();
    graphics.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i++) {
      graphics.lineTo(points[i].x, points[i].y);
    }
    graphics.closePath();
    graphics.fillPath();
    graphics.strokePath();
    
    // Draw pointy top
    graphics.fillStyle(0xecf0f1, 1);
    graphics.fillCircle(x, y - this.hexSize * 0.4, 3);
  }

  private getHexPoints(centerX: number, centerY: number): Array<{ x: number; y: number }> {
    const points: Array<{ x: number; y: number }> = [];
    for (let i = 0; i < 6; i++) {
      const angle = (Math.PI / 3) * i - Math.PI / 6; // Pointy top
      points.push({
        x: centerX + this.hexSize * Math.cos(angle),
        y: centerY + this.hexSize * Math.sin(angle),
      });
    }
    return points;
  }

  private axialToPixel(q: number, r: number): { x: number; y: number } {
    const x = this.hexSize * (Math.sqrt(3) * q + (Math.sqrt(3) / 2) * r) + 400;
    const y = this.hexSize * ((3 / 2) * r) + 300;
    return { x, y };
  }

  public highlightHex(hex: HexCoord | null): void {
    // Clear previous selection
    if (this.selectedHex) {
      const prevKey = `${this.selectedHex.q},${this.selectedHex.r}`;
      const prevGraphics = this.hexGraphics.get(prevKey);
      if (prevGraphics) {
        prevGraphics.clear();
        const { x, y } = this.axialToPixel(this.selectedHex.q, this.selectedHex.r);
        this.drawHex(prevGraphics, x, y, false);
      }
    }
    
    this.selectedHex = hex;
    
    // Draw new selection
    if (hex) {
      const key = `${hex.q},${hex.r}`;
      const graphics = this.hexGraphics.get(key);
      if (graphics) {
        graphics.clear();
        const { x, y } = this.axialToPixel(hex.q, hex.r);
        this.drawHex(graphics, x, y, true);
      }
    }
  }
}
