import { useState } from "react";
import { animate } from "./route.js";
import "./looks/material.css";
import "./looks/apple.css";
import "./looks/fluent.css";
import "./looks/terminal.css";

/** The look is the attribute `data-look` on the root. index.html sets it before the first paint,
 * from its own list of these names. */
const LOOKS = [
  ["default", "Observatory", "The look this viewer was drawn in"],
  ["material", "Material", "Google, as on Android"],
  ["apple", "Liquid Glass", "Apple, as on the Mac"],
  ["fluent", "Fluent", "Microsoft, as in Windows 11"],
  ["terminal", "Terminal", "Text, lines and brackets"],
] as const;

/** A page in small, made of the real controls, so that a preview cannot differ from its look. */
const Stage = ({ look }: { look: string }): JSX.Element => (
  <div className="stage" data-look={look} aria-hidden="true" {...{ inert: "" }}>
    <div className="app">
      <aside>
        <nav aria-label="Pages"><a aria-current="page">Now</a><a>Sessions</a><a>Map</a></nav>
      </aside>
      <main>
        <h1>Sessions</h1>
        <svg className="shape" viewBox="0 0 300 62" preserveAspectRatio="none">
          <path fill="var(--tools)" d="M0 62V48H300V62z" />
          <path fill="var(--claude)" d="M0 48V44L130 32V46L300 34V48z" />
          <path fill="var(--res)" d="M0 44 130 6V32L0 44M130 46V42L300 8V34L130 46" />
        </svg>
        <div className="row">
          <button className="btn pri" tabIndex={-1}>Play</button>
          <div className="seg"><button aria-pressed="true" tabIndex={-1}>Day</button><button aria-pressed="false" tabIndex={-1}>Week</button></div>
          <span className="toggle" aria-checked="true"><i /></span>
        </div>
      </main>
    </div>
  </div>
);

export function Looks(): JSX.Element {
  const [look, setLook] = useState(() => document.documentElement.dataset["look"] ?? "default");
  const choose = (next: string): void => {
    localStorage.setItem("next.look", next);
    animate(() => {
      document.documentElement.dataset["look"] = next;
      setLook(next);
    });
  };
  return (
    <ul className="looks" role="radiogroup" aria-label="Style">
      {LOOKS.map(([id, name, what]) => (
        <li key={id} role="presentation">
          <input type="radio" name="look" aria-label={`${name}. ${what}`} checked={id === look} onChange={() => choose(id)} />
          <div className="frame"><Stage look={id} /></div>
          <b>{name}</b>
          <p>{what}</p>
        </li>
      ))}
    </ul>
  );
}
