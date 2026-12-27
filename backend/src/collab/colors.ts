/** Cursor / avatar colours; chosen from the user id so they are stable across sessions */
const COLORS = [
  '#e11d48',
  '#2563eb',
  '#16a34a',
  '#d97706',
  '#7c3aed',
  '#0891b2',
  '#db2777',
  '#65a30d',
  '#ea580c',
  '#4f46e5',
];

export function userColor(id: string) {
  let h = 0;

  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;

  return COLORS[h % COLORS.length];
}
