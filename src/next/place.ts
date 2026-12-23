export interface Place { top: number; height: number; scroll: number }

/**
 * Where an opened list goes: its chosen row exactly over the button, so that nothing moves under
 * the pointer. A list too long for the window is cut at the edge and scrolls. It leaves the button
 * only when that would leave too few rows to see.
 */
export function place(button: { top: number; height: number }, chosen: number, count: number, screen: number, pad = 4, edge = 8): Place {
  const row = button.height;
  const whole = count * row + 2 * pad;
  const top = button.top - pad - chosen * row;
  const from = Math.max(top, edge);
  const to = Math.min(top + whole, screen - edge);
  const least = Math.min(whole, 3 * row, screen - 2 * edge);
  if (to - from >= least) return { top: from, height: to - from, scroll: from - top };
  const at = Math.max(edge, Math.min(from, screen - edge - least));
  return { top: at, height: least, scroll: Math.max(0, Math.min(whole - least, chosen * row + pad - (least - row) / 2)) };
}
