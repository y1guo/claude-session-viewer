import { sumCost } from "../shared/cost.js";
import type { ModelUsage, SessionDetailResponse } from "../shared/types.js";
import { useApp } from "./data.js";
import { modelName, plural, usd } from "./format.js";

/** "high effort, fast". Empty when neither was recorded. */
const manner = (u: ModelUsage): string => [u.effort && `${u.effort} effort`, u.fast && "fast"].filter(Boolean).join(", ");

interface Total { use: ModelUsage; calls: number; cost: number | null; itself: boolean; agents: number }

/** What the session and its agents ran as, each combination of model and effort once, the dearest first. */
export function totals(usage: ModelUsage[], agents: { usage: ModelUsage[] }[]): Total[] {
  const out = new Map<string, Total>();
  const add = (list: ModelUsage[], itself: boolean): void => {
    for (const use of list) {
      const key = `${use.model} ${use.effort} ${use.fast}`;
      const t = out.get(key) ?? { use, calls: 0, cost: null, itself: false, agents: 0 };
      t.calls += use.apiCalls;
      t.cost = sumCost([t.cost, use.costUsd]);
      if (itself) t.itself = true;
      else t.agents++;
      out.set(key, t);
    }
  };
  add(usage, true);
  for (const a of agents) add(a.usage, false);
  return [...out.values()].sort((a, b) => (b.cost ?? -1) - (a.cost ?? -1) || b.calls - a.calls);
}

/** The models and efforts of a session with its agents, or of one agent, with what each cost. */
export function Ran({ detail, agent }: { detail: SessionDetailResponse; agent: string | null }): JSX.Element | null {
  const { showCost } = useApp();
  const one = agent ? detail.agents.find((a) => a.agentId === agent) : undefined;
  if (agent && !one) return null;
  const list = one ? totals(one.usage, []) : totals(detail.usage, detail.agents);
  if (!list.length) return null;
  const alone = one || !detail.agents.length;
  const models = [...new Set(list.map((t) => t.use.model))]
    .map((model) => ({ model, lines: list.filter((t) => t.use.model === model) }))
    .map(({ model, lines }) => ({ model, lines, cost: sumCost(lines.map((t) => t.cost)) }))
    .sort((a, b) => (b.cost ?? -1) - (a.cost ?? -1));
  return (
    <ul className="ran" aria-label="Models and reasoning efforts">
      {models.map(({ model, lines, cost }) => (
        <li key={model}>
          <b>{modelName(model)}</b>
          {showCost && <b className="num">{cost === null ? "No known price" : usd(cost)}</b>}
          {lines.map((t) => (
            <span className="line" key={`${t.use.effort} ${t.use.fast}`}>
              <span data-tip={t.use.effort ? undefined : "The model has no effort to set, or an older Claude Code wrote the transcript."}>{t.use.effort ? manner(t.use) : ["effort not recorded", t.use.fast && "fast"].filter(Boolean).join(", ")}</span>
              {showCost && lines.length > 1 && <span className="num">{t.cost === null ? "" : usd(t.cost)}</span>}
              <span className="mute small">{[plural(t.calls, "call"), !alone && [t.itself && "the session itself", t.agents && plural(t.agents, "agent")].filter(Boolean).join(" and ")].filter(Boolean).join(", ")}</span>
            </span>
          ))}
        </li>
      ))}
    </ul>
  );
}

/** The same in a row of a list: a line for each combination, with its cost when there are several. */
export function RanAs({ usage }: { usage: ModelUsage[] }): JSX.Element {
  const { showCost } = useApp();
  return (
    <span className="ranas">
      {totals(usage, []).map(({ use, calls, cost }, _, all) => (
        <span key={`${use.model} ${use.effort} ${use.fast}`}>{modelName(use.model)} <span className="mute">{[manner(use), all.length > 1 && (showCost && cost !== null ? usd(cost) : plural(calls, "call"))].filter(Boolean).join(", ")}</span></span>
      ))}
    </span>
  );
}
