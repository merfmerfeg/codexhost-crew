const line = {
  crew: '<circle cx="8" cy="8" r="2"/><circle cx="8" cy="2.6" r="1.2"/><circle cx="3" cy="11.4" r="1.2"/><circle cx="13" cy="11.4" r="1.2"/><path d="M8 3.8V6M4.1 10.8l2.2-1.5M11.9 10.8 9.7 9.3"/>',
  researcher: '<circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/>',
  architect: '<rect x="2" y="2" width="12" height="12" rx="1.5"/><path d="M2 6.5h12M6.5 6.5V14"/>',
  developer: '<path d="M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5"/>',
  reviewer: '<path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Z"/><circle cx="8" cy="8" r="2"/>',
  tester: '<path d="M6 2h4M6.8 2v4.2L3 12.6a1 1 0 0 0 .9 1.4h8.2a1 1 0 0 0 .9-1.4L9.2 6.2V2M4.6 10h6.8"/>',
  user: '<circle cx="8" cy="5" r="2.4"/><path d="M3.6 13a4.4 4.4 0 0 1 8.8 0"/>',
  down: '<path d="m4 6 4 4 4-4"/>',
  up: '<path d="m4 10 4-4 4 4"/>',
  close: '<path d="m4 4 8 8m0-8-8 8"/>',
  plus: '<path d="M8 3v10M3 8h10"/>',
  attach: '<path d="m13 7.5-5 5a3 3 0 0 1-4.3-4.3l5.6-5.6a2 2 0 0 1 2.8 2.8L6.6 10.9a1 1 0 0 1-1.4-1.4l4.6-4.6"/>',
  file: '<path d="M4 2h5l3 3v9H4zM9 2v3h3"/>',
  grip: '<path d="M6 4h.01m4 0h.01M6 8h.01m4 0h.01m-4 4h.01m4 0h.01"/>',
  strip: '<rect x="2" y="2.5" width="12" height="11" rx="2"/><path d="M2 6.5h12"/>',
  more: '<circle cx="3.5" cy="8" r=".6"/><circle cx="8" cy="8" r=".6"/><circle cx="12.5" cy="8" r=".6"/>',
  edit: '<path d="M10.8 2.6a1.6 1.6 0 0 1 2.3 2.3L5.6 12.4l-3.1 1.1 1.1-3.1z"/><path d="m9.6 3.8 2.6 2.6"/>',
  back: '<path d="M13 8H3m4-4L3 8l4 4"/>',
  shield: '<path d="M8 1.8 13 3.6v4.1c0 3.1-2.1 5.4-5 6.5-2.9-1.1-5-3.4-5-6.5V3.6z"/><path d="m5.9 8 1.5 1.5 2.8-2.9"/>',
  bug: '<rect x="5" y="5.5" width="6" height="8" rx="3"/><path d="M6 5.6a2 2 0 0 1 4 0M8 8.5v5M5 8.5H2.5M13.5 8.5H11M5 11.5H3M13 11.5h-2M5.4 6.4 3.6 4.8M10.6 6.4l1.8-1.6"/>',
  rocket: '<path d="M13.8 2.2c-3.2-.2-6 1.4-7.6 4.6L5 9l2 2 2.2-1.2c3.2-1.6 4.8-4.4 4.6-7.6z"/><circle cx="10.2" cy="5.8" r="1.1"/><path d="M5 9 2.8 8.6l1.8-2.2M7 11l.4 2.2 2.2-1.8M3.4 12.6c.2-1.1.8-1.8 1.7-2.1"/>',
  book: '<path d="M2.5 3.2c1.9-.6 3.8-.4 5.5.8v9.5c-1.7-1.2-3.6-1.4-5.5-.8zM13.5 3.2c-1.9-.6-3.8-.4-5.5.8v9.5c1.7-1.2 3.6-1.4 5.5-.8z"/>',
  pen: '<path d="M3 13.5c2.4 0 3.2-1 4.4-2.6L12.8 3.3a1.1 1.1 0 0 0-1.6-1.6L4.6 7.6C3 8.8 2.5 9.8 2.5 13z"/><path d="m9.8 3.2 2.6 2.6"/>',
  palette: '<path d="M8 2a6 6 0 1 0 0 12c1 0 1.4-.6 1.1-1.4-.4-1 .2-1.8 1.2-1.8H12a2 2 0 0 0 2-2C14 4.7 11.3 2 8 2z"/><circle cx="5" cy="7.6" r=".9" fill="currentColor" stroke="none"/><circle cx="7.3" cy="4.9" r=".9" fill="currentColor" stroke="none"/><circle cx="10.5" cy="5.5" r=".9" fill="currentColor" stroke="none"/>',
  chart: '<path d="M2.5 13.5h11M4.5 13.5V9M8 13.5V4M11.5 13.5V6.8"/>',
  database: '<ellipse cx="8" cy="4" rx="5" ry="2"/><path d="M3 4v8c0 1.1 2.2 2 5 2s5-.9 5-2V4M3 8c0 1.1 2.2 2 5 2s5-.9 5-2"/>',
  server: '<rect x="2.5" y="2.5" width="11" height="4.5" rx="1"/><rect x="2.5" y="9" width="11" height="4.5" rx="1"/><path d="M5 4.75h.1M5 11.25h.1M8 4.75h3M8 11.25h3"/>',
  cloud: '<path d="M4.6 12.5a3 3 0 0 1-.5-6 4 4 0 0 1 7.7-.9 3.4 3.4 0 0 1-.2 6.9z"/>',
  terminal: '<rect x="1.8" y="2.8" width="12.4" height="10.4" rx="1.5"/><path d="m4.5 6.3 2 1.9-2 1.9M8 10.3h3.5"/>',
  branch: '<circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="4.5" r="1.5"/><path d="M4.5 5v6M11.5 6c0 3-2.4 4-6.4 5.2"/>',
  puzzle: '<path d="M2.5 5.5h2.6a1.6 1.6 0 1 1 3.2 0h2.6v2.6a1.6 1.6 0 1 1 0 3.2v2.2H8.3a1.6 1.6 0 1 0-3.2 0H2.5z"/>',
  lightning: '<path d="M9 1.8 3.5 9H8l-1 5.2L12.5 7H8z"/>',
  wrench: '<path d="M13.6 4.4a3.3 3.3 0 0 1-4.4 3.9l-4.9 4.9a1.3 1.3 0 0 1-1.8-1.8l4.9-4.9a3.3 3.3 0 0 1 3.9-4.4L9.2 4.2l.4 1.9 1.9.4z"/>',
  lock: '<rect x="3" y="7" width="10" height="7" rx="1.5"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2M8 9.8v1.4"/>',
  globe: '<circle cx="8" cy="8" r="6"/><path d="M2 8h12M8 2c1.7 1.8 2.5 3.8 2.5 6S9.7 12.2 8 14C6.3 12.2 5.5 10.2 5.5 8S6.3 3.8 8 2z"/>',
  phone: '<rect x="4.5" y="1.8" width="7" height="12.4" rx="1.5"/><path d="M7.2 12h1.6"/>',
  accessibility: '<circle cx="8" cy="8" r="6.2"/><circle cx="8" cy="5" r=".9" fill="currentColor" stroke="none"/><path d="M5 6.8 8 7.4l3-.6M8 7.4v2.2l-1.6 2.6M8 9.6l1.6 2.6"/>',
  broom: '<path d="M13.5 2.5 9.4 6.6"/><path d="M7.6 5.8 10.2 8.4l-.6 1.4-4.5 3.7-3.6-3.6 3.7-4.5z"/><path d="m4.4 9.6 2 2"/>',
  checklist: '<rect x="3" y="2.8" width="10" height="11.4" rx="1.5"/><path d="M6 1.8h4v2H6zM5.5 7.2l.8.8 1.4-1.5M5.5 10.7l.8.8 1.4-1.5M9.2 7.3h1.6M9.2 10.8h1.6"/>',
  target: '<circle cx="8" cy="8" r="6"/><circle cx="8" cy="8" r="3.2"/><circle cx="8" cy="8" r=".9" fill="currentColor" stroke="none"/>',
  layers: '<path d="M8 2 14 5 8 8 2 5z"/><path d="m2 8 6 3 6-3M2 11l6 3 6-3"/>',
  package: '<path d="M8 1.8 13.5 4.6v6.8L8 14.2l-5.5-2.8V4.6z"/><path d="M2.5 4.6 8 7.4l5.5-2.8M8 7.4v6.8M5.2 3.2l5.5 2.8"/>',
  sparkle: '<path d="M7.5 2c.5 2.8 1.2 3.5 4 4-2.8.5-3.5 1.2-4 4-.5-2.8-1.2-3.5-4-4 2.8-.5 3.5-1.2 4-4z"/><path d="M12.3 10.3c.2 1.1.5 1.4 1.5 1.6-1 .2-1.3.5-1.5 1.6-.2-1.1-.5-1.4-1.5-1.6 1-.2 1.3-.5 1.5-1.6z"/>',
};
export const crewRoleIcons = [
  { id: 'researcher', label: 'Magnifier' },
  { id: 'architect', label: 'Blueprint' },
  { id: 'developer', label: 'Code' },
  { id: 'reviewer', label: 'Eye' },
  { id: 'tester', label: 'Flask' },
  { id: 'shield', label: 'Shield' },
  { id: 'bug', label: 'Bug' },
  { id: 'rocket', label: 'Rocket' },
  { id: 'book', label: 'Book' },
  { id: 'pen', label: 'Pen' },
  { id: 'palette', label: 'Palette' },
  { id: 'chart', label: 'Chart' },
  { id: 'database', label: 'Database' },
  { id: 'server', label: 'Server' },
  { id: 'cloud', label: 'Cloud' },
  { id: 'terminal', label: 'Terminal' },
  { id: 'branch', label: 'Branch' },
  { id: 'puzzle', label: 'Puzzle' },
  { id: 'lightning', label: 'Lightning' },
  { id: 'wrench', label: 'Wrench' },
  { id: 'lock', label: 'Lock' },
  { id: 'globe', label: 'Globe' },
  { id: 'phone', label: 'Phone' },
  { id: 'accessibility', label: 'Accessibility' },
  { id: 'broom', label: 'Broom' },
  { id: 'checklist', label: 'Checklist' },
  { id: 'target', label: 'Target' },
  { id: 'layers', label: 'Layers' },
  { id: 'package', label: 'Package' },
  { id: 'sparkle', label: 'Sparkle' },
];
const states = {
  done: '<circle cx="8" cy="8" r="7" fill="var(--crew-done)"/><path d="m5 8.2 2 2 4-4.2" fill="none" stroke="var(--crew-on-status)" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>',
  active: '<circle cx="8" cy="8" r="6.25" fill="none" stroke="var(--crew-progress-active)" stroke-width="1.5"/><circle cx="8" cy="8" r="3" fill="var(--crew-progress-active)"/>',
  queued: '<circle cx="8" cy="8" r="6.25" fill="none" stroke="var(--crew-text-3)" stroke-width="1.5"/>',
  rework: '<circle cx="8" cy="8" r="7" fill="var(--crew-warn)"/><path d="M11 11V9.5A2.5 2.5 0 0 0 8.5 7H5M7 4.8 4.8 7 7 9.2" fill="none" stroke="var(--crew-on-status)" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>',
  waiting: '<circle cx="8" cy="8" r="6.25" fill="none" stroke="var(--crew-warn)" stroke-width="1.5"/><path d="M8 4.8v4m0 2.4h.01" stroke="var(--crew-warn)" stroke-width="1.5" stroke-linecap="round"/>',
  stopped: '<circle cx="8" cy="8" r="7" fill="var(--crew-error)"/><path d="M8 4.8v4m0 2.4h.01" fill="none" stroke="var(--crew-on-status)" stroke-width="1.5" stroke-linecap="round"/>',
};

export function crewIcon(name, size = 16) {
  const decoration = states[name] ? '' : ' fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"';
  return '<svg width="' + size + '" height="' + size + '" viewBox="0 0 16 16" aria-hidden="true"' + decoration + '>'
    + (states[name] ?? line[name] ?? '') + '</svg>';
}

export const html = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[character]));

export function crewHarnessIcon(presentation, pageUrl) {
  const { icon, iconStyle } = presentation ?? {};
  const vector = iconStyle?.vector;
  if (vector?.paths?.length) {
    return '<svg aria-hidden="true" viewBox="' + html(vector.viewBox) + '" fill="' + html(vector.color) + '">'
      + vector.paths.map(({ d, fill, fillRule }) => '<path d="' + html(d) + '"'
        + (fill ? ' fill="' + html(fill) + '"' : '') + (fillRule ? ' fill-rule="' + html(fillRule) + '"' : '') + '/>').join('')
      + '</svg>';
  }
  if (typeof icon === 'string' && icon) {
    if (/^data:image\/(?:png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}$/u.test(icon)) {
      return '<img alt="" src="' + html(icon) + '">';
    }
    const url = URL.parse(icon, pageUrl);
    if (url && ['http:', 'https:'].includes(url.protocol) && url.origin === new URL(pageUrl).origin
      && !url.username && !url.password) {
      return '<img alt="" src="' + html(url.href) + '">';
    }
  }
  return crewIcon('terminal');
}

export function crewMeter(levels, level) {
  const active = levels.indexOf(level);
  return '<span class="cc-meter" aria-hidden="true">' + levels.map((_, index) =>
    '<i style="height:' + (levels.length === 1 ? 14 : Math.round(5 + 9 * index / (levels.length - 1))) + 'px"'
    + (index <= active ? ' class="on"' : '') + '></i>').join('') + '</span>';
}

export function crewLevel(label) {
  const labels = { auto: 'Auto', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high',
    max: 'Max', ultra: 'Ultra', ultracode: 'Ultracode', off: 'Off' };
  return labels[label] ?? label;
}
