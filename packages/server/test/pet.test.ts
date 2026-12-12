import { describe, expect, it } from "vitest";
import {
  PET_PS1,
  buildPetFiles,
  decodePetImage,
  isAsciiScript,
  petStatus,
  type PetProfile,
} from "../src/desktop/pet.js";
import { shortModelName } from "../src/routes/pet.js";

const gif = { base64: Buffer.from("GIF89a").toString("base64"), mimeType: "image/gif" };
const png = { base64: Buffer.from("PNGDATA").toString("base64"), mimeType: "image/png" };

function profile(patch: Partial<PetProfile> = {}): PetProfile {
  return {
    name: "Melek",
    scale: 1,
    facing: "right",
    movement: "horizontal",
    gravity: true,
    speed: 2,
    flee: false,
    sleep: true,
    sleepAfterSec: 45,
    animations: [
      { key: "idle", label: "Durma", kind: "builtin", image: gif },
      { key: "sleep", label: "Uyku", kind: "builtin", image: gif },
      { key: "c-dans", label: "Dans", kind: "custom", trigger: "random", loops: 3, image: png },
    ],
    ...patch,
  };
}

describe("masaüstü pet betiği", () => {
  it("yalnızca ASCII içerir (PowerShell 5.1 için)", () => {
    expect(isAsciiScript(PET_PS1)).toBe(true);
    expect(isAsciiScript("Gönder")).toBe(false);
  });

  it("PowerShell'in otomatik $input değişkenini kullanmaz", () => {
    expect(PET_PS1).not.toMatch(/\$input\b/);
  });

  it("şablon dizesini bozacak karakter içermez", () => {
    expect(PET_PS1).not.toContain("`");
  });

  it("sunucuya token ile bağlanır, ayarları dosyadan okur", () => {
    expect(PET_PS1).toContain("/api/chat");
    expect(PET_PS1).toContain("/api/pet/models");
    expect(PET_PS1).toContain("STUDIO_PET_TOKEN");
    expect(PET_PS1).toContain("STUDIO_PET_PARENT");
    expect(PET_PS1).toContain("config.json");
    expect(PET_PS1).toContain("TransparencyKey");
  });

  it("büyük-küçük harf farkıyla çakışan betik değişkeni yok (sunucu adresi korunur)", () => {
    // PowerShell değişken adlarında harf büyüklüğünü ayırmaz: $base, $Base'i ezer.
    const main = PET_PS1.slice(0, PET_PS1.indexOf("$worker = {"));
    expect(main).not.toMatch(/\$base\b/);
  });
});

describe("pet dosyaları", () => {
  it("profili config ve animasyon dosyalarına çevirir", () => {
    const built = buildPetFiles(profile());
    expect(built.files.map((f) => f.name)).toEqual(["anim-0.gif", "anim-1.gif", "anim-2.png"]);
    const config = built.config as { name: string; animations: Array<Record<string, unknown>> };
    expect(config.name).toBe("Melek");
    expect(config.animations[2]).toMatchObject({ key: "c-dans", kind: "custom", trigger: "random", loops: 3, file: "anim-2.png" });
    expect(config.animations[0]).toMatchObject({ trigger: "menu", loops: 1 });
  });

  it("8 yön seçilince yerçekimini kapatır", () => {
    const built = buildPetFiles(profile({ movement: "free", gravity: true }));
    expect(built.config["gravity"]).toBe(false);
  });

  it("sınır dışı değerleri kırpar, boş adı doldurur", () => {
    const built = buildPetFiles(profile({ name: "   ", scale: 9, speed: 0, sleepAfterSec: 1 }));
    expect(built.config).toMatchObject({ name: "Pet", scale: 4, speed: 1, sleepAfterSec: 10 });
  });

  it("durma animasyonu yoksa reddeder", () => {
    expect(() => buildPetFiles(profile({ animations: [{ key: "walk", label: "Yürüme", kind: "builtin", image: gif }] }))).toThrow();
  });

  it("aynı anahtar iki kez gelirse reddeder", () => {
    const idle = { key: "idle", label: "Durma", kind: "builtin" as const, image: gif };
    expect(() => buildPetFiles(profile({ animations: [idle, idle] }))).toThrow();
  });

  it("GIF ve PNG kabul eder, WebP ve SVG'yi reddeder", () => {
    expect(decodePetImage(gif).length).toBe(6);
    expect(() => decodePetImage({ ...gif, mimeType: "image/webp" })).toThrow();
    expect(() => decodePetImage({ ...gif, mimeType: "image/svg+xml" })).toThrow();
  });

  it("başlangıçta çalışmıyor", () => {
    expect(petStatus().running).toBe(false);
  });
});

describe("pet model menüsü", () => {
  it("yerel dosya adlarını kısaltır", () => {
    expect(shortModelName("Qwen2.5-7B-Instruct-Q4_K_M.gguf")).toBe("Qwen2.5-7B-Instruct");
    expect(shortModelName("gemma.gguf")).toBe("gemma");
  });
});

describe("pet sohbet dili", () => {
  it("cevabı sorunun dilinde ister", () => {
    expect(PET_PS1).toContain("same language as the user");
    expect(PET_PS1).toContain("effortPrompt");
  });
});
