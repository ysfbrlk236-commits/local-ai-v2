import type { StoredDrawing } from "./drawings-store";
import { readLocal, writeLocal } from "./storage";

/**
 * Masaüstü pet profilleri. Her profil bir karakter: adı, boyutu, hareket
 * biçimi ve animasyon yuvaları. Görseller burada değil Çizimlerim'de durur;
 * profil yalnızca çizim kimliklerini tutar, böylece localStorage şişmez.
 */

export const BUILTIN_SLOTS = ["idle", "walk", "talk", "flee", "sleep", "drag", "fall"] as const;
export type BuiltinSlot = (typeof BUILTIN_SLOTS)[number];

export type Movement = "none" | "horizontal" | "free";
export type Facing = "left" | "right";
export type CustomTrigger = "random" | "menu";

export interface CustomSlot {
  id: string;
  label: string;
  drawingId: number | null;
  trigger: CustomTrigger;
  loops: number;
}

export interface PetProfileDraft {
  id: string;
  name: string;
  /** 0.25 - 4 */
  scale: number;
  facing: Facing;
  movement: Movement;
  gravity: boolean;
  speed: number;
  flee: boolean;
  sleep: boolean;
  sleepAfterSec: number;
  slots: Partial<Record<BuiltinSlot, number>>;
  custom: CustomSlot[];
}

export interface PetImagePayload {
  base64: string;
  mimeType: string;
}

export interface PetStartRequest {
  name: string;
  scale: number;
  facing: Facing;
  movement: Movement;
  gravity: boolean;
  speed: number;
  flee: boolean;
  sleep: boolean;
  sleepAfterSec: number;
  animations: Array<{
    key: string;
    label: string;
    kind: "builtin" | "custom";
    trigger?: CustomTrigger;
    loops?: number;
    image: PetImagePayload;
  }>;
}

const PROFILES_KEY = "studio.pet.profiles";
const CURRENT_KEY = "studio.pet.current";
/** İlk sürümün tek seçimlik anahtarları; profillere taşınır. */
const LEGACY_ACTIVE = "studio.pet.active";
const LEGACY_IDLE = "studio.pet.idle";

export function newId(): string {
  return Math.random().toString(36).slice(2, 10).padEnd(8, "0");
}

export function newProfile(name = "Pet"): PetProfileDraft {
  return {
    id: newId(),
    name,
    scale: 1,
    facing: "right",
    movement: "horizontal",
    gravity: true,
    speed: 2,
    flee: false,
    sleep: true,
    sleepAfterSec: 45,
    slots: {},
    custom: [],
  };
}

export function newCustomSlot(label = ""): CustomSlot {
  return { id: newId(), label, drawingId: null, trigger: "menu", loops: 1 };
}

const clamp = (value: unknown, lo: number, hi: number, fallback: number): number => {
  const n = typeof value === "number" && Number.isFinite(value) ? value : fallback;
  return Math.min(hi, Math.max(lo, n));
};

/** Eski ya da elle bozulmuş kayıtları güvenli bir profile çevirir. */
export function normalizeProfile(raw: unknown): PetProfileDraft {
  const base = newProfile();
  if (!raw || typeof raw !== "object") return base;
  const r = raw as Partial<PetProfileDraft>;
  const slots: PetProfileDraft["slots"] = {};
  for (const slot of BUILTIN_SLOTS) {
    const value = r.slots?.[slot];
    if (typeof value === "number") slots[slot] = value;
  }
  const custom = Array.isArray(r.custom)
    ? r.custom
        .filter((c): c is CustomSlot => Boolean(c) && typeof c === "object")
        .map((c) => ({
          id: typeof c.id === "string" && /^[a-z0-9]{1,30}$/.test(c.id) ? c.id : newId(),
          label: typeof c.label === "string" ? c.label.slice(0, 60) : "",
          drawingId: typeof c.drawingId === "number" ? c.drawingId : null,
          trigger: c.trigger === "random" ? ("random" as const) : ("menu" as const),
          loops: Math.round(clamp(c.loops, 1, 10, 1)),
        }))
    : [];
  return {
    id: typeof r.id === "string" && r.id ? r.id : base.id,
    name: typeof r.name === "string" ? r.name.slice(0, 40) : base.name,
    scale: clamp(r.scale, 0.25, 4, 1),
    facing: r.facing === "left" ? "left" : "right",
    movement: r.movement === "none" || r.movement === "free" ? r.movement : "horizontal",
    gravity: typeof r.gravity === "boolean" ? r.gravity : true,
    speed: Math.round(clamp(r.speed, 1, 12, 2)),
    flee: Boolean(r.flee),
    sleep: typeof r.sleep === "boolean" ? r.sleep : true,
    sleepAfterSec: Math.round(clamp(r.sleepAfterSec, 10, 3600, 45)),
    slots,
    custom,
  };
}

export function loadProfiles(): { profiles: PetProfileDraft[]; currentId: string } {
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(readLocal(PROFILES_KEY) ?? "null");
  } catch {
    parsed = null;
  }
  let profiles = Array.isArray(parsed) ? parsed.map(normalizeProfile) : [];
  if (profiles.length === 0) {
    const first = newProfile("Melek");
    const active = Number.parseInt(readLocal(LEGACY_ACTIVE) ?? "", 10);
    const idle = Number.parseInt(readLocal(LEGACY_IDLE) ?? "", 10);
    if (Number.isInteger(active)) first.slots.idle = active;
    if (Number.isInteger(idle)) first.slots.sleep = idle;
    profiles = [first];
  }
  const stored = readLocal(CURRENT_KEY);
  const currentId = profiles.some((p) => p.id === stored) ? stored! : profiles[0]!.id;
  return { profiles, currentId };
}

export function saveProfiles(profiles: PetProfileDraft[], currentId: string): void {
  writeLocal(PROFILES_KEY, JSON.stringify(profiles));
  writeLocal(CURRENT_KEY, currentId);
}

export type ProfileProblem = "noName" | "noIdle" | "missingDrawing" | "customNoName";

/** Başlatmadan önce kullanıcıya gösterilecek ilk sorun; yoksa null. */
export function profileProblem(profile: PetProfileDraft, drawingIds: Set<number>): ProfileProblem | null {
  if (!profile.name.trim()) return "noName";
  if (profile.slots.idle === undefined || !drawingIds.has(profile.slots.idle)) return "noIdle";
  for (const slot of BUILTIN_SLOTS) {
    const id = profile.slots[slot];
    if (id !== undefined && !drawingIds.has(id)) return "missingDrawing";
  }
  for (const c of profile.custom) {
    if (c.drawingId === null) continue;
    if (!drawingIds.has(c.drawingId)) return "missingDrawing";
    if (!c.label.trim()) return "customNoName";
  }
  return null;
}

export const MIME: Record<StoredDrawing["kind"], string> = {
  png: "image/png",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  svg: "image/svg+xml",
};

/** Windows pet penceresi WebP ve SVG açamaz. */
export function usableForPet(item: StoredDrawing): boolean {
  return item.kind === "gif" || item.kind === "png" || item.kind === "jpeg";
}

export async function drawingToImage(item: StoredDrawing): Promise<PetImagePayload> {
  const buffer = new Uint8Array(await item.blob.arrayBuffer());
  let binary = "";
  for (let i = 0; i < buffer.length; i += 0x8000) {
    binary += String.fromCharCode(...buffer.subarray(i, i + 0x8000));
  }
  return { base64: btoa(binary), mimeType: MIME[item.kind] };
}

/**
 * Profili sunucunun beklediği isteğe çevirir. Aynı çizim birden çok yuvada
 * kullanılsa da her yuva ayrı gönderilir; boş yuvalar atlanır.
 */
export async function toStartRequest(
  profile: PetProfileDraft,
  drawings: StoredDrawing[],
  labelFor: (slot: BuiltinSlot) => string,
  toImage: (item: StoredDrawing) => Promise<PetImagePayload> = drawingToImage,
): Promise<PetStartRequest> {
  const byId = new Map(drawings.map((d) => [d.id, d]));
  const cache = new Map<number, Promise<PetImagePayload>>();
  const image = (id: number) => {
    if (!cache.has(id)) cache.set(id, toImage(byId.get(id)!));
    return cache.get(id)!;
  };
  const animations: PetStartRequest["animations"] = [];
  for (const slot of BUILTIN_SLOTS) {
    const id = profile.slots[slot];
    if (id === undefined || !byId.has(id)) continue;
    animations.push({ key: slot, label: labelFor(slot), kind: "builtin", image: await image(id) });
  }
  for (const c of profile.custom) {
    if (c.drawingId === null || !byId.has(c.drawingId)) continue;
    animations.push({
      key: `c-${c.id}`,
      label: c.label.trim().slice(0, 60),
      kind: "custom",
      trigger: c.trigger,
      loops: c.loops,
      image: await image(c.drawingId),
    });
  }
  return {
    name: profile.name.trim(),
    scale: profile.scale,
    facing: profile.facing,
    movement: profile.movement,
    gravity: profile.gravity && profile.movement !== "free",
    speed: profile.speed,
    flee: profile.flee,
    sleep: profile.sleep,
    sleepAfterSec: profile.sleepAfterSec,
    animations,
  };
}
