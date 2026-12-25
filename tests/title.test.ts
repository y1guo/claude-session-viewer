import { describe, expect, it } from "vitest";
import { titleFor, type TitleInputs } from "../src/server/title.js";
import { defaultConfig, type Config } from "../src/server/config.js";

const base: TitleInputs = {
  aiTitle: null,
  enrichedTitle: null,
  firstPrompt: null,
  prLink: null,
  cwd: null,
  sessionId: "abcdef12-3456-7890-abcd-ef1234567890",
};

const empty = { boilerplate: new Set<string>() };

describe("titleFor", () => {
  it("shortens a long title at a word, or anywhere when it has no spaces", () => {
    const words = titleFor({ ...base, aiTitle: "sketches ".repeat(40) }, defaultConfig, empty);
    expect(words).toMatch(/ sketches…$/);
    expect(words.length).toBeLessThanOrEqual(120);
    expect(titleFor({ ...base, aiTitle: "图".repeat(300) }, defaultConfig, empty)).toHaveLength(120);
  });

  it("prefers an enricher result, then the session's own title", () => {
    expect(titleFor({ ...base, enrichedTitle: "ENR-1 · real title", aiTitle: "generated" }, defaultConfig, empty)).toBe(
      "ENR-1 · real title",
    );
    expect(titleFor({ ...base, aiTitle: "generated" }, defaultConfig, empty)).toBe("generated");
  });

  it("shows the desktop app's title unless the person named the session", () => {
    const inputs = { ...base, desktopTitle: "Fix the export button", enrichedTitle: "ENR-1", aiTitle: "generated", firstPrompt: "um, ok" };
    expect(titleFor(inputs, defaultConfig, empty)).toBe("Fix the export button");
    expect(titleFor({ ...inputs, customTitle: "Mine" }, defaultConfig, empty)).toBe("Mine");
  });

  it("puts Claude Code's own name before the desktop app's, unless it repeats the generated title", () => {
    const inputs = { ...base, claudeName: "From the command", desktopTitle: "From the app", enrichedTitle: "ENR-1", aiTitle: "generated" };
    expect(titleFor(inputs, defaultConfig, empty)).toBe("From the command");
    expect(titleFor({ ...inputs, customTitle: "Mine" }, defaultConfig, empty)).toBe("Mine");
    expect(titleFor({ ...inputs, claudeName: "generated", desktopTitle: null }, defaultConfig, empty)).toBe("ENR-1");
  });

  it("names a coordinator's thread by its opening message, not a follow-up or the stock title", () => {
    const stock = "Local session (from a project)";
    const inputs = {
      ...base,
      desktopTitle: stock,
      aiTitle: stock,
      firstPrompt: "Um, think about it",
      introPrompt: '<relay from="coordinator" session="s" reason="spawn"><note>Draw the new app icon</note></relay>',
    };
    expect(titleFor({ ...inputs, startedByCoordinator: true }, defaultConfig, empty)).toBe("Draw the new app icon");
    expect(titleFor(inputs, defaultConfig, empty)).toBe("Um, think about it");
  });

  it("uses the first prompt when there is no title record", () => {
    expect(titleFor({ ...base, firstPrompt: "Fix the flaky test\nmore detail" }, defaultConfig, empty)).toBe(
      "Fix the flaky test",
    );
  });

  it("skips a prompt line that opens many other sessions", () => {
    // The generic boilerplate defence: an automated harness's preamble is identical
    // everywhere, so it cannot identify this session.
    const ctx = { boilerplate: new Set(["You are running as a local coding agent."]) };
    const title = titleFor(
      { ...base, firstPrompt: "You are running as a local coding agent.\nYour assigned issue is: ABC-1" },
      defaultConfig,
      ctx,
    );
    expect(title).toBe("Your assigned issue is: ABC-1");
  });

  it("falls through to a PR link, then the cwd, then the session id", () => {
    expect(titleFor({ ...base, prLink: { repository: "Org/repo", number: 42 } }, defaultConfig, empty)).toBe("Org/repo#42");
    expect(titleFor({ ...base, cwd: "/srv/task-1/workdir" }, defaultConfig, empty)).toBe("task-1");
    expect(titleFor(base, defaultConfig, empty)).toBe("abcdef12");
  });

  it("applies a configured extractor when one matches", () => {
    const cfg: Config = {
      ...defaultConfig,
      titleExtractors: [{ pattern: "ticket (?<key>[A-Z]+-\\d+)", template: "{key}" }],
    };
    expect(titleFor({ ...base, firstPrompt: "please handle ticket ENG-77 today" }, cfg, empty)).toBe("ENG-77");
  });

  it("truncates a very long prompt", () => {
    const long = "x".repeat(400);
    expect(titleFor({ ...base, firstPrompt: long }, defaultConfig, empty).length).toBeLessThanOrEqual(120);
  });

  it("puts a name the person chose above every generated one", () => {
    expect(titleFor({ ...base, customTitle: "Mine", enrichedTitle: "E-1", aiTitle: "generated" }, defaultConfig, empty)).toBe("Mine");
  });

  it("falls back to the injected opener when nobody typed a prompt", () => {
    const introPrompt = '<relay from="coordinator" session="s" reason="spawn"><note>Audit the logs</note></relay>';
    expect(titleFor({ ...base, introPrompt, cwd: "/srv/x" }, defaultConfig, empty)).toBe("Audit the logs");
  });
});
