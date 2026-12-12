import { z } from "zod";
import { MODELS_DIR } from "../config.js";
import { llamaEngine, startLlama } from "../engines/llama.js";
import { HttpError } from "../http/errors.js";
import type { Router } from "../http/router.js";
import { findProjectorFor } from "../models/projector.js";
import { getProvider, listProviderDescriptors } from "../providers/registry.js";
import type { ProviderId } from "../providers/types.js";
import { resolveInside } from "../security/paths.js";
import { petStatus, startPet, stopPet } from "../desktop/pet.js";
import { listLocalModels } from "./models.js";

const Image = z.object({
  base64: z.string().min(1).max(15_000_000),
  mimeType: z.string().max(60).optional(),
});

const Animation = z.object({
  key: z.string().regex(/^[a-z0-9_-]{1,40}$/),
  label: z.string().min(1).max(60),
  kind: z.enum(["builtin", "custom"]),
  trigger: z.enum(["random", "menu"]).optional(),
  loops: z.number().int().min(1).max(10).optional(),
  image: Image,
});

const StartBody = z.object({
  name: z.string().min(1).max(40),
  scale: z.number().min(0.25).max(4),
  facing: z.enum(["left", "right"]),
  movement: z.enum(["none", "horizontal", "free"]),
  gravity: z.boolean(),
  speed: z.number().int().min(1).max(12),
  flee: z.boolean(),
  sleep: z.boolean(),
  sleepAfterSec: z.number().int().min(10).max(3600),
  animations: z.array(Animation).min(1).max(20),
});

const PrepareBody = z.object({
  provider: z.string().max(40),
  model: z.string().min(1).max(400),
});

export interface PetModelGroup {
  provider: string;
  label: string;
  models: Array<{ id: string; label: string }>;
  error: string | null;
}

/** Uygulamanın model menüsüyle aynı ad kısaltması. */
export function shortModelName(filename: string): string {
  return filename.replace(/\.gguf$/i, "").replace(/[-_.]Q\d.*$/i, "");
}

const MAX_PER_GROUP = 40;

/**
 * Pet'in menüsü. Uygulamanın kendi model menüsüyle aynı kural: yalnızca
 * indirilmiş yerel modeller ve anahtarı girilmiş bulut sağlayıcıları.
 * Liste sunucuda düz bir yapıya indirgenir; PowerShell tarafı yalnızca okur.
 */
export async function petModelGroups(): Promise<PetModelGroup[]> {
  const groups: PetModelGroup[] = [];

  const local = listLocalModels().filter((m) => !m.isEmbedding && !m.error);
  if (local.length > 0) {
    groups.push({
      provider: "llamacpp",
      label: "Yerel modeller",
      models: local.slice(0, MAX_PER_GROUP).map((m) => ({ id: m.filename, label: shortModelName(m.filename) })),
      error: null,
    });
  }

  const cloud = listProviderDescriptors().filter((d) => d.id !== "llamacpp" && d.hasKey);
  const results = await Promise.all(
    cloud.map(async (descriptor): Promise<PetModelGroup> => {
      try {
        const models = await getProvider(descriptor.id as ProviderId).listModels();
        const sorted = [...models].sort((a, b) => Number(Boolean(b.free)) - Number(Boolean(a.free)));
        return {
          provider: descriptor.id,
          label: descriptor.label,
          models: sorted.slice(0, MAX_PER_GROUP).map((m) => ({ id: m.id, label: m.label || m.id })),
          error: null,
        };
      } catch (err) {
        return { provider: descriptor.id, label: descriptor.label, models: [], error: (err as Error).message };
      }
    }),
  );
  return [...groups, ...results];
}

export function registerPetRoutes(router: Router): void {
  router.get("/api/pet", {}, () => petStatus());

  router.get("/api/pet/models", {}, async () => ({ groups: await petModelGroups() }));

  /** Yerel model seçildiyse motoru o modelle hazırlar; zaten yüklüyse dokunmaz. */
  router.post("/api/pet/prepare", { body: PrepareBody }, async ({ body }) => {
    if (body.provider !== "llamacpp") return { ok: true };
    const status = llamaEngine.status();
    if (status.state === "ready" && status.model === body.model) return { ok: true };
    const modelPath = resolveInside(MODELS_DIR, body.model);
    const projector = findProjectorFor(MODELS_DIR, body.model);
    try {
      const next = await startLlama(
        modelPath,
        projector ? { projectorPath: resolveInside(MODELS_DIR, projector) } : {},
      );
      if (next.state !== "ready") {
        throw new Error(next.error ?? "Motor başlatılamadı.");
      }
    } catch (err) {
      throw HttpError.conflict("engine_failed", (err as Error).message);
    }
    return { ok: true };
  });

  router.post("/api/pet/start", { body: StartBody }, ({ body }) => {
    try {
      startPet(body);
    } catch (err) {
      throw HttpError.conflict("pet_failed", (err as Error).message);
    }
    return petStatus();
  });

  router.post("/api/pet/stop", {}, () => {
    stopPet();
    return petStatus();
  });
}
