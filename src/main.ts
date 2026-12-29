import './style.css';
import { IronRotorGame } from './game/Game';

const canvas = document.getElementById('game-canvas') as HTMLCanvasElement | null;
if (!canvas) {
  throw new Error('Could not find #game-canvas element.');
}

new IronRotorGame(canvas);
