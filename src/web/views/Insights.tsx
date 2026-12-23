import { useState } from "react";
import type { StatsResponse } from "../../shared/stats.js";
import { fetchStats, useLoad } from "../api.js";
import { BarList, Heatmap, Histogram, SERIES_VARS, StackedColumns, type StackSeries } from "../charts.js";
import { duration, tokens, usd } from "../format.js";
import { Failed, Page, pickRange, RangePicker, rangeStart, Skeleton } from "../ui.js";
import type { UrlState } from "../url.js";

const RANGES = ["24h", "7d", "30d", "90d", "All"] as const;
const BUCKETS = ["hour", "day", "week", "month"] as const;
type Bucket = (typeof BUCKETS)[number];
const DEFAULT_BUCKET: Record<(typeof RANGES)[number], Bucket> = { "24h": "hour", "7d": "day", "30d": "day", "90d": "week", All: "week" };

export default function Insights({ url, showCost, tick }: { url: UrlState; showCost: boolean; tick: number }): JSX.Element {
  const range = pickRange(RANGES, url.range, "7d");
  // Changing the range picks a sensible bucket again; the reader can still override it.
  const [chosen, setChosen] = useState<{ range: string; bucket: Bucket } | null>(null);
  const bucket = chosen?.range === range ? chosen.bucket : DEFAULT_BUCKET[range];
  const { data, error, stale, retry } = useLoad(`${range}|${bucket}|${url.group}`, () => fetchStats({ from: rangeStart(range), group: url.group, bucket }), tick);

  return (
    <Page
      title="Insights"
      note={url.group || "All folders"}
      tools={
        <>
          <label className="field">
            <span>Per</span>
            <select value={bucket} onChange={(e) => setChosen({ range, bucket: e.target.value as Bucket })}>
              {BUCKETS.map((b) => (
                <option key={b}>{b}</option>
              ))}
            </select>
          </label>
          <RangePicker options={RANGES} value={range} />
        </>
      }
    >
      {error && !data && <Failed message={error} retry={retry} />}
      {!error && !data && <Skeleton />}
      {data && <Charts data={data} showCost={showCost} stale={stale} />}
    </Page>
  );
}

function Charts({ data, showCost, stale }: { data: StatsResponse; showCost: boolean; stale: boolean }): JSX.Element {
  const [showTable, setShowTable] = useState(false);
  const t = data.totals;
  const labels = data.buckets.map((b) => b.label);

  // Two charts, not one stack: cache reads run ~20x everything else, so stacking all four
  // buries output and input as invisible slivers. Same time axis, same bucket, one scale
  // each — never a second y-axis on one plot.
  const contextSeries: StackSeries[] = [
    { key: "cacheRead", label: "Cache read", colorVar: SERIES_VARS[0], values: data.buckets.map((b) => b.cacheRead) },
    { key: "cacheCreation", label: "Cache write", colorVar: SERIES_VARS[1], values: data.buckets.map((b) => b.cacheCreation) },
  ];
  const workSeries: StackSeries[] = [
    { key: "output", label: "Output", colorVar: SERIES_VARS[2], values: data.buckets.map((b) => b.outputTokens) },
    { key: "input", label: "Input", colorVar: SERIES_VARS[3], values: data.buckets.map((b) => b.inputTokens) },
  ];
  const seriesTotals: Record<string, number> = {
    cacheRead: t.cacheRead,
    cacheCreation: t.cacheCreation,
    output: t.outputTokens,
    input: t.inputTokens,
  };
  const legendFor = (ss: StackSeries[]): JSX.Element => (
    <div className="legend">
      {ss.map((s) => (
        <span key={s.key}>
          <i style={{ background: `var(${s.colorVar})` }} />
          {s.label} <b>{tokens(seriesTotals[s.key] ?? 0)}</b>
        </span>
      ))}
    </div>
  );
  const allSeries = [...contextSeries, ...workSeries];

  return (
    <div className={`insights${stale ? " stale" : ""}`}>
      <div className="summary">
        {showCost && (
          <div className="hero">
            <span>Estimated cost</span>
            <strong>{usd(t.costUsd)}</strong>
            <p>
              At Anthropic API list prices, which you can edit in the config. On a Claude subscription this is not
              your bill, only a yardstick for comparing sessions.
            </p>
          </div>
        )}
        <dl className="facts">
          {(
            [
              ["Sessions", t.sessions.toLocaleString()],
              ["Turns", t.userTurns.toLocaleString()],
              ["API calls", t.apiCalls.toLocaleString()],
              ["Subagents", t.subagents.toLocaleString()],
              ["Active time", duration(t.activeSeconds)],
              ["Largest context", tokens(t.peakContext)],
            ] as const
          ).map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </div>

      <section className="panel">
        <div className="panel-head">
          <h3>Context re-read</h3>
          <button className="link" onClick={() => setShowTable((v) => !v)}>{showTable ? "Show charts" : "Show numbers"}</button>
        </div>
        <p className="panel-sub">
          Tokens read back from cache, plus what it cost to write that cache. This is the bulk of the
          volume and about a tenth of the price of fresh input.
        </p>
        {legendFor(contextSeries)}
        {!showTable && <StackedColumns labels={labels} series={contextSeries} format={tokens} />}
      </section>

      <section className="panel">
        <h3>New tokens</h3>
        <p className="panel-sub">
          What was actually generated and freshly read — a fraction of the volume above, and most of the
          cost. It has its own chart because one scale would hide it.
        </p>
        {legendFor(workSeries)}
        {!showTable && <StackedColumns labels={labels} series={workSeries} format={tokens} />}
      </section>

      {showTable && (
        <section className="panel table-scroll">
          <table className="numbers">
            <thead>
              <tr>
                <th>Period</th>
                <th>Sessions</th>
                <th>Calls</th>
                {allSeries.map((s) => (
                  <th key={s.key}>{s.label}</th>
                ))}
                {showCost && <th>Cost</th>}
              </tr>
            </thead>
            <tbody>
              {data.buckets.map((b, i) => (
                <tr key={b.label}>
                  <td>{b.label}</td>
                  <td>{b.sessions}</td>
                  <td>{b.apiCalls.toLocaleString()}</td>
                  {allSeries.map((s) => (
                    <td key={s.key}>{(s.values[i] ?? 0).toLocaleString()}</td>
                  ))}
                  {showCost && <td>{usd(b.costUsd)}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <section className="panel">
        <h3>When you work</h3>
        <p className="panel-sub">API calls by local day and hour, across the selected range.</p>
        <Heatmap cells={data.heatmap} />
      </section>

      <section className="panel">
        <h3>Context window used</h3>
        <p className="panel-sub">
          Peak context per session. Median {tokens(data.contextPercentiles.p50)} · p90{" "}
          {tokens(data.contextPercentiles.p90)} · max {tokens(data.contextPercentiles.max)}.
        </p>
        <Histogram
          bins={data.contextHistogram}
          markers={[
            { label: "p50", value: data.contextPercentiles.p50 },
            { label: "p90", value: data.contextPercentiles.p90 },
          ]}
          formatX={tokens}
        />
      </section>

      <div className="pair">
        <section className="panel">
          <h3>By folder</h3>
          <p className="panel-sub">The ten with the most API calls.</p>
          <BarList
            rows={data.byGroup.slice(0, 10).map((g) => ({
              name: g.group,
              value: g.apiCalls,
              detail: showCost && g.costUsd !== null ? `${g.apiCalls.toLocaleString()} · ${usd(g.costUsd)}` : g.apiCalls.toLocaleString(),
            }))}
            format={(n) => n.toLocaleString()}
          />
        </section>

        <section className="panel">
          <h3>By model</h3>
          <p className="panel-sub">Where the calls actually went.</p>
          <BarList
            rows={data.byModel.map((m) => ({
              name: m.model,
              value: m.apiCalls,
              detail: showCost && m.costUsd !== null ? `${m.apiCalls.toLocaleString()} · ${usd(m.costUsd)}` : m.apiCalls.toLocaleString(),
            }))}
            format={(n) => n.toLocaleString()}
          />
        </section>
      </div>
    </div>
  );
}
