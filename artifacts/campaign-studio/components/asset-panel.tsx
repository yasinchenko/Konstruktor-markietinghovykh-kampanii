"use client";
import { useEffect, useRef, useState } from "react";
import { readCampaignAsset, removeCampaignAsset, uploadCampaignAsset, type CampaignAsset, type MaterialSegment } from "@workspace/api-client-react";
import type { AudienceRun } from "@/components/audience-editor";
import { problem } from "@/lib/util";

const TYPES = ["image/png", "image/jpeg", "image/webp"];
const MAX = 5_000_000;

function Thumb({ campaignId, asset }: { campaignId: string; asset: CampaignAsset }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let u: string | null = null, live = true;
    readCampaignAsset(campaignId, asset.id).then((b) => { if (!live) return; u = URL.createObjectURL(b); setUrl(u); }).catch(() => live && setFailed(true));
    return () => { live = false; if (u) URL.revokeObjectURL(u); };
  }, [campaignId, asset.id]);
  if (failed) return <div className="as-thumb as-thumb-x">нет превью</div>;
  if (!url) return <div className="as-thumb skel" />;
  return <img className="as-thumb" src={url} alt={"Изображение " + asset.filename} />;
}

/** Step 4 addition: images for email, linked to a segment. Stored by the server. */
export function AssetPanel({ campaignId, assets, segments, readOnly, run, onChanged }: {
  campaignId: string; assets: CampaignAsset[]; segments: MaterialSegment[]; readOnly: boolean; run: AudienceRun; onChanged: () => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [seg, setSeg] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const segId = seg || segments.find((s) => s.key === "all")?.id || segments[0]?.id || "";
  const localErr = file ? (!TYPES.includes(file.type) ? "Только PNG, JPEG или WebP." : file.size > MAX ? "Файл больше 5 000 000 байт (" + file.size.toLocaleString("ru-RU") + ")." : null) : null;

  async function upload() {
    if (!file || localErr || !segId) return;
    setBusy(true); setErr(null);
    try {
      await run((h) => uploadCampaignAsset(campaignId, { file, segment_id: segId }, { headers: h }));
      setFile(null); if (input.current) input.current.value = "";
      onChanged();
    } catch (x) { setErr(problem(x).message); } finally { setBusy(false); }
  }
  async function remove(a: CampaignAsset) {
    if (!window.confirm("Удалить изображение «" + a.filename + "»?")) return;
    setBusy(true); setErr(null);
    try { await run((h) => removeCampaignAsset(campaignId, a.id, { headers: h })); onChanged(); }
    catch (x) { setErr(problem(x).message); } finally { setBusy(false); }
  }
  const segName = (id: string | null) => segments.find((s) => s.id === id)?.name ?? "без сегмента";

  return (
    <section className="as" data-testid="section-assets">
      <div className="aud-block-head"><h3>Изображения для писем<span className="count">{assets.length}</span></h3></div>
      <p className="mute" style={{ marginTop: 8 }}>PNG, JPEG или WebP, не больше 5 000 000 байт (ровно 5 000 000 — можно). Удаление и замена не трогают тексты материалов. Каждое изображение привязано к сегменту email-рассылки.</p>
      {assets.length === 0 ? <p className="mute" style={{ marginTop: 10 }}>Изображений пока нет.</p> : (
        <ul className="as-grid">
          {assets.map((a) => (
            <li key={a.id} className="as-item">
              <Thumb campaignId={campaignId} asset={a} />
              <div className="as-meta"><strong>{a.filename}</strong><span className="mono-sm">{a.mime}</span><span>{segName(a.segment_id)}</span></div>
              {!readOnly && <button type="button" className="btn-link danger" disabled={busy} onClick={() => remove(a)} data-testid={"button-remove-asset-" + a.id}>Удалить</button>}
            </li>
          ))}
        </ul>
      )}
      {!readOnly && (
        <div className="as-up">
          <label className={"drop" + (file ? " has" : "")}>
            <span><span className="drop-name">{file ? file.name : "Выбрать изображение"}</span>{file && <span className="drop-size"> {file.size.toLocaleString("ru-RU")} байт</span>}</span>
            <input ref={input} type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setErr(null); }} data-testid="input-asset-file" />
          </label>
          <select className="input input-sm" value={segId} onChange={(e) => setSeg(e.target.value)} aria-label="Сегмент">
            {segments.map((s) => <option key={s.id} value={s.id}>{s.key} · {s.name}</option>)}
          </select>
          <button type="button" className="btn btn-sm" disabled={!file || !!localErr || busy || !segId} onClick={upload} data-testid="button-upload-asset">{busy ? "Загружаем…" : "Загрузить"}</button>
        </div>
      )}
      {(localErr || err) && <div className="err" role="alert">{localErr ?? err}</div>}
    </section>
  );
}
