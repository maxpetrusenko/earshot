import { describe, expect, it } from "vitest";
import { buildExplain, loadExplainPrompt } from "../src/explain.js";
import { EXPLAIN_PROMPT } from "../src/prompt-version.js";
import { explainGate, MIN_DENSITY, visualDensity } from "../src/explain-gate.js";
import { renderExplainHtml } from "../src/explain-render.js";
import { cleanText, ExplainError, parseExplain, parseExplainAll, type ExplainSpec } from "../src/explain-schema.js";
import type { LlmProvider } from "../src/llm.js";
import { DIRECTOR, EXPLAIN_SPEC } from "./explain-fixtures.js";

const INJECT = `<script>alert(1)</script> "q" 'a' & <img onerror=x>`;

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const spec = (o: unknown = EXPLAIN_SPEC): ExplainSpec => parseExplain(o)!;

const TIMELINE = {
  director: DIRECTOR,
  type: "timeline",
  title: "Original audio starts sooner",
  takeaway: "You hear the original right away instead of after the edited memo.",
  panels: [
    { label: "Before: one after the other", caption: "You waited 6.7 s before the original made a sound.", unit: "s", lanes: [{ label: "Edited", segments: [{ label: "speech", start: 0, duration: 5 }] }, { label: "Original", marker: 6.7, marker_label: "you hear it at 6.7 s", segments: [{ label: "waits", start: 0, duration: 5, state: "muted" }, { label: "speech", start: 5, duration: 6.7 }] }] },
    { label: "After: in parallel", caption: "Both tracks start together, so you press play almost immediately.", unit: "s", lanes: [{ label: "Edited", segments: [{ label: "speech", start: 0, duration: 5 }] }, { label: "Original", marker: 0.6, marker_label: "you hear it at 0.6 s", segments: [{ label: "speech", start: 0, duration: 6.7, state: "good" }] }] },
  ],
};
const SEQUENCE = {
  director: DIRECTOR,
  type: "sequence",
  title: "Hook to player",
  takeaway: "A reply becomes a played memo.",
  panels: [{ label: "Reply to audio", caption: "Your reply turns into a clip you can play without leaving the chat.", actors: ["Agent", "Hook", "Kokoro"], messages: [{ from: "Agent", to: "Hook", text: "final reply" }, { from: "Hook", to: "Kokoro", text: "script chunks" }, { from: "Kokoro", to: "Hook", text: "mp3", dashed: true }] }],
};
const ARCH = {
  director: DIRECTOR,
  type: "architecture",
  title: "Two paths now",
  takeaway: "Audio and picture are made side by side.",
  panels: [{ label: "After", caption: "The picture and the audio are made side by side, so neither waits.", components: [{ id: "a", label: "Reply" }, { id: "b", label: "Script" }, { id: "c", label: "Explain" }, { id: "d", label: "Orca chat", state: "good" }], edges: [{ from: "a", to: "b", label: "text" }, { from: "a", to: "c", label: "text" }, { from: "b", to: "d", label: "mp3" }, { from: "c", to: "d", label: "html" }] }],
};
const JOURNEY = {
  director: DIRECTOR,
  type: "journey",
  title: "Reply to sound in one tap",
  takeaway: "You can listen without waiting for the whole memo.",
  panels: [
    {
      label: "After: the reply comes with audio",
      caption: "You press play two steps after the agent finishes.",
      steps: [
        { label: "Agent replies", el: { kind: "bubble", text: "Done, 212 tests pass", value: -1 } },
        { label: "Audio ready", el: { kind: "bar", text: "Listen 0:34", value: 0 } },
        { label: "Press Play", state: "good", el: { kind: "wave", text: "0:07 / 0:34", value: 20 } },
        { label: "Image, big tasks only", optional: true, el: { kind: "button", text: "What changed", value: -1 } },
      ],
    },
  ],
};
const ALL = { ui: EXPLAIN_SPEC, timeline: TIMELINE, sequence: SEQUENCE, architecture: ARCH, journey: JOURNEY };

describe("parseExplain", () => {
  it("no_image and the text NO_IMAGE give no spec", () => {
    expect(parseExplain({ no_image: true })).toBeNull();
    expect(parseExplain("NO_IMAGE")).toBeNull();
  });
  it("rejects an unknown type or empty panels", () => {
    expect(() => parseExplain({ title: "x", type: "flowchart", panels: [{}] })).toThrow(ExplainError);
    expect(() => parseExplain({ title: "x", type: "timeline", panels: [] })).toThrow(ExplainError);
  });
  it("drops unknown fields, caps strings and counts, and strips emoji and long dashes", () => {
    const o = clone(EXPLAIN_SPEC) as Record<string, unknown>;
    (o as { evil: string }).evil = "x";
    const p = (o.panels as Record<string, unknown>[])[0]!;
    p.onclick = "bad()";
    (p.elements as unknown[]).length = 0;
    for (let i = 0; i < 20; i++) (p.elements as unknown[]).push({ kind: "row", text: `Row ${"x".repeat(200)} \u{1F600} a—b`, hacker: 1 });
    const s = spec(o);
    expect(s).not.toHaveProperty("evil");
    expect(s.panels[0]).not.toHaveProperty("onclick");
    const ui = s.panels[0]!;
    if (ui.kind !== "ui") throw new Error("kind");
    expect(ui.elements).toHaveLength(8);
    expect(ui.elements[0]!.text.length).toBeLessThanOrEqual(60);
    expect(ui.elements[0]).not.toHaveProperty("hacker");
    expect(cleanText("a—b \u{1F680}ok\n\tz", 40)).toBe("a, b ok z");
  });
  it("keeps up to three callouts and three metrics, and maps actors and components by name", () => {
    const o = { ...clone(EXPLAIN_SPEC), callouts: ["a", "b", "c", "d"], metrics: [1, 2, 3, 4].map((n) => ({ label: `m${n}`, after: `${n}` })) };
    expect(spec(o).callouts).toHaveLength(3);
    expect(spec(o).metrics).toHaveLength(3);
    expect(spec(o).metrics[0]!.verified).toBe(false);
    const seq = spec(SEQUENCE).panels[0]!;
    if (seq.kind !== "sequence") throw new Error("kind");
    expect(seq.messages.map((m) => [m.from, m.to])).toEqual([[0, 1], [1, 2], [2, 1]]);
  });
});

describe("explainGate", () => {
  it("passes real content of every type", () => {
    for (const [k, o] of Object.entries(ALL)) if (k !== "sequence" && k !== "architecture") expect(explainGate(spec(o))).toBeNull();
  });
  it("rejects code-level sequence and architecture diagrams", () => {
    expect(explainGate(spec(ALL.sequence))).toMatch(/shows how the code works/);
    expect(explainGate(spec(ALL.architecture))).toMatch(/shows how the code works/);
  });
  it("rejects placeholders that say something vanishes", () => {
    const o = clone(ALL.ui) as { panels: { elements: { text: string }[] }[] };
    o.panels[0]!.elements[0]!.text = "Player collapses to nothing";
    expect(explainGate(spec(o))).toMatch(/describes a picture/);
  });
  it("reports density with enough precision that 0.549 never reads as 0.55", () => {
    const s = spec(ALL.ui);
    expect(explainGate(s, 0.9999)).toMatch(/needs 1\.000|needs 0\.9999|needs 1\.00/);
  });
  it("rejects bare label boxes", () => {
    const o = clone(EXPLAIN_SPEC);
    o.panels[1]!.elements = [{ kind: "text", text: "Done" } as never, { kind: "text", text: "Tests" } as never];
    expect(explainGate(spec(o))).toMatch(/only text labels/);
    const one = clone(EXPLAIN_SPEC);
    one.panels.pop();
    expect(explainGate(spec(one))).toMatch(/two panels/);
    const arch = clone(ARCH);
    arch.panels[0]!.edges = [];
    expect(explainGate(spec(arch))).toMatch(/three components/);
  });
  it("rejects Fixed, Implemented, Completed and Merged as a whole label, any case", () => {
    for (const word of ["Fixed", "implemented", "COMPLETED", "Merged"]) {
      const o = clone(EXPLAIN_SPEC);
      o.panels[1]!.elements[2] = { kind: "button", text: word } as never;
      expect(explainGate(spec(o)), word).toMatch(/bare status label/);
    }
    const ok = clone(EXPLAIN_SPEC);
    ok.panels[1]!.elements[2] = { kind: "button", text: "Fixed in five tries" } as never;
    expect(explainGate(spec(ok))).toBeNull();
  });
});

describe("visualDensity and multiple visuals", () => {
  it("drops a candidate whose area is mostly sentences", () => {
    const o = {
      director: DIRECTOR,
      type: "ui_before_after",
      title: "A page of prose",
      takeaway: "This picture is a sentence with a border around it, which is exactly what a picture should not be, because the reader has to read every word of it instead of seeing the change at a glance.",
      panels: [
        {
          label: "Before",
          caption: "You read a paragraph here instead of looking at a control or a bar.",
          frame: "plain",
          title: "",
          elements: [
            { kind: "text", text: "A long sentence standing in for an interface that was never drawn at all, which tells the reader nothing they could not read in the reply itself and takes the whole panel to do it." },
            { kind: "text", text: "Another long sentence standing in for a second thing that should have been a control, a bar or a waveform, and is not." },
            { kind: "text", text: "A third long sentence that exists only to make the text share of this panel much larger than the drawn share of this panel." },
            { kind: "row", text: "one row" },
            { kind: "row", text: "two row" },
            { kind: "button", text: "three" },
          ],
        },
        {
          label: "After",
          caption: "You read another paragraph, and the density score shows it.",
          frame: "plain",
          title: "",
          elements: [
            { kind: "text", text: "A fourth long sentence that exists only to make the text share of this panel much larger than the drawn share of this panel, which is the whole point of the check." },
            { kind: "text", text: "A fifth long sentence that exists only to make the text share of this panel much larger than the drawn share, again." },
            { kind: "text", text: "A sixth long sentence that exists only to make the text share of this panel much larger than the drawn share." },
            { kind: "row", text: "one row" },
            { kind: "row", text: "two row" },
            { kind: "button", text: "three" },
          ],
        },
      ],
      callouts: ["one", "two"],
      metrics: [],
      assumptions: [],
    };
    const s = spec(o);
    expect(visualDensity(s)).toBeLessThan(MIN_DENSITY);
    expect(explainGate(s)).toMatch(/mostly text/);
  });
  it("parses one object or up to three visuals from one answer", () => {
    expect(parseExplainAll(EXPLAIN_SPEC)).toHaveLength(1);
    expect(parseExplainAll({ visuals: [EXPLAIN_SPEC, TIMELINE, SEQUENCE] })).toHaveLength(3);
    expect(parseExplainAll({ visuals: [EXPLAIN_SPEC, EXPLAIN_SPEC, EXPLAIN_SPEC, EXPLAIN_SPEC] })).toHaveLength(3);
    expect(parseExplainAll({ no_image: true })).toEqual([]);
  });
  it("renders each visual as its own page with its own headline", async () => {
    const llm = fake({ visuals: [EXPLAIN_SPEC, TIMELINE] });
    const r = await buildExplain(llm, "x");
    expect(r.visuals).toHaveLength(2);
    expect(r.visuals[0]!.html).toContain("<h1>Retries now stop at five</h1>");
    expect(r.visuals[1]!.html).toContain("<h1>Original audio starts sooner</h1>");
    expect(r.html).toBe(r.visuals[0]!.html);
  });
});

describe("renderExplainHtml", () => {
  it.each(Object.keys(ALL))("renders %s with escaped values and a clean page", (name) => {
    const o = clone(ALL[name as keyof typeof ALL]) as Record<string, unknown>;
    o.title = INJECT;
    o.takeaway = INJECT;
    o.callouts = [INJECT];
    o.metrics = [{ label: INJECT, before: INJECT, after: INJECT, verified: true }];
    const panels = o.panels as Record<string, unknown>[];
    for (const p of panels) {
      p.label = INJECT;
      for (const k of ["title", "input", "transform", "output"]) if (k in p) p[k] = INJECT;
      for (const e of (p.elements ?? []) as Record<string, unknown>[]) e.text = INJECT;
      for (const l of (p.lanes ?? []) as { label: string; segments: { label: string }[] }[]) {
        l.label = INJECT;
        for (const s of l.segments) s.label = INJECT;
      }
      for (const m of (p.messages ?? []) as { text: string }[]) m.text = INJECT;
      for (const c of (p.components ?? []) as { label: string }[]) c.label = INJECT;
      for (const ed of (p.edges ?? []) as { label: string }[]) ed.label = INJECT;
      if (Array.isArray(p.actors)) p.actors = p.actors.map((a) => `${a}`); // actor names key the messages
    }
    const html = renderExplainHtml(spec(o));
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img");
    expect(html).not.toMatch(/onerror=x>/);
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("&quot;q&quot;");
    expect(html).not.toMatch(/<[^>]+\son\w+=/i);
  });
  it("is light, tokened and display-only", () => {
    for (const o of Object.values(ALL)) {
      const html = renderExplainHtml(spec(o));
      expect(html).not.toContain(":root");
      expect(html).not.toMatch(/(^|[;{\s])--[a-z-]+\s*:/m);
      for (const v of html.match(/var\(--[a-z-]+[^)]*\)/g) ?? []) expect(v).toMatch(/,/);
      expect(html).not.toContain("html.ios");
      expect(html).not.toContain("<script");
      expect(html).not.toMatch(/\p{Extended_Pictographic}/u);
      expect(html).not.toMatch(/prefers-color-scheme|dark/i);
      expect(html).not.toMatch(/fetch\(|https?:\/\/(?!www\.w3\.org)/);
      expect(html).not.toMatch(/font-family:[^;}]*\b(?:Inter|Roboto|Arial)\b/);
      for (const m of html.matchAll(/background:\s*#([0-9a-f]{6})\b/gi)) {
        const [r, g, b] = [0, 2, 4].map((i) => parseInt(m[1]!.slice(i, i + 2), 16));
        expect(0.299 * r! + 0.587 * g! + 0.114 * b!).toBeGreaterThan(150);
      }
    }
  });
  it("shows a verified metric as measured and an unverified one as target", () => {
    const o = clone(EXPLAIN_SPEC);
    o.metrics = [{ label: "Measured", before: "6.7 s", after: "0.6 s", verified: true, source: "measured on pro, 1.5 KB reply" }, { label: "Goal", before: "", after: "1 s", verified: false } as never];
    const html = renderExplainHtml(spec(o));
    expect(html).toContain("0.6 s");
    expect(html.match(/class="tg">target</g)).toHaveLength(1);
    expect(html).toContain("measured on pro, 1.5 KB reply");
    expect(html.indexOf("Goal")).toBeLessThan(html.indexOf("target"));
    // A source that does not start with a preposition needs the comma: "measured, query log".
    const bare = clone(EXPLAIN_SPEC);
    bare.metrics = [{ label: "Measured", before: "201", after: "1", verified: true, source: "query log" }];
    expect(renderExplainHtml(spec(bare))).toContain("measured, query log");
  });
  it("prints sub-second times in ms and puts a name too long for its bar beside it", () => {
    const t = clone(TIMELINE);
    t.panels = [
      { label: "Before: 201 queries", caption: "Each lookup waited for the one before it.", unit: "s", lanes: [{ label: "Customer lookups", marker: 1.8, marker_label: "page usable at 1.8 s", segments: [{ label: "one query per row, one at a time", start: 0, duration: 1.8, state: "bad" }] }] },
      { label: "After: one query", caption: "The joined query returns the list and every name together.", unit: "s", lanes: [{ label: "After: one query", marker: 0.24, marker_label: "page usable at 240 ms", segments: [{ label: "invoices and customers joined", start: 0, duration: 0.24, state: "good" }] }] },
    ];
    const html = renderExplainHtml(spec(t));
    expect(html).toContain("240 ms");
    expect(html).toContain('class="so s-good"');
    expect(html).toContain("invoices and customers joined");
    expect(html).not.toContain("…</text>");
  });
  it("stacks the panels on a narrow screen and splits them on a wide one", () => {
    const html = renderExplainHtml(spec());
    expect(html).toContain("@media(min-width:760px)");
    expect(html).toContain('class="ps two"');
  });
});

/** A provider that answers each call from a queue of raw strings (objects are JSON-encoded). */
function fake(...answers: unknown[]): LlmProvider & { calls: string[] } {
  const calls: string[] = [];
  return {
    name: "fake",
    model: "fake",
    calls,
    async complete(req) {
      calls.push(req.user);
      const a = answers[Math.min(calls.length - 1, answers.length - 1)];
      return typeof a === "string" ? a : JSON.stringify(a);
    },
  };
}

describe("buildExplain", () => {
  const bare = { ...clone(EXPLAIN_SPEC), panels: clone(EXPLAIN_SPEC).panels.map((p) => ({ ...p, elements: [{ kind: "text", text: "Fixed" }, { kind: "text", text: "Tests" }] })) };
  it("uses the verbatim designer prompt plus the format appendix", () => {
    const sys = loadExplainPrompt();
    expect(sys.startsWith("You design small visual explanations")).toBe(true);
    expect(sys).toContain("A picture earns its place only when it shows something that text states poorly");
    expect(sys).toContain('"visuals"');
    expect(sys).toContain("OUTPUT FORMAT");
  });
  it("points EXPLAIN_PROMPT at visual-explainer.v7.txt and loads the sparse rules cleanly", () => {
    expect(EXPLAIN_PROMPT.file).toBe("visual-explainer.v7.txt");
    expect(EXPLAIN_PROMPT.version).toBe("visual-explainer.v7+format.10");
    const sys = loadExplainPrompt();
    expect(sys).toContain("<70-word ceiling");
    expect(sys).toContain("35-40% open light canvas");
    expect(sys).toContain("1 clear focal visual");
    expect(sys).not.toContain("No empty whitespace");
  });
  it("renders a good answer in one call", async () => {
    const llm = fake(EXPLAIN_SPEC);
    const r = await buildExplain(llm, "reply text");
    expect(r.html).toContain("Retries now stop at five");
    expect(r.retries).toBe(0);
    expect(llm.calls[0]).toContain("<<<REPLY\nreply text\nREPLY>>>");
  });
  it("emits nothing for no_image and for the text NO_IMAGE", async () => {
    expect((await buildExplain(fake({ no_image: true }), "x")).html).toBeNull();
    const llm = fake("NO_IMAGE");
    expect((await buildExplain(llm, "x")).html).toBeNull();
    expect(llm.calls).toHaveLength(1);
  });
  it("retries once with the gate feedback, then renders", async () => {
    const llm = fake(bare, EXPLAIN_SPEC);
    const r = await buildExplain(llm, "x");
    expect(llm.calls).toHaveLength(2);
    expect(llm.calls[1]).toMatch(/previous answer was rejected: panel 1 is only text labels/);
    expect(r.html).not.toBeNull();
    expect(r.retries).toBe(1);
  });
  it("a second failure is NO_IMAGE, not an error", async () => {
    const llm = fake(bare, "not json at all");
    const r = await buildExplain(llm, "x");
    expect(llm.calls).toHaveLength(2);
    expect(r.html).toBeNull();
    expect(r.reason).toMatch(/^gate:/);
  });
  it("lets a provider error through so the pipeline can record it", async () => {
    const llm: LlmProvider = { name: "x", model: "x", complete: async () => Promise.reject(new Error("boom")) };
    await expect(buildExplain(llm, "x")).rejects.toThrow("boom");
  });
});
