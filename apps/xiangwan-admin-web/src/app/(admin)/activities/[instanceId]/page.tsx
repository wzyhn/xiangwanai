"use client";
import { OwnedRecoveryStatus } from "@/components/owned-recovery-status";
import { ActivityHomeVisibility } from "@/components/activity-home-visibility";
import { activityHomeVisibility } from "@/lib/activity-home-visibility";

import { useOwnedRecovery } from "@/components/use-owned-recovery";
import { bindRecoveryOwner, clearOwnedRecoveryString, readOwnedRecoveryString, RecoveryOwnershipError, writeOwnedRecoveryString } from "@/lib/owned-recovery";
import { AdminDialog } from "@/components/admin-dialog";
import { useEditorLeaveGuard } from "@/components/use-editor-leave-guard";
import { ActivityListBackLink } from "@/components/activity-list-back-link";
import { requestConfirmation, requestRequiredReason } from "@/lib/required-reason-dialog";
import { SessionCancellation } from "@/components/session-cancellation";
import { ActivityLeadersEditor } from "@/components/activity-leaders-editor";
import type { InstanceLeader } from "@/lib/types";
import { ActivityDetailsEditor } from "@/components/activity-details-editor";
import { ActivityEditorNav } from "@/components/activity-editor-nav";
import { ActivityGroupJoinEditor } from "@/components/activity-group-join-editor";
import { ActivityBasicPresentationEditor } from "@/components/activity-basic-presentation-editor";
import { ActivitySessionFields } from "@/components/activity-session-fields";
import { ActivityDateTimeField } from "@/components/activity-date-time-field";
import { ActivityEditorInput } from "@/components/activity-editor-input";
import { PreviousReviewSelector } from "@/components/previous-review-selector";
import { ActivityReviewMaterials } from "@/components/activity-review-materials";
import type { ReviewCandidate } from "@/lib/managed-review";
import { ActivityPreview, type ActivityPreviewData } from "@/components/activity-preview";
import { sessionBasicDraft, sessionBasicPayload, sessionLocalTime, type SessionBasicDraft } from "@/lib/session-basic";

import {
  ArrowLeftIcon,
  CalendarIcon,
  CheckCircleIcon,
  InfoCircleIcon,
  LocationIcon,
  AddIcon,
  SendIcon,
  DeleteIcon,
  UsergroupIcon,
} from "tdesign-icons-react";
import { Alert, Button, Descriptions, Loading, Tag, Textarea } from "tdesign-react";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ApiError,
  displayError,
  operationHeaders,
  operationKey,
  ownedDefinitiveFailure,
} from "@/lib/api";
import { resolveActivityImageUrl } from "@/lib/images";
import { formatShanghaiDateTime, shanghaiLocalToISOString } from "@/lib/time";
import {
  completionRecoveryPrompt,
  parseCompletionRecovery,
} from "@/lib/completion-recovery";
import {QuestionnaireSettingsEditor} from "@/components/questionnaire-settings-editor";
import {
  parseReviewResourceRecovery,
  type ReviewResourceRecovery,
} from "@/lib/review-resource-recovery";
import {
  allSessionsTerminal,
  canCompleteInstance,
  nextSessionLifecycleBoundaryMs,
} from "@/lib/session-lifecycle";
import type {
  InstanceDetail,
  InstanceDetailBlock,
  InstanceReviewStatus,
  Session,
} from "@/lib/types";

const statusLabel: Record<string, string> = {
  draft: "草稿",
  pending_publish: "待发布",
  published: "已发布",
  completed: "已结束",
  ended: "已结束",
  cancelled: "已取消",
  archived: "已归档",
};

type StatusTheme = "default" | "primary" | "success" | "warning" | "danger";

const statusTheme: Partial<Record<string, StatusTheme>> = {
  pending_publish: "warning",
  published: "success",
  completed: "primary",
  ended: "primary",
  cancelled: "danger",
};

function ActivityStatusTag({ status, instance = false }: { status: string; instance?: boolean }) {
  return (
    <Tag size="small" variant="light" theme={statusTheme[status] || "default"}>
      {instance && status === "cancelled" ? "已下架" : statusLabel[status] || status}
    </Tag>
  );
}

const publishableStatuses = new Set(["draft", "pending_publish", "published"]);
const publishOperationPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function publicationViolationLabel(value: {
  Field?: string;
  field?: string;
  Code?: string;
  code?: string;
}): string {
  const field = (value.field || value.Field || "").toLowerCase();
  const code = (value.code || value.Code || "").toLowerCase();
  // references.* 的 field 挂在 sessions[N]. 前缀下,必须先于 "session" 匹配,
  // 否则「品牌内容未发布」会被误报成「请补全场次」(2026-09-19 生产事故)。
  if (field.includes("references.content")) return "请先在「首页配置」发布品牌内容";
  if (field.includes("references.quick_tags")) return "活动引用的主题标签尚未在「首页配置」发布";
  if (field.includes("references.questionnaire")) return "请检查报名问卷是否已发布";
  if (field.includes("references.people")) return "请检查关联人物资料是否完整";
  if (field.includes("references.resources")) return "请检查活动资料是否可用";
  if (field.includes("session") || code.includes("session"))
    return "请补全场次的时间、地点和人数设置";
  if (field.includes("questionnaire") || code.includes("questionnaire"))
    return "请检查报名问卷是否已发布";
  if (field.includes("person") || code.includes("person")) return "请检查关联人物资料是否完整";
  if (field.includes("resource") || code.includes("resource")) return "请检查活动资料是否可用";
  if (field.includes("tag") || code.includes("tag")) return "请检查活动标签是否已发布";
  return "请补全活动必填信息后再发布";
}

type PublicationRecovery = {
  version: 1;
  operation: string;
  expectedInstanceVersion: number;
};

type PublicationCheckpoint = PublicationRecovery & { raw: string };
type PublicationReceipt = {
  id: string;
  instance_id: string;
  publication_version: number;
  session_count: number;
  published_at: string;
};

function isReceiptID(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value) &&
    value !== "00000000-0000-0000-0000-000000000000";
}

function isReceiptTime(value: unknown): boolean {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(value) &&
    Number.isFinite(Date.parse(value));
}

function verifyActivityCheckpoint(owner: string, key: string, raw: string, retry: boolean): void {
  const stored = readOwnedRecoveryString(owner, key);
  if (retry ? stored !== raw : stored !== null) {
    throw new Error("恢复记录已变化，请刷新后核对。本次尚未提交。");
  }
  if (!retry) writeOwnedRecoveryString(owner, key, raw);
}

function clearActivityCheckpoint(owner: string, key: string, raw: string): boolean {
  try {
    if (readOwnedRecoveryString(owner, key) !== raw) return false;
    clearOwnedRecoveryString(owner, key);
    return true;
  } catch {
    return false;
  }
}

type ScheduleRecovery = {
  version: 1;
  operation: string;
  expectedInstanceVersion: number;
  scheduledAt: string;
};

type ScheduledPublicationRecord = {
  id: string;
  instance_id: string;
  expected_instance_version: number;
  scheduled_at: string;
  status: "pending" | "processing" | "completed" | "failed" | "cancelled";
  attempt_count: number;
  lease_expires_at?: string;
  completed_at?: string;
  last_error?: string;
  version: number;
};

const scheduleStatus: Record<ScheduledPublicationRecord["status"], { label: string; theme: StatusTheme }> = {
  pending: { label: "等待执行", theme: "warning" },
  processing: { label: "执行中", theme: "primary" },
  completed: { label: "已完成", theme: "success" },
  failed: { label: "执行失败", theme: "danger" },
  cancelled: { label: "已取消", theme: "default" },
};

type ScheduleCancellationRecovery = {
  version: 1;
  operation: string;
  scheduleID: string;
};

type ScheduleConfirmation = {
  instanceId: string;
  owner: string;
} & (
  | { kind: "schedule"; request: Omit<ScheduleRecovery, "version" | "operation">; recovery: ScheduleRecovery | null }
  | { kind: "cancel"; scheduleID: string; recovery: ScheduleCancellationRecovery | null }
);

type LifecycleTarget = {
  kind: "complete" | "archive-instance" | "archive-session";
  id: string;
  title: string;
};

type LifecycleCheckpoint = { operation: string; expectedVersion: number; raw: string };
type PendingLifecycle = { target: LifecycleTarget; checkpoint: LifecycleCheckpoint };
type LifecycleConfirmation = {
  target: LifecycleTarget;
  instanceId: string;
  owner: string;
  expectedVersion: number;
  checkpoint: LifecycleCheckpoint | null;
};

const lifecycleLabels = {
  complete: {
    title: "确认结束活动",
    confirm: "确认标记为已结束",
    retry: "核对结束结果",
    success: "已标记为已结束，请在往期资料页保存草稿并发布后公开。",
  },
  "archive-instance": {
    title: "确认归档本期",
    confirm: "确认归档本期",
    retry: "核对期次归档结果",
    success: "本期已归档，历史发布和报名事实保持不变。",
  },
  "archive-session": {
    title: "确认归档场次",
    confirm: "确认归档场次",
    retry: "核对场次归档结果",
    success: "场次已归档，历史报名和回顾事实保持不变。",
  },
};

function lifecycleRecoveryKey({ kind, id }: LifecycleTarget): string {
  if (kind === "complete") return `xiangwan-admin:activity-completion:${id}:v1`;
  const target = kind === "archive-session" ? `session:${id}` : "instance";
  return `xiangwan-admin:archive:${target}:${id}:v1`;
}

function readLifecycleRecovery(owner: string, target: LifecycleTarget): LifecycleCheckpoint | null {
  const raw = readOwnedRecoveryString(owner, lifecycleRecoveryKey(target));
  if (raw === null) return null;
  const saved = JSON.parse(raw);
  const parsed = parseCompletionRecovery(target.kind === "complete" ? saved : {
    version: saved?.version,
    operation: saved?.operation,
    expectedInstanceVersion: saved?.expectedVersion,
  });
  if (!parsed) throw new RecoveryOwnershipError();
  return { operation: parsed.operation, expectedVersion: parsed.expectedInstanceVersion, raw };
}

function clearLifecycleRecovery(owner: string, target: LifecycleTarget, checkpoint: LifecycleCheckpoint): boolean {
  const key = lifecycleRecoveryKey(target);
  try {
    if (readOwnedRecoveryString(owner, key) !== checkpoint.raw) return false;
    clearOwnedRecoveryString(owner, key);
    return true;
  } catch {
    return false;
  }
}

function publicationRecoveryKey(instanceId: string): string {
  return `xiangwan-admin:activity-publication:${instanceId}:v1`;
}

function ownedReadPublicationRecovery(owner: string, instanceId: string): PublicationCheckpoint | null {
  try {
    const raw = readOwnedRecoveryString(owner, publicationRecoveryKey(instanceId));
    if (raw === null) return null;
    const candidate = parseCompletionRecovery(JSON.parse(raw));
    if (!candidate) throw new RecoveryOwnershipError();
    return { ...candidate, raw };
  } catch (reason) { throw reason instanceof RecoveryOwnershipError ? reason : new RecoveryOwnershipError(); }
}

function scheduleRecoveryKey(instanceId: string): string {
  return `xiangwan-admin:activity-publication-schedule:${instanceId}:v1`;
}

function ownedReadScheduleRecovery(owner: string, instanceId: string): ScheduleRecovery | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = readOwnedRecoveryString(owner, scheduleRecoveryKey(instanceId));
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error();
    const candidate = value as Record<string, unknown>;
    if (
      candidate.version !== 1 ||
      typeof candidate.operation !== "string" ||
      !publishOperationPattern.test(candidate.operation) ||
      typeof candidate.expectedInstanceVersion !== "number" ||
      !Number.isSafeInteger(candidate.expectedInstanceVersion) ||
      candidate.expectedInstanceVersion < 1 ||
      typeof candidate.scheduledAt !== "string" ||
      !Number.isFinite(new Date(candidate.scheduledAt).getTime())
    )
      throw new Error();
    return candidate as ScheduleRecovery;
  } catch (reason) { throw reason instanceof RecoveryOwnershipError ? reason : new RecoveryOwnershipError(); }
}

function ownedWriteScheduleRecovery(owner: string, instanceId: string, value: Omit<ScheduleRecovery, "version">): void {
  writeOwnedRecoveryString(owner, scheduleRecoveryKey(instanceId),
    JSON.stringify({ version: 1, ...value } satisfies ScheduleRecovery));
}

function ownedClearScheduleRecovery(owner: string, instanceId: string): boolean {
  try {
    clearOwnedRecoveryString(owner, scheduleRecoveryKey(instanceId));
    return true;
  } catch {
    return false;
  }
}

function scheduleCancellationRecoveryKey(instanceId: string): string {
  return `xiangwan-admin:activity-publication-schedule-cancellation:${instanceId}:v1`;
}

function ownedReadScheduleCancellationRecovery(owner: string, instanceId: string): ScheduleCancellationRecovery | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = readOwnedRecoveryString(owner, scheduleCancellationRecoveryKey(instanceId));
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error();
    const candidate = value as Record<string, unknown>;
    if (
      candidate.version !== 1 ||
      typeof candidate.operation !== "string" ||
      !publishOperationPattern.test(candidate.operation) ||
      typeof candidate.scheduleID !== "string" ||
      !publishOperationPattern.test(candidate.scheduleID)
    )
      throw new Error();
    return candidate as ScheduleCancellationRecovery;
  } catch (reason) { throw reason instanceof RecoveryOwnershipError ? reason : new RecoveryOwnershipError(); }
}

function ownedWriteScheduleCancellationRecovery(owner: string,
  instanceId: string,
  value: Omit<ScheduleCancellationRecovery, "version">,
): void {
  writeOwnedRecoveryString(owner, scheduleCancellationRecoveryKey(instanceId),
    JSON.stringify({ version: 1, ...value } satisfies ScheduleCancellationRecovery));
}

function ownedClearScheduleCancellationRecovery(owner: string, instanceId: string): boolean {
  try {
    clearOwnedRecoveryString(owner, scheduleCancellationRecoveryKey(instanceId));
    return true;
  } catch {
    return false;
  }
}

type CancellationImpact = {
  cancelledRegistrationCount: number;
  requestedRefundCents: number;
  couponAdjustmentCount: number;
};

type CancellationRecovery = {
  version: 1;
  submitted?: boolean;
  stage: "preview" | "final";
  previewOperation: string;
  operation: string;
  reason: string;
  previewId?: string;
  expectedInstanceVersion?: number;
  impact?: CancellationImpact;
};

type SessionEditDraft = SessionBasicDraft;

const sessionEditDraftFromSession = sessionBasicDraft;

function newSessionDraftFromSessions(sessions: Session[]): SessionEditDraft {
  const previous =
    sessions.length > 0
      ? sessionEditDraftFromSession(sessions[sessions.length - 1])
      : {
          title: "",
          registrationStartAt: "",
          registrationEndAt: "",
          sessionStartAt: "",
          sessionEndAt: "",
          capacity: "",
          groupMinimum: "",
          lowStockThreshold: "",
          priceYuan: "0.00",
          deliveryMode: "offline" as const,
          area: "heping",
          venueName: "",
          address: "",
          longitude: "",
          latitude: "",
          onlineMode: "",
          onlineCompliant: false,
          sortOrder: "0",
        };
  return {
    ...previous,
    title: previous.title.trim() ? `${previous.title.trim()}（新增）` : "新场次",
    sortOrder: String(sessions.length),
  };
}

type SessionEditorProps = {
  draft: SessionEditDraft;
  seriesId: string;
  sessions: Session[];
  disabled: boolean;
  locked?: boolean;
  saveLabel: string;
  onChange: (patch: Partial<SessionEditDraft>) => void;
  onCancel: () => void;
  onSave: () => void;
};

function SessionEditor({ draft, seriesId, sessions, disabled, locked = false, saveLabel, onChange, onCancel, onSave }: SessionEditorProps) {
  return <div className="activity-session-editor">
    <div className="field-grid">
      <label className="full">
        内部场次名称 <span className="required-mark" aria-hidden="true">*</span>
        <ActivityEditorInput value={draft.title} disabled={disabled || locked} onChange={(title) => onChange({ title })} required />
      </label>
    </div>
    <ActivitySessionFields draft={draft} onChange={onChange} seriesId={seriesId} sessions={sessions} disabled={disabled || locked} />
    {!locked && <div className="activity-basic-actions">
      <Button tag="button" type="button" variant="outline" onClick={onCancel} disabled={disabled}>取消</Button>
      <Button tag="button" type="button" theme="primary" onClick={onSave} disabled={disabled}>{disabled ? "正在保存…" : saveLabel}</Button>
    </div>}
  </div>;
}
const sessionWritePayloadFromDraft = sessionBasicPayload;

function sessionCreateRecoveryKey(instanceId: string): string {
  return `xiangwan-admin:session-create:${instanceId}:v2`;
}

type SessionCreateRecovery = {
  operation: string;
  draft: SessionEditDraft;
  expectedInstanceVersion: number;
  body: string;
  raw: string;
};

function ownedReadSessionCreateRecovery(owner: string, instanceId: string): SessionCreateRecovery | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = readOwnedRecoveryString(owner, sessionCreateRecoveryKey(instanceId));
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error();
    const candidate = value as Record<string, unknown>;
    if (
      (candidate.version !== 1 && candidate.version !== 2) ||
      typeof candidate.operation !== "string" ||
      !publishOperationPattern.test(candidate.operation) ||
      !Number.isSafeInteger(candidate.expectedInstanceVersion) ||
      Number(candidate.expectedInstanceVersion) < 1 ||
      typeof candidate.draft !== "object" ||
      candidate.draft === null ||
      Array.isArray(candidate.draft)
    )
      throw new Error();
    const draft = candidate.draft as Record<string, unknown>;
    const stringKeys = [
      "title",
      "registrationStartAt",
      "registrationEndAt",
      "sessionStartAt",
      "sessionEndAt",
      "capacity",
      "groupMinimum",
      "lowStockThreshold",
      "priceYuan",
      "area",
      "venueName",
      "address",
      "longitude",
      "latitude",
      "onlineMode",
      "sortOrder",
    ] as const;
    if (
      stringKeys.some((key) => typeof draft[key] !== "string") ||
      (draft.deliveryMode !== "offline" && draft.deliveryMode !== "online") ||
      typeof draft.onlineCompliant !== "boolean"
    )
      throw new Error();
    const savedDraft = draft as unknown as SessionEditDraft;
    const expected = candidate.expectedInstanceVersion as number;
    let body: string;
    if (candidate.version === 1) {
      // Version 1 generated this request from the saved Shanghai-local draft.
      const { payload } = sessionWritePayloadFromDraft(savedDraft);
      if (!payload) throw new RecoveryOwnershipError();
      body = JSON.stringify({ expected_instance_version: expected, ...payload });
    } else {
      if (typeof candidate.body !== "string") throw new RecoveryOwnershipError();
      const request = JSON.parse(candidate.body);
      if (request?.expected_instance_version !== expected || request?.title !== savedDraft.title.trim() ||
        request?.sort_order !== Number(savedDraft.sortOrder)) {
        throw new RecoveryOwnershipError();
      }
      body = candidate.body;
    }
    return {
      operation: candidate.operation,
      draft: savedDraft,
      expectedInstanceVersion: expected,
      body,
      raw,
    };
  } catch (reason) { throw reason instanceof RecoveryOwnershipError ? reason : new RecoveryOwnershipError(); }
}

type ReviewTarget = { sessionId?: string; title: string };
type ReviewCheckpoint = ReviewResourceRecovery & { raw: string };
type PendingReview = ReviewTarget & { checkpoint: ReviewCheckpoint | null };
type ReviewConfirmation = ReviewTarget & { checkpoint: ReviewCheckpoint };
type ReviewReceipt = {
  relation_id: string;
  publication_id: string;
  content_id: string;
  tenant_id: string;
  instance_id: string;
  session_id?: string;
  title: string;
  published_at: string;
};

function reviewRecoveryKey(instanceId: string, sessionId?: string): string {
  // Keep the existing Session slot so older key-only records remain discoverable.
  return sessionId ? `xiangwan-admin:session-review:${instanceId}:${sessionId}:v1`
    : `xiangwan-admin:activity-review:${instanceId}:v2`;
}

function ownedReadReviewRecovery(owner: string, instanceId: string, target: ReviewTarget): PendingReview | null {
  try {
    const raw = readOwnedRecoveryString(owner, reviewRecoveryKey(instanceId, target.sessionId));
    if (raw === null) return null;
    const value = JSON.parse(raw);
    if (target.sessionId && value?.version === 1 &&
      typeof value.operation === "string" && publishOperationPattern.test(value.operation)) {
      return { ...target, checkpoint: null };
    }
    const checkpoint = parseReviewResourceRecovery(value, target.sessionId);
    if (!checkpoint) throw new RecoveryOwnershipError();
    return { ...target, checkpoint: { ...checkpoint, raw } };
  } catch (reason) { throw reason instanceof RecoveryOwnershipError ? reason : new RecoveryOwnershipError(); }
}

function ReviewRequestSnapshot({ body }: { body: string }) {
  // The recovery parser already validates the request. Only the display reads
  // the parsed values; replay continues to use the original body string.
  const request = JSON.parse(body) as Record<string, unknown>;
  const text = (value: unknown) => typeof value === "string" ? value : "";
  const object = (value: unknown) =>
    value && typeof value === "object" ? value as Record<string, unknown> : {};
  const linkCard = (value: unknown) => {
    const card = object(value);
    return [text(card.title), text(card.subtitle), text(card.url),
      typeof card.enabled === "boolean" ? (card.enabled ? "前台展示" : "隐藏") : "",
    ].filter(Boolean).join(" · ");
  };
  const count = (value: unknown, unit: string) =>
    Array.isArray(value) && value.length > 0 ? `${value.length} ${unit}` : "";
  const channel = object(request.video_channel);
  const items = [
    { label: "原回顾标题", content: text(request.title) },
    { label: "描述", content: text(request.description) },
    { label: "视频号链接", content: text(request.video_url) },
    { label: "视频号 ID", content: text(channel.finder_user_name) },
    { label: "视频 ID", content: text(channel.feed_id) },
    { label: "活动照片", content: count(request.photos, "张") },
    { label: "原始文件", content: count(request.files, "份") },
    { label: "录音梳理", content: linkCard(request.recording) },
    { label: "活动资料", content: linkCard(request.materials) },
  ].filter(({ content }) => content !== "");

  return (
    <Descriptions
      className="activity-review-request"
      size="small"
      column={1}
      tableLayout="fixed"
      contentStyle={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}
      items={items}
    />
  );
}

const cancellationRecoveryUUIDPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function cancellationRecoveryKey(instanceId: string): string {
  return `xiangwan-admin:activity-cancellation:${instanceId}:v1`;
}

function ownedReadCancellationRecovery(owner: string, instanceId: string): CancellationRecovery | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = readOwnedRecoveryString(owner, cancellationRecoveryKey(instanceId));
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error();
    const candidate = value as Record<string, unknown>;
    if (
      candidate.version !== 1 ||
      (candidate.submitted !== undefined && typeof candidate.submitted !== "boolean") ||
      (candidate.stage !== "preview" && candidate.stage !== "final") ||
      typeof candidate.previewOperation !== "string" ||
      !publishOperationPattern.test(candidate.previewOperation) ||
      typeof candidate.operation !== "string" ||
      !publishOperationPattern.test(candidate.operation) ||
      typeof candidate.reason !== "string" ||
      candidate.reason.trim() !== candidate.reason ||
      candidate.reason.length === 0 ||
      candidate.reason.length > 500
    )
      throw new Error();
    if (
      candidate.previewId !== undefined &&
      (typeof candidate.previewId !== "string" ||
        !cancellationRecoveryUUIDPattern.test(candidate.previewId))
    ) {
      throw new Error();
    }
    if (
      candidate.expectedInstanceVersion !== undefined &&
      (typeof candidate.expectedInstanceVersion !== "number" ||
        !Number.isSafeInteger(candidate.expectedInstanceVersion) ||
        candidate.expectedInstanceVersion < 1)
    )
      throw new Error();
    let impact: CancellationImpact | undefined;
    if (candidate.impact !== undefined) {
      if (
        typeof candidate.impact !== "object" ||
        candidate.impact === null ||
        Array.isArray(candidate.impact)
      )
        throw new Error();
      const rawImpact = candidate.impact as Record<string, unknown>;
      if (
        typeof rawImpact.cancelledRegistrationCount !== "number" ||
        !Number.isSafeInteger(rawImpact.cancelledRegistrationCount) ||
        rawImpact.cancelledRegistrationCount < 0 ||
        typeof rawImpact.requestedRefundCents !== "number" ||
        !Number.isSafeInteger(rawImpact.requestedRefundCents) ||
        rawImpact.requestedRefundCents < 0 ||
        typeof rawImpact.couponAdjustmentCount !== "number" ||
        !Number.isSafeInteger(rawImpact.couponAdjustmentCount) ||
        rawImpact.couponAdjustmentCount < 0
      )
        throw new Error();
      impact = {
        cancelledRegistrationCount: rawImpact.cancelledRegistrationCount,
        requestedRefundCents: rawImpact.requestedRefundCents,
        couponAdjustmentCount: rawImpact.couponAdjustmentCount,
      };
    }
    if (
      candidate.stage === "final" &&
      (typeof candidate.previewId !== "string" ||
        candidate.expectedInstanceVersion === undefined ||
        impact === undefined)
    )
      throw new Error();
    return {
      version: 1,
      stage: candidate.stage,
      submitted: candidate.submitted === undefined ? candidate.stage === "final" : candidate.submitted,
      previewOperation: candidate.previewOperation,
      operation: candidate.operation,
      reason: candidate.reason,
      previewId: candidate.previewId as string | undefined,
      expectedInstanceVersion: candidate.expectedInstanceVersion as number | undefined,
      impact,
    };
  } catch (reason) { throw reason instanceof RecoveryOwnershipError ? reason : new RecoveryOwnershipError(); }
}

function ownedWriteCancellationRecovery(owner: string,
  instanceId: string,
  value: Omit<CancellationRecovery, "version">,
): void {
  if (typeof window === "undefined") return;
  try {
    writeOwnedRecoveryString(owner,
      cancellationRecoveryKey(instanceId),
      JSON.stringify({ version: 1, ...value } satisfies CancellationRecovery),
    );
  } catch {
    throw new Error("浏览器无法保存下架核对记录，请恢复会话存储后重试；本次未提交下架。");
  }
}

function ownedClearCancellationRecovery(owner: string, instanceId: string): void {
  if (typeof window === "undefined") return;
  try {
    clearOwnedRecoveryString(owner, cancellationRecoveryKey(instanceId));
  } catch {
    // Storage may be unavailable in hardened browser modes.
  }
}

export default function ActivityDetailPage() {
  const params = useParams<{ instanceId: string }>();
  const operationGuard = useOwnedRecovery(`xiangwan-admin:activity-operation-scope:v1:${params.instanceId}`);
  const api = operationGuard.request;
  const operationRecovery = useMemo(() => ({
    readPublicationRecovery: bindRecoveryOwner(operationGuard.owner, ownedReadPublicationRecovery),
    readScheduleRecovery: bindRecoveryOwner(operationGuard.owner, ownedReadScheduleRecovery),
    writeScheduleRecovery: bindRecoveryOwner(operationGuard.owner, ownedWriteScheduleRecovery),
    clearScheduleRecovery: bindRecoveryOwner(operationGuard.owner, ownedClearScheduleRecovery),
    readScheduleCancellationRecovery: bindRecoveryOwner(operationGuard.owner, ownedReadScheduleCancellationRecovery),
    writeScheduleCancellationRecovery: bindRecoveryOwner(operationGuard.owner, ownedWriteScheduleCancellationRecovery),
    clearScheduleCancellationRecovery: bindRecoveryOwner(operationGuard.owner, ownedClearScheduleCancellationRecovery),
    readSessionCreateRecovery: bindRecoveryOwner(operationGuard.owner, ownedReadSessionCreateRecovery),
    readReviewRecovery: bindRecoveryOwner(operationGuard.owner, ownedReadReviewRecovery),
    readCancellationRecovery: bindRecoveryOwner(operationGuard.owner, ownedReadCancellationRecovery),
    writeCancellationRecovery: bindRecoveryOwner(operationGuard.owner, ownedWriteCancellationRecovery),
    clearCancellationRecovery: bindRecoveryOwner(operationGuard.owner, ownedClearCancellationRecovery),
  }), [operationGuard.owner]);
  const [detail, setDetail] = useState<InstanceDetail | null>(null);
  const [previousPreview,setPreviousPreview]=useState<ReviewCandidate|null>(null);
  const [basicPreview, setBasicPreview] = useState<ActivityPreviewData | null>(null);
  const [reviewStatus, setReviewStatus] = useState<InstanceReviewStatus | null>(null);
  const [reviewStatusLoading, setReviewStatusLoading] = useState(true);
  const [reviewStatusError, setReviewStatusError] = useState("");
  const [copiedReviewPath, setCopiedReviewPath] = useState("");
  const [pendingReviews, setPendingReviews] = useState<PendingReview[]>([]);
  const pendingInstanceReview = pendingReviews.find(({ sessionId }) => !sessionId);
  const [reviewConfirmation, setReviewConfirmation] = useState<ReviewConfirmation | null>(null);
  const [reviewRecoveryError, setReviewRecoveryError] = useState("");
  const reviewInFlight = useRef(false);
  const [savingReview, setSavingReview] = useState(false);
  const [sessionReviewDrafts, setSessionReviewDrafts] = useState<
    Record<
      string,
      {
        title: string;
        description: string;
        videoURL: string;
      }
    >
  >({});
  const [savingSessionReviewId, setSavingSessionReviewId] = useState("");
  const [editingSessionId, setEditingSessionId] = useState("");
  const [creatingSession, setCreatingSession] = useState(false);
  const [sessionEditDraft, setSessionEditDraft] = useState<SessionEditDraft | null>(null);
  const [savingSession, setSavingSession] = useState(false);
  const [sessionCreateRecovery, setSessionCreateRecovery] = useState<SessionCreateRecovery | null>(null);
  const [sessionCreateConfirm, setSessionCreateConfirm] = useState<SessionCreateRecovery | null>(null);
  const [sessionCreateError, setSessionCreateError] = useState("");
  const sessionCreateInFlight = useRef(false);
  const [loading, setLoading] = useState(true);
  const [publishing, setPublishing] = useState(false);
  const [publicationRecovery, setPublicationRecovery] = useState<PublicationCheckpoint | null>(null);
  const publicationPending = Boolean(publicationRecovery);
  const publicationInFlight = useRef(false);
  useEditorLeaveGuard({ dirty: false, pending: publicationPending, busy: publishing });
  const urlMode = useSearchParams().get("mode");
  const view = urlMode === "manage" || urlMode === "preview" ? urlMode : "edit";
  const [publishConfirm, setPublishConfirm] = useState(false);
  const [publishFeedback, setPublishFeedback] = useState("");
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    if (query.get("intent") === "publish") {
      setPublishConfirm(true);
      const url = new URL(window.location.href);
      url.searchParams.delete("intent");
      window.history.replaceState(null, "", url.pathname + url.search);
    }
  }, [params.instanceId]);
  const [scheduledAtLocal, setScheduledAtLocal] = useState("");
  const [scheduleBusy, setScheduleBusy] = useState(false);
  const [scheduleRecovery, setScheduleRecovery] = useState<ScheduleRecovery | null>(null);
  const [scheduleCancellationRecovery, setScheduleCancellationRecovery] = useState<ScheduleCancellationRecovery | null>(null);
  const [scheduleConfirmation, setScheduleConfirmation] = useState<ScheduleConfirmation | null>(null);
  const scheduleInFlight = useRef(false);
  useEditorLeaveGuard({ dirty: false, pending: Boolean(scheduleRecovery || scheduleCancellationRecovery), busy: scheduleBusy });
  const [scheduledPublications, setScheduledPublications] = useState<ScheduledPublicationRecord[]>(
    [],
  );
  const [lifecycleBusy, setLifecycleBusy] = useState<LifecycleTarget | null>(null);
  const [pendingLifecycles, setPendingLifecycles] = useState<PendingLifecycle[]>([]);
  const [lifecycleConfirmation, setLifecycleConfirmation] = useState<LifecycleConfirmation | null>(null);
  const [lifecycleError, setLifecycleError] = useState("");
  const lifecycleInFlight = useRef(false);
  const completing = lifecycleBusy?.kind === "complete";
  const archivingTarget = lifecycleBusy?.kind === "archive-session" ? lifecycleBusy.id
    : lifecycleBusy?.kind === "archive-instance" ? "instance" : "";
  useEditorLeaveGuard({ dirty: false, pending: pendingLifecycles.length > 0, busy: !!lifecycleBusy });
  const [cancelling, setCancelling] = useState(false);
  const [cancellationPending, setCancellationPending] = useState(false);
  useEditorLeaveGuard({ dirty: false, pending: cancellationPending, busy: cancelling });
  const [lifecycleNowMs, setLifecycleNowMs] = useState(() => Date.now());
  const [message, setMessage] = useState("");
  const [violations, setViolations] = useState<string[]>([]);
  const[editingQuestionnaire,setEditingQuestionnaire]=useState(false);
  const [editingPrevious,setEditingPrevious]=useState(false);
  const editingReferences=editingQuestionnaire||editingPrevious;
  const [editingContent, setEditingContent] = useState(false);
  const [editingGroup, setEditingGroup] = useState(false);
  const [editingLeaders,setEditingLeaders]=useState(false);
  const [leaderPreview,setLeaderPreview]=useState<InstanceLeader[]>([]);
  const [editBlocks, setEditBlocks] = useState<InstanceDetailBlock[]>([]);
  const [savingContent, setSavingContent] = useState(false);
  const cancellationPreviewOperation = useRef<string | null>(null);
  const cancellationOperation = useRef<string | null>(null);
  const loadRequest = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    if (!operationGuard.ready) return;
    loadRequest.current?.abort();
    const request = new AbortController();
    loadRequest.current = request;
    setLoading(true);
    setReviewStatusLoading(true);
    setReviewStatusError("");
    setReviewStatus(null);
    setCopiedReviewPath("");
    try {
      const pending = operationRecovery.readPublicationRecovery(params.instanceId);
      const pendingCancellation = operationRecovery.readCancellationRecovery(params.instanceId);
      setCancellationPending(Boolean(pendingCancellation));
      setPublicationRecovery(pending);
      const pendingSchedule = operationRecovery.readScheduleRecovery(params.instanceId);
      const pendingScheduleCancellation = operationRecovery.readScheduleCancellationRecovery(params.instanceId);
      setScheduleRecovery(pendingSchedule);
      setScheduleCancellationRecovery(pendingScheduleCancellation);
      cancellationPreviewOperation.current = pendingCancellation?.previewOperation || null;
      cancellationOperation.current = pendingCancellation?.operation || null;
      const pendingSessionCreate = operationRecovery.readSessionCreateRecovery(params.instanceId);
      setSessionCreateRecovery(pendingSessionCreate);
      const [detailResult, reviewResult, scheduleResult] = await Promise.allSettled([
        api<InstanceDetail>(`/instances/${params.instanceId}`, { signal: request.signal }),
        api<InstanceReviewStatus>(`/instances/${params.instanceId}/review-status`, {
          signal: request.signal,
        }),
        api<{ items: ScheduledPublicationRecord[] }>(
          `/instances/${params.instanceId}/publication-schedules`,
          { signal: request.signal },
        ),
      ]);
      if (request.signal.aborted) return;
      if (detailResult.status === "rejected") throw detailResult.reason;
      const value = detailResult.value;
      if (value.instance.id !== params.instanceId) throw new Error("活动详情已变化，请重新读取后核对。");
      const reviewTargets: ReviewTarget[] = [
        { title: value.instance.title },
        ...value.sessions.map(({ id, title }) => ({ sessionId: id, title })),
      ];
      setPendingReviews(reviewTargets.flatMap((target) => {
        const pending = operationRecovery.readReviewRecovery(params.instanceId, target);
        return pending ? [pending] : [];
      }));
      const targets: LifecycleTarget[] = [
        { kind: "complete", id: value.instance.id, title: value.instance.title },
        { kind: "archive-instance", id: value.instance.id, title: value.instance.title },
        ...value.sessions.map<LifecycleTarget>(({ id, title }) => ({ kind: "archive-session", id, title })),
      ];
      setPendingLifecycles(targets.flatMap((target) => {
        const checkpoint = readLifecycleRecovery(operationGuard.owner, target);
        return checkpoint ? [{ target, checkpoint }] : [];
      }));
      setDetail(value);
      setScheduledPublications(
        scheduleResult.status === "fulfilled" ? scheduleResult.value.items || [] : [],
      );
      setScheduledAtLocal(
        pendingSchedule
          ? sessionLocalTime(pendingSchedule.scheduledAt)
          : sessionLocalTime(value.instance.scheduled_at),
      );
      setLifecycleNowMs(Date.now());
      if (pendingSessionCreate && value.instance.status === "draft") {
        setCreatingSession(true);
        setEditingSessionId("");
        setSessionEditDraft(pendingSessionCreate.draft);
      }
      if (pendingCancellation && value.instance.status === "cancelled") {
        // The lifecycle alone cannot prove which request cancelled it or
        // settle this operation's financial receipt. Replay the original key.
        setMessage("活动当前已下架，请核对原请求的报名、退款与优惠券处理回执。");
      } else {
        setMessage(
          pending
            ? "上次发布尚未确认完成，再次发布时系统会自动接续处理。"
            : pendingCancellation
              ? "上次下架请求尚未确认完成，点击「核对下架结果」会接续同一操作。"
              : "",
        );
      }
      if (reviewResult.status === "fulfilled") {
        setReviewStatus(reviewResult.value);
      } else {
        setReviewStatusError(displayError(reviewResult.reason));
      }
      return value;
    } catch (reason) {
      if (!request.signal.aborted) {
        if (reason instanceof RecoveryOwnershipError) setDetail(null);
        setMessage(displayError(reason));
      }
    } finally {
      if (loadRequest.current === request) {
        loadRequest.current = null;
        setLoading(false);
        setReviewStatusLoading(false);
      }
    }
  }, [params.instanceId, operationGuard.ready, operationGuard.owner, api, operationRecovery]);

  useEffect(() => {
    void load();
    return () => loadRequest.current?.abort();
  }, [load]);

  useEffect(() => {
    if (!detail || detail.instance.status !== "published") return;
    const boundaryMs = nextSessionLifecycleBoundaryMs(detail.sessions, lifecycleNowMs);
    if (boundaryMs === null) return;
    const delayMs = Math.min(Math.max(boundaryMs - lifecycleNowMs + 1, 0), 2_147_000_000);
    const timer = window.setTimeout(() => setLifecycleNowMs(Date.now()), delayMs);
    return () => window.clearTimeout(timer);
  }, [detail, lifecycleNowMs]);

  function beginSessionCreate() {
    if (
      savingSession ||
      creatingSession ||
      editingSessionId ||
      !detail ||
      detail.instance.status !== "draft"
    )
      return;
    if (sessionCreateRecovery) return;
    setEditingSessionId("");
    setCreatingSession(true);
    setSessionEditDraft(newSessionDraftFromSessions(detail.sessions));
    setMessage("");
  }

  function cancelSessionEdit() {
    if (savingSession || sessionCreateRecovery) return;
    setEditingSessionId("");
    setCreatingSession(false);
    setSessionEditDraft(null);
  }

  function patchSessionEdit(patch: Partial<SessionEditDraft>) {
    if (sessionCreateRecovery) return;
    setSessionEditDraft((current) => (current ? { ...current, ...patch } : current));
  }

  function saveNewSession() {
    if (!detail || !creatingSession || !sessionEditDraft || sessionCreateRecovery || detail.instance.status !== "draft") return;
    const validated = sessionWritePayloadFromDraft(sessionEditDraft);
    if (validated.error || !validated.payload) {
      setMessage(validated.error || "请检查场次设置。");
      return;
    }
    const operation = operationKey();
    const expectedInstanceVersion = detail.instance.version;
    const body = JSON.stringify({ expected_instance_version: expectedInstanceVersion, ...validated.payload });
    const checkpoint = { operation, draft: sessionEditDraft, expectedInstanceVersion, body };
    void submitSessionCreate({ ...checkpoint, raw: JSON.stringify({ version: 2, ...checkpoint }) }, false);
  }

  async function submitSessionCreate(checkpoint: SessionCreateRecovery, retry: boolean) {
    if (!detail || detail.instance.id !== params.instanceId || !operationGuard.ready || sessionCreateInFlight.current) return;
    const instanceId = detail.instance.id;
    const key = sessionCreateRecoveryKey(instanceId);
    const owner = operationGuard.owner;
    const setError = retry ? setSessionCreateError : setMessage;
    sessionCreateInFlight.current = true;
    setSavingSession(true);
    setError("");
    let dispatched = false;
    try {
      verifyActivityCheckpoint(owner, key, checkpoint.raw, retry);
      setSessionCreateRecovery(checkpoint);
      dispatched = true;
      const receipt = await api<Session>(`/instances/${instanceId}/sessions`, {
        method: "POST",
        headers: operationHeaders(checkpoint.operation),
        body: checkpoint.body,
      });
      if (!receipt || !isReceiptID(receipt.id) || receipt.instance_id !== instanceId ||
        receipt.title !== checkpoint.draft.title.trim() || receipt.sort_order !== Number(checkpoint.draft.sortOrder) ||
        receipt.status !== "draft" || receipt.version !== 1) {
        throw new Error("场次新增回执与原请求不匹配");
      }
      if (!clearActivityCheckpoint(owner, key, checkpoint.raw)) {
        setError("场次新增已确认，恢复记录尚未清理。请核对原请求。");
        return;
      }
      setSessionCreateRecovery(null);
      setSessionCreateConfirm(null);
      setCreatingSession(false);
      setSessionEditDraft(null);
      const fresh = await load();
      setMessage(fresh ? "场次已新增。已读取当前活动详情。" : "场次已新增。请刷新读取最新活动详情。");
    } catch (reason) {
      if (!dispatched) {
        setError(`无法核对场次新增恢复记录，本次尚未提交。${displayError(reason)}`);
      } else if (!retry && ownedDefinitiveFailure(reason) && clearActivityCheckpoint(owner, key, checkpoint.raw)) {
        setSessionCreateRecovery(null);
        setError(displayError(reason));
      } else {
        setError(`${displayError(reason)}；原请求已保留，请核对上次新增场次。`);
      }
    } finally {
      sessionCreateInFlight.current = false;
      setSavingSession(false);
    }
  }

  async function copyReviewPath(path: string) {
    if (
      !reviewStatus?.public_review_eligible ||
      typeof navigator === "undefined" ||
      !navigator.clipboard
    )
      return;
    try {
      await navigator.clipboard.writeText(path);
      setCopiedReviewPath(path);
      window.setTimeout(
        () => setCopiedReviewPath((current) => (current === path ? "" : current)),
        1800,
      );
    } catch {
      setMessage("无法复制小程序入口，请手动复制显示的路径。");
    }
  }

  function openReviewRecovery(pending: PendingReview) {
    if (!pending.checkpoint || reviewInFlight.current) return;
    setReviewRecoveryError("");
    setReviewConfirmation({ ...pending, checkpoint: pending.checkpoint });
  }

  async function submitReviewResource(target: ReviewTarget, recovery: ReviewResourceRecovery, savedRaw?: string) {
    if (!detail || detail.instance.id !== params.instanceId || !operationGuard.ready || reviewInFlight.current) return;
    const instanceId = detail.instance.id;
    const owner = operationGuard.owner;
    const key = reviewRecoveryKey(instanceId, target.sessionId);
    const retry = savedRaw !== undefined;
    const raw = savedRaw ?? JSON.stringify(recovery);
    const setError = retry ? setReviewRecoveryError : setMessage;
    reviewInFlight.current = true;
    if (target.sessionId) setSavingSessionReviewId(target.sessionId);
    else setSavingReview(true);
    setError("");
    let dispatched = false;
    function removeCheckpoint() {
      if (!clearActivityCheckpoint(owner, key, raw)) return false;
      setPendingReviews((previous) => previous.filter(({ sessionId }) => sessionId !== target.sessionId));
      return true;
    }
    try {
      const request = parseReviewResourceRecovery(recovery, target.sessionId);
      if (!request) throw new Error("回顾请求的活动或场次无法核对。");
      verifyActivityCheckpoint(owner, key, raw, retry);
      if (!retry) setPendingReviews((previous) => [...previous, { ...target, checkpoint: { ...request, raw } }]);
      dispatched = true;
      const receipt = await api<ReviewReceipt>(`/instances/${instanceId}/review-resources`, {
        method: "POST",
        headers: operationHeaders(request.operation),
        body: request.body,
      });
      if (!receipt || receipt.instance_id !== instanceId || receipt.session_id !== target.sessionId ||
        receipt.title !== JSON.parse(request.body).title || !isReceiptID(receipt.relation_id) ||
        !isReceiptID(receipt.publication_id) || !isReceiptID(receipt.content_id) ||
        !isReceiptID(receipt.tenant_id) || !isReceiptTime(receipt.published_at)) {
        throw new Error("回顾发布回执与原请求不匹配");
      }
      if (!removeCheckpoint()) {
        setError("回顾发布已确认，恢复记录尚未清理。请核对原请求。");
        return;
      }
      setReviewConfirmation(null);
      if (target.sessionId) {
        const sessionId = target.sessionId;
        setSessionReviewDrafts((current) => ({
          ...current,
          [sessionId]: { title: "本场视频回顾", description: "", videoURL: "" },
        }));
      }
      await load();
      setMessage(target.sessionId ? "已核对场次回顾发布回执。" : "已核对本期回顾发布回执。");
    } catch (reason) {
      if (!dispatched) {
        setError(`无法核对回顾恢复记录，本次尚未提交。${displayError(reason)}`);
      } else if (!retry && ownedDefinitiveFailure(reason) && removeCheckpoint()) {
        setError(displayError(reason));
      } else {
        setError(`${displayError(reason)}；原回顾请求已保留，请核对发布回执。`);
      }
    } finally {
      reviewInFlight.current = false;
      setSavingReview(false);
      setSavingSessionReviewId("");
    }
  }

  async function saveSessionReviewResource(sessionId: string) {
    if (!detail || !reviewStatus?.public_review_eligible || reviewInFlight.current ||
      pendingReviews.some((pending) => pending.sessionId === sessionId)) return;
    const status = reviewStatus.sessions.find((item) => item.session_id === sessionId);
    const session = detail.sessions.find(({ id }) => id === sessionId);
    if (!session || !status || !["ended", "archived"].includes(status.status)) {
      setMessage("只有已结束或已归档的场次可以添加公开资源。");
      return;
    }
    const draft = sessionReviewDrafts[sessionId] || {
      title: "本场视频回顾",
      description: "",
      videoURL: "",
    };
    const title = draft.title.trim();
    const description = draft.description.trim();
    const videoURL = draft.videoURL.trim();
    if (!title || !videoURL) {
      setMessage("请填写场次资源标题和视频号链接。");
      return;
    }
    await submitReviewResource({ sessionId, title: session.title }, {
      version: 2,
      operation: operationKey(),
      body: JSON.stringify({
        expected_target_version: detail.instance.version, session_id: sessionId,
        title, description, video_url: videoURL, sort_order: status.public_resource_count,
      }),
    });
  }

  function lifecycleVersion(target: LifecycleTarget): number | null {
    if (!detail || detail.instance.id !== params.instanceId) return null;
    if (target.kind === "archive-session") {
      const session = detail.sessions.find(({ id }) => id === target.id);
      return session?.status === "ended" ? session.version : null;
    }
    if (target.id !== detail.instance.id) return null;
    if (target.kind === "archive-instance")
      return detail.instance.status === "completed" ? detail.instance.version : null;
    return detail.instance.status === "published" && canCompleteInstance(detail.sessions, lifecycleNowMs)
      ? detail.instance.version : null;
  }

  function confirmLifecycle(target: LifecycleTarget) {
    if (!detail || detail.instance.id !== params.instanceId || !operationGuard.ready || lifecycleInFlight.current) return;
    const key = lifecycleRecoveryKey(target);
    const checkpoint = pendingLifecycles.find((entry) => lifecycleRecoveryKey(entry.target) === key)?.checkpoint ?? null;
    if (!checkpoint && pendingLifecycles.length > 0) return;
    const expectedVersion = checkpoint?.expectedVersion ?? lifecycleVersion(target);
    if (expectedVersion === null) return;
    setLifecycleError("");
    setLifecycleConfirmation({ target, instanceId: detail.instance.id, owner: operationGuard.owner, expectedVersion, checkpoint });
  }

  async function submitLifecycle() {
    const confirmation = lifecycleConfirmation;
    if (!confirmation || !operationGuard.ready || lifecycleInFlight.current) return;
    const { target, owner, instanceId, expectedVersion } = confirmation;
    if (detail?.instance.id !== instanceId || params.instanceId !== instanceId || owner !== operationGuard.owner) {
      setLifecycleError("活动或登录账号已改变，请重新确认。");
      return;
    }
    const key = lifecycleRecoveryKey(target);
    const session = target.kind === "archive-session";
    const completingInstance = target.kind === "complete";
    const clearCheckpoint = (checkpoint: LifecycleCheckpoint) => {
      if (!clearLifecycleRecovery(owner, target, checkpoint)) return false;
      setPendingLifecycles((entries) => entries.filter((entry) => lifecycleRecoveryKey(entry.target) !== key));
      return true;
    };

    lifecycleInFlight.current = true;
    setLifecycleBusy(target);
    setLifecycleError("");
    let checkpoint: LifecycleCheckpoint | null = null;
    let dispatched = false;
    try {
      await operationGuard.check();
      checkpoint = readLifecycleRecovery(owner, target);
      if (checkpoint?.raw !== confirmation.checkpoint?.raw)
        throw new Error("核对记录已变化，请关闭弹窗并重新读取活动。");
      if (!checkpoint) {
        if (lifecycleVersion(target) !== expectedVersion)
          throw new Error("活动状态或版本已变化，请刷新后重新确认。");
        const operation = operationKey();
        const raw = JSON.stringify(completingInstance
          ? { version: 1, operation, expectedInstanceVersion: expectedVersion }
          : { version: 1, operation, expectedVersion });
        try {
          writeOwnedRecoveryString(owner, key, raw);
        } catch {
          throw new Error("无法保存操作核对记录，本次尚未提交。请检查浏览器会话存储。");
        }
        checkpoint = { operation, expectedVersion, raw };
        const entry = { target, checkpoint };
        setPendingLifecycles((entries) => [...entries, entry]);
        setLifecycleConfirmation({ ...confirmation, checkpoint });
      }

      dispatched = true;
      const path = `/${session ? "sessions" : "instances"}/${target.id}/${completingInstance ? "completion" : "archives"}`;
      const receipt = await api<{ id: string; instance_id?: string; version: number; status: string }>(path, {
        method: "POST",
        headers: operationHeaders(checkpoint.operation),
        body: JSON.stringify(session
          ? { expected_session_version: checkpoint.expectedVersion }
          : { expected_instance_version: checkpoint.expectedVersion }),
      });
      if (receipt?.id !== target.id || (session && receipt.instance_id !== instanceId) ||
          receipt.version !== checkpoint.expectedVersion + 1 ||
          receipt.status !== (completingInstance ? "completed" : "archived"))
        throw new Error("操作回执与原请求不匹配，请重试核对原操作。");
      if (!clearCheckpoint(checkpoint)) {
        setLifecycleError("已收到操作回执，恢复记录尚未清理。请继续核对原操作。");
        return;
      }
      setLifecycleConfirmation(null);
      await load();
      setMessage(lifecycleLabels[target.kind].success);
    } catch (reason) {
      if (dispatched && checkpoint && ownedDefinitiveFailure(reason) && clearCheckpoint(checkpoint)) {
        setLifecycleConfirmation(null);
        await load();
        setMessage(displayError(reason));
      } else {
        setLifecycleError(dispatched ? `${displayError(reason)}；原请求已保留。` : displayError(reason));
      }
    } finally {
      lifecycleInFlight.current = false;
      setLifecycleBusy(null);
    }
  }

  async function publish() {
    if (!detail || detail.instance.id !== params.instanceId || publicationInFlight.current ||
      publicationBusy || scheduleInFlight.current || (!publicationRecovery && newPublicationBlocked)) return;
    const owner = operationGuard.owner;
    const instanceId = detail.instance.id;
    const key = publicationRecoveryKey(instanceId);
    const retry = Boolean(publicationRecovery);
    const initial = publicationRecovery ?? { version: 1, operation: operationKey(), expectedInstanceVersion: detail.instance.version } satisfies PublicationRecovery;
    const checkpoint = publicationRecovery || { ...initial, raw: JSON.stringify(initial) };
    publicationInFlight.current = true;
    setPublishing(true);
    setMessage("");
    setViolations([]);
    let dispatched = false;
    try {
      verifyActivityCheckpoint(owner, key, checkpoint.raw, retry);
      setPublicationRecovery(checkpoint);
      dispatched = true;
      const receipt = await api<PublicationReceipt>(
        `/instances/${instanceId}/publications`,
        {
          method: "POST",
          headers: operationHeaders(checkpoint.operation),
          body: JSON.stringify({
            expected_instance_version: checkpoint.expectedInstanceVersion,
          }),
        },
      );
      if (!receipt || !isReceiptID(receipt.id) || receipt.instance_id !== instanceId ||
        !Number.isSafeInteger(receipt.publication_version) || receipt.publication_version < 1 ||
        !Number.isSafeInteger(receipt.session_count) || receipt.session_count < 1 || !isReceiptTime(receipt.published_at)) {
        throw new Error("发布回执与原活动不匹配");
      }
      if (!clearActivityCheckpoint(owner, key, checkpoint.raw)) {
        setMessage("发布已确认，恢复记录尚未清理。请核对原请求。");
        return;
      }
      setPublicationRecovery(null);
      setPublishConfirm(false);
      const fresh = await load();
      let feedback = `发布成功，本次回执的公开版本为 v${receipt.publication_version}。`;
      if (!fresh) {
        feedback += "当前展示状态暂未读取，请刷新后台核对。";
      } else if (fresh.instance.status === "cancelled") {
        feedback += "活动当前已取消。";
      } else {
        feedback += `${activityHomeVisibility(fresh.instance, fresh.series)}。`;
      }
      setPublishFeedback(feedback);
      setMessage(feedback);
    } catch (reason) {
      if (reason instanceof ApiError && reason.code === 30606) {
        const data = reason.data as
          | { violations?: Array<{ Field?: string; field?: string; Code?: string; code?: string }> }
          | undefined;
        setViolations([...new Set((data?.violations || []).map(publicationViolationLabel))]);
      }
      if (!dispatched) {
        setMessage(`无法核对发布恢复记录，本次尚未提交发布。${displayError(reason)}`);
      } else if (!retry && ownedDefinitiveFailure(reason) && clearActivityCheckpoint(owner, key, checkpoint.raw)) {
        setPublicationRecovery(null);
        setMessage(displayError(reason));
      } else {
        setMessage(`${displayError(reason)}；原发布请求已保留，请核对原请求。`);
      }
    } finally {
      publicationInFlight.current = false;
      setPublishing(false);
    }
  }

  const publicationScheduleBlocked =
    !operationGuard.ready || scheduleBusy || publishing || publicationPending || cancelling || completing ||
    Boolean(archivingTarget) || savingSession || creatingSession || Boolean(editingSessionId) ||
    editingGroup || editingContent || editingLeaders || editingReferences || savingContent;

  function confirmScheduleAction(kind: ScheduleConfirmation["kind"]) {
    if (!detail || detail.instance.id !== params.instanceId || publicationScheduleBlocked) return;
    const scope = { instanceId: detail.instance.id, owner: operationGuard.owner };
    if (kind === "cancel") {
      if (scheduleRecovery) return;
      const pending = scheduledPublications.find((item) => item.status === "pending");
      const scheduleID = scheduleCancellationRecovery?.scheduleID || pending?.id;
      if (scheduleID) setScheduleConfirmation({ ...scope, kind, scheduleID, recovery: scheduleCancellationRecovery });
      return;
    }

    if (scheduleCancellationRecovery) return;
    if (!scheduleRecovery && (detail.instance.status !== "draft" && detail.instance.status !== "pending_publish")) return;
    if (!scheduleRecovery && scheduledPublications.some(({ status }) => status === "pending" || status === "processing")) return;
    const scheduledAt = scheduleRecovery?.scheduledAt || shanghaiLocalToISOString(scheduledAtLocal);
    if (!scheduledAt) {
      setMessage("请填写有效的北京时间。");
      return;
    }
    if (!scheduleRecovery && Date.parse(scheduledAt) <= Date.now()) {
      setMessage("计划发布时间必须晚于当前时间。");
      return;
    }
    setScheduleConfirmation({
      ...scope, kind, recovery: scheduleRecovery,
      request: { expectedInstanceVersion: scheduleRecovery?.expectedInstanceVersion || detail.instance.version, scheduledAt },
    });
  }

  async function submitScheduleAction() {
    const confirmation = scheduleConfirmation;
    if (!confirmation || !detail || publicationScheduleBlocked || scheduleInFlight.current) return;
    const { instanceId, kind, recovery } = confirmation;
    if (instanceId !== params.instanceId || instanceId !== detail.instance.id || confirmation.owner !== operationGuard.owner) {
      setScheduleConfirmation(null);
      setMessage("活动或登录账号已改变，请重新确认。");
      return;
    }

    scheduleInFlight.current = true;
    setScheduleBusy(true);
    setMessage("");
    let dispatched = false;
    try {
      await operationGuard.check();
      if (kind === "schedule") {
        const stored = operationRecovery.readScheduleRecovery(instanceId);
        if ((stored?.operation || null) !== (recovery?.operation || null) ||
            operationRecovery.readScheduleCancellationRecovery(instanceId)) {
          throw new Error("已有排期待核对，请重新读取活动后再操作。");
        }
        if (!recovery && (confirmation.request.expectedInstanceVersion !== detail.instance.version ||
            Date.parse(confirmation.request.scheduledAt) <= Date.now())) {
          throw new Error("活动版本或计划时间已改变，请重新确认。");
        }
        const request: ScheduleRecovery = {
          version: 1, operation: recovery?.operation || operationKey(), ...confirmation.request,
        };
        operationRecovery.writeScheduleRecovery(instanceId, request);
        setScheduleRecovery(request);
        dispatched = true;
        await api(`/instances/${instanceId}/publication-schedules`, {
          method: "POST",
          headers: operationHeaders(request.operation),
          body: JSON.stringify({
            expected_instance_version: request.expectedInstanceVersion,
            scheduled_at: request.scheduledAt,
          }),
        });
        const cleared = operationRecovery.clearScheduleRecovery(instanceId);
        if (cleared) setScheduleRecovery(null);
        await load();
        setMessage(cleared ? "已保存定时发布。请在排期记录中查看执行状态。" : "已保存定时发布。浏览器未能清理核对记录，可安全核对原操作。");
      } else {
        const stored = operationRecovery.readScheduleCancellationRecovery(instanceId);
        if ((stored?.operation || null) !== (recovery?.operation || null) ||
            operationRecovery.readScheduleRecovery(instanceId) ||
            (!recovery && !scheduledPublications.some((item) => item.id === confirmation.scheduleID && item.status === "pending"))) {
          throw new Error("当前排期已变化，请重新读取活动后再确认取消。");
        }
        const request: ScheduleCancellationRecovery = {
          version: 1, operation: recovery?.operation || operationKey(), scheduleID: confirmation.scheduleID,
        };
        operationRecovery.writeScheduleCancellationRecovery(instanceId, request);
        setScheduleCancellationRecovery(request);
        dispatched = true;
        await api(`/instances/${instanceId}/publication-schedules/${request.scheduleID}/cancellation`, {
          method: "POST",
          headers: operationHeaders(request.operation),
        });
        const cleared = operationRecovery.clearScheduleCancellationRecovery(instanceId);
        if (cleared) setScheduleCancellationRecovery(null);
        await load();
        if (cleared) setScheduledAtLocal("");
        setMessage(cleared ? "定时发布已取消，可以重新选择发布时间。" : "定时发布已取消。浏览器未能清理核对记录，可安全核对原操作。");
      }
    } catch (reason) {
      if (dispatched && ownedDefinitiveFailure(reason)) {
        if (kind === "schedule" && operationRecovery.clearScheduleRecovery(instanceId)) setScheduleRecovery(null);
        if (kind === "cancel" && operationRecovery.clearScheduleCancellationRecovery(instanceId)) setScheduleCancellationRecovery(null);
      }
      setMessage(displayError(reason));
    } finally {
      scheduleInFlight.current = false;
      setScheduleBusy(false);
      setScheduleConfirmation(null);
    }
  }

  async function cancelInstance() {
    if (!detail || cancelling) return;
    const pending = operationRecovery.readCancellationRecovery(detail.instance.id);
    if (detail.instance.status !== "published" && !pending) return;
    const recoveredFinal =
      pending !== null &&
      pending.stage === "final" &&
      pending.previewId !== undefined &&
      pending.expectedInstanceVersion !== undefined &&
      pending.impact !== undefined;
    const recoveredPreview =
      recoveredFinal && pending
        ? {
            id: pending.previewId as string,
            expectedInstanceVersion: pending.expectedInstanceVersion as number,
            impact: pending.impact as CancellationImpact,
          }
        : null;
    const reason =
      pending?.reason ||
      (await requestRequiredReason({
        title: "下架活动",
        description: "填写原因后将核对报名、退款与优惠券的影响，最终确认后才下架。",
        initialValue: "活动安排调整",
      })) ||
      "";
    if (!reason) return;
    setCancelling(true);
    setMessage("");
    const previewOperation = pending?.previewOperation || operationKey();
    const finalOperation = pending?.operation || operationKey();
    cancellationPreviewOperation.current = previewOperation;
    cancellationOperation.current = finalOperation;
    let dispatched = false;
    try {
      let preview: {
        id: string;
        expected_instance_version: number;
        cancelled_registration_count: number;
        requested_refund_cents: number;
        coupon_adjustment_count: number;
      };
      if (recoveredPreview) {
        preview = {
          id: recoveredPreview.id,
          expected_instance_version: recoveredPreview.expectedInstanceVersion,
          cancelled_registration_count: recoveredPreview.impact.cancelledRegistrationCount,
          requested_refund_cents: recoveredPreview.impact.requestedRefundCents,
          coupon_adjustment_count: recoveredPreview.impact.couponAdjustmentCount,
        };
      } else {
        operationRecovery.writeCancellationRecovery(detail.instance.id, {
          stage: "preview",
          submitted: false,
          previewOperation,
          operation: finalOperation,
          reason,
        });
        setCancellationPending(true);
        dispatched = true;
        preview = await api<{
          id: string;
          expected_instance_version: number;
          cancelled_registration_count: number;
          requested_refund_cents: number;
          coupon_adjustment_count: number;
        }>(`/instances/${detail.instance.id}/cancellation-previews`, {
          method: "POST",
          headers: operationHeaders(previewOperation),
          body: JSON.stringify({ reason }),
        });
        if (!cancellationRecoveryUUIDPattern.test(preview.id || "") ||
          !Number.isSafeInteger(preview.expected_instance_version) || preview.expected_instance_version < 1 ||
          [preview.cancelled_registration_count, preview.requested_refund_cents, preview.coupon_adjustment_count].some(value => !Number.isSafeInteger(value) || value < 0)) {
          throw new Error("下架影响预览无效，请重新核对");
        }
        operationRecovery.writeCancellationRecovery(detail.instance.id, {
          submitted: false,
          stage: "final",
          previewOperation,
          operation: finalOperation,
          reason,
          previewId: preview.id,
          expectedInstanceVersion: preview.expected_instance_version,
          impact: {
            cancelledRegistrationCount: preview.cancelled_registration_count,
            requestedRefundCents: preview.requested_refund_cents,
            couponAdjustmentCount: preview.coupon_adjustment_count,
          },
        });
      }
      const impact = `将关闭 ${preview.cancelled_registration_count} 个报名，记录 ¥${(Number(preview.requested_refund_cents || 0) / 100).toFixed(2)} 退款，调整 ${preview.coupon_adjustment_count} 张优惠券。`;
      const confirmText = recoveredPreview
        ? `上次下架请求可能未确认完成，将使用同一操作键重试。\n${impact}\n继续下架？`
        : `${impact}\n确认下架？下架后小程序不再接受新报名。`;
      if (!(await requestConfirmation({ title: "确认下架活动", description: confirmText, confirmLabel: recoveredFinal ? "核对原下架请求" : "确认下架" }))) {
        if (!pending?.submitted) {
          operationRecovery.clearCancellationRecovery(detail.instance.id);
          cancellationPreviewOperation.current = null;
          cancellationOperation.current = null;
          setCancellationPending(false);
          setMessage("已取消下架操作，活动仍保持发布。");
        } else {
          setMessage("已保留下架请求，稍后点击「核对下架结果」继续核对。");
        }
        return;
      }
      operationRecovery.writeCancellationRecovery(detail.instance.id, {
        stage: "final", submitted: true, previewOperation, operation: finalOperation, reason,
        previewId: preview.id, expectedInstanceVersion: preview.expected_instance_version,
        impact: { cancelledRegistrationCount: preview.cancelled_registration_count,
          requestedRefundCents: preview.requested_refund_cents, couponAdjustmentCount: preview.coupon_adjustment_count },
      });
      setCancellationPending(true);
      dispatched = true;
      const receipt = await api<{ instance: { id: string; status: string; version: number }; receipt_id: string; cancelled_at: string; resulting_instance_version: number }>(`/instances/${detail.instance.id}/cancellation`, {
        method: "POST",
        headers: operationHeaders(finalOperation),
        body: JSON.stringify({
          preview_id: preview.id,
          expected_instance_version: preview.expected_instance_version,
          reason,
        }),
      });
      if (receipt.instance?.id !== detail.instance.id || receipt.instance.status !== "cancelled" ||
        !cancellationRecoveryUUIDPattern.test(receipt.receipt_id || "") || !Number.isFinite(Date.parse(receipt.cancelled_at)) ||
        !Number.isSafeInteger(receipt.resulting_instance_version) || receipt.resulting_instance_version <= preview.expected_instance_version ||
        receipt.instance.version !== receipt.resulting_instance_version) {
        throw new Error("下架回执暂无法确认，请核对原请求");
      }
      operationRecovery.clearCancellationRecovery(detail.instance.id);
      cancellationPreviewOperation.current = null;
      cancellationOperation.current = null;
      setCancellationPending(false);
      await load();
      setMessage("活动已下架，报名、名额与退款事实已按预览结果收口。");
    } catch (reason) {
      if (ownedDefinitiveFailure(reason) || (!dispatched && !pending)) {
        operationRecovery.clearCancellationRecovery(detail.instance.id);
        cancellationPreviewOperation.current = null;
        cancellationOperation.current = null;
        setCancellationPending(false);
      } else {
        setCancellationPending(true);
        setMessage(`${displayError(reason)}；点击「核对下架结果」将沿用原请求核对。`);
        return;
      }
      setMessage(displayError(reason));
    } finally {
      setCancelling(false);
    }
  }

  if (!operationGuard.ready) return <div className="page-content"><OwnedRecoveryStatus recovery={operationGuard} /></div>;
  if (loading)
    return (
      <div className="page-content">
        <div role="status"><Loading size="small" text="正在读取活动详情…" /></div>
      </div>
    );
  if (!detail)
    return (
      <div className="page-content">
        <ActivityListBackLink className="back-link"><ArrowLeftIcon aria-hidden="true" /> 返回活动管理</ActivityListBackLink>
        <div role="alert"><Alert theme="error" message={message || "活动不存在"} /></div>
      </div>
    );
  const allSessionsTerminalState = allSessionsTerminal(detail.sessions, lifecycleNowMs);
  const completionReady = canCompleteInstance(detail.sessions, lifecycleNowMs);
  const canPublish = publishableStatuses.has(detail.instance.status);
  const canComplete = detail.instance.status === "published" && completionReady;
  const activeSchedule = scheduledPublications.find(
    (item) => item.status === "pending" || item.status === "processing",
  );
  const latestSchedule = scheduledPublications[0];
  const latestScheduleStatus = latestSchedule && (scheduleStatus[latestSchedule.status] || scheduleStatus.failed);
  const isScheduling = scheduleBusy && scheduleConfirmation?.kind === "schedule";
  const isCancellingSchedule = scheduleBusy && scheduleConfirmation?.kind === "cancel";
  const scheduleNeedsReview = Boolean(scheduleRecovery || scheduleCancellationRecovery);
  const publicationBusy = !operationGuard.ready || publishing || scheduleBusy || cancelling ||
    completing || Boolean(archivingTarget) || savingSession;
  const newPublicationBlocked = publicationBusy || scheduleNeedsReview || cancellationPending ||
    !canPublish || detail.sessions.length === 0 || !!editingSessionId || editingGroup || editingContent ||
    editingLeaders || editingReferences || savingContent || creatingSession || Boolean(sessionCreateRecovery);
  const reviewControlsBusy = !operationGuard.ready || savingReview || Boolean(savingSessionReviewId) || publishing;
  const showReviewMaterials = Boolean(reviewStatus?.public_review_eligible) ||
    ["completed", "archived"].includes(detail.instance.status) || canComplete;
  const inlineReviewRecovery = view === "manage" && !publicationPending && !cancellationPending &&
    !reviewStatusLoading && !reviewStatusError && reviewStatus?.public_review_eligible;
  const visibleReviewRecoveries = pendingReviews.filter(({ sessionId }) => sessionId || !inlineReviewRecovery);
  const activityWriteLocked = publicationPending || publishing || scheduleBusy || scheduleNeedsReview || cancellationPending || cancelling;
  const lifecycleControlsBusy = Boolean(lifecycleBusy) || publishing || cancelling || scheduleBusy ||
    savingSession || creatingSession || !!editingSessionId || editingGroup || editingContent ||
    editingLeaders || editingReferences || savingContent;
  const noticeTheme = /^(发布成功|已保存定时发布|定时发布已取消|已标记|活动详情已保存|场次已(保存|新增|归档)|本场次已取消|本期已归档|活动已下架|本期视频回顾|已核对(本期|场次)回顾发布回执)/.test(message)
    ? "success" : "error";

  return (
    <div className="page-content detail-page">
      <ActivityListBackLink className="back-link">
        <ArrowLeftIcon aria-hidden="true" /> 返回活动管理
      </ActivityListBackLink>
      {message && (
        <div className="activity-detail-notice" role={noticeTheme === "success" ? "status" : "alert"}>
          <Alert theme={noticeTheme} message={message} />
        </div>
      )}
      {violations.length > 0 && (
        <div className="activity-detail-notice" role="alert">
          <Alert theme="warning" title="发布检查未通过"
            message={<ul className="activity-publication-violations">
              {violations.map((item) => <li key={item}>{item}</li>)}
            </ul>} />
        </div>
      )}
      <section className="detail-hero">
        {detail.instance.cover_image_url && (
          <div
            className="detail-cover-thumb"
            role="img"
            aria-label="活动封面"
            style={{
              backgroundImage: `url(${JSON.stringify(resolveActivityImageUrl(detail.instance.cover_image_url))})`,
            }}
          />
        )}
        <div className="detail-hero-copy">
          <div className="detail-hero-meta">
            <span className="eyebrow">
              {detail.series.title}
              {detail.instance.issue_no > 0 ? ` · 第 ${detail.instance.issue_no} 期` : ""}
            </span>
            <ActivityStatusTag status={detail.instance.status} instance />
          </div>
          <h2>{detail.instance.title}</h2>
          <p>
            {detail.instance.publication_version > 0
              ? `已发布 ${detail.instance.publication_version} 次`
              : "尚未发布"}
          </p>
          {detail.copy_lineage && (
            <p>
              本期内容从
              <Link href={`/activities/${detail.copy_lineage.source_instance_id}`}>来源期次</Link>
              独立复制；报名、订单和回顾没有沿用。
            </p>
          )}
        </div>
      </section>
      <nav className="activity-workflow-tabs" aria-label="活动工作区">
        {[{ key: "edit", label: "编辑活动" }, { key: "preview", label: "预览活动" }, { key: "manage", label: "发布与场次" }].map(({ key, label }) => (
          <Button key={key} tag="button" type="button" theme={view === key ? "primary" : "default"}
            variant={view === key ? "base" : "text"} aria-current={view === key ? "page" : undefined}
            onClick={() => {
              if (view === key) return;
              const url = new URL(window.location.href);
              url.searchParams.set("mode", key);
              window.history.replaceState(null, "", url.pathname + url.search);
            }}>
            {label}
          </Button>
        ))}
      </nav>
      <ActivityEditorNav hidden={view !== "edit"} groupJoinHref="#activity-group-join" />
      {publicationPending && !publishing && (
        <section className="activity-detail-notice" role="alert">
          <Alert theme="warning" message={
            <div className="activity-recovery-row">
              <p>上次发布结果尚未确认，请先核对原操作。活动编辑与其他场次操作暂时暂停。</p>
              <Button tag="button" type="button" theme="primary" disabled={publicationBusy} onClick={() => {
                setMessage(""); setViolations([]); setPublishConfirm(true);
              }}>核对上次发布</Button>
            </div>
          } />
        </section>
      )}
      {sessionCreateRecovery && (
        <section className="activity-detail-notice" aria-label="待核对场次新增">
          <Alert theme="warning" message={
            <div className="activity-recovery-row">
              <p role="status">场次「{sessionCreateRecovery.draft.title}」的新增结果尚未确认。</p>
              <Button tag="button" type="button" variant="outline" disabled={!operationGuard.ready || savingSession || publishing}
                onClick={() => { setSessionCreateError(""); setSessionCreateConfirm(sessionCreateRecovery); }}>
                核对上次新增场次
              </Button>
            </div>
          } />
        </section>
      )}
      {visibleReviewRecoveries.length > 0 && (
        <section className="activity-detail-notice" aria-label="待核对回顾发布">
          <Alert theme="warning" message={
            <div className="activity-recovery-list">
              {visibleReviewRecoveries.map((pending) => (
                <div key={pending.sessionId || "instance"} className="activity-recovery-row">
                  <p role="status">「{pending.title}」{pending.checkpoint
                    ? "的回顾发布结果尚未确认。"
                    : "的旧版回顾只保存了操作键，原请求内容缺失。请人工核对发布记录。"}</p>
                  {pending.checkpoint && <Button tag="button" type="button" variant="outline"
                    disabled={reviewControlsBusy}
                    aria-label={pending.sessionId ? `核对场次回顾 ${pending.title}` : undefined}
                    onClick={() => openReviewRecovery(pending)}>
                    {pending.sessionId ? "核对场次回顾" : "核对上次回顾发布"}
                  </Button>}
                </div>
              ))}
            </div>
          } />
        </section>
      )}
      {cancellationPending && !cancelling && (
        <section className="activity-detail-notice" role="alert">
          <Alert theme="warning" message={
            <div className="activity-recovery-row">
              <p>下架操作尚未核对完成，请先核对原请求，再编辑或进行其他活动操作。</p>
              <Button tag="button" type="button" theme="primary" onClick={() => void cancelInstance()}>核对下架结果</Button>
            </div>
          } />
        </section>
      )}
      {pendingLifecycles.length > 0 && (
        <section className="activity-detail-notice" aria-label="待核对活动操作">
          <Alert theme="warning" message={
            <div className="activity-recovery-list">
              <p role="status">上次结束或归档结果尚未确认，请核对原请求。</p>
              {pendingLifecycles.map(({ target }) => (
                <div key={lifecycleRecoveryKey(target)} className="activity-recovery-row">
                  {target.kind === "archive-session" && <p>{target.title}</p>}
                  <Button tag="button" type="button" variant="outline" disabled={lifecycleControlsBusy}
                    aria-label={target.kind === "archive-session" ? `${lifecycleLabels[target.kind].retry} ${target.title}` : undefined}
                    onClick={() => confirmLifecycle(target)}>
                    {lifecycleLabels[target.kind].retry}
                  </Button>
                </div>
              ))}
            </div>
          } />
        </section>
      )}
      <ActivityHomeVisibility key={detail.series.id} instance={detail.instance} series={detail.series}
        disabled={publicationPending || publishing || scheduleBusy || scheduleNeedsReview || cancellationPending || cancelling || completing || !!editingSessionId || editingGroup || editingContent || editingLeaders || editingReferences || savingSession || creatingSession}
        onSaved={async () => { const fresh = await api<InstanceDetail>(`/instances/${params.instanceId}`); setDetail(fresh); }} />
      <div className={`activity-maintenance-layout activity-workspace-${view}`}>
      <div className="editor-form" hidden={view !== "edit"}>
      <fieldset className="editor-fieldset" disabled={activityWriteLocked}>
      <ActivityBasicPresentationEditor key={detail.instance.id} instance={detail.instance} seriesTitle={detail.series.title} sessions={detail.sessions}
        disabled={activityWriteLocked || editingGroup || editingContent || editingLeaders || editingReferences || savingContent || completing || savingSession || creatingSession || Boolean(archivingTarget)}
        onEditingChange={setEditingSessionId} onPreviewChange={setBasicPreview} onSaved={async () => {
          const fresh = await api<InstanceDetail>(`/instances/${params.instanceId}`);
          setDetail(fresh);
        }} />

      <ActivityDetailsEditor key={detail.instance.id} instance={detail.instance}
        disabled={editingGroup || editingReferences || editingLeaders || publishing || cancelling || completing || creatingSession || !!archivingTarget || !!editingSessionId || savingSession}
        onEditingChange={setEditingContent} onBusyChange={setSavingContent} onPreviewChange={setEditBlocks}
        onSaved={async () => { const fresh = await api<InstanceDetail>(`/instances/${params.instanceId}`); setDetail(fresh); }} />
      <ActivityLeadersEditor key={`leaders-${detail.instance.id}`} instanceId={detail.instance.id} disabled={editingReferences || editingGroup || editingContent || publishing || cancelling || completing || creatingSession || !!archivingTarget || !!editingSessionId || savingSession || ["archived","cancelled"].includes(detail.instance.status)} onEditingChange={setEditingLeaders} onPreviewChange={setLeaderPreview} />
      <section className="panel activity-editor-section" id="activity-previous"><div className="panel-head"><div><h2>往期精彩</h2><p>手动引用同系列的公开回顾。</p></div></div><PreviousReviewSelector key={detail.series.id} instanceId={detail.instance.id} seriesId={detail.series.id} onEditingChange={setEditingPrevious} disabled={activityWriteLocked || !!archivingTarget||!!editingSessionId||savingSession||creatingSession||editingQuestionnaire||editingGroup||editingContent||editingLeaders||completing||["cancelled","archived"].includes(detail.instance.status)} onPreview={setPreviousPreview}/></section>
      <QuestionnaireSettingsEditor key={detail.series.id} instanceId={detail.instance.id} disabled={editingPrevious||editingGroup||editingContent||editingLeaders||publishing||cancelling||completing||creatingSession||!!editingSessionId||savingSession||["cancelled","archived","completed"].includes(detail.instance.status)} onEditingChange={setEditingQuestionnaire}/>
      <ActivityGroupJoinEditor instance={detail.instance} disabled={editingContent || editingLeaders || editingReferences || savingContent || publishing || cancelling || completing || savingSession || creatingSession || !!archivingTarget || !!editingSessionId} onEditingChange={setEditingGroup} onSaved={async () => { const fresh = await api<InstanceDetail>(`/instances/${params.instanceId}`); setDetail(fresh); }} />

      </fieldset>
      </div>
      <div className="activity-management-pane" hidden={view !== "manage"}>
      <div hidden={publicationPending || cancellationPending}>
      <section className="panel no-top-margin activity-editor-section" id="activity-session-settings">
        <div className="panel-head">
          <div>
            <h2>发布与场次管理</h2>
            <p>发布前会核对内容、问卷、人物和场次。场次设置在「编辑活动」中维护。</p>
          </div>
          <div className="panel-actions">
            {detail.series.status !== "archived" && detail.sessions.length > 0 && (
              <Link
                className="secondary-button"
                href={`/activities/new?copy_instance_id=${detail.instance.id}`}
              >
                <AddIcon /> 复制为新一期
              </Link>
            )}
            {detail.instance.status === "draft" && (
              <Button
                tag="button"
                type="button"
                variant="outline"
                icon={<AddIcon aria-hidden="true" />}
                onClick={beginSessionCreate}
                disabled={savingSession || (Boolean(editingSessionId) || (editingGroup || editingContent || editingLeaders || editingReferences) || savingContent) || creatingSession || Boolean(sessionCreateRecovery)}
              >
                新增场次
              </Button>
            )}
            {canComplete && !pendingLifecycles.some(({ target }) => target.kind === "complete") && (
              <Button tag="button" type="button" variant="outline" icon={<CheckCircleIcon aria-hidden="true" />}
                onClick={() => confirmLifecycle({ kind: "complete", id: detail.instance.id, title: detail.instance.title })}
                disabled={lifecycleControlsBusy || pendingLifecycles.length > 0}
              >
                标记为已结束
              </Button>
            )}
            {detail.instance.status === "completed" && !pendingLifecycles.some(({ target }) => target.kind === "archive-instance") && (
              <Button tag="button" type="button" variant="outline" icon={<CheckCircleIcon aria-hidden="true" />}
                onClick={() => confirmLifecycle({ kind: "archive-instance", id: detail.instance.id, title: detail.instance.title })}
                disabled={lifecycleControlsBusy || pendingLifecycles.length > 0}
              >
                归档本期
              </Button>
            )}
            {(detail.instance.status === "published" || cancellationPending) && (
              <Button
                tag="button"
                type="button"
                theme="danger"
                variant="outline"
                icon={<DeleteIcon aria-hidden="true" />}
                loading={cancelling}
                onClick={() => void cancelInstance()}
                disabled={
                  cancelling ||
                  publishing ||
                  completing ||
                  Boolean(archivingTarget) ||
                  savingSession ||
                  creatingSession ||
                  (Boolean(editingSessionId) || (editingGroup || editingContent || editingLeaders || editingReferences) || savingContent)
                }
              >
                {cancelling ? "正在下架…" : cancellationPending ? "核对下架结果" : "下架活动"}
              </Button>
            )}
            {canPublish && <Button
              tag="button"
              type="button"
              theme="primary"
              icon={<SendIcon aria-hidden="true" />}
              loading={publishing}
              onClick={() => setPublishConfirm(true)}
              disabled={newPublicationBlocked}
            >
              {publishing
                ? "正在发布…"
                : detail.instance.status === "published"
                  ? "更新小程序内容"
                  : "发布到小程序"}
            </Button>}
            {(detail.instance.status === "draft" ||
              detail.instance.status === "pending_publish" || scheduleNeedsReview) && (
              <div className="schedule-publication-form">
                 {latestSchedule && latestScheduleStatus && (
                  <div className="schedule-publication-status">
                    <div className="schedule-publication-meta">
                      <span>定时发布</span>
                      <Tag size="small" variant="light" theme={latestScheduleStatus.theme}>{latestScheduleStatus.label}</Tag>
                      <span>{formatShanghaiDateTime(latestSchedule.scheduled_at)}</span>
                    </div>
                    {latestSchedule.last_error && <small>原因：{latestSchedule.last_error}</small>}
                  </div>
                )}
                <ActivityDateTimeField label="计划发布时间" field="scheduledAt" value={scheduledAtLocal}
                  onChange={setScheduledAtLocal} disabled={publicationScheduleBlocked || scheduleNeedsReview || Boolean(activeSchedule)} />
                <Button
                  tag="button"
                  variant="outline"
                  type="button"
                  onClick={() => confirmScheduleAction("schedule")}
                  disabled={
                    publicationScheduleBlocked || Boolean(scheduleCancellationRecovery) ||
                    (!scheduleRecovery && (!scheduledAtLocal || Boolean(activeSchedule)))
                  }
                >
                  {isScheduling ? "正在保存…" : scheduleRecovery ? "核对上次定时发布" : "保存定时发布"}
                </Button>
                {(activeSchedule?.status === "pending" || scheduleCancellationRecovery) && (
                  <Button
                    tag="button"
                    theme="danger"
                    variant="outline"
                    type="button"
                    onClick={() => confirmScheduleAction("cancel")}
                    disabled={publicationScheduleBlocked || Boolean(scheduleRecovery)}
                  >
                    {isCancellingSchedule ? "正在取消…" : scheduleCancellationRecovery ? "核对上次取消排期" : "取消定时发布后改期"}
                  </Button>
                )}
              </div>
            )}
          </div>
        </div>
        {detail.instance.status === "published" && !allSessionsTerminalState && (
          <div className="activity-completion-note">
            <Alert theme="info" message="至少一场结束且其余场次结束或取消后，可标记为已结束。" />
          </div>
        )}
        {detail.instance.status === "published" && allSessionsTerminalState && !completionReady && (
          <div className="activity-completion-note">
            <Alert theme="warning" message="本期所有场次均已取消，可使用「下架活动」收口本期。" />
          </div>
        )}
        {detail.instance.status === "completed" && (
          <div className="activity-completion-note">
            <Alert theme="success" message="本期已结束，发布回顾后会出现在小程序的往期活动中。" />
          </div>
        )}
        {creatingSession && sessionEditDraft && detail.instance.status === "draft" && (
          <SessionEditor
            draft={sessionEditDraft}
            seriesId={detail.instance.series_id}
            sessions={detail.sessions}
            disabled={savingSession || (editingGroup || editingContent || editingLeaders || editingReferences) || savingContent}
            locked={Boolean(sessionCreateRecovery)}
            saveLabel="保存并新增场次"
            onChange={patchSessionEdit}
            onCancel={cancelSessionEdit}
            onSave={() => void saveNewSession()}
          />
        )}
        <div className="session-grid">
          {detail.sessions.length === 0 ? (
            <div className="empty-card">尚无完整场次，请重新从新建流程创建。</div>
          ) : (
            detail.sessions.map((session) => {
              return (
                <article className="session-card" key={session.id}>
                  <div className="activity-session-card-copy">
                    <div className="activity-session-card-header">
                      <div className="activity-session-card-title">
                        <h3>{session.title}</h3>
                        <ActivityStatusTag status={session.status} />
                      </div>
                      {session.status === "ended" && !pendingLifecycles.some(({ target }) => target.kind === "archive-session" && target.id === session.id) && (
                        <Button tag="button" type="button" variant="outline" icon={<CheckCircleIcon aria-hidden="true" />}
                          onClick={() => confirmLifecycle({ kind: "archive-session", id: session.id, title: session.title })}
                          disabled={lifecycleControlsBusy || pendingLifecycles.length > 0}
                        >
                          归档场次
                        </Button>
                      )}
                    </div>
                    <p>
                      <CalendarIcon aria-hidden="true" />{" "}
                      {session.session_start_at
                        ? formatShanghaiDateTime(session.session_start_at)
                        : "未设置"}
                    </p>
                    <p>
                      <LocationIcon aria-hidden="true" />{" "}
                      {session.delivery_mode === "online"
                        ? session.online_participation_mode
                        : `${session.venue_name || ""} ${session.address || ""}`}
                    </p>
                    <p>
                      <UsergroupIcon aria-hidden="true" /> {session.confirmed_registration_count} / {session.capacity ?? "—"}{" "}
                      人
                    </p>
                    {detail.instance.status === "published" && (
                      <SessionCancellation
                        session={session}
                        disabled={cancelling || publishing || Boolean(archivingTarget)}
                        onBusyChange={setCancelling}
                        onComplete={async (notice) => {
                          await load();
                          if (notice) setMessage(notice);
                        }}
                      />
                    )}
                  </div>
                </article>
              );
            })
          )}
        </div>
      </section>
      {(showReviewMaterials || pendingInstanceReview) && <section className="panel activity-review-panel" aria-label="回顾与场次资源">
        <div className="panel-head">
          <h2>回顾与场次资源</h2>
          {reviewStatus && (
            <Tag size="small" variant="light" theme={reviewStatus.public_review_available ? "success" : "default"}>
              {reviewStatus.public_review_available ? "已有公开回顾" : "暂无公开回顾"}
            </Tag>
          )}
        </div>
        <div className="activity-review-panel-body">
          {reviewStatusLoading ? (
            <div role="status"><Loading size="small" text="正在读取公开资源状态…" /></div>
          ) : reviewStatusError ? (
            <div role="alert"><Alert theme="error" message={reviewStatusError} /></div>
          ) : reviewStatus ? (
            <>
              <dl className="activity-review-overview">
                <div><dt>本期回顾资料</dt><dd>{reviewStatus.instance_review_document_count}</dd></div>
                <div><dt>场次公开资源</dt><dd>{reviewStatus.public_session_resource_count}</dd></div>
                <div><dt>公开资格</dt><dd>{reviewStatus.public_review_eligible ? "可查看" : "待结束"}</dd></div>
                <div><dt>最近发布</dt><dd>{reviewStatus.latest_published_at
                  ? formatShanghaiDateTime(reviewStatus.latest_published_at) : "尚无记录"}</dd></div>
              </dl>
              {inlineReviewRecovery && pendingInstanceReview?.checkpoint && (
                <div className="activity-recovery-row">
                  <p>上次整期回顾的发布结果尚未确认。</p>
                  <Button tag="button" type="button" theme="primary" disabled={reviewControlsBusy}
                    onClick={() => openReviewRecovery(pendingInstanceReview)}>
                    核对上次回顾发布
                  </Button>
                </div>
              )}
              {reviewStatus.instance_review_document_count > 0 ? (
                (() => {
                  const path = `/pages/activity-review/index?instance_id=${encodeURIComponent(detail.instance.id)}`;
                  return (
                    <div className="target-summary" style={{ marginTop: 14 }}>
                      <b>整期回顾入口</b>
                      <span>
                        <code>{path}</code>
                      </span>
                      <Button
                        tag="button"
                        type="button"
                        variant="outline"
                        onClick={() => void copyReviewPath(path)}
                        disabled={
                          !reviewStatus.public_review_eligible ||
                          typeof navigator === "undefined" ||
                          !navigator.clipboard
                        }
                      >
                        {copiedReviewPath === path ? "已复制" : "复制路径"}
                      </Button>
                    </div>
                  );
                })()
              ) : reviewStatus.public_session_resource_count > 0 ? (
                <p className="brand-hero-hint" style={{ marginTop: 14 }}>
                  <InfoCircleIcon /> 本期没有整期资料，请从下方具体场次入口查看视频或资料。
                </p>
              ) : null}
              <div style={{ display: "grid", gap: 8, marginTop: 12 }}>
                {reviewStatus.sessions.map((session) => {
                  const sessionTitle =
                    detail.sessions.find((item) => item.id === session.session_id)?.title ||
                    "未命名场次";
                  const path = `/pages/activity-review/index?instance_id=${encodeURIComponent(detail.instance.id)}&session_id=${encodeURIComponent(session.session_id)}`;
                  const draft = sessionReviewDrafts[session.session_id] || {
                    title: "本场视频回顾",
                    description: "",
                    videoURL: "",
                  };
                  const sessionCanEdit = ["ended", "archived"].includes(session.status);
                  const sessionPending = pendingReviews.some(({ sessionId }) => sessionId === session.session_id);
                  return (
                    <div
                      key={session.session_id}
                      className="target-summary"
                      style={{ display: "grid", gap: 8 }}
                    >
                      <div
                        style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}
                      >
                        <b>{sessionTitle}</b>
                        <ActivityStatusTag status={session.status} />
                        <span>{session.public_resource_count} 个公开回顾文档</span>
                        <span>
                          {session.public_review_available ? "已进入公开回顾" : "暂无公开资源"}
                        </span>
                        {session.public_review_available && (
                          <>
                            <span>
                              <code>{path}</code>
                            </span>
                            <Button
                              tag="button"
                              type="button"
                              variant="outline"
                              onClick={() => void copyReviewPath(path)}
                              disabled={
                                !reviewStatus.public_review_eligible ||
                                typeof navigator === "undefined" ||
                                !navigator.clipboard
                              }
                            >
                              {copiedReviewPath === path ? "已复制" : "复制场次路径"}
                            </Button>
                          </>
                        )}
                      </div>
                       {sessionPending ? null : sessionCanEdit && reviewStatus.public_review_eligible ? (
                        <div
                          className="review-resource-form"
                          style={{
                            padding: 12,
                            border: "1px solid var(--line)",
                            borderRadius: 8,
                            background: "#fbfcfe",
                          }}
                        >
                          <p className="brand-hero-hint">添加经白名单审核的视频号 HTTPS 链接。</p>
                          <div className="field-grid">
                            <label>
                              场次资源标题 <span className="required-mark" aria-hidden="true">*</span>
                              <ActivityEditorInput
                                value={draft.title}
                                disabled={savingSessionReviewId !== ""}
                                onChange={(title) =>
                                  setSessionReviewDrafts((current) => ({
                                    ...current,
                                    [session.session_id]: { ...draft, title },
                                  }))
                                }
                                placeholder="例如：本场视频回顾"
                                required
                              />
                            </label>
                            <label>
                              视频号链接 <span className="required-mark" aria-hidden="true">*</span>
                              <ActivityEditorInput
                                value={draft.videoURL}
                                disabled={savingSessionReviewId !== ""}
                                onChange={(videoURL) =>
                                  setSessionReviewDrafts((current) => ({
                                    ...current,
                                    [session.session_id]: {
                                      ...draft,
                                      videoURL,
                                    },
                                  }))
                                }
                                placeholder="https://…（需在服务端白名单内）"
                                inputMode="url"
                                required
                              />
                            </label>
                            <label className="full">
                              资源描述（可选）
                              <Textarea
                                rows={2}
                                value={draft.description}
                                disabled={savingSessionReviewId !== ""}
                                onChange={(description) =>
                                  setSessionReviewDrafts((current) => ({
                                    ...current,
                                    [session.session_id]: {
                                      ...draft,
                                      description,
                                    },
                                  }))
                                }
                                placeholder="补充本场内容或资料说明"
                              />
                            </label>
                          </div>
                          <div
                            style={{ display: "flex", justifyContent: "flex-end", marginTop: 8 }}
                          >
                             <Button
                               tag="button"
                              type="button"
                               variant="outline"
                               disabled={reviewControlsBusy}
                              onClick={() => void saveSessionReviewResource(session.session_id)}
                            >
                               保存并发布场次资源
                             </Button>
                          </div>
                        </div>
                      ) : !sessionCanEdit ? (
                        <span className="brand-hero-hint">
                          <InfoCircleIcon /> 场次结束后才能维护公开资源，当前仅展示服务端状态。
                        </span>
                      ) : (
                        <span className="brand-hero-hint">
                          <InfoCircleIcon /> 活动完成后才能发布场次资源。
                        </span>
                      )}
                    </div>
                  );
                })}
                {reviewStatus.sessions.length === 0 && (
                  <p className="brand-hero-hint">本期尚未配置场次。</p>
                )}
              </div>
            </>
          ) : (
            <p className="brand-hero-hint">
              <InfoCircleIcon /> 暂无公开回顾状态。
            </p>
          )}
        </div>
      </section>}
      {showReviewMaterials && <ActivityReviewMaterials instanceId={detail.instance.id} />}
      </div>
      </div>
      <aside className="editor-side-column" hidden={view === "manage"}>
        {basicPreview?.instanceId === detail.instance.id && <ActivityPreview data={basicPreview}
          leaders={leaderPreview} previousReview={previousPreview} blocks={editingContent ? editBlocks : detail.instance.detail_blocks || []} />}
      </aside>
      </div>
      {publishConfirm && <AdminDialog title={publicationPending ? "核对发布结果" : "确认发布活动"} busy={publishing} onClose={() => setPublishConfirm(false)}>
        {publicationPending ? <p>系统会用原请求核对「{detail.instance.title}」的发布回执。</p> : <>
          <p>确认将「{detail.instance.title}」及全部 {detail.sessions.length} 个场次发布到小程序？系统会检查必填内容、报名时间、问卷与关联资料。</p>
          <p className="brand-hero-hint">发布后是否开放报名由每个场次的报名时间决定。</p>
          {!detail.series.home_visible && <p className="inline-message error" role="alert">此系列关闭了首页展示。继续发布后，手机首页仍看不到；请先关闭此弹窗，在“小程序首页展示”中开启。</p>}
          {detail.series.home_visible && detail.instance.publication_version > 0 && detail.series.current_instance_id !== detail.instance.id && <p className="inline-message" role="status">本系列首页正在展示其他期次。重新发布本期不会替换首页的当前期次。</p>}
        </>}
        {message && <p className="inline-message" role="status">{message}</p>}
        {violations.length > 0 && <ul>{violations.map(item => <li key={item}>{item}</li>)}</ul>}
        <div className="admin-dialog-actions">
          <Button tag="button" type="button" variant="outline" disabled={publishing} onClick={() => setPublishConfirm(false)}>{publicationPending ? "返回" : "暂不发布"}</Button>
          <Button tag="button" type="button" theme="primary" loading={publishing}
            disabled={publicationPending ? publicationBusy : newPublicationBlocked}
            onClick={() => void publish()}>{publicationPending ? "核对原请求" : "确认发布"}</Button>
        </div>
      </AdminDialog>}
      {publishFeedback && <AdminDialog title="发布结果" placement="compact" onClose={() => setPublishFeedback("")}>
        <div role="status"><Alert theme="success" message={publishFeedback} /></div>
        <div className="admin-dialog-actions">
          <Button tag="button" type="button" theme="primary" onClick={() => setPublishFeedback("")}>知道了</Button>
        </div>
      </AdminDialog>}
      {scheduleConfirmation && <AdminDialog
        title={scheduleConfirmation.kind === "schedule" ? "确认定时发布" : "确认取消定时发布"}
        busy={scheduleBusy}
        onClose={() => setScheduleConfirmation(null)}
      >
        {scheduleConfirmation.kind === "schedule"
          ? <p>「{detail.instance.title}」计划在北京时间 {formatShanghaiDateTime(scheduleConfirmation.request.scheduledAt)} 发布。到时系统会重新检查发布条件。</p>
          : <p>取消「{detail.instance.title}」的定时发布后，可重新校对活动并选择发布时间。</p>}
        {scheduleConfirmation.recovery && <p className="inline-message" role="status">上次结果待核对，本次会沿用原请求。</p>}
        <div className="admin-dialog-actions">
          <Button tag="button" type="button" variant="outline" disabled={scheduleBusy} onClick={() => setScheduleConfirmation(null)}>返回</Button>
          <Button tag="button" type="button" theme={scheduleConfirmation.kind === "schedule" ? "primary" : "danger"} loading={scheduleBusy}
            disabled={publicationScheduleBlocked} onClick={() => void submitScheduleAction()}>
            {scheduleConfirmation.recovery ? "核对原请求" : scheduleConfirmation.kind === "schedule" ? "确认排期" : "确认取消排期"}
          </Button>
        </div>
      </AdminDialog>}
      {sessionCreateConfirm && <AdminDialog title="核对场次新增结果" placement="compact" busy={savingSession}
        onClose={() => setSessionCreateConfirm(null)}>
        <p style={{ overflowWrap: "anywhere" }}>系统会用原请求核对场次「{sessionCreateConfirm.draft.title}」的新增回执。</p>
        {sessionCreateError && <div role="alert"><Alert theme="error" message={sessionCreateError} /></div>}
        <div className="admin-dialog-actions">
          <Button tag="button" type="button" variant="outline" disabled={savingSession} onClick={() => setSessionCreateConfirm(null)}>返回</Button>
          <Button tag="button" type="button" theme="primary" loading={savingSession} disabled={savingSession || !operationGuard.ready || publishing}
            onClick={() => void submitSessionCreate(sessionCreateConfirm, true)}>核对原请求</Button>
        </div>
      </AdminDialog>}
      {reviewConfirmation && <AdminDialog title="核对回顾发布结果" placement="compact"
        busy={savingReview || Boolean(savingSessionReviewId)} onClose={() => setReviewConfirmation(null)}>
        <p style={{ overflowWrap: "anywhere" }}>系统会用原请求核对「{reviewConfirmation.title}」的回顾发布回执。</p>
        <ReviewRequestSnapshot body={reviewConfirmation.checkpoint.body} />
        {reviewRecoveryError && <div role="alert"><Alert theme="error" message={reviewRecoveryError} /></div>}
        <div className="admin-dialog-actions">
          <Button tag="button" type="button" variant="outline" disabled={savingReview || Boolean(savingSessionReviewId)}
            onClick={() => setReviewConfirmation(null)}>返回</Button>
          <Button tag="button" type="button" theme="primary" loading={savingReview || Boolean(savingSessionReviewId)}
            disabled={reviewControlsBusy} onClick={() => void submitReviewResource(reviewConfirmation, reviewConfirmation.checkpoint, reviewConfirmation.checkpoint.raw)}>
            核对原请求
          </Button>
        </div>
      </AdminDialog>}
      {lifecycleConfirmation && <AdminDialog
        title={lifecycleLabels[lifecycleConfirmation.target.kind].title}
        busy={!!lifecycleBusy}
        onClose={() => setLifecycleConfirmation(null)}
      >
        <p style={{ overflowWrap: "anywhere" }}>「{lifecycleConfirmation.target.title}」</p>
        {lifecycleConfirmation.target.kind === "complete" ? (
          <p style={{ whiteSpace: "pre-line" }}>{completionRecoveryPrompt(!!lifecycleConfirmation.checkpoint)}</p>
        ) : <p>归档只改变生命周期状态，保留历史报名、订单、退款与相关记录。</p>}
        {lifecycleConfirmation.checkpoint && lifecycleConfirmation.target.kind !== "complete" && (
          <p>上次归档结果尚未确认。本次将沿用原操作键核对。</p>
        )}
        {lifecycleError && <div role="alert"><Alert theme="error" message={lifecycleError} /></div>}
        <div className="admin-dialog-actions">
          <Button tag="button" type="button" variant="outline" disabled={!!lifecycleBusy}
            onClick={() => setLifecycleConfirmation(null)}>返回</Button>
          <Button tag="button" type="button" theme="primary" loading={!!lifecycleBusy}
            disabled={!!lifecycleBusy || !operationGuard.ready} onClick={() => void submitLifecycle()}>
            {lifecycleConfirmation.checkpoint ? "核对原请求" : lifecycleLabels[lifecycleConfirmation.target.kind].confirm}
          </Button>
        </div>
      </AdminDialog>}
    </div>
  );
}
