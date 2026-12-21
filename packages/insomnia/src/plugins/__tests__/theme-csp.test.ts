import { describe, expect, it } from '@jest/globals';
import fs from 'fs';
import path from 'path';

// the window's Content-Security-Policy, from src/index.html
const policy = () => {
  const html = fs.readFileSync(path.join(__dirname, '../../index.html'), 'utf8');
  const content = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]*)"/)?.[1];
  if (!content) {
    throw new Error('index.html has no Content-Security-Policy');
  }
  return Object.fromEntries(content.split(';').map(d => d.trim()).filter(Boolean).map(d => {
    const [name, ...sources] = d.split(/\s+/);
    return [name, sources];
  }));
};

describe("the window's Content-Security-Policy", () => {
  // CSS reaches the network only through images, fonts and @import, so a
  // theme's CSS (or any CSS) can't send what's on the page anywhere
  it('loads images, fonts and styles only from the app or data in it', () => {
    const csp = policy();
    expect(csp['img-src'].sort()).toEqual(["'self'", 'blob:', 'data:']);
    expect(csp['font-src'].sort()).toEqual(["'self'", 'data:']);
    expect(csp['style-src'].sort()).toEqual(["'self'", "'unsafe-inline'"]);
  });
});
