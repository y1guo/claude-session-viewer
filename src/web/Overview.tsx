import { useEffect, useMemo, useState } from "react";
import { BarList, Heatmap, Histogram, SERIES_VARS, StackedColumns, type StackSeries } from "./charts.js";
import { duration, tokens } from "./format.js";
import type { StatsResponse } from "../shared/stats.js";

const RANGES = [
  { label: "24h", ms: 24 * 3600_000, bucket: "hour" as const },
  { label: "7d", ms: 7 * 24 * 3600_000, bucket: "day" as const },
  { label: "30d", ms: 30 * 24 * 3600_000, bucket: "day" as const },
  { label: "90d", ms: 90 * 24 * 3600_000, bucket: "week" as const },
  { label: "All", ms: null, bucket: "week" as const },
];

const BUCKETS = ["hour", "day", "week", "month"] as const;

const usd = (n: number | null): string =>
  n === null ? "—" : n >= 100 ? `$${Math.round(n).toLocaleString()}` : `$${n.toFixed(2)}`;

export default function Overview({ groups, showCost }: { groups: string[]; showCost: boolean }): JSX.Element {
  const [range, setRange] = useState("7d");
  const [bucket, setBucket] = useState<(typeof BUCKETS)[number]>("day");
  const [group, setGroup] = useState("");
  const [data, setData] = useState<StatsResponse | null>(null);
  const [stale, setStale] = useState(false);
  const [showTable, setShowTable] = useState(false);

  // Changing the range picks a sensible bucket; the reader can still override it.
  useEffect(() => {
    const preset = RANGES.find((r) => r.label === range);
    if (preset) setBucket(preset.bucket);
  }, [range]);

  const query = useMemo(() => {
    const preset = RANGES.find((r) => r.label === range);
    const p = new URLSearchParams({ bucket });
    if (preset?.ms) p.set("from", String(Date.now() - preset.ms));
    if (group) p.set("group", group);
    return p.toString();
  }, [range, bucket, group]);

  useEffect(() => {
    let cancelled = false;
    setStale(true);
    fetch(`/api/stats?${query}`)
      .then((r) => r.json() as Promise<StatsResponse>)
      .then((d) => {
        if (!cancelled) {
          setData(d);
          setStale(false);
        }
      })
      .catch((e: unknown) => console.error(e));
    return () => {
      cancelled = true;
    };
  }, [query]);

  if (!data) return <p className="pad muted">Loading…</p>;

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
        <span className="legend-item" key={s.key}>
          <span className="legend-swatch" style={{ background: `var(${s.colorVar})` }} />
          {s.label} <span className="legend-value">{tokens(seriesTotals[s.key] ?? 0)}</span>
        </span>
      ))}
    </div>
  );
  const allSeries = [...contextSeries, ...workSeries];

  return (
    <div style={{ opacity: stale ? 0.6 : 1, transition: "opacity 120ms" }}>
      <div className="toolbar">
        <div className="presets" role="group" aria-label="Time range">
          {RANGES.map((r) => (
            <button key={r.label} className={range === r.label ? "active" : ""} onClick={() => setRange(r.label)}>
              {r.label}
            </button>
          ))}
        </div>
        <select value={bucket} onChange={(e) => setBucket(e.target.value as (typeof BUCKETS)[number])} aria-label="Bucket">
          {BUCKETS.map((b) => (
            <option key={b} value={b}>
              per {b}
            </option>
          ))}
        </select>
        <select value={group} onChange={(e) => setGroup(e.target.value)} aria-label="Project group">
          <option value="">All projects</option>
          {groups.map((g) => (
            <option key={g} value={g}>
              {g}
            </option>
          ))}
        </select>
      </div>

      {showCost && (
        <div className="hero">
          <div className="hero-label">Estimated cost</div>
          <div className="hero-value">{usd(t.costUsd)}</div>
          <p className="hero-note">
            What this token traffic would cost at Anthropic API list prices. If you use Claude on a
            subscription this is <em>not</em> your bill — it is a yardstick for comparing sessions and
            sizing usage. Prices are editable in config.
          </p>
        </div>
      )}

      <div className="tiles">
        <div className="tile">
          <div className="tile-label">Sessions</div>
          <div className="tile-value">{t.sessions.toLocaleString()}</div>
        </div>
        <div className="tile">
          <div className="tile-label">API calls</div>
          <div className="tile-value">{t.apiCalls.toLocaleString()}</div>
        </div>
        <div className="tile">
          <div className="tile-label">Your turns</div>
          <div className="tile-value">{t.userTurns.toLocaleString()}</div>
        </div>
        <div className="tile">
          <div className="tile-label">Subagents</div>
          <div className="tile-value">{t.subagents.toLocaleString()}</div>
        </div>
        <div className="tile">
          <div className="tile-label">Active time</div>
          <div className="tile-value">{duration(t.activeSeconds)}</div>
        </div>
        <div className="tile">
          <div className="tile-label">Largest context</div>
          <div className="tile-value">{tokens(t.peakContext)}</div>
        </div>
      </div>

      <section className="panel">
        <div className="panel-head">
          <h3>Context re-read</h3>
          <span className="panel-actions">
            <button onClick={() => setShowTable((v) => !v)}>{showTable ? "Show charts" : "Show numbers"}</button>
          </span>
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
          cost. Charted separately because one scale cannot show both honestly.
        </p>
        {legendFor(workSeries)}
        {!showTable && <StackedColumns labels={labels} series={workSeries} format={tokens} />}
      </section>

      <section className="panel">
        {showTable ? (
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
        ) : null}
      </section>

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

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: 30 }}>
        <section className="panel">
          <h3>By project</h3>
          <p className="panel-sub">Top groups by API calls.</p>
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
