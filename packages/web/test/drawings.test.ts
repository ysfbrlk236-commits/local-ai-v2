import { describe, expect, it } from "vitest";
import { drawingKindOf, MAX_DRAWING_BYTES } from "../src/lib/drawings-store";

describe("çizim türü", () => {
  it("MIME türünden ya da uzantıdan tanır", () => {
    expect(drawingKindOf({ type: "image/png", name: "sprite.bin" })).toBe("png");
    expect(drawingKindOf({ type: "", name: "karakter.JPG" })).toBe("jpeg");
    expect(drawingKindOf({ type: "image/gif", name: "yuruyus.gif" })).toBe("gif");
    expect(drawingKindOf({ type: "image/svg+xml", name: "ikon.svg" })).toBe("svg");
  });

  it("desteklenmeyen türleri reddeder", () => {
    expect(drawingKindOf({ type: "video/mp4", name: "klip.mp4" })).toBeNull();
    expect(drawingKindOf({ type: "application/pdf", name: "rapor.pdf" })).toBeNull();
  });

  it("boyut sınırı tanımlı", () => {
    expect(MAX_DRAWING_BYTES).toBeGreaterThan(0);
  });
});
