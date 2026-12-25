/**
 * Where a list with a field on top goes: the field exactly over the button, and the rows below it,
 * or above it when only that side has the room. It has one fixed side, so that it can get shorter
 * while someone types.
 */
export function placeField(button: { top: number; height: number }, count: number, screen: number, pad = 4, edge = 8): { up: boolean; height: number } {
  const whole = (count + 1) * button.height + 3 * pad;
  const below = screen - edge - (button.top - pad);
  const above = button.top + button.height + pad - edge;
  const up = below < Math.min(whole, (ROOMY + 1) * button.height) && above > below;
  return { up, height: Math.min(whole, up ? above : below) };
}

export interface Place { top: number; height: number; scroll: number }

/** Rows a list must be able to show, if it has that many, before it opens over its button. */
const ROOMY = 8;

/**
 * Where an opened list goes: its chosen row exactly over the button, so that nothing moves under
 * the pointer. Where an edge of the window would squeeze it there, it opens below the button, or
 * above it when only that side has the room, with the chosen row in sight.
 */
export function place(button: { top: number; height: number }, chosen: number, count: number, screen: number, pad = 4, edge = 8): Place {
  const row = button.height;
  const whole = count * row + 2 * pad;
  const top = button.top - pad - chosen * row;
  const from = Math.max(top, edge);
  const to = Math.min(top + whole, screen - edge);
  const roomy = Math.min(whole, ROOMY * row);
  const inside = button.top >= edge && button.top + row <= screen - edge;
  if (inside && to - from >= roomy) return { top: from, height: to - from, scroll: from - top };
  const below = screen - edge - (button.top + row + pad);
  const above = button.top - pad - edge;
  const down = below >= Math.min(roomy, above);
  // A window too low for a few rows on either side: over the button after all, with all there is.
  const beside = Math.max(below, above) >= Math.min(whole, 3 * row);
  const height = Math.min(whole, beside ? (down ? below : above) : screen - 2 * edge);
  const at = !beside ? Math.max(edge, Math.min(from, screen - edge - height)) : down ? button.top + row + pad : button.top - pad - height;
  return { top: at, height, scroll: Math.max(0, Math.min(whole - height, chosen * row + pad - (height - row) / 2)) };
}
