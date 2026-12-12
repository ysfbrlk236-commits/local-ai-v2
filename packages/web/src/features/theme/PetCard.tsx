import { useEffect, useMemo, useState } from "react";
import { petApi, type PetStatus } from "../../lib/api";
import { DRAWINGS_CHANGED, listDrawings, type StoredDrawing } from "../../lib/drawings-store";
import {
  BUILTIN_SLOTS,
  loadProfiles,
  newCustomSlot,
  newProfile,
  profileProblem,
  saveProfiles,
  toStartRequest,
  usableForPet,
  type BuiltinSlot,
  type CustomSlot,
  type PetProfileDraft,
} from "../../lib/pet-profiles";
import { useUi } from "../../stores/ui";

/**
 * Masaüstü pet'i: birden çok profil (karakter), boyut, hareket biçimi,
 * yerçekimi, kaçma, uyku ve animasyon yuvaları. Yerleşik yuvaların yanında
 * kullanıcı kendi çizdiği animasyonlar için boş yuva ekleyebilir.
 */
export function PetCard() {
  const t = useUi((s) => s.t);
  const [{ profiles, currentId }, setStore] = useState(loadProfiles);
  const [drawings, setDrawings] = useState<StoredDrawing[]>([]);
  const [status, setStatus] = useState<PetStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const profile = profiles.find((p) => p.id === currentId) ?? profiles[0]!;
  const usable = useMemo(() => drawings.filter(usableForPet), [drawings]);
  const ids = useMemo(() => new Set(usable.map((d) => d.id)), [usable]);

  const thumbs = useMemo(() => {
    const map: Record<number, string> = {};
    for (const d of usable) map[d.id] = URL.createObjectURL(d.blob);
    return map;
  }, [usable]);
  useEffect(() => () => Object.values(thumbs).forEach((u) => URL.revokeObjectURL(u)), [thumbs]);

  useEffect(() => {
    const refresh = () => void listDrawings().then(setDrawings);
    refresh();
    globalThis.addEventListener?.(DRAWINGS_CHANGED, refresh);
    petApi.status().then(setStatus).catch(() => setStatus(null));
    return () => globalThis.removeEventListener?.(DRAWINGS_CHANGED, refresh);
  }, []);

  const commit = (nextProfiles: PetProfileDraft[], nextId = currentId) => {
    saveProfiles(nextProfiles, nextId);
    setStore({ profiles: nextProfiles, currentId: nextId });
  };
  const patch = (change: Partial<PetProfileDraft>) =>
    commit(profiles.map((p) => (p.id === profile.id ? { ...p, ...change } : p)));
  const setSlot = (slot: BuiltinSlot, value: string) => {
    const slots = { ...profile.slots };
    if (value) slots[slot] = Number(value);
    else delete slots[slot];
    patch({ slots });
  };
  const setCustom = (id: string, change: Partial<CustomSlot>) =>
    patch({ custom: profile.custom.map((c) => (c.id === id ? { ...c, ...change } : c)) });

  const addProfile = () => {
    const next = newProfile(t("theme.pet.newName"));
    commit([...profiles, next], next.id);
  };
  const duplicateProfile = () => {
    const copy = { ...structuredClone(profile), id: newProfile().id, name: `${profile.name} 2`.slice(0, 40) };
    commit([...profiles, copy], copy.id);
  };
  const deleteProfile = () => {
    if (profiles.length <= 1) return;
    const rest = profiles.filter((p) => p.id !== profile.id);
    commit(rest, rest[0]!.id);
  };

  const problem = profileProblem(profile, ids);

  const start = async () => {
    if (problem) return;
    setBusy(true);
    setError(null);
    try {
      const request = await toStartRequest(profile, usable, (slot) => t(`theme.pet.slot.${slot}`));
      setStatus(await petApi.start(request));
      // Betik açılışta hata verirse birkaç saniye içinde kapanır; sebebi göster.
      setTimeout(() => {
        petApi.status().then(setStatus).catch(() => undefined);
      }, 4000);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const stop = async () => {
    setBusy(true);
    try {
      setStatus(await petApi.stop());
    } finally {
      setBusy(false);
    }
  };

  if (status && !status.supported) {
    return (
      <section className="card">
        <h2 className="card__title">{t("theme.pet.title")}</h2>
        <p className="hint">{t("theme.pet.unsupported")}</p>
      </section>
    );
  }

  const drawingSelect = (value: number | undefined | null, onChange: (v: string) => void, emptyLabel: string) => (
    <span className="pet-slot__pick">
      <span className="pet-slot__thumb">
        {value != null && thumbs[value] && <img src={thumbs[value]} alt="" />}
      </span>
      <select className="input" value={value ?? ""} onChange={(e) => onChange(e.target.value)}>
        <option value="">{emptyLabel}</option>
        {usable.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
      </select>
    </span>
  );

  return (
    <section className="card pet-card">
      <h2 className="card__title">{t("theme.pet.title")}</h2>
      <p className="card__hint">{t("theme.pet.hint")}</p>

      {/* Profiller */}
      <div className="pet-card__profiles">
        <label className="pet-field">
          <span>{t("theme.pet.profile")}</span>
          <select className="input" value={profile.id} onChange={(e) => commit(profiles, e.target.value)}>
            {profiles.map((p) => <option key={p.id} value={p.id}>{p.name || t("theme.pet.unnamed")}</option>)}
          </select>
        </label>
        <div className="row">
          <button type="button" className="button button--ghost" onClick={addProfile}>{t("theme.pet.newProfile")}</button>
          <button type="button" className="button button--ghost" onClick={duplicateProfile}>{t("theme.pet.duplicate")}</button>
          <button type="button" className="button button--ghost" disabled={profiles.length <= 1} onClick={deleteProfile}>
            {t("theme.pet.deleteProfile")}
          </button>
        </div>
      </div>

      <div className="pet-card__grid">
        <label className="pet-field">
          <span>{t("theme.pet.name")}</span>
          <input className="input" maxLength={40} value={profile.name} placeholder={t("theme.pet.namePlaceholder")}
            onChange={(e) => patch({ name: e.target.value })} />
        </label>
        <label className="slider">
          <span className="slider__head">
            <span>{t("theme.pet.size")}</span>
            <span className="slider__value">{Math.round(profile.scale * 100)}%</span>
          </span>
          <input type="range" min={25} max={400} step={5} value={Math.round(profile.scale * 100)}
            onChange={(e) => patch({ scale: Number(e.target.value) / 100 })} />
        </label>
        <label className="pet-field">
          <span>{t("theme.pet.facing")}</span>
          <select className="input" value={profile.facing} onChange={(e) => patch({ facing: e.target.value as PetProfileDraft["facing"] })}>
            <option value="right">{t("theme.pet.facingRight")}</option>
            <option value="left">{t("theme.pet.facingLeft")}</option>
          </select>
        </label>
        <label className="pet-field">
          <span>{t("theme.pet.movement")}</span>
          <select className="input" value={profile.movement} onChange={(e) => patch({ movement: e.target.value as PetProfileDraft["movement"] })}>
            <option value="none">{t("theme.pet.moveNone")}</option>
            <option value="horizontal">{t("theme.pet.moveHorizontal")}</option>
            <option value="free">{t("theme.pet.moveFree")}</option>
          </select>
        </label>
        <label className="slider">
          <span className="slider__head">
            <span>{t("theme.pet.speed")}</span>
            <span className="slider__value">{profile.speed}</span>
          </span>
          <input type="range" min={1} max={12} value={profile.speed} disabled={profile.movement === "none"}
            onChange={(e) => patch({ speed: Number(e.target.value) })} />
        </label>
        <label className="slider">
          <span className="slider__head">
            <span>{t("theme.pet.sleepAfter")}</span>
            <span className="slider__value">{profile.sleepAfterSec} {t("theme.pet.seconds")}</span>
          </span>
          <input type="range" min={10} max={600} step={5} value={Math.min(600, profile.sleepAfterSec)} disabled={!profile.sleep}
            onChange={(e) => patch({ sleepAfterSec: Number(e.target.value) })} />
        </label>
      </div>

      <div className="pet-card__checks">
        <label className="check">
          <input type="checkbox" checked={profile.gravity && profile.movement !== "free"} disabled={profile.movement === "free"}
            onChange={() => patch({ gravity: !profile.gravity })} />
          {t("theme.pet.gravity")}
        </label>
        <label className="check">
          <input type="checkbox" checked={profile.flee} onChange={() => patch({ flee: !profile.flee })} />
          {t("theme.pet.flee")}
        </label>
        <label className="check">
          <input type="checkbox" checked={profile.sleep} onChange={() => patch({ sleep: !profile.sleep })} />
          {t("theme.pet.sleep")}
        </label>
      </div>
      {profile.movement === "free" && <p className="hint">{t("theme.pet.gravityFreeHint")}</p>}

      {/* Animasyon yuvaları */}
      <h3 className="regions__group-title">{t("theme.pet.animations")}</h3>
      {usable.length === 0 ? (
        <p className="hint">{t("theme.pet.noDrawings")}</p>
      ) : (
        <>
          <p className="card__hint">{t("theme.pet.animationsHint")}</p>
          <ul className="pet-slots">
            {BUILTIN_SLOTS.map((slot) => (
              <li key={slot} className="pet-slot">
                <span className="pet-slot__label">
                  {t(`theme.pet.slot.${slot}`)}
                  {slot === "idle" && <span className="pet-slot__req"> *</span>}
                </span>
                {drawingSelect(profile.slots[slot], (v) => setSlot(slot, v),
                  slot === "idle" ? t("theme.pet.choose") : t("theme.pet.useIdle"))}
              </li>
            ))}
          </ul>

          <h3 className="regions__group-title">{t("theme.pet.custom")}</h3>
          <p className="card__hint">{t("theme.pet.customHint")}</p>
          {profile.custom.length > 0 && (
            <ul className="pet-slots">
              {profile.custom.map((c) => (
                <li key={c.id} className="pet-slot pet-slot--custom">
                  <input className="input" maxLength={60} value={c.label} placeholder={t("theme.pet.customName")}
                    onChange={(e) => setCustom(c.id, { label: e.target.value })} />
                  {drawingSelect(c.drawingId, (v) => setCustom(c.id, { drawingId: v ? Number(v) : null }), t("theme.pet.empty"))}
                  <select className="input" value={c.trigger}
                    onChange={(e) => setCustom(c.id, { trigger: e.target.value as CustomSlot["trigger"] })}>
                    <option value="random">{t("theme.pet.triggerRandom")}</option>
                    <option value="menu">{t("theme.pet.triggerMenu")}</option>
                  </select>
                  <label className="pet-field pet-field--inline">
                    <span>{t("theme.pet.loops")}</span>
                    <input className="input" type="number" min={1} max={10} value={c.loops}
                      onChange={(e) => setCustom(c.id, { loops: Math.min(10, Math.max(1, Number(e.target.value) || 1)) })} />
                  </label>
                  <button type="button" className="button button--ghost"
                    onClick={() => patch({ custom: profile.custom.filter((x) => x.id !== c.id) })}>
                    {t("theme.pet.remove")}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="row">
            <button type="button" className="button button--ghost" disabled={profile.custom.length >= 12}
              onClick={() => patch({ custom: [...profile.custom, newCustomSlot()] })}>
              {t("theme.pet.addCustom")}
            </button>
          </div>
        </>
      )}

      <div className="row pet-card__actions">
        <button type="button" className="button" disabled={busy || problem !== null} onClick={() => void start()}>
          {status?.running ? t("theme.pet.restart") : t("theme.pet.start")}
        </button>
        {status?.running && (
          <button type="button" className="button button--ghost" disabled={busy} onClick={() => void stop()}>
            {t("theme.pet.stop")}
          </button>
        )}
        {status?.running && <span className="hint">{t("theme.pet.running")}</span>}
      </div>
      {problem && <p className="hint">{t(`theme.pet.problem.${problem}`)}</p>}
      {error && <p className="model__error">{error}</p>}
      {!status?.running && status?.error && (
        <p className="model__error">{t("theme.pet.crashed", { error: status.error })}</p>
      )}
    </section>
  );
}
