import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

const KEY = "next.sidebar";
const STEP = 16;

/** The width the sidebar was dragged to. The style sheet keeps it from the normal width up to what the page can spare. */
export const savedWidth = (): string => `${Number(localStorage.getItem(KEY)) || 0}px`;

/** The right edge of the sidebar, to drag. Nothing is rendered while it moves. */
export function Edge(): JSX.Element {
  const box = useRef<HTMLDivElement>(null);
  const grip = useRef<number | null>(null);
  const moved = useRef(false);
  const [now, setNow] = useState<number>();
  const width = (): number => box.current!.parentElement!.querySelector("aside")!.getBoundingClientRect().right;
  const set = (to: number): void => box.current!.parentElement!.style.setProperty("--wider", `${Math.round(to)}px`);
  /** Saves the width it really got, so that the next drag starts at the edge. */
  const keep = (): void => {
    const got = Math.round(width());
    set(got);
    localStorage.setItem(KEY, String(got));
    setNow(got);
  };
  const reset = (): void => {
    set(0);
    localStorage.removeItem(KEY);
    setNow(Math.round(width()));
  };
  const down = (e: PointerEvent): void => {
    if (e.button || e.ctrlKey) return;
    e.preventDefault();
    box.current!.setPointerCapture(e.pointerId);
    grip.current = e.clientX - width();
    moved.current = false;
  };
  const move = (e: PointerEvent): void => {
    if (grip.current === null) return;
    moved.current = true;
    set(e.clientX - grip.current);
  };
  const end = (): void => {
    grip.current = null;
    // A press alone does not replace a width chosen in a larger window.
    if (moved.current) keep();
    moved.current = false;
  };
  const key = (e: KeyboardEvent): void => {
    const by = { ArrowLeft: -STEP, ArrowRight: STEP }[e.key];
    if (e.key !== "Home" && !by) return;
    e.preventDefault();
    if (!by) return reset();
    set(width() + by);
    keep();
  };
  return (
    <div
      ref={box} className="edge" role="separator" aria-orientation="vertical" aria-label="Width of the sidebar" aria-valuemin={0} aria-valuemax={window.innerWidth} aria-valuenow={now} tabIndex={0}
      onPointerDown={down} onPointerMove={move} onLostPointerCapture={end}
      onDoubleClick={reset} onKeyDown={key} onFocus={() => setNow(Math.round(width()))}
    />
  );
}
