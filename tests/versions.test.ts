import { describe, expect, it } from "vitest";
import { classicUrl, newUrl } from "../src/web/versions.js";

describe("switching versions", () => {
  it("opens the same thing in the other version", () => {
    expect(newUrl("/")).toBe("/next/sessions");
    expect(newUrl("/?folder=my+shop&q=basket")).toBe("/next/sessions?project=my+shop&q=basket");
    expect(newUrl("/map?session=a1")).toBe("/next/session/a1");
    expect(classicUrl("/next/session/a1/records?agent=b2&line=4")).toBe("/?session=a1");
    expect(classicUrl("/next/sessions?project=my+shop&q=basket&order=cost")).toBe("/?range=All&folder=my+shop&q=basket");
    expect(classicUrl("/next/setup")).toBe("/insights");
    expect(classicUrl("/next/settings")).toBe("/");
  });

  it("comes back to where it started", () => {
    for (const url of ["/", "/map", "/timeline", "/insights", "/?session=a1"]) expect(classicUrl(newUrl(url)).replace("?range=All", "")).toBe(url);
    for (const url of ["/next/", "/next/sessions?project=shop", "/next/map", "/next/spend", "/next/session/a1"]) expect(newUrl(classicUrl(url))).toBe(url);
    expect(newUrl(classicUrl("/next"))).toBe("/next/");
  });
});
