/** What a canvas shows: a point of the map is on the screen at `point * z + (x, y)`. */
export interface Camera { x: number; y: number; z: number }
export interface Box { x: number; y: number; w: number; h: number }
interface Size { w: number; h: number }

const NEAREST = 2.5;
const FARTHEST = 0.06;
/** How much of the map stays in sight, so that it cannot be lost. */
const KEEP = 90;

export const limitZoom = (z: number): number => Math.min(NEAREST, Math.max(FARTHEST, z));

/** Zoom so that what is under the point stays under it. */
export function zoomAt(c: Camera, x: number, y: number, z: number): Camera {
  const to = limitZoom(z);
  const k = to / c.z;
  return { x: x - (x - c.x) * k, y: y - (y - c.y) * k, z: to };
}

/** The camera that shows a box in the middle, as large as it fits but no larger than real size. */
export function fit(box: Box, view: Size, pad: number): Camera {
  const z = limitZoom(Math.min(1, (view.w - 2 * pad) / Math.max(1, box.w), (view.h - 2 * pad) / Math.max(1, box.h)));
  return centered(box, view, z);
}

export const centered = (box: Box, view: Size, z: number): Camera => ({ x: view.w / 2 - (box.x + box.w / 2) * z, y: view.h / 2 - (box.y + box.h / 2) * z, z });

/** Keep a part of the map in sight. */
export function hold(c: Camera, map: Size, view: Size): Camera {
  const axis = (at: number, long: number, room: number): number => Math.min(room - Math.min(KEEP, long, room), Math.max(Math.min(KEEP, long, room) - long, at));
  return { x: axis(c.x, map.w * c.z, view.w), y: axis(c.y, map.h * c.z, view.h), z: c.z };
}

/** Between two cameras, with the zoom changing evenly to the eye. */
export function between(a: Camera, b: Camera, t: number): Camera {
  if (t >= 1) return b;
  const z = a.z * (b.z / a.z) ** t;
  // The same point stays fixed for the whole way, which a straight line for x and y would not give.
  const k = Math.abs(b.z - a.z) < 1e-6 ? t : (z - a.z) / (b.z - a.z);
  return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, z };
}

export type Side = "right" | "left" | "below" | "above";
const APART = 12;
const within = (at: number, least: number, most: number): number => Math.max(least, Math.min(at, most));

/** A place for a card next to `spot` and inside `room`, on the side it had if that still has space. Null when no side has. */
export function beside(spot: Box, card: Size, room: Box, had?: Side): { x: number; y: number; side: Side } | null {
  const [right, bottom] = [room.x + room.w, room.y + room.h];
  const at: Record<Side, { x: number; y: number }> = {
    right: { x: Math.max(room.x, spot.x + spot.w + APART), y: within(spot.y, room.y, bottom - card.h) },
    left: { x: Math.min(right - card.w, spot.x - APART - card.w), y: within(spot.y, room.y, bottom - card.h) },
    below: { x: within(spot.x, room.x, right - card.w), y: Math.max(room.y, spot.y + spot.h + APART) },
    above: { x: within(spot.x, room.x, right - card.w), y: Math.min(bottom - card.h, spot.y - APART - card.h) },
  };
  const fits = (s: Side): boolean => at[s].x >= room.x && at[s].x + card.w <= right && at[s].y >= room.y && at[s].y + card.h <= bottom;
  const side = [...(had ? [had] : []), "right" as const, "left" as const, "below" as const, "above" as const].find(fits);
  return side ? { ...at[side], side } : null;
}

/** The part of a box inside another. Null when they do not meet. */
export function overlap(a: Box, b: Box): Box | null {
  const [x, y] = [Math.max(a.x, b.x), Math.max(a.y, b.y)];
  const [w, h] = [Math.min(a.x + a.w, b.x + b.w) - x, Math.min(a.y + a.h, b.y + b.h) - y];
  return w > 0 && h > 0 ? { x, y, w, h } : null;
}
