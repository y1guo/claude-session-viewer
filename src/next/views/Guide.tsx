import type { ReactNode } from "react";
import { CAUSES } from "../../shared/deep.js";
import { useApp } from "../data.js";
import { CAUSE, LAYER } from "../format.js";
import { CALL, INTERPRETATIONS, TAGS, TERMS } from "../glossary.js";
import { urlOf } from "../route.js";
import { Head, linkTo, Shape, STATE, Swatch } from "../ui.js";

/** An invented session: it grows, is compacted, and then goes past the usual limit. */
const SAMPLE = [...Array(48).keys()].map((i): [number, number, number] => {
  const since = i < 20 ? i : i - 20;
  const results = i < 20 ? since * 6.1 : 8 + since * 7.6;
  const own = i < 20 ? 4 + since * 1.7 : 16 + since * 1.6;
  return [42 + results + own, results, own];
});
const FULL = 190;

const Defs = ({ of }: { of: [ReactNode, ReactNode][] }): JSX.Element => <dl className="defs">{of.map(([name, what], i) => <div key={i}><dt>{name}</dt><dd>{what}</dd></div>)}</dl>;

export function Guide(): JSX.Element {
  const { showCost } = useApp();
  const list = [...(showCost ? [TERMS.cost] : []), TERMS.rebuilt, TERMS.cached, TERMS.compactions, TERMS.active];
  return (
    <>
      <Head title="What it all means">Point at a number, a heading or a button for a short explanation. This page has the longer ones.</Head>
      <div className="rowed">
        <section>
          <h2>How to read a drawing</h2>
          <div>
            <figure className="sample">
              <Shape points={SAMPLE} full={FULL} tall={Math.max(...SAMPLE.map((p) => p[0])) / FULL} />
              <figcaption><span><Swatch of="res" />Tool results</span><span><Swatch of="claude" />Conversation</span><span><Swatch of="tools" />Setup</span></figcaption>
            </figure>
            <p>This is an invented session. Each step is one call to Claude, and its height is everything that was sent in it. The conversation grows until a compaction replaces it with a summary, which is the sudden drop.</p>
            <p>All sessions share one scale. A normal row is full where your sessions are usually compacted. One that went further gets a taller row, and the dashed line marks the normal height. On the page of a session the drawing has the same ceiling, so the space above it is what was still free.</p>
          </div>
        </section>
        <section>
          <h2>The numbers in the lists</h2>
          <Defs of={list.map((t) => [t.name, t === TERMS.cached ? `${t.how} Shown in place of rebuilding when interpretations are off.` : t.how])} />
        </section>
        <section>
          <h2>The numbers in a replay</h2>
          <Defs of={[...Object.values(CALL), ["First to last call", "The time between them, pauses included."], ["Agents", "Helpers that a session started inside itself. Each has a transcript and a replay of its own."], ["Models and efforts", "Under a session's title: what it and its agents ran as, with the cost of each model and of each effort. Further down, the same for every agent and for each session it started."]]} />
        </section>
        <section>
          <h2>The colors</h2>
          <div>
            <h3>What Claude was sent</h3>
            <Defs of={LAYER.map((l) => [<><Swatch of={l.key} />{l.name}</>, l.what])} />
            {showCost && <><h3>What the money went to</h3><Defs of={CAUSES.map((k) => [<><i className={`sw c-${k}`} />{CAUSE[k].name}</>, `${CAUSE[k].what}.`])} /></>}
          </div>
        </section>
        <section>
          <h2>What a session is doing</h2>
          <Defs of={Object.values(STATE).map((s) => [<><i className={`dot ${s.className}`} />{s.name}</>, s.what])} />
        </section>
        <section>
          <h2>Interpretations</h2>
          <div>
            <p>{INTERPRETATIONS}</p>
            <h3>What changes when they are off</h3>
            <Defs of={[
              ["Headlines", "Say what the page shows, not what stands out in it."],
              ["Rebuilding", "The lists show how much came from the cache. On Spend, it counts as new material."],
              ["Replay", "No marks where the cache was lost, and no reason why a call cost more."],
              ["Spend, Overhead", "“Worth a look” and the button for what is hardly used are gone."],
            ]} />
            <p><a className="link" {...linkTo(urlOf("settings"))}>Switch them in the settings</a></p>
          </div>
        </section>
        <section>
          <h2>Where a number comes from</h2>
          <div>
            <Defs of={TAGS.map(([tag, what]) => [<span className={`tag t-${tag.toLowerCase()}`}>{tag}</span>, what])} />
            <p>The Source button on each page says which of these its numbers are, and opens the lines they were read from where there are any. Records, inside a session, lists every line Claude Code wrote.</p>
          </div>
        </section>
        <section>
          <h2>Keys</h2>
          <Defs of={[[<kbd>⌘K</kbd>, "Find a session, a page, or words from any conversation. Ctrl K works too."], [<kbd>← →</kbd>, "In a replay, one call back or forward. With Shift, ten."], [<kbd>Space</kbd>, "In a replay, play or stop."], [<kbd>+ − 0</kbd>, "On the Map, zoom in, zoom out, and back to 100%."], [<kbd>1 2 Home</kbd>, "On the Map, show everything, center what is selected, and go back to the start. The arrows move."], [<kbd>Enter</kbd>, "On the Map, select a session, and once more to open it. Esc clears the selection."]]} />
        </section>
      </div>
    </>
  );
}
