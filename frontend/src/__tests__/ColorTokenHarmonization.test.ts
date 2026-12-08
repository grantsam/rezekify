import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

describe('Color Tokens & Fundamental Synergy Configuration', () => {
  it('tailwind.config.js defines Rezekify Teal as brand color and Modern Zinc surface tokens', () => {
    const configPath = path.resolve(__dirname, '../../tailwind.config.js');
    const content = fs.readFileSync(configPath, 'utf-8');

    // Brand must be Teal, not generic Indigo (#6366f1)
    expect(content).toContain("'#0d9488'"); // Teal-600
    expect(content).toContain("'#0f766e'"); // Teal-700
    expect(content).not.toContain("'#6366f1'"); // Indigo removed from brand

    // Surface tokens must match Modern Zinc Studio
    expect(content).toContain("canvas: '#0c0c0e'");
    expect(content).toContain("card: '#141417'");
  });

  it('index.html uses teal selection highlight instead of outdated indigo', () => {
    const indexPath = path.resolve(__dirname, '../../index.html');
    const content = fs.readFileSync(indexPath, 'utf-8');

    expect(content).toContain('selection:bg-teal-500/30');
    expect(content).not.toContain('selection:bg-indigo-500/30');
  });
});
