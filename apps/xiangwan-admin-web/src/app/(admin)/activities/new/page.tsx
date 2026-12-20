"use client";
import { ActivityEditorCheckbox } from "@/components/activity-editor-checkbox";
import { ActivityEditorInput } from "@/components/activity-editor-input";
import { ActivityDateTimeField } from "@/components/activity-date-time-field";
import { ActivityDeliveryMode } from "@/components/activity-delivery-mode";
import { ActivitySelect } from "@/components/activity-select";
import { RegistrationSettingsFields, initialRegistrationSettings } from "@/components/registration-settings-fields";
import { isRegistrationSettings } from "@/lib/registration-settings";
import type { RegistrationSettings } from "@/lib/types";
import { requestJSON } from "@/lib/request";

import { ActivityCoverField } from "@/components/activity-cover-field";
import { ActivityVenueFields } from "@/components/activity-venue-fields";

import { InlineSeriesCreator } from "@/components/inline-series-creator";
import { AdminDialog } from "@/components/admin-dialog";
import { useEditorLeaveGuard } from "@/components/use-editor-leave-guard";
import { ActivityListBackLink } from "@/components/activity-list-back-link";
import { activityEditorHref } from "@/lib/activity-list-navigation";
import { activityTimingIssue, suggestRegistrationTimes } from "@/lib/activity-timing";
import { ArrowLeftIcon, DeleteIcon, SendIcon } from "tdesign-icons-react";
import { Alert, Button } from "tdesign-react";
import { QuestionnaireFieldsEditor } from "@/components/questionnaire-fields-editor";
import {validateQuestionnaireSettings,questionnaireDraftFields,questionnaireFieldPayload} from "@/lib/scoped-questionnaire";
import type {CustomQuestionnaireField,QuestionnaireSettings} from "@/lib/scoped-questionnaire";
import { PreviousReviewSelector } from "@/components/previous-review-selector";
import type { ReviewCandidate } from "@/lib/managed-review";
import { LeaderListEditor } from "@/components/leader-fields";
import { isLeaderDraftList,leaderPayload,validateLeaders } from "@/lib/leaders";
import type { InstanceLeader } from "@/lib/types";
import { ActivityEditorNav } from "@/components/activity-editor-nav";
import { ActivityPreview } from "@/components/activity-preview";
import { isActivityTypeCode } from "@/lib/activity-types";
import { yuanToCents } from "@/lib/money";
import { useActivityTypes } from "@/components/use-activity-types";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ApiError, allPages, api,
  ownedDefinitiveFailure as definitiveFailure,
  displayError,
  operationHeaders,
  operationKey,
  readOperatorIdentity,
} from "@/lib/api";
import { validateActivityImage, isActivityImageRef, uploadActivityImage } from "@/lib/images";
import {
  DetailBlocksEditor,
  isDetailBlockList,
  serializeDetailBlocks,
  validateDetailBlocks,
} from "@/components/detail-blocks-editor";
import {
  normalizeActivityCreateForm,
  reconcileInstanceCheckpoint,
  ActivityCreateRecoveryError,
  openActivityCreateRecovery,
  parseActivityCreateRequest,
  submitActivityCreateRequest,
} from "@/lib/activity-create-recovery";
import type { ActivityCreateRequest } from "@/lib/activity-create-recovery";
import { activityCopyPrefill } from "@/lib/activity-copy";
import type { ActivityCopySession, ActivityCopySource } from "@/lib/activity-copy";
import { validateActivityQuestionnaireConfig } from "@/lib/questionnaire-config";
import { shanghaiLocalToISOString } from "@/lib/time";
import type {
  Instance, InstanceDetail, InstanceDetailBlock,
  BrandQuickTag, BrandProfile, Series, Session,
} from "@/lib/types";

type FormState = {
 registrationSettings?: RegistrationSettings;
 groupJoinImageUrl?: string;
  previousReviewId?: string;
  copySource: ActivityCopySource | null;
  seriesMode: "existing" | "new";
  seriesId: string;
  seriesTitle: string;
  issueNo: string;
  instanceTitle: string;
  activityType: string;
  quickTags: string;
  coverImageUrl: string;
  detailBlocks: InstanceDetailBlock[];
  leaders:InstanceLeader[];
  questionnaireEnabled:boolean;
 questionnaireScope:"series"|"instance";
 questionnaireUseSeries:boolean;
 questionnaireSeriesVersion:number;
  questionnairePrivacyPurpose: string;
  questionnairePrivacyPolicyVersion: string;
  questionnaireFields: CustomQuestionnaireField[];
  sessionTitle: string;
  registrationStartAt: string;
  registrationEndAt: string;
  sessionStartAt: string;
  sessionEndAt: string;
  capacity: number;
  groupMinimum: number;
  lowStockThreshold: number;
  priceYuan: string;
  deliveryMode: "offline" | "online";
  area: string;
  venueName: string;
  address: string;
  longitude: string;
  latitude: string;
  onlineMode: string;
  onlineCompliant: boolean;
  additionalSessions: ActivityCopySession[];
};

const initialForm: FormState = {
  copySource: null,
  seriesMode: "existing", seriesId: "", seriesTitle: "", issueNo: "",
  instanceTitle: "", activityType: "ai_roundtable", quickTags: "",
  coverImageUrl: "", detailBlocks: [], leaders:[], registrationSettings: initialRegistrationSettings, groupJoinImageUrl: "",
  questionnaireEnabled:false,questionnaireScope:"series",questionnaireUseSeries:true,questionnaireSeriesVersion:0,
  questionnairePrivacyPurpose: "用于本次活动报名与现场组织",
  questionnairePrivacyPolicyVersion: "",
  questionnaireFields: [],
  sessionTitle: "", registrationStartAt: "", registrationEndAt: "",
  sessionStartAt: "", sessionEndAt: "", capacity: 30, groupMinimum: 1,
  lowStockThreshold: 5, priceYuan: "0.00", deliveryMode: "offline",
  area: "hexi", venueName: "", address: "", longitude: "", latitude: "",
  onlineMode: "腾讯会议", onlineCompliant: false,
  additionalSessions: [],
};

type ActivityCreateRecovery = {
  version: 1;
  form: FormState;
  seriesOperation: string | null;
  instanceOperation: string | null;
  sessionOperation: string | null;
  questionnaireOperation: string | null;
  seriesCheckpoint: OperationCheckpoint | null;
  instanceCheckpoint: OperationCheckpoint | null;
  sessionCheckpoint: OperationCheckpoint | null;
  additionalSessionOperation: string | null;
  additionalSessionExpectedVersion: number | null;
  additionalSessionCheckpoints: OperationCheckpoint[];
  questionnaireCommitted: boolean;
  committedStage: 0 | 1 | 2 | 3;
  pendingRequest: ActivityCreateRequest | null;
  intent: "draft" | "publish";
};

type OperationCheckpoint = {
  id: string;
  version: number;
};

const maxPostgresInteger = 2_147_483_647;
const activityCreateStringFields = [
  "seriesId", "seriesTitle", "issueNo", "instanceTitle", "quickTags", "coverImageUrl", "sessionTitle",
  "registrationStartAt", "registrationEndAt", "sessionStartAt", "sessionEndAt",
  "priceYuan", "area", "venueName", "address", "longitude", "latitude", "onlineMode",
  "questionnairePrivacyPurpose", "questionnairePrivacyPolicyVersion",
] as const;
const copySessionStringFields = [
  "sessionTitle", "registrationStartAt", "registrationEndAt", "sessionStartAt",
  "sessionEndAt", "priceYuan", "area", "venueName", "address", "longitude",
  "latitude", "onlineMode",
] as const;
const operationKeyPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const canonicalUUIDPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

class ActivityCopyCheckpointMismatch extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isQuestionnaireField(value: unknown): value is CustomQuestionnaireField {
  if (!isRecord(value) || typeof value.localId !== "string" || typeof value.code !== "string" ||
    typeof value.label !== "string" || typeof value.helpText !== "string" ||
    typeof value.required !== "boolean" || typeof value.maxLength !== "number" ||
    typeof value.maxSelections !== "number" || !Array.isArray(value.options)) return false;
  if (!["single_choice", "multiple_choice", "single_line", "multiline", "area"].includes(String(value.type))) return false;
  return value.options.every((option) => isRecord(option) && typeof option.code === "string" && typeof option.label === "string");
}

function isCopySession(value: unknown): value is ActivityCopySession {
  return isRecord(value) &&
    copySessionStringFields.every((field) => typeof value[field] === "string") &&
    (value.deliveryMode === "offline" || value.deliveryMode === "online") &&
    typeof value.capacity === "number" && typeof value.groupMinimum === "number" &&
    typeof value.lowStockThreshold === "number" && typeof value.onlineCompliant === "boolean";
}

function isCopySource(value: unknown): value is ActivityCopySource {
  return isRecord(value) &&
    typeof value.instanceId === "string" && canonicalUUIDPattern.test(value.instanceId) &&
    typeof value.seriesId === "string" && canonicalUUIDPattern.test(value.seriesId) &&
    typeof value.version === "number" && Number.isSafeInteger(value.version) && value.version > 0 &&
    typeof value.presentationRevision === "number" &&
    Number.isSafeInteger(value.presentationRevision) && value.presentationRevision > 0 &&
    (value.questionnaireAssignmentVersion===undefined||(typeof value.questionnaireAssignmentVersion==="number"&&Number.isSafeInteger(value.questionnaireAssignmentVersion)&&value.questionnaireAssignmentVersion>=0)) &&
    (value.questionnaireScope===undefined||["instance","series"].includes(String(value.questionnaireScope))) &&
    typeof value.questionnaireVersionId === "string" &&
    (value.questionnaireVersionId === "" || canonicalUUIDPattern.test(value.questionnaireVersionId));
}

function isFormState(value: unknown): value is FormState {
  if (!isRecord(value)) return false;
  return (
    (value.seriesMode === "existing" || value.seriesMode === "new") &&
    (value.copySource === null || isCopySource(value.copySource)) &&
    isActivityTypeCode(value.activityType) &&
    (value.registrationSettings === undefined || isRegistrationSettings(value.registrationSettings)) &&
    (value.groupJoinImageUrl === undefined || value.groupJoinImageUrl === "" || (typeof value.groupJoinImageUrl === "string" && isActivityImageRef(value.groupJoinImageUrl))) &&
    (value.deliveryMode === "offline" || value.deliveryMode === "online") &&
    activityCreateStringFields.every((field) => typeof value[field] === "string") &&
    isDetailBlockList(value.detailBlocks) && isLeaderDraftList(value.leaders) &&
    (value.previousReviewId === undefined || value.previousReviewId === "" || (typeof value.previousReviewId === "string" && canonicalUUIDPattern.test(value.previousReviewId))) &&
    typeof value.questionnaireEnabled==="boolean" && ["series","instance"].includes(String(value.questionnaireScope)) && typeof value.questionnaireUseSeries==="boolean" && Number.isSafeInteger(value.questionnaireSeriesVersion) &&
    Array.isArray(value.questionnaireFields) && value.questionnaireFields.every(isQuestionnaireField) &&
    Array.isArray(value.additionalSessions) && value.additionalSessions.length <= 100 &&
    value.additionalSessions.every(isCopySession) &&
    typeof value.capacity === "number" &&
    typeof value.groupMinimum === "number" &&
    typeof value.lowStockThreshold === "number" &&
    typeof value.onlineCompliant === "boolean"
  );
}

function isStoredOperationKey(value: unknown): value is string | null {
  return value === null || (typeof value === "string" && operationKeyPattern.test(value));
}

function parseLocalDraft(value: unknown): FormState | null {
  const form = normalizeActivityCreateForm(value);
  if (!isRecord(form)) return null;
  function restoreBlankNumbers(session: unknown) {
    if (!isRecord(session)) return session;
    const cleaned = { ...session };
    for (const field of ["capacity", "groupMinimum", "lowStockThreshold"] as const) {
      if (cleaned[field] === null) cleaned[field] = Number.NaN;
    }
    return cleaned;
  }
  const restored = {
    ...restoreBlankNumbers(form) as Record<string, unknown>,
    additionalSessions: Array.isArray(form.additionalSessions)
      ? form.additionalSessions.map(restoreBlankNumbers)
      : form.additionalSessions,
  };
  return isFormState(restored) ? restored : null;
}

function localDraftKey(owner: string, query: string): string {
  const params = new URLSearchParams(query);
  const source = params.get("copy_instance_id")?.trim().toLowerCase() ?? "";
  const series = params.get("series_id")?.trim().toLowerCase() ?? "";
  const scope = canonicalUUIDPattern.test(source) ? `copy:${source}`
    : canonicalUUIDPattern.test(series) ? `series:${series}` : "new";
  return `xiangwan-admin:activity-local-draft:v1:${encodeURIComponent(owner)}:${scope}`;
}

function isOperationCheckpoint(value: unknown): value is OperationCheckpoint | null {
  return value === null || (
    isRecord(value) &&
    typeof value.id === "string" &&
    canonicalUUIDPattern.test(value.id) &&
    typeof value.version === "number" &&
    Number.isSafeInteger(value.version) &&
    value.version > 0
  );
}

function parseActivityCreateRecovery(value: unknown): ActivityCreateRecovery | null {
  try {
    const migratedForm = isRecord(value) ? normalizeActivityCreateForm(value.form) : null;
    if (!isRecord(value) || value.version !== 1 || !isFormState(migratedForm) ||
      !isStoredOperationKey(value.seriesOperation) ||
      !isStoredOperationKey(value.instanceOperation) ||
      !isStoredOperationKey(value.sessionOperation) ||
      !isOperationCheckpoint(value.seriesCheckpoint) ||
      !isOperationCheckpoint(value.instanceCheckpoint) ||
      typeof value.committedStage !== "number" ||
      ![0, 1, 2, 3].includes(value.committedStage) ||
      !["draft", "publish"].includes(String(value.intent))) {
      return null;
    }
    if (value.questionnaireOperation !== undefined && !isStoredOperationKey(value.questionnaireOperation)) {
      return null;
    }
    if (value.sessionCheckpoint !== undefined && !isOperationCheckpoint(value.sessionCheckpoint)) {
      return null;
    }
    const additionalSessionOperation = value.additionalSessionOperation === undefined
      ? null : value.additionalSessionOperation;
    const additionalSessionExpectedVersion = value.additionalSessionExpectedVersion === undefined
      ? null : value.additionalSessionExpectedVersion;
    const additionalSessionCheckpoints = value.additionalSessionCheckpoints === undefined
      ? [] : value.additionalSessionCheckpoints;
    if (!isStoredOperationKey(additionalSessionOperation) ||
      (additionalSessionExpectedVersion !== null &&
        (typeof additionalSessionExpectedVersion !== "number" ||
          !Number.isSafeInteger(additionalSessionExpectedVersion) || additionalSessionExpectedVersion < 1)) ||
      Boolean(additionalSessionOperation) !== (additionalSessionExpectedVersion !== null) ||
      !Array.isArray(additionalSessionCheckpoints) ||
      additionalSessionCheckpoints.length > migratedForm.additionalSessions.length ||
      !additionalSessionCheckpoints.every((checkpoint) =>
        isOperationCheckpoint(checkpoint) && checkpoint !== null) ||
      (additionalSessionOperation !== null &&
        additionalSessionCheckpoints.length >= migratedForm.additionalSessions.length) ||
      (value.questionnaireCommitted !== undefined && typeof value.questionnaireCommitted !== "boolean")) {
      return null;
    }
    const pendingRequest = value.pendingRequest === null ? null : parseActivityCreateRequest(value.pendingRequest);
    const pendingOperations = [value.seriesOperation, value.instanceOperation, value.sessionOperation, additionalSessionOperation, value.questionnaireOperation].filter(Boolean);
    if ((value.pendingRequest !== null && !pendingRequest) ||
      (pendingRequest ? pendingOperations.length !== 1 || pendingOperations[0] !== pendingRequest.operation : pendingOperations.length !== 0)) return null;
    return {
      ...value,
      form: migratedForm,
      questionnaireOperation: value.questionnaireOperation === undefined ? null : value.questionnaireOperation,
      sessionCheckpoint: value.sessionCheckpoint === undefined ? null : value.sessionCheckpoint,
      additionalSessionOperation,
      additionalSessionExpectedVersion,
      additionalSessionCheckpoints,
      questionnaireCommitted: value.questionnaireCommitted === true,
      pendingRequest,
    } as ActivityCreateRecovery;
  } catch {
    return null;
  }
}

function quickTagCodes(value: string): string[] {
  return value.split(",").map((item) => item.trim()).filter(Boolean);
}

function parseRequestedIssueNo(value: string): number | null {
  const normalized = value.trim();
  if (!normalized) return null;
  if (!/^\d+$/.test(normalized)) return Number.NaN;
  const parsed = Number(normalized);
  return Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= maxPostgresInteger
    ? parsed
    : Number.NaN;
}

function previewIssueTitle(issueNo: number | null, seriesTitle: string): string {
  const title = seriesTitle.trim();
  if (!title) return "活动标题将在选择系列后生成";
  return issueNo && Number.isFinite(issueNo) ? `第${issueNo}期${title}` : `下一期${title}`;
}



type CreateIssue = { message: string; section: string; field?: string };

function sessionIssues(session: ActivityCopySession, index?: number): CreateIssue[] {
  const issues: CreateIssue[] = [];
  const section = index === undefined ? "activity-schedule" : `activity-copy-session-${index}`;
  const add = (message: string, field: string) => issues.push({
    message: index === undefined ? message : `第 ${index + 2} 个场次：${message}`,
    section,
    field,
  });
  if (index !== undefined) {
    const titleLength = Array.from(session.sessionTitle.trim()).length;
    if (titleLength === 0) add("请填写场次名称", "sessionTitle");
    else if (titleLength > 200) add("场次名称最多 200 字", "sessionTitle");
  }
  const timing = activityTimingIssue(session);
  if (timing) add(timing.message, timing.field);
  if (!Number.isInteger(session.capacity) || session.capacity < 2) add("容量必须是至少 2 的整数", "capacity");
  else if (session.capacity > maxPostgresInteger) add("人数超过系统支持范围，请填写更小的数值", "capacity");
  if (!Number.isInteger(session.groupMinimum) || session.groupMinimum < 1 || session.groupMinimum > session.capacity) {
    add("成团人数必须是 1 到容量之间的整数", "groupMinimum");
  } else if (session.groupMinimum > maxPostgresInteger) add("成团人数超过系统支持范围，请填写更小的数值", "groupMinimum");
  if (!Number.isInteger(session.lowStockThreshold) || session.lowStockThreshold < 1 || session.lowStockThreshold >= session.capacity) {
    add("余量提醒必须是大于 0 且小于容量的整数", "lowStockThreshold");
  } else if (session.lowStockThreshold > maxPostgresInteger) add("余量提醒超过系统支持范围，请填写更小的数值", "lowStockThreshold");
  if (yuanToCents(session.priceYuan) === null) {
    add("请输入有效的非负价格", "priceYuan");
  }
  if (session.deliveryMode === "offline") {
    if (!session.venueName.trim()) add("请填写场地名称", "venueName");
    if (!session.address.trim()) add("请填写完整地址", "address");
    const longitude = Number(session.longitude);
    const latitude = Number(session.latitude);
    if (!session.longitude.trim() || !session.latitude.trim()) {
      add("请填写线下活动位置的经度和纬度", session.longitude.trim() ? "latitude" : "longitude");
    }
    if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) add("经度必须在 -180 到 180 之间", "longitude");
    if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) add("纬度必须在 -90 到 90 之间", "latitude");
  } else {
    if (!session.onlineMode.trim()) add("请填写线上参与方式说明", "onlineMode");
    if (!session.onlineCompliant) add("请确认线上参与方式符合发布要求", "onlineCompliant");
  }
  return issues;
}

function validateForm(form: FormState): CreateIssue[] {
  const issues: CreateIssue[] = [];
  const add = (message: string, section = "activity-basic", field?: string) => {
    if (message) issues.push({ message, section, field });
  };
  if (form.seriesMode === "existing" && !form.seriesId.trim()) add("请选择一个活动系列", "activity-basic", "seriesId");
  if (form.seriesMode === "new" && !form.seriesTitle.trim()) add("请填写系列名称", "activity-basic", "seriesTitle");
  if (form.copySource && (form.seriesMode !== "existing" || form.seriesId !== form.copySource.seriesId)) {
    add("复制为新一期必须保留来源系列；请返回来源活动重新打开。");
  }
  if (Number.isNaN(parseRequestedIssueNo(form.issueNo))) add("期次编号必须是正整数（可留空，由系统自动分配）", "activity-basic", "issueNo");
  if (!form.instanceTitle.trim() || [...form.instanceTitle.trim()].length > 200) add("请填写 1 至 200 字的活动名称", "activity-basic", "instanceTitle");
  const tags = quickTagCodes(form.quickTags);
  if (tags.length > 20) add("活动标签最多填写 20 个", "activity-basic", "quickTags");
  if (tags.some((code) => !/^[a-z][a-z0-9_]{0,31}$/.test(code))) {
    add("活动标签需以小写字母开头，只能包含小写字母、数字和下划线，且不超过 32 个字符", "activity-basic", "quickTags");
  }
  if (new Set(tags).size !== tags.length) add("活动标签不能重复", "activity-basic", "quickTags");
  if (form.coverImageUrl.trim() && !isActivityImageRef(form.coverImageUrl)) {
    add("活动封面地址必须是站内封面路径（/api/v1/xiangwan/covers/…）或完整、安全的 HTTPS 地址", "activity-basic", "coverImageUrl");
  }
  issues.push(...sessionIssues(form));
  if (form.additionalSessions.length > 100) add("一次最多复制 100 个附加场次");
  for (const [index, session] of form.additionalSessions.slice(0, 100).entries()) {
    issues.push(...sessionIssues(session, index));
  }
  add(validateDetailBlocks(form.detailBlocks), "activity-details");
  add(validateLeaders(form.leaders), "activity-leaders");
  add(validateActivityQuestionnaireConfig({
    inherit: form.seriesMode === "existing" && form.questionnaireUseSeries,
    enabled: form.questionnaireEnabled,
    privacyPurpose: form.questionnairePrivacyPurpose,
    privacyPolicyVersion: form.questionnairePrivacyPolicyVersion,
    fields: form.questionnaireFields,
  }), "activity-questionnaire");
  const settings = form.registrationSettings || initialRegistrationSettings;
  if (Array.from(settings.notice_text).length > 4000 || Array.from(settings.group_join_hint).length > 500) {
    add("活动须知最多 4000 字，进群提示最多 500 字。", "activity-registration-settings");
  }
  if (settings.group_join_enabled && !form.groupJoinImageUrl) {
    add("已启用扫码进群，请添加进群图片或关闭该功能。", "activity-registration-settings");
  }
  return issues;
}

function sessionCreatePayload(session: ActivityCopySession, expectedVersion: number, sortOrder: number) {
  return {
    expected_instance_version: expectedVersion,
    title: session.sessionTitle.trim(),
    registration_start_at: shanghaiLocalToISOString(session.registrationStartAt),
    registration_end_at: shanghaiLocalToISOString(session.registrationEndAt),
    session_start_at: shanghaiLocalToISOString(session.sessionStartAt),
    session_end_at: shanghaiLocalToISOString(session.sessionEndAt),
    capacity: session.capacity,
    group_minimum: session.groupMinimum,
    low_stock_threshold: session.lowStockThreshold,
    price_cents: yuanToCents(session.priceYuan),
    delivery_mode: session.deliveryMode,
    area: session.deliveryMode === "online" ? "online" : session.area,
    venue_name: session.deliveryMode === "offline" ? session.venueName : "",
    address: session.deliveryMode === "offline" ? session.address : "",
    longitude: session.deliveryMode === "offline" ? Number(session.longitude) : null,
    latitude: session.deliveryMode === "offline" ? Number(session.latitude) : null,
    online_participation_mode: session.deliveryMode === "online" ? session.onlineMode : "",
    online_compliant: session.deliveryMode === "online" && session.onlineCompliant,
    sort_order: sortOrder,
  };
}

function RequiredMark() {
  return <span className="required-mark" aria-hidden="true">*</span>;
}

export default function NewActivityPage() {
  const { labels: activityTypeLabels } = useActivityTypes();
  const router = useRouter();
  const [series, setSeries] = useState<Series[]>([]);
  const [brandQuickTags, setBrandQuickTags] = useState<BrandQuickTag[]>([]);
  const [tagsLoading, setTagsLoading] = useState(false), [tagsError, setTagsError] = useState("");
  const [tagsRevision, setTagsRevision] = useState(0);
  const [edited, setEdited] = useState(false), [timingField, setTimingField] = useState("");
  const [validationAttempted, setValidationAttempted] = useState(false);
  const [showValidationSummary, setShowValidationSummary] = useState(false);
  const questionnaireEdited = useRef(false);
  const [previousPreview,setPreviousPreview]=useState<ReviewCandidate|null>(null);
  const [form, setForm] = useState<FormState>(initialForm);
  const [recoveryReady, setRecoveryReady] = useState(false);
  const [recoveryError, setRecoveryError] = useState("");
  const [recoveryRevision, setRecoveryRevision] = useState(0);
  const [checkingOwner, setCheckingOwner] = useState(false);
  const [localDraftSaving, setLocalDraftSaving] = useState(false);
  const [localDraftSaved, setLocalDraftSaved] = useState(false);
  const [localDraftError, setLocalDraftError] = useState("");
  const localDraftStore = useRef<ReturnType<typeof openActivityCreateRecovery<FormState>> | null>(null);
  const recoveryOwner = useRef("");
  const recoveryStore = useRef<ReturnType<typeof openActivityCreateRecovery<ActivityCreateRecovery>> | null>(null);
  const creationLifetime = useRef({ active: false });
  const pendingRequest = useRef<ActivityCreateRequest | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const createIntent = useRef("draft");
  const [seriesWriteBlocked, setSeriesWriteBlocked] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [committedStage, setCommittedStage] = useState<0 | 1 | 2 | 3>(0);
  const [sessionCommitted, setSessionCommitted] = useState(false);
  const [additionalSessionCommittedCount, setAdditionalSessionCommittedCount] = useState(0);
  const [error, setError] = useState("");
  const [uploadingCover, setUploadingCover] = useState(false);
  const [coverError, setCoverError] = useState("");
  const [uploadingDetails, setUploadingDetails] = useState(false);
  const [uploadingGroup, setUploadingGroup] = useState(false);
  const [copyLoading, setCopyLoading] = useState(false);
  const [copyNotice, setCopyNotice] = useState("");
  const [copyError, setCopyError] = useState<{ message: string; retryable: boolean } | null>(null);
  const [copyRevision, setCopyRevision] = useState(0);
  const allowSavedNavigation = useEditorLeaveGuard({dirty: edited, pending: uncertain || committedStage > 0 && committedStage < 3, busy: localDraftSaving || submitting || uploadingCover || uploadingDetails || uploadingGroup});
  const coverFileInput = useRef<HTMLInputElement | null>(null);
  const preserveNewSeriesQuestionnaire = useRef(false);
  const seriesOperation = useRef<string | null>(null);
  const instanceOperation = useRef<string | null>(null);
  const sessionOperation = useRef<string | null>(null);
  const additionalSessionOperation = useRef<string | null>(null);
  const additionalSessionExpectedVersion = useRef<number | null>(null);
  const additionalSessionCheckpoints = useRef<OperationCheckpoint[]>([]);
  const questionnaireOperation = useRef<string | null>(null);
  const questionnaireCommitted = useRef(false);
  const seriesCheckpoint = useRef<OperationCheckpoint | null>(null);
  const instanceCheckpoint = useRef<OperationCheckpoint | null>(null);
  const sessionCheckpoint = useRef<OperationCheckpoint | null>(null);

  function persistRecovery(stage: 0 | 1 | 2 | 3) {
    if (!recoveryStore.current || !creationLifetime.current.active)
      throw new ActivityCreateRecoveryError("inactive", "请先重新核对登录与恢复记录，本页未提交新请求。");
    recoveryStore.current.write({
      version: 1,
      pendingRequest: pendingRequest.current,
      intent: createIntent.current === "publish" ? "publish" : "draft",
      form,
      seriesOperation: seriesOperation.current,
      instanceOperation: instanceOperation.current,
      sessionOperation: sessionOperation.current,
      additionalSessionOperation: additionalSessionOperation.current,
      additionalSessionExpectedVersion: additionalSessionExpectedVersion.current,
      additionalSessionCheckpoints: additionalSessionCheckpoints.current,
      questionnaireOperation: questionnaireOperation.current,
      questionnaireCommitted: questionnaireCommitted.current,
      seriesCheckpoint: seriesCheckpoint.current,
      instanceCheckpoint: instanceCheckpoint.current,
      sessionCheckpoint: sessionCheckpoint.current,
      committedStage: stage,
    });
  }

  function clearRecovery() {
    if (!recoveryStore.current)
      throw new ActivityCreateRecoveryError("inactive", "请先核对原活动创建记录。");
    recoveryStore.current.clear();
  }

  async function createEffect<T>(
    kind: ActivityCreateRequest["kind"], operation: string, path: string,
    body: unknown, stage: 0 | 1 | 2 | 3,
  ): Promise<T> {
    const request = pendingRequest.current || { kind, operation, path, body: JSON.stringify(body) };
    if (request.kind !== kind || request.operation !== operation || request.path !== path)
      throw new ActivityCreateRecoveryError("invalid", "活动创建步骤与原请求不匹配，原记录已保留，请先核对。");
    pendingRequest.current = request;
    return submitActivityCreateRequest({
      owner: recoveryOwner.current,
      request,
      readIdentity: checkedIdentity,
      persist: () => persistRecovery(stage),
      active: () => creationLifetime.current.active && recoveryStore.current !== null,
      send: (original, csrf) => {
        const headers = new Headers(operationHeaders(original.operation));
        headers.set("X-Xiangwan-CSRF-Token", csrf);
        return api<T>(original.path, { method: "POST", headers, body: original.body });
      },
    });
  }

  const blockRecovery = useCallback((reason: unknown) => {
    recoveryStore.current = null;
    localDraftStore.current = null;
    setRecoveryReady(false);
    setCheckingOwner(false);
    setCopyLoading(false);
    setCopyError(null);
    setRecoveryError(displayError(reason));
    if (reason instanceof ActivityCreateRecoveryError && reason.reason === "owner") {
      // Never leave another account's form, user selections or previews visible.
      setForm(initialForm);
      setSeries([]);
      setPreviousPreview(null);
      setPreviewOpen(false);
      setEdited(false);
      setUncertain(false);
      setLocalDraftSaved(false);
      setCommittedStage(0);
      setSessionCommitted(false);
      setAdditionalSessionCommittedCount(0);
      seriesOperation.current = instanceOperation.current = sessionOperation.current = null;
      additionalSessionOperation.current = questionnaireOperation.current = null;
      additionalSessionExpectedVersion.current = null;
      seriesCheckpoint.current = instanceCheckpoint.current = sessionCheckpoint.current = null;
      additionalSessionCheckpoints.current = [];
      questionnaireCommitted.current = false;
      pendingRequest.current = null;
      createIntent.current = "draft";
    }
  }, []);

  const checkedIdentity = useCallback(async () => {
    const scope = creationLifetime.current;
    const identity = await readOperatorIdentity();
    if (!scope.active || creationLifetime.current !== scope || !recoveryStore.current)
      throw new ActivityCreateRecoveryError("inactive", "页面已改变，请重新核对活动创建。");
    if (identity.owner !== recoveryOwner.current) {
      const error = new ActivityCreateRecoveryError("owner", "登录账号已改变，已收起当前输入。请使用原账号核对活动创建；原请求仍保留。");
      blockRecovery(error);
      throw error;
    }
    return identity;
  }, [blockRecovery]);

  const[questionnaireDefaultsLoading,setQuestionnaireDefaultsLoading]=useState(false);
  const[questionnaireDefaultsError,setQuestionnaireDefaultsError]=useState("");
  const [questionnaireDefaultsRevision, setQuestionnaireDefaultsRevision] = useState(0);
  useEffect(()=>{
    if(!recoveryReady||committedStage>=2||uncertain||pendingRequest.current)return;
    if(form.seriesMode!=="existing"||!form.seriesId){setForm(v=>({...v,questionnaireSeriesVersion:0,questionnaireUseSeries:false}));return;}
    const preserveDraft = preserveNewSeriesQuestionnaire.current;
    preserveNewSeriesQuestionnaire.current = false;
    let active=true;setQuestionnaireDefaultsLoading(true);setQuestionnaireDefaultsError("");
    void api<QuestionnaireSettings>(`/series/${form.seriesId}/questionnaire-default`).then(v=>{validateQuestionnaireSettings(v);if(active)setForm(f=>(preserveDraft || f.copySource?.questionnaireScope==="instance" || questionnaireEdited.current && !f.questionnaireUseSeries)?({...f,questionnaireSeriesVersion:v.series_version,questionnaireUseSeries:false}):({...f,questionnaireEnabled:v.enabled,questionnaireScope:"series",questionnaireSeriesVersion:v.series_version,questionnaireUseSeries:true,questionnaireFields:questionnaireDraftFields(v.questionnaire),questionnairePrivacyPurpose:v.questionnaire.privacy_purpose||f.questionnairePrivacyPurpose,questionnairePrivacyPolicyVersion:v.questionnaire.privacy_policy_version||f.questionnairePrivacyPolicyVersion}));}).catch(e=>{if(active)setQuestionnaireDefaultsError(displayError(e));}).finally(()=>{if(active)setQuestionnaireDefaultsLoading(false);});return()=>{active=false};
  },[form.seriesId,form.seriesMode,committedStage,uncertain,recoveryReady,questionnaireDefaultsRevision]);
  useEffect(() => {
    const scope = { active: true };
    creationLifetime.current = scope;
    setRecoveryReady(false);
    setRecoveryError("");
    void readOperatorIdentity().then((identity) => {
      if (!scope.active) return;
      if (recoveryOwner.current && recoveryOwner.current !== identity.owner) {
        throw new ActivityCreateRecoveryError("owner", "登录账号已改变，已收起原账号输入。请使用原账号核对活动创建。");
      }
      let storage: Storage;
      try { storage = window.sessionStorage; }
      catch { throw new ActivityCreateRecoveryError("storage", "无法读取活动创建恢复记录，请允许会话存储后核对原操作。本页未提交新请求。"); }
      const store = openActivityCreateRecovery(storage, identity.owner, parseActivityCreateRecovery);
      let draft: typeof localDraftStore.current = null;
      setLocalDraftError("");
      try {
        draft = openActivityCreateRecovery(storage, identity.owner, parseLocalDraft, localDraftKey(identity.owner, window.location.search));
      } catch {
        setLocalDraftError("当前标签页的暂存暂时无法读取，可以继续编辑或核对已提交的操作。");
      }
      recoveryOwner.current = identity.owner;
      recoveryStore.current = store;
      localDraftStore.current = draft;
      setLocalDraftSaved(Boolean(draft?.value));
      const recovery = store.value;
      if (recovery) {
    questionnaireEdited.current = true;
    setForm(recovery.form);
    pendingRequest.current = recovery.pendingRequest;
    createIntent.current = recovery.intent;
    seriesOperation.current = recovery.seriesOperation;
    instanceOperation.current = recovery.instanceOperation;
    sessionOperation.current = recovery.sessionOperation;
    additionalSessionOperation.current = recovery.additionalSessionOperation;
    additionalSessionExpectedVersion.current = recovery.additionalSessionExpectedVersion;
    additionalSessionCheckpoints.current = recovery.additionalSessionCheckpoints;
    setAdditionalSessionCommittedCount(recovery.additionalSessionCheckpoints.length);
    questionnaireOperation.current = recovery.questionnaireOperation;
    questionnaireCommitted.current = recovery.questionnaireCommitted;
    seriesCheckpoint.current = recovery.seriesCheckpoint;
    instanceCheckpoint.current = recovery.instanceCheckpoint;
    sessionCheckpoint.current = recovery.sessionCheckpoint;
    setSessionCommitted(Boolean(recovery.sessionCheckpoint));
    setCommittedStage(recovery.committedStage);
    const hasUnknownRequest = Boolean(
      recovery.seriesOperation || recovery.instanceOperation || recovery.sessionOperation ||
        recovery.additionalSessionOperation || recovery.questionnaireOperation,
    );
    setUncertain(hasUnknownRequest);
    setError(hasUnknownRequest
      ? "上次创建尚未确认完成，请保持当前内容并重试，系统会自动接续处理。"
      : "已恢复前面成功创建的内容，可修改剩余信息后继续。");
      } else if (draft?.value) {
        questionnaireEdited.current = true;
        setForm(draft.value);
        setEdited(false);
      }
      setRecoveryReady(true);
      setRecoveryError("");
      setCheckingOwner(false);
    }).catch((reason) => { if (scope.active) blockRecovery(reason); });
    return () => { scope.active = false; };
  }, [recoveryRevision, blockRecovery]);

  useEffect(() => {
    if (!recoveryReady) return;
    let active = true;
    let revision = 0;
    const verify = () => {
      if (document.visibilityState !== "visible") return;
      const current = ++revision;
      setCheckingOwner(true);
      void checkedIdentity().then(() => { if (active && current === revision) setCheckingOwner(false); })
        .catch((reason) => { if (active && current === revision) blockRecovery(reason); });
    };
    const backgrounded = () => {
      if (document.visibilityState !== "visible") { revision++; setCheckingOwner(true); }
      else verify();
    };
    window.addEventListener("focus", verify);
    document.addEventListener("visibilitychange", backgrounded);
    return () => {
      active = false;
      window.removeEventListener("focus", verify);
      document.removeEventListener("visibilitychange", backgrounded);
    };
  }, [recoveryReady, checkedIdentity, blockRecovery]);

  useEffect(() => {
    if (!recoveryReady || recoveryStore.current?.value || localDraftStore.current?.value || pendingRequest.current || instanceCheckpoint.current) return;
    const sourceId = new URLSearchParams(window.location.search).get("copy_instance_id")?.trim().toLowerCase();
    if (sourceId === undefined) return;
    if (!canonicalUUIDPattern.test(sourceId)) {
      setCopyError({ message: "复制来源链接无效，请从活动详情重新打开。", retryable: false });
      return;
    }
    let active = true;
    setCopyLoading(true);
    setCopyError(null);
    void Promise.all([
      api<InstanceDetail>(`/instances/${sourceId}`),
      api<QuestionnaireSettings>(`/instances/${sourceId}/questionnaire-settings`),
      allPages<Series>("/series"),
    ])
      .then(([source, questionnaireSettings, catalogue]) => {
        if (!active || !recoveryStore.current) return;
        validateQuestionnaireSettings(questionnaireSettings);
        const prefill = activityCopyPrefill(source);
        if (!prefill) {
          setCopyError({ message: "来源活动没有可复制的场次，或所属系列已归档。请返回活动管理。", retryable: true });
          return;
        }
        const eligibleSeries = catalogue.items.filter((item) => item.status !== "archived");
        if (!eligibleSeries.some((item) => item.id === prefill.seriesId && isActivityTypeCode(item.activity_type))) {
          setCopyError({ message: "所属系列目前无法用于创建活动，请核对系列状态和活动类型。", retryable: true });
          return;
        }
        setSeries(eligibleSeries);
        setForm((current) => ({
          ...current, ...prefill,
          registrationSettings: source.instance.registration_settings || { ...initialRegistrationSettings, group_join_enabled: !!source.instance.group_join_image_url },
          groupJoinImageUrl: source.instance.group_join_image_url || "",
          copySource:{...prefill.copySource,questionnaireScope:questionnaireSettings.scope,questionnaireAssignmentVersion:questionnaireSettings.version},
          questionnaireEnabled:questionnaireSettings.enabled,questionnaireScope:questionnaireSettings.scope,questionnaireUseSeries:questionnaireSettings.scope==="series",
          questionnaireFields:questionnaireDraftFields(questionnaireSettings.questionnaire),questionnairePrivacyPurpose:questionnaireSettings.questionnaire.privacy_purpose||current.questionnairePrivacyPurpose,
          seriesMode: "existing", issueNo: "",
          questionnairePrivacyPolicyVersion: "",
        }));
        setCopyNotice(`已带入「${source.instance.title}」的内容和 ${source.sessions.length} 个场次设置。`);
      })
      .catch((reason: unknown) => {
        if (active && recoveryStore.current) setCopyError({ message: displayError(reason), retryable: true });
      })
      .finally(() => { if (active && recoveryStore.current) setCopyLoading(false); });
    return () => { active = false; };
  }, [copyRevision, recoveryReady]);

  useEffect(() => {
    if (!recoveryReady) return;
    const requestedCopy = new URLSearchParams(window.location.search).has("copy_instance_id");
    if (requestedCopy && !recoveryStore.current?.value && !localDraftStore.current?.value &&
      !pendingRequest.current && !instanceCheckpoint.current) return;
    let active = true;
    void allPages<Series>("/series")
      .then((page) => {
        if (!active) return;
        const eligibleSeries = page.items.filter((item) => item.status !== "archived");
        setSeries(eligibleSeries);
        const recovering = Boolean(
          seriesOperation.current || instanceOperation.current || sessionOperation.current || additionalSessionOperation.current || questionnaireOperation.current || instanceCheckpoint.current,
        );
        if (recovering) return;
        if (eligibleSeries.length > 0) {
          const requestedSeries = new URLSearchParams(window.location.search).get("series_id") || "";
          const fromLink = eligibleSeries.find(item => item.id === requestedSeries && item.activity_type)?.id || "";
          setForm((current) => ({
            ...current,
            seriesId: eligibleSeries.some((item) => item.id === current.seriesId)
              ? current.seriesId
              : current.copySource ? "" : fromLink,
          }));
        } else {
          setForm((current) => ({ ...current, seriesMode: "existing", seriesId: "" }));
        }
      })
      .catch((reason: unknown) => active && setError(displayError(reason)));
    return () => { active = false; };
  }, [recoveryReady]);

  useEffect(() => {
    if (!recoveryReady) return;
    let active = true;
    setTagsLoading(true); setTagsError("");
    void api<BrandProfile>("/brand-profile")
      .then((profile) => {
        if (active) setBrandQuickTags(Array.isArray(profile.quick_tags) ? profile.quick_tags : []);
      })
      .catch((reason) => { if (active) setTagsError(displayError(reason)); })
      .finally(() => { if (active) setTagsLoading(false); });
    return () => { active = false; };
  }, [tagsRevision, recoveryReady]);

  // The questionnaire stores the exact public privacy-policy version that
  // the consumer registration form acknowledges. Pre-fill it from the live
  // public policy projection when the deployment exposes that route; the
  // operator can still replace it when preparing a policy rollout.
  useEffect(() => {
    if (!recoveryReady || form.questionnairePrivacyPolicyVersion || recoveryStore.current?.value) return;
    let active = true;
    void requestJSON<{ data?: { published_versions?: Array<{ kind?: string; version?: string }> } }>("/api/v1/xiangwan/public-policies", { credentials: "include", cache: "no-store" })
      .then((body) => {
        if (!active || !body?.data?.published_versions) return;
        const privacy = body.data.published_versions.find((item) => item.kind === "privacy")?.version;
        if (privacy) setForm((current) => current.questionnairePrivacyPolicyVersion ? current : { ...current, questionnairePrivacyPolicyVersion: privacy });
      })
      .catch(() => {});
    return () => { active = false; };
  }, [form.questionnairePrivacyPolicyVersion, recoveryReady]);

  function changeForm(change: (current: FormState) => FormState) {
    setEdited(true); setTimingField(""); setError(""); setForm(change);
  }
  function changeQuestionnaire(change: (current: FormState) => FormState) {
    questionnaireEdited.current = true;
    changeForm(change);
  }
  function retryQuestionnaireDefaults() {
    setError("");
    setQuestionnaireDefaultsRevision(value => value + 1);
  }
  function update<K extends keyof FormState>(key: K, value: FormState[K]) {
    if (key.startsWith("questionnaire")) questionnaireEdited.current = true;
    if (key === "seriesId" || key === "seriesMode") questionnaireEdited.current = false;
    setEdited(true); setTimingField("");
    setForm((current) => ({ ...current, [key]: value, ...(["seriesId","seriesMode"].includes(key) ? {previousReviewId:""} : {}) }));
    setError("");
  }

  function updateAdditionalSession(index: number, patch: Partial<ActivityCopySession>) {
    setEdited(true); setTimingField(""); setError("");
    setForm((current) => ({
      ...current,
      additionalSessions: current.additionalSessions.map((session, position) =>
        position === index ? { ...session, ...patch } : session),
    }));
  }

  function removeAdditionalSession(index: number) {
    if (committedStage !== 0 || uncertain || submitting) return;
    setEdited(true);
    setForm((current) => ({
      ...current,
      additionalSessions: current.additionalSessions.filter((_, position) => position !== index),
    }));
  }

  function toggleQuickTag(code: string) {
    const normalized = code.trim();
    if (!normalized) return;
    const selected = quickTagCodes(form.quickTags);
    const next = selected.includes(normalized)
      ? selected.filter((item) => item !== normalized)
      : selected.length >= 20
        ? selected
        : [...selected, normalized];
    update("quickTags", next.join(", "));
  }

  // 活动封面与品牌横幅同一条上传链路:服务端只接受 JPEG/PNG/WebP(魔数校验)、
  // 5 MiB 以内;图文详情图片走同一封装(lib/images),上传返回站内相对路径,
  // 表单直接保存,预览时经同源媒体代理展示(lib/images resolveActivityImageUrl)。
  async function uploadCoverImage(file: File) {
    if (!recoveryReady || submitting || uncertain) {
      setCoverError("当前页面尚未完成账号核对，请先查看保存区的提示。"); return;
    }
    const imageError = validateActivityImage(file);
    if (imageError) {
      setCoverError(imageError);
      return;
    }
    setUploadingCover(true);
    setCoverError("");
    try {
      update("coverImageUrl", await uploadOwnedActivityImage(file));
    } catch (reason) {
      setCoverError(displayError(reason));
    } finally {
      setUploadingCover(false);
      if (coverFileInput.current) coverFileInput.current.value = "";
    }
  }

  async function uploadOwnedActivityImage(file: File): Promise<string> {
    try {
      const identity = await checkedIdentity();
      const url = await uploadActivityImage(file, { "X-Xiangwan-CSRF-Token": identity.csrf });
      await checkedIdentity();
      return url;
    } catch (reason) {
      if (reason instanceof ActivityCreateRecoveryError) blockRecovery(reason);
      throw reason;
    }
  }

  // 版本冲突(409)后对账父级 checkpoint:另一操作者在该系列/期次下推进了
  // 版本时,重放旧 expected version 只会永远 409。刷新到权威版本(或清除已
  // 不存在的系列),让重试真正可行(codex review 2026-09-19)。返回对操作者
  // 的说明;null 表示无法对账,回退到通用错误。
  async function reconcileCheckpointsAfterConflict(): Promise<string | null> {
    if (seriesCheckpoint.current) {
      try {
        const page = await allPages<Series>("/series");
        const refreshed = page.items.find((item) => item.id === seriesCheckpoint.current?.id);
        if (!refreshed || refreshed.status === "archived") {
          seriesCheckpoint.current = null;
          return "所属系列已不可用，请回到第一步重新选择或创建系列。";
        }
        if (refreshed.version !== seriesCheckpoint.current.version) {
          seriesCheckpoint.current = { id: refreshed.id, version: refreshed.version };
          return "所属系列已被其他操作更新，版本已自动同步，请重试创建。";
        }
      } catch {
        return null;
      }
    }
    if (instanceCheckpoint.current) {
      try {
        const detail = await api<InstanceDetail>(`/instances/${instanceCheckpoint.current.id}`);
        // GET /instances/:id returns the complete administrator detail
        // projection ({ series, instance, sessions, questionnaire }); the
        // checkpoint fence lives on its nested Instance. Treating this
        // response as a flat Instance leaves a stale version after a
        // concurrent writer wins and makes every retry collide again.
        const reconciledCheckpoint = reconcileInstanceCheckpoint(
          detail,
          instanceCheckpoint.current,
        );
        if (reconciledCheckpoint) {
          instanceCheckpoint.current = reconciledCheckpoint;
          return "期次版本已被其他操作更新，已自动同步，请重试创建。";
        }
      } catch {
        return null;
      }
    }
    return null;
  }

  const writeBlockReason = !recoveryReady ? "尚未完成账号与恢复记录核对，请先处理页面提示。"
    : checkingOwner ? "正在核对登录账号，请稍候。"
    : localDraftSaving ? "正在暂存当前输入。"
    : copyLoading ? "正在读取复制的活动，请稍候。"
    : copyError ? "请先成功读取复制来源。"
    : submitting ? "正在保存活动，请稍候。"
    : uploadingCover ? "封面正在上传，完成后即可保存。"
    : uploadingGroup ? "进群图片正在上传，完成后即可保存。"
    : uploadingDetails ? "详情图片正在上传，完成后即可保存。"
    : seriesWriteBlocked ? "系列操作尚未完成，请先核对系列创建结果。" : "";

  const validationIssues = showValidationSummary ? validateForm(form) : [];

  async function updateLocalDraft(save: boolean) {
    const store = localDraftStore.current;
    if (!store || writeBlockReason || uncertain || (save && committedStage > 0)) return;
    setLocalDraftSaving(true);
    try {
      await checkedIdentity();
      if (save) {
        store.write(form);
        setEdited(false);
      } else {
        store.clear();
        setEdited(true);
      }
      setLocalDraftSaved(save);
      setError("");
    } catch (reason) {
      setError(displayError(reason));
    } finally {
      setLocalDraftSaving(false);
    }
  }

  function focusIssue(issue: CreateIssue) {
    const section = document.getElementById(issue.section);
    const prefix = issue.section.replace("activity-copy-session-", "additional-");
    const field = issue.field
      ? section?.querySelector<HTMLElement>(`[data-activity-field="${issue.field}"], [data-activity-field="${prefix}-${issue.field}"]`)
      : null;
    setTimingField(field?.dataset.activityField || "");
    const target = field ?? section?.querySelector<HTMLElement>("[data-questionnaire-error]") ?? section;
    if (!target) return;
    for (let details = target.closest("details"); details; details = details.parentElement?.closest("details") ?? null) {
      details.open = true;
    }
    if (target === section || target.hasAttribute("data-questionnaire-error")) target.tabIndex = -1;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: "center" });
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (writeBlockReason) { setError(writeBlockReason); return; }
    setValidationAttempted(true);
    if (!uncertain) createIntent.current = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "publish" ? "publish" : "draft";
    setError("");
    const shouldValidate = !pendingRequest.current && committedStage !== 3;
    const issues = shouldValidate ? validateForm(form) : [];
    setShowValidationSummary(issues.length > 0);
    if (shouldValidate && (questionnaireDefaultsLoading || questionnaireDefaultsError)) {
      setError(questionnaireDefaultsLoading ? "正在读取系列问卷" : questionnaireDefaultsError);
      requestAnimationFrame(() => focusIssue({ message: "", section: "activity-questionnaire" }));
      return;
    }
    if (issues.length) {
      requestAnimationFrame(() => focusIssue(issues[0]));
      return;
    }
    const seriesType = series.find((item) => item.id === form.seriesId)?.activity_type;
    if (!seriesType && !instanceCheckpoint.current && pendingRequest.current?.kind !== "instance") {
      setError("请先在系列管理配置活动类型，再返回创建活动。");
      return;
    }
    const detailBlocks = form.detailBlocks;
    setSubmitting(true);
    let completedStage = committedStage;
    try {
      let selectedSeries = (completedStage >= 1 || uncertain) ? seriesCheckpoint.current : null;
      if (!selectedSeries && form.seriesMode === "new") {
        seriesOperation.current ||= operationKey();
        try {
          const createdSeries = await createEffect<Series>("series", seriesOperation.current, "/series",
            { title: form.seriesTitle, home_visible: true }, completedStage);
          selectedSeries = { id: createdSeries.id, version: createdSeries.version };
          seriesCheckpoint.current = selectedSeries;
          seriesOperation.current = null;
          pendingRequest.current = null;
          completedStage = Math.max(completedStage, 1) as 0 | 1 | 2;
          setCommittedStage(completedStage);
          persistRecovery(completedStage);
        } catch (reason) {
          if (definitiveFailure(reason)) { seriesOperation.current = null; pendingRequest.current = null; }
          throw reason;
        }
      } else if (!selectedSeries) {
        const found = series.find((item) => item.id === form.seriesId);
        if (!found) throw new Error("请选择一个活动系列");
        selectedSeries = { id: found.id, version: found.version };
        seriesCheckpoint.current = selectedSeries;
      }

      const settings = form.registrationSettings || initialRegistrationSettings;
      if (Array.from(settings.notice_text).length > 4000 || Array.from(settings.group_join_hint).length > 500) throw new Error("活动须知最多 4000 字，进群提示最多 500 字。");
      if (settings.group_join_enabled && !form.groupJoinImageUrl) throw new Error("已启用扫码进群，请添加进群图片或关闭该功能。");
      const requestedIssueNo = parseRequestedIssueNo(form.issueNo);
      let instance = completedStage >= 2 ? instanceCheckpoint.current : null;
      if (!instance) {
        instanceOperation.current ||= operationKey();
        try {
          const createdInstance = await createEffect<Instance>("instance", instanceOperation.current, form.copySource
            ? `/instances/${form.copySource.instanceId}/copies` : "/instances", {
              questionnaire_configuration: {
                expected_version:0,expected_series_version:form.questionnaireSeriesVersion,
                inherit:form.seriesMode==="existing"&&form.questionnaireUseSeries,
                enabled:form.questionnaireEnabled,scope:form.questionnaireUseSeries?"series":form.questionnaireScope,
                privacy_purpose:form.questionnairePrivacyPurpose.trim(),privacy_policy_version:form.questionnairePrivacyPolicyVersion.trim(),
                fields:form.seriesMode==="existing"&&form.questionnaireUseSeries?[]:questionnaireFieldPayload(form.questionnaireFields),
              },
              registration_settings: form.registrationSettings || initialRegistrationSettings,
              group_join_image_url: form.groupJoinImageUrl || "",
              series_id: selectedSeries.id,
              expected_series_version: selectedSeries.version,
              title: form.instanceTitle.trim(),
              ...(requestedIssueNo !== null ? { issue_no: requestedIssueNo } : {}),
              activity_type: seriesType,
              quick_tag_codes: quickTagCodes(form.quickTags),
              ...(form.coverImageUrl.trim() ? { cover_image_url: form.coverImageUrl.trim() } : {}),
              ...(detailBlocks.length > 0 ? { detail_blocks: serializeDetailBlocks(detailBlocks) } : {}),
              ...(form.leaders.length ? {leaders:leaderPayload(form.leaders)} : {}),
              ...(form.previousReviewId ? {previous_review_instance_id:form.previousReviewId} : {}),
              ...(form.copySource ? {
                expected_source_version: form.copySource.version,
                expected_source_presentation_revision: form.copySource.presentationRevision,
                expected_source_questionnaire_version_id: form.copySource.questionnaireVersionId,
                expected_source_questionnaire_assignment_version:form.copySource.questionnaireAssignmentVersion,
              } : {}),
            }, completedStage);
          instance = { id: createdInstance.id, version: createdInstance.version };
          instanceCheckpoint.current = instance;
          instanceOperation.current = null;
          pendingRequest.current = null;
          completedStage = 2;
          setCommittedStage(completedStage);
          persistRecovery(completedStage);
        } catch (reason) {
          if (definitiveFailure(reason)) { instanceOperation.current = null; pendingRequest.current = null; }
          throw reason;
        }
      }

      if (completedStage < 3 && !sessionCheckpoint.current) {
        sessionOperation.current ||= operationKey();
        try {
          const createdSession = await createEffect<Session>("session", sessionOperation.current,
            `/instances/${instance.id}/sessions`, sessionCreatePayload({ ...form, sessionTitle: form.sessionTitle.trim() || form.instanceTitle.trim() }, instance.version, 0), completedStage);
          // The Session write is now known to have committed. Keep its exact
          // receipt so a later questionnaire validation error can be repaired
          // without replaying the Session command with a changed payload.
          sessionCheckpoint.current = { id: createdSession.id, version: createdSession.version };
          sessionOperation.current = null;
          pendingRequest.current = null;
          setSessionCommitted(true);
          persistRecovery(completedStage);
        } catch (reason) {
          if (definitiveFailure(reason)) { sessionOperation.current = null; pendingRequest.current = null; }
          throw reason;
        }
      }
      for (let index = additionalSessionCheckpoints.current.length;
        index < form.additionalSessions.length; index++) {
        if (!additionalSessionOperation.current) {
          const latest = await api<InstanceDetail>(`/instances/${instance.id}`);
          const committedIds = [sessionCheckpoint.current?.id,
            ...additionalSessionCheckpoints.current.map((checkpoint) => checkpoint.id)];
          if (latest.instance.id !== instance.id || latest.instance.status !== "draft" ||
            committedIds.some((id) => !id || !latest.sessions.some((session) => session.id === id))) {
            throw new ActivityCopyCheckpointMismatch("已创建的场次与服务端记录不一致，请在活动详情页核对后继续。");
          }
          instanceCheckpoint.current = { id: latest.instance.id, version: latest.instance.version };
          additionalSessionExpectedVersion.current = latest.instance.version;
          additionalSessionOperation.current = operationKey();
        }
        try {
          const createdSession = await createEffect<Session>("session", additionalSessionOperation.current,
            `/instances/${instance.id}/sessions`, sessionCreatePayload(
              form.additionalSessions[index], additionalSessionExpectedVersion.current!, index + 1,
            ), completedStage);
          additionalSessionCheckpoints.current = [
            ...additionalSessionCheckpoints.current,
            { id: createdSession.id, version: createdSession.version },
          ];
          setAdditionalSessionCommittedCount(additionalSessionCheckpoints.current.length);
          additionalSessionOperation.current = null;
          pendingRequest.current = null;
          additionalSessionExpectedVersion.current = null;
          persistRecovery(completedStage);
        } catch (reason) {
          if (definitiveFailure(reason)) {
            additionalSessionOperation.current = null;
            pendingRequest.current = null;
            additionalSessionExpectedVersion.current = null;
          }
          throw reason;
        }
      }
      if (form.additionalSessions.length > 0) {
        const latest = await api<InstanceDetail>(`/instances/${instance.id}`);
        const committedIds = [sessionCheckpoint.current?.id,
          ...additionalSessionCheckpoints.current.map((checkpoint) => checkpoint.id)];
        if (latest.instance.id !== instance.id || latest.instance.status !== "draft" ||
          additionalSessionCheckpoints.current.length !== form.additionalSessions.length ||
          committedIds.some((id) => !id || !latest.sessions.some((session) => session.id === id))) {
          throw new ActivityCopyCheckpointMismatch("场次创建结果与服务端记录不一致，请在活动详情页核对后继续。");
        }
        instanceCheckpoint.current = { id: latest.instance.id, version: latest.instance.version };
        persistRecovery(completedStage);
      }
      completedStage = 3;
      setCommittedStage(completedStage);
      persistRecovery(completedStage);
      clearRecovery();
      // The server draft already exists even if browser-only cleanup fails.
      if (localDraftStore.current?.value) {
        try { localDraftStore.current.clear(); } catch { /* Keep the existing local copy. */ }
      }
      setEdited(false);
      setUncertain(false);
      allowSavedNavigation();
      const draftList = `/activities?status=draft&series_id=${selectedSeries.id}`;
      router.push(createIntent.current === "publish"
        ? activityEditorHref(`/activities/${instance.id}?mode=manage&intent=publish`, draftList)
        : `${draftList}&saved=${instance.id}`);
    } catch (reason) {
      if (reason instanceof ActivityCreateRecoveryError) {
        setUncertain(Boolean(pendingRequest.current));
        blockRecovery(reason);
        return;
      }
      try {
      if (definitiveFailure(reason) || reason instanceof ActivityCopyCheckpointMismatch) {
        if (reason instanceof ApiError && reason.status === 409) {
          const reconciled = await reconcileCheckpointsAfterConflict();
          if (reconciled) {
            persistRecovery(completedStage);
            setUncertain(false);
            setError(reconciled);
            return;
          }
        }
        if (completedStage > 0) {
          persistRecovery(completedStage);
        } else {
          clearRecovery();
        }
        setUncertain(false);
        setError(form.copySource && reason instanceof ApiError && reason.status === 409 && completedStage < 2
          ? "复制来源、所属系列或期号已变化。请从来源活动重新打开复制页面，核对最新内容后再创建。"
          : completedStage > 0
            ? `前 ${completedStage} 步已保留；${displayError(reason)}。请修正剩余信息后继续。`
            : displayError(reason));
      } else {
        persistRecovery(completedStage);
        setUncertain(true);
        setError("暂时无法确认是否创建成功。请保持当前内容并重试，系统会自动接续处理。");
      }
      } catch (recoveryReason) {
        blockRecovery(recoveryReason);
      }
    } finally {
      setSubmitting(false);
    }
  }

  if (!recoveryReady && !recoveryOwner.current) return (
    <div className="page-content">
      <ActivityListBackLink className="back-link"><ArrowLeftIcon aria-hidden="true" /> 返回活动管理</ActivityListBackLink>
      <p className={`inline-message${recoveryError ? " error" : ""}`} role={recoveryError ? "alert" : "status"}>
        {recoveryError || "正在核对登录账号与活动创建恢复记录…"}
      </p>
      {recoveryError && <Button tag="button" type="button" variant="outline" onClick={() => setRecoveryRevision((value) => value + 1)}>重新核对</Button>}
    </div>
  );

  const selectedTagCodes = quickTagCodes(form.quickTags);
  const unmatchedTagCodes = [...new Set(selectedTagCodes)].filter((code) => !brandQuickTags.some((tag) => tag.code === code));
  const previewTags = selectedTagCodes
    .slice(0, 2)
    .map((code, index) => {
      const configured = brandQuickTags.find((tag) => tag.code === code);
      const label = configured?.label?.trim() || code;
      return {
        key: `${code}-${index}`,
        label: label.startsWith("#") ? label : `#${label}`,
      };
    });
  const selectedSeriesTitle = form.seriesMode === "new"
    ? form.seriesTitle
    : series.find((item) => item.id === form.seriesId)?.title || "";
  const requestedIssueNo = parseRequestedIssueNo(form.issueNo);
  const generatedTitle = previewIssueTitle(requestedIssueNo, selectedSeriesTitle);
  const suggestedTitle = selectedSeriesTitle.trim() && (requestedIssueNo !== null && Number.isFinite(requestedIssueNo)
    ? generatedTitle
    : selectedSeriesTitle.trim());
  const selectedActivityType = series.find((item) => item.id === form.seriesId)?.activity_type;
  const questionnaireDisabled = submitting || uncertain || committedStage >= 2 || questionnaireDefaultsLoading;
  const inheritsSeriesQuestionnaire = form.seriesMode === "existing" && form.questionnaireUseSeries;
  const questionnairePrivacyRequired = form.questionnaireFields.length > 0;
  const instanceFieldsDisabled = submitting || uncertain || seriesWriteBlocked || committedStage >= 2;
  const sessionFieldsDisabled = submitting || uncertain || sessionCommitted;
  const preview = <ActivityPreview data={{ seriesTitle: selectedSeriesTitle, title: form.instanceTitle, coverImageUrl: form.coverImageUrl,
    activityType: selectedActivityType, startAt: form.sessionStartAt, endAt: form.sessionEndAt,
    priceYuan: form.priceYuan, deliveryMode: form.deliveryMode, area: form.area,
    venueName: form.venueName, address: form.address, onlineMode: form.onlineMode,
    capacity: String(form.capacity), groupMinimum: String(form.groupMinimum) }}
    blocks={form.detailBlocks} leaders={form.leaders} previousReview={previousPreview}
    tags={previewTags.map((tag) => tag.label)} />;

  if (recoveryReady && (copyLoading || copyError)) {
    return (
      <div className="editor-page activity-editor-page">
        <div className="editor-form">
          <ActivityListBackLink className="back-link"><ArrowLeftIcon aria-hidden="true" /> 返回活动管理</ActivityListBackLink>
          {copyError ? (
            <div role="alert">
              <Alert theme="error" title="复制来源暂不可读取" message={
                <>
                  <p>{copyError.message}</p>
                  {copyError.retryable && (
                    <Button tag="button" type="button" variant="text" onClick={() => setCopyRevision(value => value + 1)}>
                      重新读取复制来源
                    </Button>
                  )}
                </>
              } />
            </div>
          ) : <div role="status"><Alert theme="info" message="正在读取复制来源…" /></div>}
        </div>
      </div>
    );
  }

  return (
    <>
    {checkingOwner && <p className="inline-message" role="status">正在核对登录状态，已保留当前输入，请稍候…</p>}
    {recoveryError && <div className="inline-message error" role="alert">
      <p>{recoveryError}</p>
      <Button tag="button" type="button" variant="outline" onClick={() => setRecoveryRevision(value => value + 1)}>重新核对登录状态</Button>
    </div>}
    <form className="editor-page activity-editor-page" data-validation-attempted={validationAttempted || undefined} onSubmit={submit} noValidate inert={checkingOwner || localDraftSaving || !recoveryReady} aria-busy={checkingOwner || localDraftSaving || undefined}>
      <div className="editor-form">
        <ActivityListBackLink className="back-link"><ArrowLeftIcon aria-hidden="true" /> 返回活动管理</ActivityListBackLink>
        <ActivityEditorNav groupJoinHref="#activity-registration-settings" />
        {form.copySource && (
          <Alert theme="info" title="复制为新一期" message={
            <>
              <p>{copyNotice || "已恢复本次复制的设置。"}</p>
              <p>请填写新场次时间，按需重新选择往期精彩。</p>
              {!sessionCommitted && !uncertain && (
                <Button tag="a" href="#activity-schedule" variant="text">去填写场次时间</Button>
              )}
            </>
          } />
        )}
        {localDraftError && <p className="inline-message error" role="alert">{localDraftError}</p>}
        {localDraftSaved && (
          <div className="inline-message" role="status">
            {edited ? "已有暂存，这次的新改动尚未保存。" : "已暂存到当前标签页。完整后可保存为后台活动草稿。"}
            <Button tag="button" type="button" variant="text" disabled={Boolean(writeBlockReason) || uncertain}
              onClick={() => void updateLocalDraft(false)}>移除本地暂存</Button>
          </div>
        )}
        {(error || validationIssues.length > 0) && (
          <div id="activity-create-error" className="activity-validation-summary" role="alert" tabIndex={-1}>
            <Alert theme="error" title={validationIssues.length > 0 ? "请检查以下项目" : undefined}
              message={
                <>
                  {error && <p>{error}</p>}
                  {validationIssues.length > 0 && (
                    <ul>
                      {validationIssues.map((issue) => (
                        <li key={`${issue.section}:${issue.message}`}>
                          <Button tag="button" type="button" variant="text" onClick={() => focusIssue(issue)}>{issue.message}</Button>
                        </li>
                      ))}
                    </ul>
                  )}
                  {validationIssues.length > 0 && committedStage === 0 && !uncertain && !localDraftError && (
                    <Button tag="button" type="button" variant="text" disabled={Boolean(writeBlockReason)}
                      onClick={() => void updateLocalDraft(true)}>在本标签页暂存</Button>
                  )}
                </>
              } />
          </div>
        )}

        <section className="activity-editor-section" id="activity-basic">
          <div className="form-title"><h2>基础信息</h2></div>
        <fieldset className="editor-fieldset" disabled={submitting || uncertain || seriesWriteBlocked || committedStage >= 1}>
        <section className="form-section">
          <div className="form-title"><h3>所属活动系列</h3></div>
          <div className="field-grid single-top">
            {form.seriesMode === "existing" ? (
              <label className="full">活动系列 <RequiredMark />
                <ActivitySelect label="活动系列" field="seriesId" value={form.seriesId}
                  onChange={(value) => update("seriesId", value)} required filterable
                  disabled={checkingOwner || localDraftSaving || !recoveryReady || submitting || uncertain || seriesWriteBlocked || committedStage >= 1 || Boolean(form.copySource)}
                  options={[{ value: "", label: "请选择活动系列" }, ...series.map((item) => ({ value: item.id, label: item.title }))]} />
              </label>
            ) : <label className="full">系列名称 <RequiredMark /><ActivityEditorInput field="seriesTitle" value={form.seriesTitle} onChange={(value) => update("seriesTitle", value)} maxLength={200} placeholder="例如：天津 AI 圆桌派" required /></label>}
          </div>
          {form.seriesMode === "existing" && series.find(item => item.id === form.seriesId)?.home_visible === false &&
            <p className="inline-message">这个系列已关闭首页展示。活动发布后仍不会出现在首页；保存后可在活动工作区的“小程序首页展示”中开启。</p>}
        </section>
        </fieldset>
        <InlineSeriesCreator disabled={submitting || uncertain || committedStage > 0 || !!form.copySource}
          onBlockedChange={setSeriesWriteBlocked} onBeforeSubmit={() => {
            try { persistRecovery(committedStage); return true; }
            catch (reason) { blockRecovery(reason); return false; }
          }}
          onCreated={created => {
            preserveNewSeriesQuestionnaire.current = true;
            setSeries(current => [created, ...current.filter(item => item.id !== created.id)]);
            changeForm(current => ({...current,seriesMode:"existing",seriesId:created.id,seriesTitle:""}));
            try { clearRecovery(); }
            catch (reason) { blockRecovery(reason); }
          }}/>

        <fieldset className="editor-fieldset" disabled={instanceFieldsDisabled}>
        <section className="form-section">
          <div className="form-title"><h3>活动名称与封面</h3></div>
          <div className="field-grid">
            <label>期次编号（可选）<ActivityEditorInput inputMode="numeric" pattern="[0-9]*" field="issueNo" value={form.issueNo} onChange={(value) => update("issueNo", value)} placeholder="留空自动分配" /></label>
            <label className="full">活动名称 <RequiredMark /><ActivityEditorInput field="instanceTitle" value={form.instanceTitle} onChange={(value) => update("instanceTitle", value)} maxLength={200} placeholder={generatedTitle} required /></label>
            {!form.instanceTitle.trim() && suggestedTitle && (
              <div className="full">
                <Button tag="button" type="button" variant="text" onClick={() => update("instanceTitle", [...suggestedTitle].slice(0, 200).join(""))}>
                  使用建议名称
                </Button>
                <small>{suggestedTitle}</small>
              </div>
            )}
            <ActivityCoverField value={form.coverImageUrl} uploading={uploadingCover} inputRef={coverFileInput}
              disabled={!recoveryReady || instanceFieldsDisabled}
              error={coverError} onFile={(file) => void uploadCoverImage(file)} onRemove={() => { update("coverImageUrl", ""); setCoverError(""); }} />
            <label>活动类型（由系列带出）<ActivityEditorInput value={selectedActivityType ? activityTypeLabels[selectedActivityType] || "类型名称暂未读取" : "请先选择已配置类型的系列"} readOnly /></label>
            <div className="full">
              <div className="activity-field-heading">
                <b>活动标签</b>
                <Button tag="button" type="button" variant="text" disabled={tagsLoading || instanceFieldsDisabled}
                  onClick={() => setTagsRevision(value => value + 1)}>{tagsLoading ? "正在读取标签…" : "刷新标签配置"}</Button>
              </div>
              {tagsError && <p className="inline-message error" role="alert">标签配置读取失败：{tagsError}。已选标签和其他输入已保留，可刷新重试。</p>}
              <div className="quick-tag-picker" role="group" aria-label="已发布活动标签">
                {brandQuickTags.map((tag) => {
                  const checked = selectedTagCodes.includes(tag.code);
                  return <Button key={tag.code} tag="button" type="button" shape="round" size="small"
                    theme={checked ? "primary" : "default"} variant={checked ? "base" : "outline"}
                    aria-pressed={checked} disabled={instanceFieldsDisabled} onClick={() => toggleQuickTag(tag.code)}>
                    #{tag.label}
                  </Button>;
                })}
                {unmatchedTagCodes.map((code) => (
                  <Button key={code} tag="button" type="button" variant="outline" size="small"
                    disabled={instanceFieldsDisabled} onClick={() => toggleQuickTag(code)}>移除未匹配标签 {code}</Button>
                ))}
              </div>
              {!tagsLoading && !tagsError && !brandQuickTags.length && <p>暂无可选标签，请先在首页配置中发布标签，再刷新。</p>}
              <details className="activity-tag-details">
                <summary>高级：标签编码</summary>
                <label>活动标签编码
                  <ActivityEditorInput field="quickTags" value={form.quickTags} disabled={instanceFieldsDisabled}
                    onChange={value => update("quickTags", value)} placeholder="多个编码用逗号分隔" />
                </label>
              </details>
            </div>

          </div>
        </section>
        </fieldset>

        <fieldset className="editor-fieldset" disabled={sessionFieldsDisabled}>
        <section className="form-section activity-editor-section" id="activity-schedule">
          <div className="form-title"><div><h3>时间、报名与地点</h3><p>时间均为北京时间。</p></div></div>
          <div className="field-grid">
            {form.copySource && (
              <label className="full">首场次名称（可选）
                <ActivityEditorInput field="sessionTitle" label="首场次名称（可选）" value={form.sessionTitle}
                  maxLength={200} placeholder="留空使用活动名称" onChange={(value) => update("sessionTitle", value)} />
              </label>
            )}
            <ActivityDateTimeField label="报名开始" field="registrationStartAt" invalid={timingField === "registrationStartAt"} value={form.registrationStartAt}
              disabled={submitting || uncertain || sessionCommitted} onChange={value => update("registrationStartAt", value)} required />
            <ActivityDateTimeField label="报名截止" field="registrationEndAt" invalid={timingField === "registrationEndAt"} value={form.registrationEndAt}
              disabled={submitting || uncertain || sessionCommitted} onChange={value => update("registrationEndAt", value)} required />
            <ActivityDateTimeField label="活动开始" field="sessionStartAt" invalid={timingField === "sessionStartAt"} value={form.sessionStartAt}
              disabled={submitting || uncertain || sessionCommitted} onChange={value => update("sessionStartAt", value)} required />
            <ActivityDateTimeField label="活动结束" field="sessionEndAt" invalid={timingField === "sessionEndAt"} value={form.sessionEndAt}
              disabled={submitting || uncertain || sessionCommitted} onChange={value => update("sessionEndAt", value)} required />
            <div className="full activity-timing-actions">
              <Button tag="button" type="button" variant="outline" onClick={() => {
                const suggested = suggestRegistrationTimes(form);
                if (suggested.error) { setError(suggested.error); return; }
                changeForm(current => ({...current,...suggested.patch})); setError("");
              }}>补齐报名时间</Button>
              <small>设置活动开始时间后，可补齐空白报名时间。</small>
            </div>
            {timingField && !timingField.startsWith("additional-") && <p className="inline-message error full" role="status">{error}</p>}
            <label>容量 <RequiredMark /><ActivityEditorInput type="number" min={2} max={maxPostgresInteger} field="capacity" value={Number.isNaN(form.capacity) ? "" : String(form.capacity)} onChange={(value) => update("capacity", value === "" ? Number.NaN : Number(value))} required /></label>
            <label>成团人数 <RequiredMark /><ActivityEditorInput type="number" min={1} max={Math.min(maxPostgresInteger, form.capacity)} field="groupMinimum" value={Number.isNaN(form.groupMinimum) ? "" : String(form.groupMinimum)} onChange={(value) => update("groupMinimum", value === "" ? Number.NaN : Number(value))} required /></label>
            <label>余量提醒 <RequiredMark /><ActivityEditorInput type="number" min={1} max={Math.min(maxPostgresInteger, Math.max(1, form.capacity - 1))} field="lowStockThreshold" value={Number.isNaN(form.lowStockThreshold) ? "" : String(form.lowStockThreshold)} onChange={(value) => update("lowStockThreshold", value === "" ? Number.NaN : Number(value))} required /></label>
            <label>价格（元） <RequiredMark /><ActivityEditorInput inputMode="decimal" field="priceYuan" value={form.priceYuan} onChange={(value) => update("priceYuan", value)} pattern="^\d+(\.\d{1,2})?$" required /></label>
            <ActivityDeliveryMode value={form.deliveryMode} onChange={(value) => update("deliveryMode", value)}
              disabled={submitting || uncertain || sessionCommitted} />
            {form.deliveryMode === "offline" ? <>
              <ActivityVenueFields draft={form} onChange={(patch) => changeForm((current) => ({ ...current, ...patch }))}
                seriesId={form.seriesMode === "existing" ? form.seriesId : ""} disabled={!recoveryReady || checkingOwner || localDraftSaving || submitting || uncertain || sessionCommitted} />
            </> : <>
              <label>参与方式说明 <RequiredMark /><ActivityEditorInput field="onlineMode" value={form.onlineMode} onChange={(value) => update("onlineMode", value)} maxLength={80} required /></label>
              <ActivityEditorCheckbox full field="onlineCompliant" checked={form.onlineCompliant} required
                disabled={sessionFieldsDisabled} onChange={(checked) => update("onlineCompliant", checked)}>
                已确认线上参与方式符合发布要求
              </ActivityEditorCheckbox>
            </>}
          </div>
        </section>
        </fieldset>
        {form.additionalSessions.map((session, index) => (
          <fieldset className="editor-fieldset" key={`copy-session-${index}`}
            disabled={submitting || uncertain || index < additionalSessionCommittedCount}>
            <section className="form-section" id={`activity-copy-session-${index}`}>
              <div className="form-title"><div>
                <h2>第 {index + 2} 个场次</h2>
                <p>已带入原场次设置，请重新填写时间。</p>
              </div></div>
              {committedStage === 0 && <Button tag="button" type="button" variant="outline" icon={<DeleteIcon aria-hidden="true" />} onClick={() => removeAdditionalSession(index)}>不复制此场次</Button>}
              <div className="field-grid">
                <label className="full">场次名称 <RequiredMark />
                  <ActivityEditorInput field={`additional-${index}-sessionTitle`}
                    invalid={timingField === `additional-${index}-sessionTitle`}
                    value={session.sessionTitle} maxLength={200}
                    onChange={(value) => updateAdditionalSession(index, { sessionTitle: value })} required />
                </label>
                <ActivityDateTimeField label="报名开始" field={`additional-${index}-registrationStartAt`} invalid={timingField === `additional-${index}-registrationStartAt`} value={session.registrationStartAt}
              disabled={submitting || uncertain || index < additionalSessionCommittedCount} onChange={value => updateAdditionalSession(index, { registrationStartAt: value })} required />
                <ActivityDateTimeField label="报名截止" field={`additional-${index}-registrationEndAt`} invalid={timingField === `additional-${index}-registrationEndAt`} value={session.registrationEndAt}
              disabled={submitting || uncertain || index < additionalSessionCommittedCount} onChange={value => updateAdditionalSession(index, { registrationEndAt: value })} required />
                <ActivityDateTimeField label="活动开始" field={`additional-${index}-sessionStartAt`} invalid={timingField === `additional-${index}-sessionStartAt`} value={session.sessionStartAt}
              disabled={submitting || uncertain || index < additionalSessionCommittedCount} onChange={value => updateAdditionalSession(index, { sessionStartAt: value })} required />
                <ActivityDateTimeField label="活动结束" field={`additional-${index}-sessionEndAt`} invalid={timingField === `additional-${index}-sessionEndAt`} value={session.sessionEndAt}
              disabled={submitting || uncertain || index < additionalSessionCommittedCount} onChange={value => updateAdditionalSession(index, { sessionEndAt: value })} required />
                {(!session.registrationStartAt || !session.registrationEndAt) && (
                  <div className="full">
                    <Button tag="button" type="button" variant="text" onClick={() => {
                      const suggestion = suggestRegistrationTimes(session);
                      if (suggestion.error) { setError(suggestion.error); return; }
                      if (suggestion.patch) updateAdditionalSession(index, suggestion.patch);
                    }}>补齐本场报名时间</Button>
                  </div>
                )}
                <label>容量 <RequiredMark /><ActivityEditorInput type="number" min={2} max={maxPostgresInteger} field="capacity" value={Number.isNaN(session.capacity) ? "" : String(session.capacity)} onChange={(value) => updateAdditionalSession(index, { capacity: value === "" ? Number.NaN : Number(value) })} required /></label>
                <label>成团人数 <RequiredMark /><ActivityEditorInput type="number" min={1} max={session.capacity} field="groupMinimum" value={Number.isNaN(session.groupMinimum) ? "" : String(session.groupMinimum)} onChange={(value) => updateAdditionalSession(index, { groupMinimum: value === "" ? Number.NaN : Number(value) })} required /></label>
                <label>余量提醒 <RequiredMark /><ActivityEditorInput type="number" min={1} max={Math.max(1, session.capacity - 1)} field="lowStockThreshold" value={Number.isNaN(session.lowStockThreshold) ? "" : String(session.lowStockThreshold)} onChange={(value) => updateAdditionalSession(index, { lowStockThreshold: value === "" ? Number.NaN : Number(value) })} required /></label>
                <label>价格（元） <RequiredMark /><ActivityEditorInput inputMode="decimal" field="priceYuan" value={session.priceYuan} onChange={(value) => updateAdditionalSession(index, { priceYuan: value })} pattern="^\d+(\.\d{1,2})?$" required /></label>
                <ActivityDeliveryMode value={session.deliveryMode} onChange={(value) => updateAdditionalSession(index, { deliveryMode: value })}
                  disabled={submitting || uncertain || index < additionalSessionCommittedCount} />
                {session.deliveryMode === "offline" ? <>
                  <ActivityVenueFields draft={session} onChange={(patch) => updateAdditionalSession(index, patch)}
                    seriesId={form.seriesMode === "existing" ? form.seriesId : ""} disabled={!recoveryReady || checkingOwner || localDraftSaving || submitting || uncertain || index < additionalSessionCommittedCount} />
                </> : <>
                  <label>参与方式说明 <RequiredMark /><ActivityEditorInput field="onlineMode" value={session.onlineMode} maxLength={80} onChange={(value) => updateAdditionalSession(index, { onlineMode: value })} required /></label>
                  <ActivityEditorCheckbox full field="onlineCompliant" checked={session.onlineCompliant} required
                    disabled={submitting || uncertain || index < additionalSessionCommittedCount}
                    onChange={(onlineCompliant) => updateAdditionalSession(index, { onlineCompliant })}>
                    已确认线上参与方式符合发布要求
                  </ActivityEditorCheckbox>
                </>}
              </div>
            </section>
          </fieldset>
        ))}
        </section>

        <fieldset className="editor-fieldset" disabled={submitting || uncertain || seriesWriteBlocked || committedStage >= 2 || uploadingGroup}>
          <section className="form-section activity-editor-section" id="activity-details">
            <div className="form-title"><div><h2>活动详情</h2><p>按展示顺序添加标题、文字、图片或链接。</p></div></div>
            <div className="field-grid">
            <div className="full">
              <DetailBlocksEditor
                blocks={form.detailBlocks}
                coverImageUrl={form.coverImageUrl}
                onChange={(blocks) => update("detailBlocks", blocks)}
                onBusyChange={setUploadingDetails}
                disabled={submitting}
                uploadImage={uploadOwnedActivityImage}
                onError={setError}
              />
            </div>
            </div>
          </section>
        <section className="form-section activity-editor-section" id="activity-leaders"><div className="form-title"><div><h2>本场领队</h2><p>从已有用户选择领队，填写本场身份、标签和说明。</p></div></div><LeaderListEditor items={form.leaders} disabled={submitting || uncertain || committedStage>=2} onChange={leaders=>update("leaders",leaders)} /></section>
        <section className="form-section activity-editor-section" id="activity-previous"><div className="form-title"><div><h2>往期精彩</h2><p>选择已发布的回顾，图片随资料更新。</p></div></div><PreviousReviewSelector key={`${form.seriesMode}-${form.seriesId}`} seriesId={form.seriesMode==="existing"?form.seriesId:""} selectedId={form.previousReviewId} disabled={!recoveryReady || checkingOwner || localDraftSaving || submitting || uncertain || seriesWriteBlocked || committedStage>=2 || uploadingGroup} onChange={id=>update("previousReviewId",id)} onPreview={setPreviousPreview}/></section>
        </fieldset>

        <fieldset className="editor-fieldset" disabled={questionnaireDisabled}>
        <section className="form-section activity-editor-section" id="activity-questionnaire">
          <div className="form-title"><div><h2>报名问卷</h2><p>昵称和手机号由平台统一收集，报名时必填。</p></div></div>
          {form.seriesMode === "existing" && form.seriesId && (
            <div className="activity-field-heading">
              <b>系列问卷配置</b>
              <Button tag="button" type="button" variant="text" disabled={questionnaireDisabled}
                onClick={retryQuestionnaireDefaults}>
                {questionnaireDefaultsLoading ? "正在读取系列问卷…" : "重新读取系列问卷"}
              </Button>
            </div>
          )}
          {questionnaireDefaultsError&&<div className="inline-message error" role="alert">系列问卷读取失败：{questionnaireDefaultsError}。当前输入已保留，请重新读取后继续保存。</div>}
          <div className="activity-create-questionnaire-options">
            {form.seriesMode === "existing" && (
              <ActivityEditorCheckbox checked={form.questionnaireUseSeries} disabled={questionnaireDisabled}
                onChange={(checked) => {
                  update("questionnaireUseSeries", checked);
                  if (checked) setQuestionnaireDefaultsRevision((value) => value + 1);
                }}>沿用系列问卷配置</ActivityEditorCheckbox>
            )}
            <ActivityEditorCheckbox checked={form.questionnaireEnabled} disabled={questionnaireDisabled}
              onChange={(questionnaireEnabled) => changeQuestionnaire((current) => ({
                ...current, questionnaireEnabled, questionnaireUseSeries: false,
              }))}>启用报名问卷</ActivityEditorCheckbox>
            <label>
              问卷适用范围
              <ActivitySelect label="问卷适用范围" value={form.questionnaireScope} disabled={questionnaireDisabled}
                options={[{ value: "series", label: "本系列" }, { value: "instance", label: "仅本场" }]}
                onChange={(scope) => {
                  if (scope !== "series" && scope !== "instance") return;
                  changeQuestionnaire((current) => ({
                    ...current, questionnaireScope: scope, questionnaireUseSeries: false,
                  }));
                }} />
            </label>
          </div>
          <p className="brand-hero-hint">选择「本系列」可在后续期数复用，修改题目后需重新填写。</p>
          {form.seriesMode === "existing" && form.questionnaireUseSeries && <p className="brand-hero-hint">当前沿用系列问卷。若要修改下方内容，请先取消“沿用系列问卷配置”。</p>}
          <fieldset className="editor-fieldset" disabled={inheritsSeriesQuestionnaire}>
          <div className="field-grid">
            <label className="full">
              信息用途说明 {questionnairePrivacyRequired && <RequiredMark />}
              <ActivityEditorInput value={form.questionnairePrivacyPurpose} maxLength={500}
                disabled={questionnaireDisabled || inheritsSeriesQuestionnaire} required={questionnairePrivacyRequired}
                placeholder="用于本次活动报名与现场组织" onChange={(value) => update("questionnairePrivacyPurpose", value)} />
            </label>
            <label className="full">
              隐私政策版本 {questionnairePrivacyRequired && <RequiredMark />}
              <ActivityEditorInput value={form.questionnairePrivacyPolicyVersion} maxLength={100}
                disabled={questionnaireDisabled || inheritsSeriesQuestionnaire} required={questionnairePrivacyRequired}
                placeholder="例如 privacy-v1（需与当前公开政策版本一致）" onChange={(value) => update("questionnairePrivacyPolicyVersion", value)} />
            </label>
          </div>
          <QuestionnaireFieldsEditor
            validationAttempted={validationAttempted}
            disabled={questionnaireDisabled || inheritsSeriesQuestionnaire}
            fields={form.questionnaireFields}
            onChange={(fields) => changeQuestionnaire((current) => ({
              ...current, questionnaireFields: fields, questionnaireUseSeries: false,
            }))}
            onTemplate={(purpose, privacy) => changeQuestionnaire((current) => ({
              ...current, questionnairePrivacyPurpose: purpose,
              questionnairePrivacyPolicyVersion: privacy, questionnaireUseSeries: false,
            }))}
          />
          </fieldset>
        </section>
        </fieldset>

        <fieldset className="editor-fieldset" disabled={submitting || uncertain || committedStage >= 2}>
          <section className="form-section activity-editor-section" id="activity-registration-settings">
            <div className="form-title"><h2>报名须知与报名成功</h2></div>
            <RegistrationSettingsFields value={form.registrationSettings || initialRegistrationSettings} image={form.groupJoinImageUrl || ""}
              disabled={submitting || uncertain || committedStage >= 2 || uploadingDetails}
              onChange={value => update("registrationSettings", value)} onImage={image => update("groupJoinImageUrl", image)}
              onBusyChange={setUploadingGroup} onError={setError}
              uploadImage={async file => {const identity = await checkedIdentity(); const url = await uploadActivityImage(file, { "X-Xiangwan-CSRF-Token": identity.csrf }); await checkedIdentity();return url;}} />
          </section>
        </fieldset>

      </div>

      <aside className="editor-side-column">
        {preview}
        <section className="activity-publish-guide" aria-label="发布要求">
          <Alert theme="info" title="发布要求"
            message="系统会检查活动、场次及关联的标签、问卷、人物和资料。发布活动会先保存草稿，再请你确认。" />
        </section>
      </aside>
      <div className="editor-actions activity-create-actions">
        {(error || validationIssues.length > 0 || writeBlockReason) && (
          <div className="activity-action-feedback" role="status">
            <span>{error ? `暂时无法保存：${error}` : validationIssues.length === 1 ? validationIssues[0].message : validationIssues.length > 1 ? `还有 ${validationIssues.length} 项需要检查` : writeBlockReason}</span>
            {(error || validationIssues.length > 0) && <Button tag="button" type="button" variant="text" onClick={() => {
              const alert = document.getElementById("activity-create-error");
              alert?.focus();
              alert?.scrollIntoView({ block: "center", behavior: "smooth" });
            }}>查看问题</Button>}
            {questionnaireDefaultsError && (
              <Button tag="button" type="button" variant="text" disabled={questionnaireDisabled}
                onClick={retryQuestionnaireDefaults}>重试读取问卷</Button>
            )}
          </div>
        )}
        <ActivityListBackLink className="secondary-button">{uncertain || committedStage > 0 && committedStage < 3 ? "退出并保留恢复记录" : "取消"}</ActivityListBackLink>
        <Button tag="button" type="submit" value="draft" variant="outline" disabled={Boolean(writeBlockReason)}>
          {submitting ? "正在保存…" : uncertain ? "确认未知结果并重试" : "保存活动草稿"}
        </Button>
        <Button tag="button" type="button" variant="outline" disabled={submitting || uploadingCover || uploadingDetails || uploadingGroup} onClick={() => setPreviewOpen(true)}>预览</Button>
        <Button tag="button" type="submit" value="publish" theme="primary" icon={<SendIcon aria-hidden="true" />} disabled={uncertain || Boolean(writeBlockReason)}>发布活动</Button>
      </div>
      {previewOpen && <AdminDialog title="活动预览" onClose={() => setPreviewOpen(false)}>
        <p className="brand-hero-hint">当前填写内容的预览，尚未保存或发布。</p>
        {preview}
        <div className="admin-dialog-actions"><Button type="button" theme="primary" onClick={() => setPreviewOpen(false)}>继续编辑</Button></div>
      </AdminDialog>}
    </form>
    </>
  );
}
