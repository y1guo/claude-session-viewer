import { describe, expect, it } from "vitest";
import { firstSentence, headline, spawnRelay, unwrapPrompt } from "../src/server/prompt.js";

const none = new Set<string>();

describe("unwrapPrompt", () => {
  it("names a relayed session by its note's task, else by the person's message", () => {
    const relay = (note: string): string => `<relay from="coordinator" session="s" reason="spawn"><cited author="user">here are 4 more</cited><note>${note}</note></relay>`;
    expect(unwrapPrompt(relay("Task: draw round 6 of the icon"))).toBe("Draw round 6 of the icon");
    expect(unwrapPrompt(relay("The message is attached"))).toBe("here are 4 more");
  });

  it("returns the person's message from a wake envelope, decoded", () => {
    const wake = `<wake reason="mention"><project id="chan_1"><thread ts="c1">
      <message from="claude" id="c0">On it</message>
      <message trigger="true" from="human" author="Sam" id="c1">Make &lt;Button&gt; bigger &amp; bolder</message>
    </thread></project></wake>`;
    expect(unwrapPrompt(wake)).toBe("Make <Button> bigger & bolder");
  });

  it("prefers the cited person over the relaying session's note", () => {
    const relay = `<relay from="coordinator" session="session_01" reason="spawn"><cited author="user">Fix the export</cited><note>Please take this.</note></relay>`;
    expect(unwrapPrompt(relay)).toBe("Fix the export");
    expect(unwrapPrompt(relay.replace(/<cited.*<\/cited>/, ""))).toBe("Please take this.");
  });

  it("reads slash commands, drops reminders and strips an unknown outer wrapper", () => {
    expect(unwrapPrompt("<command-message>ship</command-message><command-name>/ship</command-name><command-args>now</command-args>")).toBe("/ship now");
    expect(unwrapPrompt("<system-reminder>secret</system-reminder>\nHello there")).toBe("Hello there");
    expect(unwrapPrompt('<job kind="x">\nCheck the logs\n</job>')).toBe("Check the logs");
  });

  it("leaves tags inside prose alone", () => {
    expect(unwrapPrompt("Fix the <button> on the login page")).toBe("Fix the <button> on the login page");
  });
});

describe("firstSentence", () => {
  it("cuts one very long sentence at a clause", () => {
    const long = "Draw round 6 of the icon with the local tool (its built-in image model, three sizes each) and then put every sketch side by side for review";
    expect(firstSentence(long)).toBe("Draw round 6 of the icon with the local tool");
  });
});

describe("hostile or odd prompts", () => {
  it("stays fast on a long hex line", () => {
    const started = Date.now();
    headline(`${"a1b2c3d4".repeat(100)} is the digest`, new Set());
    expect(Date.now() - started).toBeLessThan(200);
  });

  it("keeps prose that only mentions a command tag or a title", () => {
    expect(headline(unwrapPrompt("Why does <command-name> show up in the list?"), new Set())).toBe("Why does <command-name> show up in the list?");
    expect(headline("Fix the title: it is cut off", new Set())).toBe("Fix the title: it is cut off");
  });
});

describe("headline", () => {
  it("prefers a line that names its own subject over an opaque id", () => {
    const prompt = "Run ID: 01a265d5-1111-2222-3333-444455556666\nTask title: Nightly backup check\nDo it.";
    expect(headline(prompt, none)).toBe("Nightly backup check");
  });

  it("skips boilerplate, fences and quotes, and drops Markdown", () => {
    expect(headline("You are an agent.\n> quoted\n## Fix **login**", new Set(["You are an agent."]))).toBe("Fix login");
  });
});

describe("firstSentence", () => {
  it("cuts only long text, and only at a usable sentence", () => {
    expect(firstSentence("Short. Two sentences.")).toBe("Short. Two sentences.");
    expect(firstSentence(`Rewrite the settings page. ${"More detail follows here ".repeat(5)}`)).toBe("Rewrite the settings page");
  });
});

describe("spawnRelay", () => {
  it("reports the coordinator only for a relay that started the session", () => {
    expect(spawnRelay('<relay from="coordinator" session="session_01A" reason="spawn">hi</relay>')).toEqual({ sessionId: "session_01A" });
    expect(spawnRelay('<relay from="coordinator" session="session_01A" reason="message">hi</relay>')).toBeNull();
    expect(spawnRelay('Why does it show <relay session="x" reason="spawn">?')).toBeNull();
  });
});
