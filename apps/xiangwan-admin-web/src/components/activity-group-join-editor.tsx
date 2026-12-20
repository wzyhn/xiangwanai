"use client";
import { useEffect, useRef, useState } from "react";
import { Button } from "tdesign-react";
import { displayError, operationKey, ownedDefinitiveFailure } from "@/lib/api";
import { uploadActivityImage, isActivityImageRef } from "@/lib/images";
import { isDetailBlockList, splitActivityNotice, validateDetailBlocks } from "@/lib/detail-blocks";
import { requestConfirmation } from "@/lib/required-reason-dialog";
import type { Instance, InstanceDetailBlock, RegistrationSettings } from "@/lib/types";
import { RegistrationSettingsFields, initialRegistrationSettings } from "./registration-settings-fields";
import { ActivityImage } from "./activity-image";
import { OwnedRecoveryStatus } from "./owned-recovery-status";
import { useOwnedRecovery } from "./use-owned-recovery";
import { requestDiscardChanges, useEditorLeaveGuard } from "./use-editor-leave-guard";

type Pending = { operation: string; body: {
 group_join_image_url: string; expected_presentation_revision: number;
 registration_settings?: RegistrationSettings; detail_blocks?: InstanceDetailBlock[];
} };
function settingsFor(instance: Instance): RegistrationSettings {
 return (instance.registration_settings?.notice_version ? instance.registration_settings : null) || { ...initialRegistrationSettings, group_join_enabled: !!instance.group_join_image_url };
}
function readPending(raw: string | null): Pending | null {
 try {
  const p = JSON.parse(raw || "null") as Pending | null;
  if (!p || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(p.operation) ||
   !p.body || !Number.isSafeInteger(p.body.expected_presentation_revision) || p.body.expected_presentation_revision < 1 ||
   typeof p.body.group_join_image_url !== "string" || (p.body.group_join_image_url && !isActivityImageRef(p.body.group_join_image_url)) ||
   Object.keys(p.body).some(k => !["group_join_image_url", "expected_presentation_revision", "registration_settings", "detail_blocks"].includes(k))) return null;
  const s = p.body.registration_settings;
  if (s && (typeof s.notice_text !== "string" || Array.from(s.notice_text).length > 4000 || typeof s.group_join_hint !== "string" || Array.from(s.group_join_hint).length > 500 || typeof s.group_join_enabled !== "boolean" || !Number.isSafeInteger(s.notice_version) || s.notice_version < 0 || (s.group_join_enabled && !p.body.group_join_image_url))) return null;
  if (p.body.detail_blocks && (!isDetailBlockList(p.body.detail_blocks) || validateDetailBlocks(p.body.detail_blocks))) return null;
  return p;
 } catch { return null; }
}
export function ActivityGroupJoinEditor({ instance, disabled, onSaved, onEditingChange }: {
 instance: Instance; disabled: boolean; onSaved: () => Promise<void>; onEditingChange: (value: boolean) => void;
}) {
 const recovery = useOwnedRecovery(`xiangwan-admin:group-join:${instance.id}:v1`);
 const [editing, setEditing] = useState(false), [saving, setSaving] = useState(false), [uploading, setUploading] = useState(false);
 const [settings, setSettings] = useState(settingsFor(instance)), [image, setImage] = useState(instance.group_join_image_url || "");
 const [revision, setRevision] = useState(instance.presentation_revision || 1);
 const [pending, setPending] = useState<Pending | null>(null), [message, setMessage] = useState("");
 const [convertedBlocks, setConvertedBlocks] = useState<InstanceDetailBlock[] | null>(null);
 const busy = useRef(false), active = useRef(true);
 const currentInstance = useRef(instance);
 useEffect(() => { currentInstance.current = instance; }, [instance]);
 useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
 useEffect(() => { onEditingChange(editing || !!pending || saving || uploading); }, [editing, pending, saving, uploading, onEditingChange]);
 useEffect(() => {
  if (!recovery.ready) return;
  const restored = readPending(recovery.raw);
  if (recovery.raw && !restored) { recovery.block(); return; }
  if (restored) {
   setPending(restored); setSettings(restored.body.registration_settings || settingsFor(currentInstance.current)); setImage(restored.body.group_join_image_url);
   setRevision(restored.body.expected_presentation_revision); setConvertedBlocks(restored.body.detail_blocks || null); setEditing(true);
   setMessage("上次保存结果未知，已保留原操作，请核对后重试。");
  }
 }, [recovery, instance.id]);
 const frozen = disabled || !recovery.ready || saving || uploading || !!pending;
 const dirty = editing && (JSON.stringify(settings) !== JSON.stringify(settingsFor(instance)) || image !== (instance.group_join_image_url || "") || convertedBlocks !== null);
 useEditorLeaveGuard({ dirty, pending: !!pending, busy: saving || uploading });
 const legacy = !instance.registration_settings?.notice_version ? splitActivityNotice(instance.detail_blocks || []) : null;
 function start() { setSettings(settingsFor(instance)); setImage(instance.group_join_image_url || ""); setRevision(instance.presentation_revision || 1); setConvertedBlocks(null); setMessage(""); setEditing(true); }
 async function save() {
  if (busy.current || !recovery.ready || uploading || disabled) return;
  if (Array.from(settings.notice_text).length > 4000 || Array.from(settings.group_join_hint).length > 500) { setMessage("活动须知最多 4000 字，进群提示最多 500 字。"); return; }
  if (settings.group_join_enabled && !image) { setMessage("请添加进群图片，或关闭扫码进群。"); return; }
  const request: Pending = pending || { operation: operationKey(), body: { expected_presentation_revision: revision,
   registration_settings: settings, group_join_image_url: image, ...(convertedBlocks ? { detail_blocks: convertedBlocks } : {}) } };
  const raw = JSON.stringify(request);
  try { recovery.write(raw); } catch (reason) { setMessage(`无法保存重试记录，本次尚未提交。${displayError(reason)}`); return; }
  busy.current = true; setPending(request); setSaving(true); setMessage("");
  let confirmed = false;
  try {
   await recovery.request(`/instances/${instance.id}`, { method: "PATCH", headers: await recovery.headers(request.operation), body: JSON.stringify(request.body) });
   confirmed = true;
   if (!recovery.clear(raw)) { setMessage("保存已确认，操作记录尚未清理，请核对原操作。"); return; }
   setPending(null); setEditing(false); setConvertedBlocks(null); await onSaved(); setMessage("报名设置已保存，须知与正文分别维护。");
  } catch (reason) {
   if (confirmed) setMessage("保存已确认，重新读取失败，请刷新核对。");
   else if (ownedDefinitiveFailure(reason)) {
    if (recovery.clear(raw)) setPending(null);
    setMessage(`${displayError(reason)} 当前输入已保留；取消后重新编辑可读取最新版本。`);
    try { await onSaved(); } catch { /* Keep the draft when reload fails too. */ }
   } else setMessage("保存结果未知，已冻结原请求。请核对后用原操作重试。");
  } finally { busy.current = false; if (active.current) setSaving(false); }
 }
 return <section className="panel activity-editor-section" id="activity-group-join">
  <div className="panel-head"><div><h2>报名须知与报名成功</h2><p>须知在确认报名页展示，进群图片在报名成功后展示。</p></div>
   {!editing && <Button tag="button" type="button" variant="outline" disabled={disabled || !recovery.ready} onClick={start}>编辑报名设置</Button>}
  </div>
  <OwnedRecoveryStatus recovery={recovery} />
  {message && <p className="form-message" role="status">{message}</p>}
  {editing ? <>
   {legacy?.notice && convertedBlocks === null && <div className="inline-message"><p>正文中发现“活动须知”同名段落。请确认它属于报名须知后再迁移；迁移前的正文会保留在版本记录中。</p>
    <Button tag="button" type="button" variant="outline" disabled={frozen} onClick={async () => {
     if (!(await requestConfirmation({ title: "迁移报名须知", description: "这段内容会移到确认报名页。正文会移除对应两块，余下内容保持原顺序。", confirmLabel: "迁移须知", confirmTheme: "primary" })) || !active.current) return;
     setSettings(s => ({ ...s, notice_text: legacy.notice })); setConvertedBlocks(legacy.blocks);
    }}>迁移这段旧报名须知</Button></div>}
   <RegistrationSettingsFields value={settings} image={image} disabled={frozen} onChange={setSettings} onImage={url => { setImage(url); setMessage(url ? "图片已上传，请保存后生效。" : "图片已从当前草稿移除，保存后生效。"); }} onError={setMessage} onBusyChange={setUploading}
    uploadImage={async file => { const identity = await recovery.check(); const url = await uploadActivityImage(file, { "X-Xiangwan-CSRF-Token": identity.csrf }); await recovery.check(); if (!active.current) throw new Error("页面已关闭，请重新核对图片。"); return url; }} />
   <div className="detail-block-toolbar detail-block-actions"><Button tag="button" type="button" variant="outline" disabled={saving || uploading || !!pending} onClick={async () => {
    if (dirty && !(await requestDiscardChanges())) return;
    setEditing(false); setConvertedBlocks(null); setMessage("");
   }}>取消编辑</Button><Button tag="button" type="button" theme="primary" loading={saving} disabled={disabled || !recovery.ready || saving || uploading} onClick={() => void save()}>{saving ? "正在保存…" : pending ? "核对原操作并重试" : "保存报名设置"}</Button></div>
  </> : <div className="registration-settings-summary">{settingsFor(instance).group_join_enabled && instance.group_join_image_url && <div className="registration-group-preview"><ActivityImage src={instance.group_join_image_url} alt="已保存的进群图片" /></div>}<p><b>报名须知：</b>{settingsFor(instance).notice_text || "使用通用提醒"}</p><p><b>扫码进群：</b>{settingsFor(instance).group_join_enabled && instance.group_join_image_url ? "已启用" : "未启用"}</p></div>}
 </section>;
}
