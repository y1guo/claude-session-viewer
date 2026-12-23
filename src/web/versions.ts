import { DEFAULTS, parseUrl, toUrl } from "./url.js";

const query = (params: Record<string, string>): string => {
  const p = new URLSearchParams(Object.entries(params).filter(([, v]) => v));
  return p.size ? `?${p}` : "";
};

/** The page of the new version that shows what this address of the classic one shows. */
export function newUrl(address: string): string {
  const [path = "", search = ""] = address.split("?");
  const { view, session, group, q } = parseUrl(path, search);
  if (session) return `/next/session/${encodeURIComponent(session)}`;
  switch (view) {
    case "sessions": return `/next/sessions${query({ project: group, q })}`;
    case "map": return "/next/map";
    case "timeline": return "/next/";
    case "insights": return "/next/spend";
  }
}

/** The page of the classic version that comes closest to this address of the new one. */
export function classicUrl(address: string): string {
  const [path = "", search = ""] = address.split("?");
  const [view = "", id = ""] = path.replace(/^\/next\/?/, "").split("/");
  const p = new URLSearchParams(search);
  switch (view) {
    case "session": return toUrl({ ...DEFAULTS, session: decodeURIComponent(id) });
    // The new list has no time range, so the classic one opens without one too.
    case "sessions": return toUrl({ ...DEFAULTS, range: "All", group: p.get("project") ?? "", q: p.get("q") ?? "" });
    case "map": return toUrl({ ...DEFAULTS, view: "map" });
    case "spend":
    case "setup": return toUrl({ ...DEFAULTS, view: "insights" });
    case "settings":
    case "guide": return toUrl(DEFAULTS);
    default: return toUrl({ ...DEFAULTS, view: "timeline" });
  }
}
