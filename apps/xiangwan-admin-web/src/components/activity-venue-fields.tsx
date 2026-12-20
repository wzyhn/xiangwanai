"use client";
import { ActivityEditorInput } from "./activity-editor-input";
import { ActivitySelect } from "./activity-select";
import { withRequest } from "@/lib/request";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { LocationIcon, SearchIcon } from "tdesign-icons-react";
import { Button, Link } from "tdesign-react";
import { api, displayError, readOperatorIdentity } from "@/lib/api";
import { activityAreas } from "@/lib/session-basic";
import type { InstanceDetail, Session } from "@/lib/types";
import { mapPickerUrl, parseTencentVenue, parseVenueCoordinates, savedVenues, tencentPickerMessageOrigins, type VenueSelection } from "@/lib/venue-picker";
import { AdminDialog } from "./admin-dialog";

type VenueDraft = Required<VenueSelection>;
// The installed Link forwards native anchor attributes at runtime.
const mapLinkSecurity = { rel: "noopener noreferrer" };

export function ActivityVenueFields({ draft, onChange, disabled = false, seriesId = "", sessions = [] }: {
  draft: VenueDraft;
  onChange: (patch: Partial<VenueDraft>) => void;
  disabled?: boolean;
  seriesId?: string;
  sessions?: Session[];
}) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"map" | "recent">("map");
  const [mapKey, setMapKey] = useState("");
  const [mapLoading, setMapLoading] = useState(false);
  const [mapError, setMapError] = useState("");
  const [mapVersion, setMapVersion] = useState(0);
  const [venues, setVenues] = useState<VenueSelection[]>([]);
  const [recentLoading, setRecentLoading] = useState(false);
  const [recentError, setRecentError] = useState("");
  const [search, setSearch] = useState("");
  const [coordinateInput, setCoordinateInput] = useState("");
  const [coordinateError, setCoordinateError] = useState("");
  const [manual, setManual] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  const epoch = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const clipboardRevision = useRef(0);
  useLayoutEffect(() => { clipboardRevision.current += 1; }, [draft.area, draft.venueName, draft.address, draft.longitude, draft.latitude]);
  const current = useRef({ disabled, onChange });
  useLayoutEffect(() => { current.current = { disabled, onChange }; }, [disabled, onChange]);

  useEffect(() => {
    epoch.current += 1;
    controller.current?.abort();
    setVenues([]);
    setRecentLoading(false);
    setRecentError("");
    if (disabled) setOpen(false);
    return () => { epoch.current += 1; controller.current?.abort(); };
  }, [disabled, seriesId]);

  useEffect(() => {
    if (!open) return;
    const cancel = new AbortController();
    setMapLoading(true);
    setMapError("");
    withRequest("/api/location-picker", { cache: "no-store", signal: cancel.signal }, async (response) => {
        if (!response.ok) throw new Error("地图暂时无法加载，请重试。");
        const value = await response.json();
        if (cancel.signal.aborted) return;
        setMapKey(value.enabled === true && typeof value.key === "string" && /^[A-Za-z0-9-]{20,128}$/.test(value.key) ? value.key : "");
      }).catch(() => { if (!cancel.signal.aborted) setMapError("地图暂时无法加载，请重试或使用已有场地。"); })
      .finally(() => { if (!cancel.signal.aborted) setMapLoading(false); });
    return () => cancel.abort();
  }, [open, mapVersion]);

  useEffect(() => {
    if (!open || tab !== "map" || !mapKey || disabled) return;
    const receive = (event: MessageEvent) => {
      if (current.current.disabled || !tencentPickerMessageOrigins.has(event.origin) || !frame.current || event.source !== frame.current.contentWindow) return;
      const venue = parseTencentVenue(event.data);
      if (!venue) return;
      clipboardRevision.current += 1;
      current.current.onChange(venue);
      setCoordinateError("");
      setOpen(false);
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [open, tab, mapKey, disabled]);

  async function showRecent() {
    if (disabled) return;
    setTab("recent");
    setVenues(savedVenues(sessions));
    if (!seriesId) return;
    controller.current?.abort();
    const cancel = new AbortController();
    controller.current = cancel;
    const token = ++epoch.current;
    setRecentLoading(true);
    setRecentError("");
    try {
      const owner = await readOperatorIdentity();
      if (token !== epoch.current || cancel.signal.aborted) return;
      const list = await api<{ items: { instance: { id: string } }[] }>(`/instances?series_id=${encodeURIComponent(seriesId)}&page=1&page_size=5`, { signal: cancel.signal });
      if (!Array.isArray(list.items)) throw new Error("无法读取已有场地。");
      const ids = list.items.slice(0, 5).map((row) => row.instance?.id).filter((id) => typeof id === "string" && /^[0-9a-f-]{36}$/i.test(id));
      const details = await Promise.allSettled(ids.map((id) => api<InstanceDetail>(`/instances/${id}`, { signal: cancel.signal })));
      const checked = await readOperatorIdentity();
      if (token !== epoch.current || cancel.signal.aborted || current.current.disabled) return;
      if (owner.owner !== checked.owner || owner.csrf !== checked.csrf) throw new Error("登录账号已变化，请重新选择地点。");
      const available = details.flatMap((result) => result.status === "fulfilled" && Array.isArray(result.value.sessions) ? result.value.sessions : []);
      setVenues(savedVenues([...sessions, ...available]));
      if (details.some((result) => result.status === "rejected")) setRecentError("部分历史场地未能读取，已读取的场地仍可选择。");
    } catch (reason) {
      if (token === epoch.current && !cancel.signal.aborted) { setVenues([]); setRecentError(displayError(reason)); }
    } finally { if (token === epoch.current) setRecentLoading(false); }
  }

  function close() {
    epoch.current += 1;
    controller.current?.abort();
    setRecentLoading(false);
    setOpen(false);
    setSearch("");
  }

  function applyCoordinates(value: string) {
    const parsed = parseVenueCoordinates(value);
    if (!parsed) { setCoordinateError("请填写完整的经度和纬度，例如 117.20, 39.08。"); return; }
    changeDraft(parsed);
    setCoordinateError("");
  }

  function changeDraft(patch: Partial<VenueDraft>) {
    clipboardRevision.current += 1;
    onChange(patch);
  }

  async function pasteCoordinates() {
    const token = epoch.current;
    const revision = ++clipboardRevision.current;
    try {
      const text = await navigator.clipboard.readText();
      if (token !== epoch.current || revision !== clipboardRevision.current || current.current.disabled) return;
      if (parseVenueCoordinates(text)) setCoordinateInput(text);
      applyCoordinates(text);
    } catch {
      if (token === epoch.current && revision === clipboardRevision.current) {
        setCoordinateError("未能读取剪贴板，请直接在坐标框中粘贴。");
      }
    }
  }

  const located = parseVenueCoordinates(`${draft.longitude},${draft.latitude}`);
  return <div className="activity-venue-fields full">
    <div className="activity-venue-heading">
      <b>活动地点</b>
      <Button tag="button" type="button" variant="outline" icon={<LocationIcon aria-hidden="true" />}
        disabled={disabled} onClick={() => { clipboardRevision.current += 1; setTab("map"); setOpen(true); }}>
        选择地点
      </Button>
    </div>
    <div className="field-grid">
      <label>区域 <span className="required-mark" aria-hidden="true">*</span>
        <ActivitySelect label="区域" field="area" disabled={disabled} value={draft.area}
          onChange={(value) => changeDraft({ area: value })} required
          options={activityAreas.map(([value, label]) => ({ value, label }))} />
      </label>
      <label>场地名称 <span className="required-mark">*</span><ActivityEditorInput disabled={disabled} field="venueName" value={draft.venueName} maxLength={200} onChange={(value) => changeDraft({ venueName: value })} placeholder="选择地点后自动填写，也可修改" required /></label>
      <label className="full">完整地址 <span className="required-mark">*</span><ActivityEditorInput disabled={disabled} field="address" value={draft.address} maxLength={500} onChange={(value) => changeDraft({ address: value })} placeholder="街道、门牌号及集合位置" required /></label>
    </div>
    <p className={`venue-position-status${located ? " located" : ""}`} role="status"><LocationIcon aria-hidden="true" />{located ? `已设置地图位置 · ${located.longitude}, ${located.latitude}` : "尚未设置地图位置，请先选择地点。"}</p>
    <details className="venue-coordinate-details" open={manual} onToggle={(event) => setManual(event.currentTarget.open)}>
      <summary>手动输入或粘贴坐标</summary>
      <div className="location-assist" onCompositionStart={() => { clipboardRevision.current += 1; }}>
        <label>
          地图坐标
          <ActivityEditorInput disabled={disabled} maxLength={160} value={coordinateInput}
            onChange={(value) => { clipboardRevision.current += 1; setCoordinateInput(value); }}
            placeholder="经度, 纬度，例如 117.20, 39.08" />
        </label>
        <Button tag="button" type="button" variant="outline" disabled={disabled}
          onClick={() => applyCoordinates(coordinateInput)}>填入坐标</Button>
        <Button tag="button" type="button" variant="text" disabled={disabled}
          onClick={() => void pasteCoordinates()}>从剪贴板粘贴</Button>
        {coordinateError && <p role="alert">{coordinateError}</p>}
      </div>
      <div className="field-grid">
        <label>经度 <span className="required-mark">*</span><ActivityEditorInput field="longitude" disabled={disabled} type="number" min={-180} max={180} step="any" value={draft.longitude} onChange={(value) => changeDraft({ longitude: value })} required /></label>
        <label>纬度 <span className="required-mark">*</span><ActivityEditorInput field="latitude" disabled={disabled} type="number" min={-90} max={90} step="any" value={draft.latitude} onChange={(value) => changeDraft({ latitude: value })} required /></label>
      </div>
    </details>
    {open && <AdminDialog title="选择活动地点" onClose={close}>
      <div className="venue-picker">
        <div className="venue-picker-tabs" role="group" aria-label="地点来源">
          <Button tag="button" type="button" variant={tab === "map" ? "base" : "outline"}
            theme={tab === "map" ? "primary" : "default"} aria-pressed={tab === "map"}
            icon={<LocationIcon aria-hidden="true" />} onClick={() => {
              controller.current?.abort();
              epoch.current += 1;
              setRecentLoading(false);
              setTab("map");
            }}>地图选点</Button>
          <Button tag="button" type="button" variant={tab === "recent" ? "base" : "outline"}
            theme={tab === "recent" ? "primary" : "default"} aria-pressed={tab === "recent"}
            onClick={() => void showRecent()}>已有场地</Button>
        </div>
        {tab === "map" ? <>
          <p>搜索并选择地点，自动填写场地、地址和坐标。</p>
          {mapLoading ? <p role="status">正在加载地图…</p> : mapError ? <p role="alert">{mapError}</p> : mapKey ?
            <iframe key={mapVersion} ref={frame} title="腾讯地图选点" src={mapPickerUrl(mapKey, draft.longitude, draft.latitude)} referrerPolicy="origin" sandbox="allow-scripts allow-same-origin allow-forms" className="venue-picker-map" /> :
            <p role="status">地图服务尚未就绪。可选择已有场地，或使用<Link href="https://lbs.qq.com/getPoint/" target="_blank" {...mapLinkSecurity}>腾讯地图坐标拾取工具</Link>后粘贴坐标。</p>}
          <Button tag="button" type="button" variant="text" disabled={mapLoading}
            onClick={() => setMapVersion((version) => version + 1)}>重新加载地图</Button>
        </> : <>
          <ActivityEditorInput type="search" label="搜索已有场地" value={search} onChange={setSearch}
            placeholder="搜索场地名称或地址" prefixIcon={<SearchIcon aria-hidden="true" />}
            onEnter={(_, event) => {
              if (!event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) event.preventDefault();
            }} />
          {recentLoading && <p role="status">正在读取本系列已有场地…</p>}
          {recentError && <p role="alert">{recentError}</p>}
          {!recentLoading && !venues.length && <p>本系列暂无可复用的场地，请使用地图选点。</p>}
          <div className="venue-picker-results">
            {venues.filter((venue) => `${venue.venueName} ${venue.address}`.includes(search.trim())).map((venue) => (
              <Button key={JSON.stringify(venue)} tag="button" type="button" variant="outline"
                icon={<LocationIcon aria-hidden="true" />} onClick={() => {
                  if (!current.current.disabled) changeDraft(venue);
                  close();
                }}>
                <span className="venue-result-copy"><b>{venue.venueName}</b><small>{venue.address}</small></span>
              </Button>
            ))}
          </div>
        </>}
      </div>
    </AdminDialog>}
  </div>;
}
