import { useEffect, useLayoutEffect, useRef, useState } from "react";

const DELAY = 350;
const EDGE = 8;

/**
 * The tooltip of every element with `data-tip`. The first one waits a moment, so that crossing the
 * page shows none; after that the next one is there at once. In a tip of two lines the first is
 * its title. A popover, so that it also lies above an open dialog.
 */
export function Tips(): JSX.Element {
  const box = useRef<HTMLDivElement>(null);
  const [on, setOn] = useState<{ of: Element; text: string } | null>(null);
  useEffect(() => {
    let timer: number | undefined;
    let of: Element | null = null;
    let left = 0;
    const show = (next: Element | null, wait: number): void => {
      if (next === of) return;
      window.clearTimeout(timer);
      if (of) left = Date.now();
      of = next;
      const text = next?.getAttribute("data-tip");
      setOn((now) => {
        if (now) left = Date.now();
        return null;
      });
      if (next && text) timer = window.setTimeout(() => next.isConnected && setOn({ of: next, text }), wait);
    };
    const over = (e: PointerEvent): void => {
      if (e.pointerType !== "mouse") return;
      const next = (e.target as Element).closest?.("[data-tip]") ?? null;
      show(next, box.current?.matches(":popover-open") || Date.now() - left < 120 ? 0 : DELAY);
    };
    const focus = (e: FocusEvent): void => {
      const el = e.target as Element;
      if (!el.matches(":focus-visible")) return;
      of = null;
      show(el.closest("[data-tip]"), 0);
    };
    const hide = (): void => show(null, 0);
    /** Gone until the pointer comes to another element. */
    const dismiss = (): void => {
      window.clearTimeout(timer);
      setOn(null);
    };
    const key = (e: KeyboardEvent): void => {
      if (e.key === "Escape" || e.key === "Enter") dismiss();
    };
    document.addEventListener("pointerover", over);
    document.addEventListener("focusin", focus);
    document.addEventListener("focusout", dismiss);
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", key);
    document.documentElement.addEventListener("pointerleave", hide);
    window.addEventListener("scroll", dismiss, true);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("pointerover", over);
      document.removeEventListener("focusin", focus);
      document.removeEventListener("focusout", dismiss);
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", key);
      document.documentElement.removeEventListener("pointerleave", hide);
      window.removeEventListener("scroll", dismiss, true);
    };
  }, []);

  useLayoutEffect(() => {
    const tip = box.current!;
    if (!on) return;
    tip.showPopover();
    const a = on.of.getBoundingClientRect();
    const { width, height } = tip.getBoundingClientRect();
    const beside = on.of.closest(".nearby") !== null;
    const below = a.bottom + EDGE + height <= innerHeight - EDGE;
    const x = beside ? a.right + EDGE : a.left + a.width / 2 - width / 2;
    const y = beside ? a.top : below ? a.bottom + EDGE : a.top - EDGE - height;
    tip.style.left = `${Math.max(EDGE, Math.min(document.documentElement.clientWidth - width - EDGE, x))}px`;
    tip.style.top = `${Math.max(EDGE, Math.min(innerHeight - height - EDGE, y))}px`;
    on.of.setAttribute("aria-describedby", "tip");
    return () => {
      tip.hidePopover();
      on.of.removeAttribute("aria-describedby");
    };
  }, [on]);

  const [title, ...rest] = on?.text.split("\n") ?? [];
  return <div className="hint" id="tip" role="tooltip" {...{ popover: "manual" }} ref={box}>{rest.length ? <><b>{title}</b>{rest.join("\n")}</> : title}</div>;
}
