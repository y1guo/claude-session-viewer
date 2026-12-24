import { memo, useEffect, useRef } from "react";
import type { Canvas } from "./Canvas.js";
import type { Plan } from "./layout.js";

const clock = (t: number): string => new Date(t).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
const short = (t: number): string => new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" });
function dayWord(t: number): string {
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(t).setHours(0, 0, 0, 0)) / 86_400_000);
  return days === 0 ? "Today" : days === 1 ? "Yesterday" : new Date(t).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}

/** Marks along the left edge: one for each row, thinned out when they come too close. The day in sight stays at the top. */
export const Marks = memo(function Marks({ canvas, plan, since }: { canvas: Canvas; plan: Plan; /** Rows that began before this also say when they were last active. */ since: number }): JSX.Element {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => canvas.onPaint((c, room) => {
    const [stuck, ...marks] = [...box.current!.children] as HTMLElement[];
    const at = plan.rows.map((r) => r.y * c.z + c.y);
    // The rows go downward, so only the nearest marks can be in the way.
    const show = new Map<number, number>();
    const days: number[] = [];
    plan.rows.forEach((r, i) => { if (r.day && at[i]! > 44 && (!days.length || at[i]! - at[days.at(-1)!]! >= 19)) days.push(i); });
    // A day whose neighbour is close shows no hour.
    days.forEach((i, n) => { const tall = plan.rows[i]!.began < since ? 55 : 38; show.set(i, days[n + 1] === undefined || at[days[n + 1]!]! - at[i]! >= tall ? tall : 19); });
    let above = -1;
    let n = 0;
    plan.rows.forEach((r, i) => {
      while (days[n] !== undefined && days[n]! < i) n++;
      const under = days[n];
      if (!r.day && at[i]! > 50 && (above < 0 || at[i]! - at[above]! >= show.get(above)!) && (under === undefined || at[under]! - at[i]! >= 24)) show.set(i, 24);
      if (show.has(i)) above = i;
    });
    marks.forEach((m, i) => {
      m.style.transform = `translateY(${at[i]}px)`;
      m.toggleAttribute("data-short", show.get(i) === 19);
      m.toggleAttribute("data-on", show.has(i) && at[i]! < room.h);
    });
    const now = plan.rows.reduce((last, _, i) => (at[i]! <= (i ? 30 : 44) ? i : last), -1);
    const day = plan.rows[now < 0 ? 0 : now];
    if (stuck && day) {
      const next = plan.rows.findIndex((r, i) => i > now && r.day);
      stuck.firstElementChild!.textContent = dayWord(day.began);
      stuck.lastElementChild!.textContent = day.began < since ? `active ${short(day.last)}` : clock(day.began);
      stuck.toggleAttribute("data-on", now >= 0);
      stuck.style.transform = `translateY(${Math.min(8, next < 0 ? 8 : at[next]! - 40)}px)`;
    }
  }), [canvas, plan]);
  return (
    <div className="marks" ref={box} aria-hidden="true">
      <div className="mark stuck"><b /><span /></div>
      {plan.rows.map((r, i) => <div key={i} className={r.day ? "mark day" : "mark"}>{r.day && <b>{dayWord(r.began)}</b>}<span>{clock(r.began)}</span>{r.day && r.began < since && <span>{`active ${short(r.last)}`}</span>}</div>)}
    </div>
  );
});
