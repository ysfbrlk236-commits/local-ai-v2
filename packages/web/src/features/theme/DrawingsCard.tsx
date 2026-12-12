import { useEffect, useRef, useState } from "react";
import {
  addDrawing,
  listDrawings,
  removeDrawing,
  type StoredDrawing,
} from "../../lib/drawings-store";
import { useUi } from "../../stores/ui";

/**
 * Tema sayfasında "Çizimlerim" bölümü. Pixel art, sprite ve animasyonlu
 * GIF'leri yükleyip küçük önizlemelerini gösterir. Menüye bağlama bir
 * sonraki adımda eklenecek; şimdilik deneme ve görüntüleme amaçlı.
 */
export function DrawingsCard() {
  const t = useUi((s) => s.t);
  const input = useRef<HTMLInputElement>(null);
  const [items, setItems] = useState<StoredDrawing[]>([]);
  const [urls, setUrls] = useState<Record<number, string>>({});
  const [error, setError] = useState<string | null>(null);

  const refresh = async () => setItems(await listDrawings());

  useEffect(() => {
    void refresh();
  }, []);

  // Önizleme URL'leri listeden çıkınca serbest bırakılır.
  useEffect(() => {
    const next: Record<number, string> = {};
    for (const item of items) next[item.id] = URL.createObjectURL(item.blob);
    setUrls(next);
    return () => {
      for (const url of Object.values(next)) URL.revokeObjectURL(url);
    };
  }, [items]);

  const pick = async (files: FileList | null) => {
    if (!files) return;
    setError(null);
    try {
      for (const file of Array.from(files)) await addDrawing(file);
      await refresh();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const remove = async (id: number) => {
    await removeDrawing(id);
    await refresh();
  };

  return (
    <section className="card">
      <h2 className="card__title">{t("theme.drawings.title")}</h2>
      <p className="card__hint">{t("theme.drawings.hint")}</p>
      <input
        ref={input}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
        multiple
        hidden
        onChange={(event) => {
          void pick(event.target.files);
          event.target.value = "";
        }}
      />
      <div className="row">
        <button type="button" className="button" onClick={() => input.current?.click()}>
          {t("theme.drawings.add")}
        </button>
      </div>
      {error && <p className="model__error">{error}</p>}
      {items.length === 0 ? (
        <p className="hint">{t("theme.drawings.empty")}</p>
      ) : (
        <ul className="drawings">
          {items.map((item) => (
            <li key={item.id} className="drawing">
              <div className="drawing__frame">
                {urls[item.id] && <img src={urls[item.id]} alt={item.name} />}
              </div>
              <span className="drawing__name" title={item.name}>{item.name}</span>
              <button type="button" className="button button--ghost" onClick={() => void remove(item.id)}>
                {t("theme.drawings.remove")}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
