import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import ThirdPartyLicenses from "./ThirdPartyLicenses";

describe("offline third-party model license accessibility", () => {
  it("embeds complete Apache 2.0 terms and model notices in app assets", () => {
    const markup = renderToStaticMarkup(<ThirdPartyLicenses onClose={() => {}}/>);
    // Boolean assertions keep a failing test from dumping the complete license corpus.
    expect(markup.includes("Apache License, Version 2.0")).toBe(true);
    expect(markup.includes("TERMS AND CONDITIONS FOR USE")).toBe(true);
    expect(markup.includes("Google DeepMind")).toBe(true);
    expect(markup.includes("without an Internet connection")).toBe(true);
    expect(markup.includes("CPU face runtime is packaged")).toBe(true);
    expect(markup.includes("face models download only after setup is requested")).toBe(true);
    expect(markup.includes("YuNet — MIT license")).toBe(true);
    expect(markup.includes("ONNX Runtime — dependency notices")).toBe(true);
  });
});
