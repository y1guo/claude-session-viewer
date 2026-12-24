import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode, type RefObject } from "react";
import { between, centered, fit, hold, limitZoom, zoomAt, type Box, type Camera } from "./camera.js";
import { calm } from "./route.js";

export const EDGE = 28;
/** The width of the time marks at the left, which the map begins beside. */
export const MARKS = 100;
/** Below this zoom, boxes are too small for names. */
const FAR = 0.42;
/** The bar at the lower edge, which the whole picture must not lie under. */
export const BAR = 50;
const STEP = 1.35;
const MINI = { w: 190, h: 124 };
/** Pointer travel that makes a press a drag. */
const SLIP = 4;

export interface Canvas {
  view: RefObject<HTMLDivElement>;
  world: RefObject<HTMLDivElement>;
  now: () => Camera;
  /** What moves the camera on the user's behalf. */
  whole: () => void;
  start: () => void;
  look: (box: Box, z: number) => void;
  /** Whether nothing has moved for a moment. */
  still: () => boolean;
  /** Move only as far as needed to have the box in sight. */
  show: (box: Box) => void;
  center: (x: number, y: number) => void;
  zoom: (z: number) => void;
  /** Put another camera in place at once, without a visible movement. */
  swap: (c: Camera) => void;
  onPaint: (f: (c: Camera, view: { w: number; h: number }) => void) => () => void;
}

/**
 * A surface that is moved and zoomed as in a drawing program. The camera lives outside React, so
 * that a movement changes one transform and renders nothing. It moves only when the user asks.
 */
export function useCanvas(size: { w: number; h: number }, first: () => Camera | Box | null): Canvas {
  const view = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const map = useRef(size);
  map.current = size;
  const canvas = useMemo(() => {
    let cam: Camera = { x: 0, y: 0, z: 1 };
    let frame = 0;
    let flight = 0;
    let moved = -Infinity;
    const room = { w: 0, h: 0 };
    const listeners = new Set<Parameters<Canvas["onPaint"]>[0]>();
    const paint = (): void => {
      frame = 0;
      moved = performance.now();
      const el = world.current;
      if (!el) return;
      el.style.transform = `translate(${cam.x}px, ${cam.y}px) scale(${cam.z})`;
      // The dots of the paper move and grow with it; when they get too close, every second one goes.
      const paper = view.current!.style;
      const gap = 22 * cam.z * 2 ** Math.max(0, Math.ceil(Math.log2(16 / (22 * cam.z))));
      paper.backgroundSize = `${gap}px ${gap}px`;
      paper.backgroundPosition = `${cam.x}px ${cam.y}px`;
      // What the names show, and how large they are in the map to keep their size on the screen.
      const level = cam.z < FAR ? "far" : cam.z < 0.72 ? "mid" : "near";
      if (el.dataset.level !== level) el.dataset.level = level;
      // In small steps, because every change of it lays out the text again.
      const k = (1.1 ** Math.round(Math.log(1 / cam.z) / Math.log(1.1))).toFixed(3);
      if (el.style.getPropertyValue("--k") !== k) el.style.setProperty("--k", k);
      for (const l of listeners) l(cam, room);
      // An open tooltip closes when what it belongs to is scrolled.
      view.current?.dispatchEvent(new Event("scroll"));
    };
    const set = (c: Camera): void => {
      cam = hold(c, map.current, room);
      frame ||= requestAnimationFrame(paint);
    };
    const stop = (): void => cancelAnimationFrame(flight);
    const fly = (to: Camera): void => {
      stop();
      const from = cam;
      const end = hold(to, map.current, room);
      if (calm.matches || document.hidden) return set(end);
      const began = performance.now();
      const step = (t: number): void => {
        const part = Math.min(1, Math.max(0, (t - began) / 380));
        set(between(from, end, 1 - (1 - part) ** 3));
        if (part < 1) flight = requestAnimationFrame(step);
      };
      flight = requestAnimationFrame(step);
    };
    const fitted = (names: number): Camera => ({ ...fit({ x: 0, y: 0, ...map.current }, { w: room.w - MARKS - names, h: room.h - BAR }, EDGE), x: EDGE + MARKS });
    // From afar the names stand at the right of the map, and need room there.
    const whole = (): Camera => { const all = fitted(0); return all.z < FAR ? fitted(Math.min(300, room.w * 0.3)) : all; };
    return {
      room,
      stop,
      set,
      paint,
      wholeCamera: (): Camera => {
        // All of it if that can be read, or else its newest part over the full width, with names.
        const all = whole();
        const z = Math.max(FAR + 0.04, Math.min(1, (room.w - MARKS - 2 * EDGE) / Math.max(1, map.current.w)));
        return all.z >= Math.min(z, FAR) ? all : { x: EDGE + MARKS, y: EDGE, z };
      },
      by: (dx: number, dy: number) => { stop(); set({ ...cam, x: cam.x + dx, y: cam.y + dy }); },
      zoomTo: (x: number, y: number, z: number) => { stop(); set(zoomAt(cam, x, y, z)); },
      api: {
        view, world,
        now: () => cam,
        whole: () => fly(whole()),
        start: () => fly({ x: EDGE + MARKS, y: EDGE, z: 1 }),
        look: (box: Box, z: number) => fly(centered(box, room, z)),
        still: () => performance.now() - moved > 120,
        show: (box: Box) => {
          const axis = (at: number, long: number, wide: number, least = EDGE): number => (at < least ? least - at : at + long > wide - EDGE ? Math.max(least - at, wide - EDGE - at - long) : 0);
          const [dx, dy] = [axis(cam.x + box.x * cam.z, box.w * cam.z, room.w, MARKS + EDGE), axis(cam.y + box.y * cam.z, box.h * cam.z, room.h - BAR)];
          if (dx || dy) fly({ ...cam, x: cam.x + dx, y: cam.y + dy });
        },
        center: (x: number, y: number) => { stop(); set({ x: room.w / 2 - x * cam.z, y: room.h / 2 - y * cam.z, z: cam.z }); },
        zoom: (z: number) => fly(zoomAt(cam, room.w / 2, room.h / 2, z)),
        swap: (c: Camera) => { stop(); set(c); cancelAnimationFrame(frame); paint(); },
        onPaint: (f) => {
          listeners.add(f);
          f(cam, room);
          return () => listeners.delete(f);
        },
      } satisfies Canvas,
    };
  }, []);

  const begin = useRef(first);
  useLayoutEffect(() => {
    const el = view.current!;
    const { room, set, by, zoomTo, api, wholeCamera } = canvas;
    const measure = (): void => {
      const [w, h] = [el.clientWidth, el.clientHeight];
      if (!w || (w === room.w && h === room.h)) return;
      const c = api.now();
      const known = room.w > 0;
      const shift = [(w - room.w) / 2, (h - room.h) / 2] as const;
      Object.assign(room, { w, h });
      if (known) return set({ ...c, x: c.x + shift[0], y: c.y + shift[1] });
      const given = begin.current();
      api.swap(!given ? wholeCamera() : "z" in given ? given : centered(given, room, 1));
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);

    const at = (e: { clientX: number; clientY: number }): [number, number] => {
      const r = el.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top];
    };
    // As in drawing programs on a Mac: two fingers move, a pinch or ⌘ with the wheel zooms. Browsers report a pinch as the wheel with Ctrl.
    const wheel = (e: WheelEvent): void => {
      if (!e.ctrlKey && !e.metaKey && (e.target as Element).closest("[data-scrolls]")) return;
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : 1;
      if (e.ctrlKey || e.metaKey) zoomTo(...at(e), api.now().z * Math.exp(-Math.max(-40, Math.min(40, e.deltaY * unit)) * (e.ctrlKey ? 0.012 : 0.006)));
      else if (e.shiftKey && !e.deltaX) by(-e.deltaY * unit, 0);
      else by(-e.deltaX * unit, -e.deltaY * unit);
    };
    // Safari has events of its own for a pinch.
    let grip = 1;
    const pinch = (e: Event): void => {
      e.preventDefault();
      const g = e as Event & { scale: number; clientX: number; clientY: number };
      if (e.type === "gesturestart") grip = api.now().z;
      else if (matchMedia("(pointer: fine)").matches) zoomTo(...at(g), grip * g.scale);
    };
    // A focused link is brought into sight by the camera, never by scrolling the box.
    const unscroll = (): void => {
      if (el.scrollLeft || el.scrollTop) el.scrollTo(0, 0);
    };
    el.addEventListener("wheel", wheel, { passive: false });
    el.addEventListener("gesturestart", pinch);
    el.addEventListener("gesturechange", pinch);
    el.addEventListener("scroll", unscroll);
    return () => {
      canvas.stop();
      watch.disconnect();
      el.removeEventListener("wheel", wheel);
      el.removeEventListener("gesturestart", pinch);
      el.removeEventListener("gesturechange", pinch);
      el.removeEventListener("scroll", unscroll);
    };
  }, [canvas]);

  // Dragging: with one finger or the mouse the map moves, with two fingers it also zooms.
  const hands = useRef(new Map<number, { x: number; y: number }>());
  const slid = useRef({ far: false, x: 0, y: 0 });
  useEffect(() => {
    const el = view.current!;
    const down = (e: globalThis.PointerEvent): void => {
      // With Ctrl it opens a menu on a Mac, and its end is never reported.
      if ((e.target as Element).closest("[data-tool]") || e.button > 1 || e.ctrlKey) return;
      if (e.button === 1) e.preventDefault();
      canvas.stop();
      if (!hands.current.size) slid.current = { far: false, x: e.clientX, y: e.clientY };
      hands.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    };
    const move = (e: globalThis.PointerEvent): void => {
      const hand = hands.current.get(e.pointerId);
      if (!hand) return;
      if (e.pointerType === "mouse" && !e.buttons) return up(e);
      const others = [...hands.current].filter(([id]) => id !== e.pointerId).map(([, p]) => p);
      if (!slid.current.far) {
        if (!others.length && Math.hypot(e.clientX - slid.current.x, e.clientY - slid.current.y) < SLIP) return;
        slid.current.far = true;
        el.dataset.drag = "";
      }
      // From here on, so that a press that does not move stays a click.
      if (!el.hasPointerCapture(e.pointerId)) el.setPointerCapture(e.pointerId);
      const other = others[0];
      if (!other) canvas.by(e.clientX - hand.x, e.clientY - hand.y);
      else {
        const r = el.getBoundingClientRect();
        const mid = (p: { x: number; y: number }): [number, number] => [(p.x + other.x) / 2 - r.left, (p.y + other.y) / 2 - r.top];
        const [was, is] = [mid(hand), mid({ x: e.clientX, y: e.clientY })];
        canvas.by(is[0] - was[0], is[1] - was[1]);
        canvas.zoomTo(...is, (canvas.api.now().z * Math.hypot(e.clientX - other.x, e.clientY - other.y)) / Math.max(1, Math.hypot(hand.x - other.x, hand.y - other.y)));
      }
      hands.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    };
    const up = (e: globalThis.PointerEvent): void => {
      hands.current.delete(e.pointerId);
      if (!hands.current.size) delete el.dataset.drag;
    };
    const click = (e: globalThis.MouseEvent): void => {
      if (!slid.current.far || (e.target as Element).closest("[data-tool]") || !e.detail) return;
      e.preventDefault();
      e.stopPropagation();
    };
    const no = (e: Event): void => e.preventDefault();
    el.addEventListener("pointerdown", down);
    el.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    el.addEventListener("click", click, true);
    el.addEventListener("dragstart", no);
    return () => {
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      el.removeEventListener("click", click, true);
      el.removeEventListener("dragstart", no);
    };
  }, [canvas]);

  // Wherever the focus is on the page, except where a key has a meaning of its own.
  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      const from = e.target as Element;
      if (!ownKey(e)) return;
      const { api, by } = canvas;
      const far = e.shiftKey ? 240 : 80;
      const moves: Record<string, () => void> = {
        ArrowLeft: () => by(far, 0), ArrowRight: () => by(-far, 0), ArrowUp: () => by(0, far), ArrowDown: () => by(0, -far), Home: api.start,
      };
      const zooms: Record<string, () => void> = {
        "+": () => api.zoom(api.now().z * STEP), "=": () => api.zoom(api.now().z * STEP), "-": () => api.zoom(api.now().z / STEP), 0: () => api.zoom(1), 1: api.whole,
      };
      const run = zooms[e.key] ?? (from.closest("[data-scrolls]") ? undefined : moves[e.key]);
      if (!run) return;
      e.preventDefault();
      run();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [canvas]);

  return canvas.api;
}

const Icon = ({ children }: { children: ReactNode }): JSX.Element => <svg viewBox="0 0 18 18" aria-hidden="true">{children}</svg>;

/** The controls at the lower edge. `chosen` centers what is selected, and is null when nothing is. */
export function CanvasBar({ canvas, chosen }: { canvas: Canvas; chosen: (() => void) | null }): JSX.Element {
  const [zoom, setZoom] = useState(100);
  useEffect(() => canvas.onPaint((c) => setZoom(Math.round(c.z * 100))), [canvas]);
  const z = zoom / 100;
  return (
    <div className="canvasbar" data-tool="" role="group" aria-label="View of the map">
      <button className="btn" aria-label="Zoom out" data-tip={"Zoom out\nKey −"} disabled={limitZoom(z / 1.01) >= z} onClick={() => canvas.zoom(canvas.now().z / STEP)}><Icon><path d="M4 9h10" /></Icon></button>
      <button className="btn num" aria-label={`Zoom is ${zoom}%. Set it to 100%`} data-tip={"Real size\nKey 0"} onClick={() => canvas.zoom(1)}>{`${zoom}%`}</button>
      <button className="btn" aria-label="Zoom in" data-tip={"Zoom in\nKey +. A pinch or ⌘ with scrolling zooms where the pointer is."} disabled={limitZoom(z * 1.01) <= z} onClick={() => canvas.zoom(canvas.now().z * STEP)}><Icon><path d="M4 9h10M9 4v10" /></Icon></button>
      <i aria-hidden="true" />
      <button className="btn" aria-label="Fit all" data-tip={"The whole map\nKey 1"} onClick={canvas.whole}><Icon><path d="M3 6.500V3h3.500M11.500 3H15v3.500M15 11.500V15h-3.500M6.500 15H3v-3.500" /></Icon><span>Fit all</span></button>
      <button className="btn" aria-label="Start" data-tip={"Back to the newest family, at the upper left\nHome key"} onClick={canvas.start}><Icon><path d="M4 14V4h10M4 4l9 9" /></Icon><span>Start</span></button>
      <button className="btn" aria-label="Selected" data-tip={"Center what is selected\nKey 2"} disabled={!chosen} onClick={() => chosen?.()}><Icon><circle cx="9" cy="9" r="4" /><path d="M9 2v3M9 13v3M2 9h3M13 9h3" /></Icon><span>Selected</span></button>
    </div>
  );
}

/** A small picture of everything, with a frame around what is in sight. Drag the frame, or press anywhere. */
export function MiniMap({ canvas, size, children }: { canvas: Canvas; size: { w: number; h: number }; children: ReactNode }): JSX.Element {
  const box = useRef<SVGSVGElement>(null);
  const frame = useRef<SVGRectElement>(null);
  const scale = Math.min(MINI.w / size.w, MINI.h / size.h);
  useEffect(() => canvas.onPaint((c, room) => {
    const [x, y] = [Math.max(0, -c.x / c.z), Math.max(0, -c.y / c.z)];
    const [r, b] = [Math.min(size.w, (room.w - c.x) / c.z), Math.min(size.h, (room.h - c.y) / c.z)];
    for (const [k, v] of Object.entries({ x, y, width: Math.max(0, r - x), height: Math.max(0, b - y) })) frame.current?.setAttribute(k, String(v));
    // Of no use while everything is in sight, and then it would only cover a corner.
    box.current?.classList.toggle("needless", x <= 0 && y <= 0 && r >= size.w && b >= size.h);
  }), [canvas, size.w, size.h]);
  const grab = useRef<[number, number] | null>(null);
  const point = (e: PointerEvent): [number, number] => {
    const r = box.current!.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * size.w, ((e.clientY - r.top) / r.height) * size.h];
  };
  const middle = (): [number, number] => {
    const c = canvas.now();
    return [(canvas.view.current!.clientWidth / 2 - c.x) / c.z, (canvas.view.current!.clientHeight / 2 - c.y) / c.z];
  };
  return (
    <svg
      ref={box} className="minimap" data-tool="" width={size.w * scale} height={size.h * scale} viewBox={`0 0 ${size.w} ${size.h}`} preserveAspectRatio="none" aria-hidden="true"
      onPointerDown={(e) => {
        if (e.button || e.ctrlKey) return;
        const [x, y] = point(e);
        const inside = (e.target as Element) === frame.current;
        const m = middle();
        grab.current = inside ? [m[0] - x, m[1] - y] : [0, 0];
        e.currentTarget.setPointerCapture(e.pointerId);
        if (!inside) canvas.center(x, y);
      }}
      onPointerMove={(e) => {
        if (!e.buttons) grab.current = null;
        if (!grab.current) return;
        const [x, y] = point(e);
        canvas.center(x + grab.current[0], y + grab.current[1]);
      }}
      onPointerUp={() => { grab.current = null; }}
      onPointerCancel={() => { grab.current = null; }}
    >
      {children}
      <rect ref={frame} className="frame" />
    </svg>
  );
}

/** Whether a key is meant for the map, and not for a field, a dialog or the browser. */
export const ownKey = (e: KeyboardEvent): boolean => !e.metaKey && !e.ctrlKey && !e.altKey && !e.defaultPrevented && !document.querySelector("dialog[open]") && !(e.target as Element).closest("input, textarea, select, [role=combobox], [role=listbox]");

/** Whether a press on a link should be left to the browser, which opens a tab or a window. */
export const forBrowser = (e: MouseEvent): boolean => e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0;
