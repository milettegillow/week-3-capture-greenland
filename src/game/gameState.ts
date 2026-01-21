export interface HexCoord {
  q: number;
  r: number;
}

export class GameState {
  private turn: number = 1;
  private selectedHex: HexCoord | null = null;

  getCurrentTurn(): number {
    return this.turn;
  }

  getSelectedHex(): HexCoord | null {
    return this.selectedHex;
  }

  selectHex(hex: HexCoord | null): void {
    this.selectedHex = hex;
  }

  endTurn(): void {
    this.turn++;
    this.selectedHex = null;
  }
}
