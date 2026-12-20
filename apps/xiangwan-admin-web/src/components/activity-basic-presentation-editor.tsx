"use client";
import { OwnedRecoveryStatus } from "@/components/owned-recovery-status";
import { useOwnedRecovery } from "@/components/use-owned-recovery";

import { requestDiscardChanges, useEditorLeaveGuard } from "./use-editor-leave-guard";
import { requestConfirmation } from "@/lib/required-reason-dialog";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { EditIcon } from "tdesign-icons-react";
import { Button, Textarea } from "tdesign-react";
import { ActivityEditorInput } from "./activity-editor-input";
import { ActivitySelect } from "./activity-select";
import { centsToYuan } from "@/lib/money";
import { formatShanghaiDateTime } from "@/lib/time";
import {
  ApiError,
  allPages,
  ownedDefinitiveFailure as definitiveFailure,
  displayError,
  operationKey,
} from "@/lib/api";
import {
  validateActivityImage,
  isActivityImageRef,
  resolveActivityImageUrl,
  uploadActivityImage,
} from "@/lib/images";
import { useActivityTypes } from "@/components/use-activity-types";
import {
  sessionBasicDraft,
  sessionBasicPayload,
  type SessionBasicDraft,
  type SessionBasicPayload,
} from "@/lib/session-basic";
import type { Instance, Session, Series } from "@/lib/types";
import type { ActivityPreviewData } from "./activity-preview";
import { ActivityCoverField } from "./activity-cover-field";
import { ActivitySessionFields } from "./activity-session-fields";

type PendingSave = {
  version: 2;
  title: string;
  cover: string;
  draft: SessionBasicDraft | null;
  selectedId: string;
  presentation: {
    operation: string;
    body: { title: string; cover_image_url: string; expected_presentation_revision: number;
      series_id?: string; expected_instance_version?: number; expected_series_version?: number };
    done: boolean;
  } | null;
  session: {
    operation: string;
    id: string;
    body: SessionBasicPayload & {
      expected_instance_version: number;
      expected_session_version: number;
      confirm_published_change?: boolean; change_reason?: string;
    };
    done: boolean;
  } | null;
};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
function canEditSession(status: Instance["status"], session?: Session) {
  return (status === "draft" && session?.status === "draft") ||
    (status === "published" && session?.status === "published" && session.operational_editable === true);
}

const correctionLabels: Record<keyof SessionBasicPayload, string> = {
  title: "场次名称", registration_start_at: "报名开始", registration_end_at: "报名截止",
  session_start_at: "活动开始", session_end_at: "活动结束", capacity: "人数上限",
  group_minimum: "成团人数", low_stock_threshold: "余量提醒", price_cents: "价格",
  delivery_mode: "参与方式", area: "区域", venue_name: "场地", address: "地址",
  longitude: "经度", latitude: "纬度", online_participation_mode: "线上方式",
  online_compliant: "线上合规", sort_order: "顺序",
};

function correctionValue(key: keyof SessionBasicPayload, value: SessionBasicPayload[keyof SessionBasicPayload] | undefined) {
  if (value === null || value === undefined || value === "") return "未填写";
  if (key === "price_cents" && typeof value === "number") return centsToYuan(value) + " 元";
  if (key.endsWith("_at") && typeof value === "string") return formatShanghaiDateTime(value);
  if (key === "delivery_mode") return value === "online" ? "线上" : "线下";
  if (typeof value === "boolean") return value ? "是" : "否";
  return String(value);
}

const recoveryKey = (id: string) => `xiangwan-admin:activity-basic:${id}:v2`;
function readPending(raw: string | null): PendingSave | null {
  try {
    const value = JSON.parse(raw || "null") as PendingSave | null;
    if (
      !value ||
      value.version !== 2 ||
      typeof value.title !== "string" ||
      !value.title.trim() ||
      [...value.title].length > 200 ||
      typeof value.cover !== "string" ||
      (value.cover !== "" && !isActivityImageRef(value.cover)) ||
      typeof value.selectedId !== "string"
    )
      return null;
    if (
      value.presentation &&
      (!uuid.test(value.presentation.operation) ||
        typeof value.presentation.done !== "boolean" ||
        value.presentation.body.title !== value.title ||
        value.presentation.body.cover_image_url !== value.cover ||
        !Number.isSafeInteger(value.presentation.body.expected_presentation_revision) ||
        value.presentation.body.expected_presentation_revision < 1)
    )
      return null;
    if (value.session) {
      if (
        !uuid.test(value.session.operation) ||
        !uuid.test(value.session.id) ||
        value.session.id !== value.selectedId ||
        typeof value.session.done !== "boolean" ||
        !value.draft
      )
        return null;
      const validated = sessionBasicPayload(value.draft);
      const { expected_instance_version, expected_session_version, confirm_published_change, change_reason, ...body } = value.session.body;
      if (confirm_published_change !== undefined && (confirm_published_change !== true || typeof change_reason !== "string" || !change_reason.trim() || Array.from(change_reason).length > 500)) return null;
      if (confirm_published_change === undefined && change_reason !== undefined) return null;
      if (
        !validated.payload ||
        JSON.stringify(body) !== JSON.stringify(validated.payload) ||
        !Number.isSafeInteger(expected_instance_version) ||
        expected_instance_version < 1 ||
        !Number.isSafeInteger(expected_session_version) ||
        expected_session_version < 1
      )
        return null;
    }
    const move = value.presentation?.body;
    if (move?.series_id !== undefined && (!uuid.test(move.series_id) ||
      !Number.isSafeInteger(move.expected_instance_version) || (move.expected_instance_version || 0) < 1 ||
      !Number.isSafeInteger(move.expected_series_version) || (move.expected_series_version || 0) < 1)) return null;
    return value.presentation || value.session ? value : null;
  } catch {
    return null;
  }
}

export function ActivityBasicPresentationEditor({
  instance,
  seriesTitle,
  sessions,
  disabled = false,
  onSaved,
  onEditingChange,
  onPreviewChange,
}: {
  instance: Instance;
  seriesTitle: string;
  sessions: Session[];
  disabled?: boolean;
  onSaved: () => Promise<void>;
  onEditingChange: (id: string) => void;
  onPreviewChange: (data: ActivityPreviewData) => void;
}) {
  const recovery = useOwnedRecovery(recoveryKey(instance.id));
  function storePending(save: PendingSave | null, previous?: PendingSave): boolean {
    try {
      if (save)
        recovery.write(JSON.stringify(save), previous ? JSON.stringify(previous) : undefined);
      else if (previous) return recovery.clear(JSON.stringify(previous));
      else return false;
      return true;
    } catch {
      return false;
    }
  }
  const { labels: activityTypeLabels } = useActivityTypes();
  const [editing, setEditing] = useState(false),
    [selectedId, setSelectedId] = useState("");
  const [title, setTitle] = useState(instance.title),
    [cover, setCover] = useState(instance.cover_image_url || "");
  const [revision, setRevision] = useState(instance.presentation_revision || 1),
    [instanceVersion, setInstanceVersion] = useState(instance.version);
  const [draft, setDraft] = useState<SessionBasicDraft | null>(null),
    [sourceSession, setSourceSession] = useState<Session | null>(null);
  const [pending, setPending] = useState<PendingSave | null>(null);
  const [saving, setSaving] = useState(false),
    [uploading, setUploading] = useState(false),
    [message, setMessage] = useState("");
  const [coverError, setCoverError] = useState("");
  const [seriesId, setSeriesId] = useState(instance.series_id);
  const [seriesOptions, setSeriesOptions] = useState<Series[]>([]);
  const [seriesError, setSeriesError] = useState("");
  const [seriesLoading, setSeriesLoading] = useState(false);
  const [seriesRead, setSeriesRead] = useState(0);
  const chosenSeries = seriesOptions.find(item => item.id === seriesId);
  const seriesChanged = seriesId !== instance.series_id;
  useEffect(() => {
    if (!editing || !recovery.ready || instance.status !== "draft") return;
    let active = true;
    setSeriesLoading(true); setSeriesError("");
    void recovery.check().then(async () => {
      const result = await allPages<Series>("/series");
      await recovery.check();
      if (active) setSeriesOptions(result.items);
    }).catch(reason => { if (active) setSeriesError(displayError(reason)); })
      .finally(() => { if (active) setSeriesLoading(false); });
    return () => { active = false; };
  }, [editing, recovery, instance.status, seriesRead]);
  const coverInput = useRef<HTMLInputElement>(null);
  const selected = sessions.find((session) => session.id === selectedId) ||
    (editing ? undefined : sessions.find((session) => canEditSession(instance.status, session)) || sessions[0]);
  const sessionEditable = canEditSession(instance.status, selected);
  const sessionEdits = Boolean(draft && sourceSession &&
    JSON.stringify(draft) !== JSON.stringify(sessionBasicDraft(sourceSession)));
  const [changeReason, setChangeReason] = useState("");
  const frozen = !recovery.ready || disabled || saving || uploading || Boolean(pending);
  const changed =
    editing &&
    (title !== instance.title ||
      seriesChanged ||
      cover !== (instance.cover_image_url || "") ||
      sessionEdits);
  useEditorLeaveGuard({ dirty: changed, pending: Boolean(pending), busy: saving || uploading });

  useEffect(() => {
    if (!recovery.ready) {
      setPending(null);
      setEditing(false);
      return;
    }
    const restored = readPending(recovery.raw);
    if (recovery.raw && !restored) {
      recovery.block();
      return;
    }
    if (!restored) return;
    setPending(restored);
    setTitle(restored.title);
    setCover(restored.cover);
    setSeriesId(restored.presentation?.body.series_id || instance.series_id);
    setSelectedId(restored.selectedId);
    setDraft(restored.draft);
    setChangeReason(restored.session?.body.change_reason || "");
    setEditing(true);
    setMessage("上次保存结果尚未确认，请重试核对。系统会使用原请求，不会重复保存。");
  }, [instance.id, instance.series_id, recovery]);
  useEffect(() => {
    const values = editing && draft ? draft : selected ? sessionBasicDraft(selected) : null;
    onEditingChange(editing ? selectedId || "basic" : "");
    onPreviewChange({
      instanceId: instance.id,
      seriesTitle: editing && chosenSeries ? chosenSeries.title : seriesTitle,
      activityType: editing && chosenSeries ? chosenSeries.activity_type : instance.activity_type,
      title: editing ? title : instance.title,
      coverImageUrl: editing ? cover : instance.cover_image_url || "",
      startAt: values?.sessionStartAt || "",
      endAt: values?.sessionEndAt || "",
      priceYuan: values?.priceYuan || "",
      deliveryMode: values?.deliveryMode || "offline",
      area: values?.area || "",
      venueName: values?.venueName || "",
      address: values?.address || "",
      onlineMode: values?.onlineMode || "",
      capacity: values?.capacity,
      groupMinimum: values?.groupMinimum,
      registrationCount: selected?.confirmed_registration_count,
    });
  }, [
    editing,
    draft,
    title,
    cover,
    selectedId,
    instance,
    selected,
    seriesTitle,
    chosenSeries,
    onEditingChange,
    onPreviewChange,
  ]);

  function startEdit() {
    if (!recovery.ready) return;
    if (pending) {
      setTitle(pending.title);
      setCover(pending.cover);
      setDraft(pending.draft);
      setSelectedId(pending.selectedId);
      setChangeReason(pending.session?.body.change_reason || "");
      setEditing(true);
      setMessage("原请求已保留，请核对结果并重试。");
      return;
    }
    setTitle(instance.title);
    setCover(instance.cover_image_url || "");
    setSeriesId(instance.series_id);
    setRevision(instance.presentation_revision || 1);
    setInstanceVersion(instance.version);
    setSourceSession(selected || null);
    setDraft(selected ? sessionBasicDraft(selected) : null);
    setSelectedId(selected?.id || "");
    setChangeReason("");
    setEditing(true);
    setMessage("");
  }
  async function selectSession(id: string) {
    const next = sessions.find((session) => session.id === id);
    if (!next || frozen) return;
    if (editing) {
      if (sessionEdits && !(await requestConfirmation({
        title: "切换编辑场次",
        description: "当前场次未保存的修改会丢失。活动名称和封面的输入会保留。",
        confirmLabel: "切换场次",
      }))) return;
      setSourceSession(next);
      setDraft(sessionBasicDraft(next));
      setChangeReason("");
      setMessage("");
    }
    setSelectedId(next.id);
  }

  async function upload(file: File) {
    if (frozen) { setCoverError(recovery.error || "当前操作尚未就绪，请先核对基础信息。"); return; }
    const imageError = validateActivityImage(file);
    if (imageError) {
      setCoverError(imageError);
      return;
    }
    setUploading(true);
    setCoverError("");
    setMessage("");
    try {
      const operation = operationKey();
      const headers = await recovery.headers(operation);
      const url = await uploadActivityImage(file, headers);
      await recovery.headers(operation);
      setCover(url);
      setMessage("封面已上传，请点击“保存基础信息”后生效。");
    } catch (reason) {
      setCoverError(displayError(reason));
    } finally {
      setUploading(false);
    }
  }
  async function save() {
    if (!recovery.ready || saving || uploading || disabled) return;
    let request = pending;
    if (!request) {
      const name = title.trim(),
        image = cover.trim();
      if (!name || [...name].length > 200) {
        setMessage("请填写 1 至 200 字的活动名称。");
        return;
      }
      if (image && !isActivityImageRef(image)) {
        setMessage("请使用有效的活动封面。");
        return;
      }
      if (seriesChanged && (!chosenSeries || chosenSeries.status === "archived" || !chosenSeries.activity_type || seriesLoading || seriesError)) {
        setMessage("请重新读取并选择可用系列。"); return;
      }
      if (sessionEdits && !sessionEditable) {
        setMessage("本次场次修改未保存，输入仍保留。" + (selected?.operational_edit_reason ||
          "场次已变更，请核对最新设置后重新编辑。"));
        return;
      }
      if (sessionEdits && (selected?.version !== sourceSession?.version || instance.version !== instanceVersion)) {
        setMessage("活动或场次版本已更新。当前输入仍保留，请核对最新设置后重新编辑。");
        return;
      }
      const validated = draft && sessionEdits ? sessionBasicPayload(draft) : null;
      if (validated?.error) {
        setMessage(validated.error);
        if (validated.field)
          requestAnimationFrame(() => {
            const input = document.querySelector<HTMLInputElement>(
              `#activity-basic [data-activity-field="${validated.field}"]`,
            );
            const details = input?.closest("details"); if (details) details.open = true;
            input?.focus();
            input?.scrollIntoView({ block: "center", behavior: "smooth" });
          });
        return;
      }
      const original = sessionEdits && sourceSession
        ? sessionBasicPayload(sessionBasicDraft(sourceSession)).payload
        : null;
      const updatedSession = validated?.payload;
      const sessionChanged = Boolean(updatedSession && JSON.stringify(updatedSession) !== JSON.stringify(original));
      if (sessionChanged && updatedSession && sourceSession?.status === "published") {
        if (!changeReason.trim() || Array.from(changeReason.trim()).length > 500) {
          setMessage("请填写本次更正原因（最多 500 字）。");
          requestAnimationFrame(() => document.getElementById("activity-change-reason")?.focus());
          return;
        }
        const keys = Object.keys(updatedSession) as Array<keyof SessionBasicPayload>;
        const changes = keys
          .filter(key => updatedSession[key] !== original?.[key])
          .map(key => correctionLabels[key] + "：" + correctionValue(key, original?.[key]) + " → " + correctionValue(key, updatedSession[key]));
        const confirmation = ["时间均为北京时间。受影响报名和订单均为 0，保存时会再次核对。",
          ...changes, "原因：" + changeReason.trim()].join("\n");
        if (!(await requestConfirmation({ title: "确认更正已发布场次", description: confirmation,
          confirmLabel: "确认更正", confirmTheme: "primary" }))) return;
      }
      request = {
        version: 2,
        title: name,
        cover: image,
        draft,
        selectedId,
        presentation:
          name !== instance.title || image !== (instance.cover_image_url || "") || seriesChanged
            ? {
                operation: operationKey(),
                body: {
                  title: name,
                  cover_image_url: image,
                  expected_presentation_revision: revision,
                  ...(seriesChanged ? { series_id: seriesId, expected_instance_version: instanceVersion, expected_series_version: chosenSeries!.version } : {}),
                },
                done: false,
              }
            : null,
        session:
          sessionChanged && validated?.payload && sourceSession
            ? {
                operation: operationKey(),
                id: sourceSession.id,
                body: {
                  expected_instance_version: instanceVersion,
                  expected_session_version: sourceSession.version,
                  ...validated.payload,
                  ...(sourceSession.status === "published" ? { confirm_published_change: true, change_reason: changeReason.trim() } : {}),
                },
                done: false,
              }
            : null,
      };
      if (!request.presentation && !request.session) {
        setEditing(false);
        setMessage("基础信息没有变化。");
        return;
      }
      if (!storePending(request)) {
        setMessage("无法保存重试记录，请允许浏览器会话存储后再保存。当前输入已保留。");
        return;
      }
      setPending(request);
    }
    setSaving(true);
    setMessage("");
    try {
      if (request.presentation && !request.presentation.done) {
        const updated = await recovery.request<Instance>(`/instances/${instance.id}`, {
          method: "PATCH",
          headers: await recovery.headers(request.presentation.operation),
          body: JSON.stringify(request.presentation.body),
        });
        const previous = request;
        request = { ...request, presentation: { ...request.presentation, done: true },
          ...(request.presentation.body.series_id && request.session ? { session: { ...request.session,
            body: { ...request.session.body, expected_instance_version: updated.version } } } : {}) };
        if (!storePending(request, previous)) {
          request = previous;
          throw new Error("保存回执尚未记录，请用原操作重新核对。");
        }
        setPending(request);
      }
      if (request.session && !request.session.done) {
        await recovery.request(`/instances/${instance.id}/sessions/${request.session.id}`, {
          method: "PATCH",
          headers: await recovery.headers(request.session.operation),
          body: JSON.stringify(request.session.body),
        });
        const previous = request;
        request = { ...request, session: { ...request.session, done: true } };
        if (!storePending(request, previous)) {
          request = previous;
          throw new Error("保存回执尚未记录，请用原操作重新核对。");
        }
        setPending(request);
      }
      if (!storePending(null, request)) {
        setMessage("保存已确认，恢复记录尚未清理；请核对原操作并重试。");
        return;
      }
      setPending(null);
      setEditing(false);
      setMessage(request.presentation?.body.series_id ? "基础信息已保存，类型和期号已按新系列更新；问卷保留为仅本期，请重新选择往期精彩。" : "基础信息已保存。");
      try {
        await onSaved();
      } catch {
        setMessage("保存成功，但重新读取失败。请刷新页面核对已保存内容。");
      }
    } catch (reason) {
      const partial = request.presentation?.done && request.session && !request.session.done
        ? (request.presentation.body.series_id ? "活动资料和系列已保存。" : "活动名称和封面已保存。")
        : "";
      if (definitiveFailure(reason)) {
        if (!storePending(null, request)) {
          setMessage("原请求已被拒绝，但恢复记录尚未清理；请核对原操作并重试。");
          return;
        }
        setPending(null);
        let refreshFailed = false;
        try {
          await onSaved();
        } catch {
          refreshFailed = true;
        }
        const sessionRejected = Boolean(request.session && !request.session.done && (!request.presentation || request.presentation.done));
        const conflict = reason instanceof ApiError && reason.status === 409;
        setMessage(partial + (sessionRejected ? "时间、价格和地点未保存。" : "") +
          (conflict
            ? "内容已被其他操作更新，当前输入已保留。请取消编辑，核对最新内容后重新编辑。"
            : displayError(reason)) +
          (refreshFailed ? " 最新记录暂未读回，请刷新核对。" : ""));
      } else
        setMessage(partial + "暂时无法确认保存结果。请保持当前输入并重试，系统会核对同一操作。");
    } finally {
      setSaving(false);
    }
  }
  const displayDraft = editing ? draft : selected ? sessionBasicDraft(selected) : null;
  return (
    <section className="panel activity-editor-section" id="activity-basic">
      <div className="panel-head">
        <div>
          <h2>基础信息</h2>
          <p>名称、封面、时间、报名、价格和地点在这里统一维护，时间均为北京时间。</p>
        </div>
        {!editing && (
          <div className="activity-basic-entry-actions">
            <Button tag="button" type="button" variant="outline" disabled={disabled || !recovery.ready || Boolean(pending)} onClick={() => {
              // Mount the only file input before invoking the browser picker,
              // while this click still owns the browser's user activation.
              flushSync(startEdit);
              coverInput.current?.click();
            }}>{instance.cover_image_url ? "更换封面" : "添加封面"}</Button>
            <Button
              tag="button"
              type="button"
              variant="outline"
              icon={<EditIcon aria-hidden="true" />}
              disabled={disabled || saving || !recovery.ready}
              onClick={startEdit}
            >
              {pending ? "继续核对基础信息" : "编辑基础信息"}
            </Button>
          </div>
        )}
      </div>
      <div className="activity-basic-presentation">
        <OwnedRecoveryStatus recovery={recovery} />
        {message && !editing && (
          <p className="inline-message" role="status">
            {message}
          </p>
        )}
        <div className="field-grid">
          <div>
            <label>
              活动系列
              {editing ? <ActivitySelect label="活动系列" value={seriesId} disabled={frozen || instance.status !== "draft" || seriesLoading}
                onChange={setSeriesId} filterable options={[
                  ...(!seriesOptions.some(item => item.id === instance.series_id) ? [{ value: instance.series_id, label: seriesTitle }] : []),
                  ...seriesOptions
                    .filter(item => item.id === instance.series_id || item.status !== "archived" && item.activity_type)
                    .map(item => ({ value: item.id, label: item.home_visible ? item.title : `${item.title}（首页隐藏）` })),
                ]} /> : <ActivityEditorInput label="活动系列" readOnly value={seriesTitle} />}
              {editing && instance.status !== "draft" && <small>发布后系列归属固定，避免改变已有报名及历史记录。</small>}
              {editing && seriesLoading && <small role="status">正在读取系列…</small>}
              {editing && seriesChanged && <small>保存时更新类型并分配新系列期号，保留本期问卷，清空原系列的往期精彩选择。</small>}
            </label>
            {editing && seriesError && (
              <div role="alert">
                <small>{seriesError}</small>
                <Button tag="button" type="button" variant="text" onClick={() => setSeriesRead((value) => value + 1)}>重新读取系列</Button>
              </div>
            )}
          </div>
          <label>
            活动类型（由系列带出）
            <ActivityEditorInput
              readOnly
              value={
                (editing && chosenSeries ? chosenSeries.activity_type : instance.activity_type)
                  ? activityTypeLabels[(editing && chosenSeries ? chosenSeries.activity_type : instance.activity_type)!] || "类型名称暂未读取"
                  : "未配置"
              }
            />
          </label>
          {sessions.length > 1 && (
            <label className="full">
              日期／时段
              <ActivitySelect label="日期／时段" value={selected?.id || ""} disabled={frozen}
                onChange={(id) => void selectSession(id)} options={sessions.map((session, index) => ({
                  value: session.id,
                  label: `${index + 1} · ${sessionBasicDraft(session).sessionStartAt.replace("T", " ") || "时间待设置"} · ${canEditSession(instance.status, session) ? "可编辑" : "只读"}`,
                }))} />
            </label>
          )}
        </div>
        {editing ? (
          <>
            <fieldset className="editor-fieldset" disabled={frozen}>
              <div className="field-grid">
                <label className="full">
                  活动名称 <span className="required-mark">*</span>
                  <ActivityEditorInput
                    disabled={frozen}
                    value={title}
                    onChange={setTitle}
                    required
                  />
                </label>
                <ActivityCoverField value={cover} uploading={uploading} inputRef={coverInput} disabled={!recovery.ready || disabled || saving || Boolean(pending)} error={coverError}
                  onFile={(file) => void upload(file)} onRemove={() => { setCover(""); setCoverError(""); }} />
              </div>
            </fieldset>
            {draft && (
              <>
                <h3 className="basic-section-title">时间、报名与地点</h3>
                {!sessionEditable && (
                  <p className="brand-hero-hint">
                    {selected?.operational_edit_reason || "当前场次不允许直接更正报名设置。名称、封面、正文和报名须知可分别维护；已结束或取消的场次保留历史。"}
                  </p>
                )}
                {sessionEditable && selected?.status === "published" && (
                  <div className="inline-message">
                    <p>尚未开始且没有报名、订单或相关资料的场次可更正。保存时会重新核对。</p>
                    <label htmlFor="activity-change-reason">更正原因</label>
                    <Textarea id="activity-change-reason" rows={2} value={changeReason} disabled={frozen} onChange={setChangeReason} />
                  </div>
                )}
                {sessionEditable ? <ActivitySessionFields
                  draft={draft}
                  onChange={(patch) =>
                    setDraft((value) => (value ? { ...value, ...patch } : value))
                  }
                  seriesId={instance.series_id}
                  sessions={sessions}
                  disabled={frozen || !sessionEditable}
                /> : <details open={sessionEdits || undefined}><summary>{sessionEdits ? "查看本次未保存的场次修改" : "查看当前场次设置（只读）"}</summary><ActivitySessionFields draft={draft} onChange={() => {}} seriesId={instance.series_id} sessions={sessions} disabled /></details>}
              </>
            )}
            <div className="activity-basic-actions">
            {(message || !recovery.ready) && <p className="activity-action-feedback" role="status">{message || recovery.error || "正在核对操作账号，请稍候。"}</p>}
              <Button
                tag="button"
                type="button"
                variant="outline"
                disabled={disabled || saving || uploading}
                onClick={async () => {
                  if (!pending && changed && !(await requestDiscardChanges())) return;
                  setEditing(false);
                  setMessage(
                    pending
                      ? "已收起编辑，原请求仍保留。重新打开可继续核对，收起不会撤销操作。"
                      : "",
                  );
                }}
              >
                {pending ? "收起编辑并保留恢复记录" : "取消编辑"}
              </Button>
              <Button
                tag="button"
                type="button"
                theme="primary"
                loading={saving}
                disabled={!recovery.ready || disabled || saving || uploading}
                onClick={() => void save()}
              >
                {saving
                  ? "正在保存…"
                  : uploading
                    ? "正在上传…"
                    : pending
                      ? "核对结果并重试"
                      : "保存基础信息"}
              </Button>
            </div>
          </>
        ) : (
          <>
            <div className="activity-basic-saved">
              <b>{instance.title}</b>
              {instance.cover_image_url && (
                <div
                  className="cover-preview-thumb"
                  role="img"
                  aria-label="已保存活动封面"
                  style={{
                    backgroundImage: `url(${JSON.stringify(resolveActivityImageUrl(instance.cover_image_url))})`,
                  }}
                />
              )}
            </div>
            {displayDraft && (
              <div>
                <p className="brand-hero-hint">{sessionEditable
                  ? "已保存的场次设置。点击「编辑基础信息」可修改。"
                  : selected?.operational_edit_reason || "当前场次设置为只读。"}</p>
                <ActivitySessionFields draft={displayDraft} onChange={() => {}} disabled />
              </div>
            )}
            <p className="brand-hero-hint">
              首页、详情和确认报名引用这些字段；保存已发布活动的名称与封面会更新公开展示。
            </p>
          </>
        )}
      </div>
    </section>
  );
}
