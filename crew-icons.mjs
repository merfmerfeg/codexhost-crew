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
};
const states = {
  done: '<circle cx="8" cy="8" r="7" fill="#6CCB5F"/><path d="m5 8.2 2 2 4-4.2" fill="none" stroke="#0B1F08" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>',
  active: '<circle cx="8" cy="8" r="6.25" fill="none" stroke="#60CDFF" stroke-width="1.5"/><circle cx="8" cy="8" r="3" fill="#60CDFF"/>',
  queued: '<circle cx="8" cy="8" r="6.25" fill="none" stroke="#707070" stroke-width="1.5"/>',
  rework: '<circle cx="8" cy="8" r="7" fill="#FCE100"/><path d="M11 11V9.5A2.5 2.5 0 0 0 8.5 7H5M7 4.8 4.8 7 7 9.2" fill="none" stroke="#2A2400" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>',
  waiting: '<circle cx="8" cy="8" r="6.25" fill="none" stroke="#FCE100" stroke-width="1.5"/><path d="M8 4.8v4m0 2.4h.01" stroke="#FCE100" stroke-width="1.5" stroke-linecap="round"/>',
  stopped: '<circle cx="8" cy="8" r="7" fill="#FF99A4"/><path d="M8 4.8v4m0 2.4h.01" stroke="#3B1419" stroke-width="1.5" stroke-linecap="round"/>',
};

export function crewIcon(name, size = 16) {
  const decoration = states[name] ? '' : ' fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"';
  return '<svg width="' + size + '" height="' + size + '" viewBox="0 0 16 16" aria-hidden="true"' + decoration + '>'
    + (states[name] ?? line[name] ?? '') + '</svg>';
}

export const html = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[character]));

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
