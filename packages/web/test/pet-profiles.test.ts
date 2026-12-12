import { describe, expect, it } from "vitest";
import {
  newCustomSlot,
  newProfile,
  normalizeProfile,
  profileProblem,
  toStartRequest,
  usableForPet,
} from "../src/lib/pet-profiles";
import type { StoredDrawing } from "../src/lib/drawings-store";

function drawing(id: number, kind: StoredDrawing["kind"] = "gif"): StoredDrawing {
  return { id, name: `d${id}.${kind}`, kind, blob: new Blob(["x"]), createdAt: id };
}

const fakeImage = async (item: StoredDrawing) => ({ base64: `b${item.id}`, mimeType: "image/gif" });

describe("pet profilleri", () => {
  it("bozuk kaydı güvenli değerlere çevirir", () => {
    const p = normalizeProfile({ name: 5, scale: 99, speed: -3, movement: "uçmak", slots: { idle: 2, walk: "x" }, custom: [null, { label: "Dans", loops: 50 }] });
    expect(p.scale).toBe(4);
    expect(p.speed).toBe(1);
    expect(p.movement).toBe("horizontal");
    expect(p.slots).toEqual({ idle: 2 });
    expect(p.custom).toHaveLength(1);
    expect(p.custom[0]!.loops).toBe(10);
    expect(p.custom[0]!.id).toMatch(/^[a-z0-9]+$/);
  });

  it("başlatmadan önce eksikleri bildirir", () => {
    const ids = new Set([1, 2]);
    const p = newProfile("Melek");
    expect(profileProblem({ ...p, name: " " }, ids)).toBe("noName");
    expect(profileProblem(p, ids)).toBe("noIdle");
    expect(profileProblem({ ...p, slots: { idle: 1, walk: 9 } }, ids)).toBe("missingDrawing");
    const unnamed = { ...newCustomSlot(""), drawingId: 2 };
    expect(profileProblem({ ...p, slots: { idle: 1 }, custom: [unnamed] }, ids)).toBe("customNoName");
    expect(profileProblem({ ...p, slots: { idle: 1 } }, ids)).toBeNull();
  });

  it("isteğe yalnızca dolu yuvaları koyar, özel anahtarları kurala uyar", async () => {
    const p = newProfile("Tank");
    p.slots = { idle: 1, walk: 2 };
    p.movement = "free";
    p.custom = [{ ...newCustomSlot("Ateş"), drawingId: 2, trigger: "random", loops: 2 }, newCustomSlot("Boş")];
    const req = await toStartRequest(p, [drawing(1), drawing(2)], (s) => `L-${s}`, fakeImage);
    expect(req.animations.map((a) => a.key)).toEqual(["idle", "walk", `c-${p.custom[0]!.id}`]);
    expect(req.animations[0]).toMatchObject({ label: "L-idle", kind: "builtin", image: { base64: "b1" } });
    expect(req.animations[2]).toMatchObject({ label: "Ateş", kind: "custom", trigger: "random", loops: 2 });
    expect(req.animations[2]!.key).toMatch(/^[a-z0-9_-]{1,40}$/);
    expect(req.gravity).toBe(false);
  });

  it("Windows'un açamadığı türleri ayıklar", () => {
    expect(usableForPet(drawing(1, "gif"))).toBe(true);
    expect(usableForPet(drawing(2, "png"))).toBe(true);
    expect(usableForPet(drawing(3, "webp"))).toBe(false);
    expect(usableForPet(drawing(4, "svg"))).toBe(false);
  });
});
