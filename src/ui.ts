export const isAndroid = /\bAndroid\b/i.test(navigator.userAgent);

// iPadOS can request desktop pages and identify itself as a Mac.
export const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent)
  || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const isMobile = isAndroid || isIOS;
export const usesCommandKey = isIOS || /Mac/.test(navigator.platform);

export function el<T extends HTMLElement = HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`缺少界面元素 ${id}`);
  return element as T;
}

const paths = {
  palette: 'M12 2.5a9.5 9.5 0 1 0 0 19c1.7 0 2.6-1.6 1.6-3-1.4-2-.2-3.8 2.3-3.8h1.8c2.4 0 3.8-1.9 3.8-4.2 0-4.4-4.3-8-9.5-8z M6.6 12.6h.6m.9-4.4h.6m3.5-1.6h.6m3.6 2h.6',
  gear: 'M9.8 2.5h4.4l.5 2.3 2 .9 2.1-1.2 2.5 3.9-1.8 1.6v4l1.8 1.6-2.5 3.9-2.1-1.2-2 .9-.5 2.3H9.8l-.5-2.3-2-.9-2.1 1.2-2.5-3.9L4.5 14v-4L2.7 8.4l2.5-3.9 2.1 1.2 2-.9z M15.4 12a3.4 3.4 0 1 1-6.8 0 3.4 3.4 0 1 1 6.8 0',
  cloud: 'M7 19h10a5 5 0 1 0-.8-9.9A6.6 6.6 0 0 0 3.6 11 4.4 4.4 0 0 0 7 19z',
  database: 'M4 6a8 3.5 0 1 0 16 0 8 3.5 0 1 0-16 0 M4 6v12a8 3.5 0 0 0 16 0V6 M4 12a8 3.5 0 0 0 16 0',
  layers: 'M12 2 2 7l10 5 10-5z M2 12l10 5 10-5 M2 17l10 5 10-5',
  globe: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M2 12h20 M12 2C6 8 6 16 12 22 18 16 18 8 12 2Z',
  more: 'M5 12h.1 M12 12h.1 M19 12h.1',
  shield: 'M12 2 4 5v6q0 7 8 11 8-4 8-11V5z M8.5 12l2 2 5-5',
  help: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M9 9a3 3 0 1 1 4 2.8q-1 .4-1 2 M12 17h.1',
  settings: 'M4 6h4m4 0h8M4 12h10m4 0h2M4 18h2m4 0h10 M12 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0 M18 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0 M10 18a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  servers: 'M5 3.5h14q1.5 0 1.5 1.5v3q0 1.5-1.5 1.5H5q-1.5 0-1.5-1.5V5q0-1.5 1.5-1.5z M5 14.5h14q1.5 0 1.5 1.5v3q0 1.5-1.5 1.5H5q-1.5 0-1.5-1.5v-3q0-1.5 1.5-1.5z M7 6.5h.2 M7 17.5h.2',
  'chevron-right': 'M9 5l7 7-7 7', 'chevron-down': 'M5 9l7 7 7-7',
  prompt: 'M3 5.5l6.5 6.5L3 18.5 M12 18.5h9',
  terminal: 'M5 4h14q3 0 3 3v10q0 3-3 3H5q-3 0-3-3V7q0-3 3-3z M6.5 9l3 3-3 3 M12.5 15h5',
  workspace: 'M3 4h7v7H3z M14 4h7v7h-7z M3 15h7v5H3z M14 15h7v5h-7z',
  desktop: 'M3 4h18v13H3z M12 17v3 M8 21h8',
  keyboard: 'M2 5h20v14H2z M5 9h1 M9 9h1 M13 9h1 M17 9h1 M5 12h1 M9 12h1 M13 12h1 M17 12h1 M8 15h8',
  plus: 'M12 5v14 M5 12h14', search: 'M16.5 16.5l4.5 4.5 M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0',
  star: 'M12 3l2.8 5.7 6.3.9-4.6 4.5 1.1 6.3-5.6-3-5.6 3 1.1-6.3L3 9.6l6.2-.9z',
  folder: 'M3 8V5h6l2 2h10v12H3z',
  sort: 'M7 20V4M3 8l4-4 4 4M17 4v16m-4-4 4 4 4-4', 'arrow-right': 'M4 12h15 M13 6l6 6-6 6',
  'arrow-up-right': 'M5 19L19 5 M6 5h13v13',
  key: 'M14 4a5 5 0 1 1-3.6 8.5L4 19v2H2v-5l7.2-7.2A5 5 0 0 1 14 4z M15.5 7.5h.1',
  fingerprint: 'M3 11a9 9 0 0 1 18 0 M5.5 17c1.8-2.2 1.5-4 1.5-6a5 5 0 1 1 10 0c0 3.8 1.3 5.3 3 6 M8 20c2.4-3 2.4-6.2 2.4-9a1.6 1.6 0 0 1 3.2 0c0 3.9.4 7 3.4 9.5 M12 18.5l-.8 2.5',
  edit: 'M14 5l5 5 M4 20l5-1 12-12-5-5L4 14z',
  trash: 'M4 6h16 M9 6V3h6v3 M6 6l1 15h10l1-15 M10 10v7 M14 10v7',
  x: 'M6 6l12 12 M18 6L6 18'
};
type Icon = keyof typeof paths;
export function icon(name: Icon): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'icon');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', paths[name]);
  svg.append(path);
  return svg;
}
export function installIcons() {
  document.querySelectorAll<HTMLElement>('[data-icon]').forEach(node => {
    node.replaceWith(icon(node.dataset.icon as Icon));
  });
}
export function button(text: string, style: string, action: () => void, glyph?: Icon): HTMLButtonElement {
  const result = document.createElement('button');
  result.type = 'button';
  result.className = style;
  if (glyph) result.append(icon(glyph));
  if (text) result.append(text);
  result.addEventListener('click', action);
  return result;
}
export function iconButton(label: string, glyph: Icon, action: () => void) {
  const result = button('', 'icon-btn', action, glyph);
  result.title = label;
  result.setAttribute('aria-label', label);
  return result;
}
export const badges = { servers: '服务器', terminal: '终端', cloud: '云主机', database: '数据库', layers: '集群', globe: '网络' };
export type Badge = keyof typeof badges;
export interface HostInput {
  badge: Badge;
  name: string;
  address: string;
  username: string;
  port: number;
  identityFile: string | null;
  group: string | null;
}
export interface Host extends HostInput { id: string; favorite: boolean }

export function addressWithPort(host: Host): string {
  const address = host.address.includes(':') && !host.address.startsWith('[') ? `[${host.address}]` : host.address;
  return `${address}:${host.port}`;
}
export function endpoint(host: Host): string {
  return `${host.username}@${addressWithPort(host)}`;
}
export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
