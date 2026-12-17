import fs from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error -- kurulum betigi tip bildirimi olmayan duz ESM
import { formatMb, pickAsset, pickCompanion, progressLine } from "../../../scripts/setup/fetch-engine.mjs";

/**
 * llama.cpp'nin Aralik 2026 surum listesindeki Windows varliklari. CUDA
 * calisma zamani arsivi (cudart-...) adinda "bin-win-cuda" tasidigi ve
 * listede once gelebildigi icin eski surum motor yerine onu indiriyor,
 * llama-server.exe hic gelmiyordu.
 */
const WINDOWS_ASSETS = [
  "llama-b12939-bin-win-cpu-x64.zip",
  "cudart-llama-bin-win-cuda-12.4-x64.zip",
  "cudart-llama-bin-win-cuda-13.5-x64.zip",
  "llama-b12939-bin-win-cuda-12.4-x64.zip",
  "llama-b12939-bin-win-cuda-13.5-x64.zip",
  "llama-b12939-bin-win-vulkan-x64.zip",
].map((name) => ({ name }));

const CUDA = ["bin-win-cuda", "bin-win-vulkan", "bin-win-cpu-x64"];

describe("motor varligi secimi", () => {
  it("CUDA'da DLL arsivini degil motoru secer", () => {
    const asset = pickAsset(WINDOWS_ASSETS, CUDA);
    expect(asset.name).toBe("llama-b12939-bin-win-cuda-12.4-x64.zip");
  });

  it("yardimci DLL arsivini motorla ayni CUDA surumunden secer", () => {
    const companion = pickCompanion(WINDOWS_ASSETS, "cudart-llama-bin-win", "llama-b12939-bin-win-cuda-12.4-x64.zip");
    expect(companion.name).toBe("cudart-llama-bin-win-cuda-12.4-x64.zip");
  });

  it("listede yalnizca cudart varsa onu motor sanmaz, siradaki kaliba gecer", () => {
    const onlyRuntime = [{ name: "cudart-llama-bin-win-cuda-12.4-x64.zip" }, { name: "llama-b1-bin-win-vulkan-x64.zip" }];
    expect(pickAsset(onlyRuntime, CUDA).name).toBe("llama-b1-bin-win-vulkan-x64.zip");
  });
});

describe("indirme ilerlemesi", () => {
  it("yuzde, boyut ve hiz gosterir", () => {
    expect(progressLine(52428800, 104857600, 10)).toBe("  %50  50.0 MB / 100.0 MB  5.0 MB/sn");
    expect(formatMb(1048576)).toBe("1.0 MB");
  });

  it("boyut bilinmiyorsa yalnizca inen miktari gosterir", () => {
    expect(progressLine(1048576, 0, 0)).toBe("  1.0 MB");
  });

  it("takilan baglantiyi keser ve yeniden dener", () => {
    const source = fs.readFileSync("scripts/setup/fetch-engine.mjs", "utf8");
    expect(source).toContain("request.setTimeout(STALL_MS");
    expect(source).toMatch(/ATTEMPTS = \d/);
  });
});

describe("Windows baslatici", () => {
  it("iki pencere ayni anda motor indirmez", () => {
    const source = fs.readFileSync("masaustu-baslat.ps1", "utf8");
    expect(source).toContain("System.Threading.Mutex");
    expect(source).toContain("ReleaseMutex");
  });

  it("konsolun secim modu indirmeyi durdurmaz", () => {
    const source = fs.readFileSync("masaustu-baslat.ps1", "utf8");
    expect(source).toContain("0x40");
  });

  it("Node indirmesi guvenlik sorusu cikarmaz", () => {
    const source = fs.readFileSync("scripts/setup/fetch-node.ps1", "utf8");
    for (const line of source.split("\n").filter((l) => !l.trim().startsWith("#") && /Invoke-(WebRequest|RestMethod)/.test(l))) {
      expect(line).toContain("-UseBasicParsing");
    }
  });
});
