import { useState } from "react";
import { REFRESH_EVERY } from "../../web/api.js";
import { useApp } from "../data.js";
import { INTERPRETATIONS } from "../glossary.js";
import { animate, urlOf } from "../route.js";
import { Looks } from "../looks.js";
import { Head, linkTo, Segments, Toggle } from "../ui.js";

const icon = (d: JSX.Element): JSX.Element => <svg viewBox="0 0 18 18" aria-hidden="true">{d}</svg>;
const THEMES = [
  ["light", <>{icon(<><circle cx="9" cy="9" r="3" /><path d="M9 1.500v1.600M9 14.900v1.600M1.500 9h1.600M14.900 9h1.600M3.700 3.700l1.100 1.100M13.200 13.200l1.100 1.100M3.700 14.300l1.100-1.100M13.200 4.800l1.100-1.100" /></>)}Light</>],
  ["system", <>{icon(<><circle cx="9" cy="9" r="6.200" /><path d="M9 2.800a6.200 6.200 0 0 1 0 12.400z" fill="currentColor" /></>)}Like the system</>],
  ["dark", <>{icon(<path d="M15 10.600A6.400 6.400 0 1 1 7.400 3a5.100 5.100 0 0 0 7.600 7.600z" />)}Dark</>],
] as ["light" | "system" | "dark", JSX.Element][];

function Theme(): JSX.Element {
  const [theme, setTheme] = useState(() => THEMES.find(([t]) => t === localStorage.getItem("theme"))?.[0] ?? "system");
  return (
    <Segments
      label="Light or dark" value={theme} options={THEMES}
      onChange={(next) => {
        localStorage.setItem("theme", next);
        animate(() => {
          if (next === "system") delete document.documentElement.dataset["theme"];
          else document.documentElement.dataset["theme"] = next;
          setTheme(next);
        });
      }}
    />
  );
}

export function Settings(): JSX.Element {
  const { refresh, plain, setPlain } = useApp();
  return (
    <>
      <Head title="Settings">Kept in this browser. Nothing here changes Claude or its files.</Head>
      <div className="rowed">
        <section className="whole">
          <h2>Style</h2>
          <div><Looks /></div>
        </section>
        <section>
          <h2>Light or dark</h2>
          <div><div className="set-control"><Theme /></div><p>The classic version uses the same choice.</p></div>
        </section>
        <section>
          <h2>Refresh</h2>
          <div>
            <div className="set-control"><Segments label="Refresh" value={String(refresh.every)} options={REFRESH_EVERY.map((s) => [String(s), s ? `Every ${s} s` : "By hand"])} onChange={(s) => refresh.setEvery(Number(s))} /></div>
            <p>By hand, the page holds still until you press Refresh. A dot on that button tells you when there is something new.</p>
          </div>
        </section>
        <section>
          <h2>Interpretations</h2>
          <div>
            <div className="set-control"><Toggle on={!plain} onChange={(on) => animate(() => setPlain(!on))}>Show interpretations</Toggle></div>
            <p>{INTERPRETATIONS}</p>
            <p><a className="link" {...linkTo(urlOf("guide"))}>What changes, in the guide</a></p>
          </div>
        </section>
        <section>
          <h2>Everything else</h2>
          <div><p>Prices, project names, whether costs are shown, and how long a pause must be to end active time are set in the configuration file. The README describes them.</p></div>
        </section>
      </div>
    </>
  );
}
