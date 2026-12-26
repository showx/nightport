import type { Badge } from './ui';

// Each 24 × 24 sprite is drawn from the darkest face to the edge highlights.
// Use the same glyphs in the picker and the list, independent of display scale.
const sprites: Record<Badge, string[]> = {
  servers: [
    'M2 6h2V4h16v2h2v6H2zm0 7h20v6h-1v1H3v-1H2z',
    'M2 6h20v1H2zm0 7h20v1H2zM4 4h16v2H4z',
    'M4 8h9v2H4zm0 7h9v2H4zM6 3h12v1H6z',
    'M17 8h3v2h-3zm0 7h3v2h-3z',
  ],
  terminal: [
    'M4 3h16v1h1v14h-1v1H4v-1H3V4h1zm2 3v9h12V6zM8 19h8v2H8z',
    'M4 3h16v2H4zm-1 1h2v12H3zm2 12h14v1H5zm1 5h12v1H6z',
    'M7 7h2v1h1v1h1v2h-1v1H9v1H7v-2h2V9H7zm5 5h4v1h-4z',
    'M5 3h10v1H5zm12 14h2v1h-2z',
  ],
  cloud: [
    'M2 12h2v-2h2V8h2V6h7v2h2v2h3v2h2v5h-2v2H4v-2H2z',
    'M2 12h2v-2h2V8h2V6h7v2h2v2h3v2h2v3h-3v2H4v-2H2z',
    'M2 12h2v-2h2V8h2V6h7v2h2v2h-3v2h-2v2H8v-1H5v2H2z',
    'M8 6h7v1H8zM6 8h3v2H6zm-2 2h2v1H4zm12 0h4v1h-4z',
  ],
  database: [
    'M4 5h2V4h3V3h6v1h3v1h2v14h-2v1h-3v1H9v-1H6v-1H4z',
    'M4 5h16v3h-2v1h-3v1H9V9H6V8H4zm0 7h2v1h3v1h6v-1h3v-1h2v2h-2v1h-3v1H9v-1H6v-1H4zM6 10h2v2H6zm0 6h2v2H6z',
    'M4 5h2V4h3V3h6v1h3v1h2v2h-3v1H7V7H4z',
    'M9 3h6v1H9zM6 4h3v1H6zM4 5h2v2H4z',
  ],
  layers: [
    'M2 15h20v2h-3v1h-2v1h-2v1h-2v1h-2v-1H9v-1H7v-1H5v-1H2z',
    'M2 10h20v2h-3v1h-2v1h-2v1h-2v1h-2v-1H9v-1H7v-1H5v-1H2z',
    'M2 6h3V5h2V4h2V3h2V2h2v1h2v1h2v1h2v1h3v2h-3v1h-2v1h-2v1h-2v1h-2v-1H9v-1H7V9H5V8H2z',
    'M5 5h2V4h2V3h2V2h2v1h-2v1H9v1H7v1H5zM2 6h3v1H2z',
  ],
  globe: [
    'M3 8h2V5h3V3h8v2h3v3h2v8h-2v3h-3v2H8v-2H5v-3H3z',
    'M3 8h2V5h3V3h8v2h3v3h1v4h-1v3h-2v2h-3v1H7v-1H5v-2H3z',
    'M8 3h8v2h-3v2h-2v2H8v3H5v-2H3V8h2V5h3zm1 9h5v2h2v2h-2v2h-2v2h-2v-5H8v-2h1zm8-5h2v1h2v4h-2v-2h-2z',
    'M8 3h5v1H8zM5 5h3v2H5zM3 8h2v1H3z',
  ],
};

export function hostArt(badge: Badge) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('shape-rendering', 'crispEdges');
  for (const d of sprites[badge]) {
    const path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}
