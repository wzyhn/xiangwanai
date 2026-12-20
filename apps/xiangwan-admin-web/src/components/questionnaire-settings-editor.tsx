"use client";
import { OwnedRecoveryStatus } from "@/components/owned-recovery-status";
import { requestJSON } from "@/lib/request";
import { useOwnedRecovery } from "@/components/use-owned-recovery";
import { useEditorLeaveGuard, requestDiscardChanges } from "./use-editor-leave-guard";
import { useEffect, useRef, useState } from "react";
import { Alert, Button, Checkbox } from "tdesign-react";
import {
  api,
  ApiError,
  ownedDefinitiveFailure as definitiveFailure,
  displayError,
  operationKey,
} from "@/lib/api";
import { validateQuestionnaireConfig } from "@/lib/questionnaire-config";
import {
  validateQuestionnaireSettings,
  questionnaireDraftFields,
  questionnaireFieldPayload,
} from "@/lib/scoped-questionnaire";
import type { CustomQuestionnaireField, QuestionnaireSettings } from "@/lib/scoped-questionnaire";
import { ActivityEditorInput } from "./activity-editor-input";
import { ActivitySelect } from "./activity-select";
import { QuestionnaireFieldsEditor } from "./questionnaire-fields-editor";
type Body = {
  expected_version: number;
  expected_series_version: number;
  enabled: boolean;
  scope: "series" | "instance";
  privacy_purpose: string;
  privacy_policy_version: string;
  fields: ReturnType<typeof questionnaireFieldPayload>;
};
type Pending = { operation: string; body: Body };
const defaultPurpose = "用于活动报名与现场组织";

function snapshot({
  enabled,
  scope,
  purpose,
  privacy,
  fields,
}: {
  enabled: boolean;
  scope: "series" | "instance";
  purpose: string;
  privacy: string;
  fields: ReturnType<typeof questionnaireFieldPayload>;
}) {
  return JSON.stringify({
    enabled,
    scope,
    fields,
    purpose: fields.length ? purpose.trim() : "",
    privacy: fields.length ? privacy.trim() : "",
  });
}
export function QuestionnaireSettingsEditor({
  instanceId,
  disabled,
  onEditingChange,
}: {
  instanceId: string;
  disabled: boolean;
  onEditingChange: (editing: boolean) => void;
}) {
  const [state, setState] = useState<QuestionnaireSettings | null>(null),
    [fields, setFields] = useState<CustomQuestionnaireField[]>([]),
    [enabled, setEnabled] = useState(false),
    [scope, setScope] = useState<"series" | "instance">("instance"),
    [purpose, setPurpose] = useState(defaultPurpose),
    [privacy, setPrivacy] = useState(""),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState(""),
    [editing, setEditing] = useState(false),
    [pending, setPending] = useState<Pending | null>(null),
    [needsReload, setNeedsReload] = useState(false);
  const [validationAttempted, setValidationAttempted] = useState(false);
  const payload = questionnaireFieldPayload(fields);
  const dirty =
    editing &&
    state !== null &&
    snapshot({ enabled, scope, purpose, privacy, fields: payload }) !==
      snapshot({
        enabled: state.enabled,
        scope: state.scope,
        purpose: state.questionnaire.privacy_purpose || defaultPurpose,
        privacy: state.questionnaire.privacy_policy_version || "",
        fields: questionnaireFieldPayload(questionnaireDraftFields(state.questionnaire)),
      });
  const canSubmit = pending !== null || dirty || state?.version === 0;
  const validationMessage =
    validationAttempted && !pending
      ? validateQuestionnaireConfig({
          privacyPurpose: purpose,
          privacyPolicyVersion: privacy,
          fields,
        }) || (enabled && !fields.length ? "启用问卷时请至少添加一个问题" : "")
      : "";
  useEditorLeaveGuard({ dirty, pending: !!pending, busy });
  const key = `xiangwan-admin:questionnaire:${instanceId}:v1`;
  const recovery = useOwnedRecovery(key);
  const fieldsDisabled = !recovery.ready || disabled || busy || !!pending || needsReload;
  const mounted = useRef(true);
  const feedback = useRef<HTMLDivElement | null>(null);
  const callbacks = useRef(onEditingChange);
  useEffect(() => {
    callbacks.current = onEditingChange;
  });
  function apply(v: QuestionnaireSettings) {
    validateQuestionnaireSettings(v);
    setState(v);
    setEnabled(v.enabled);
    setScope(v.scope);
    setPurpose(v.questionnaire.privacy_purpose || defaultPurpose);
    setPrivacy(v.questionnaire.privacy_policy_version || "");
    setFields(questionnaireDraftFields(v.questionnaire));
  }
  async function reload() {
    setBusy(true);
    try {
      const v = await recovery.request<QuestionnaireSettings>(
        `/instances/${instanceId}/questionnaire-settings`,
      );
      validateQuestionnaireSettings(v);
      if (mounted.current) {
        if (editing) setState(v);
        else apply(v);
        setNeedsReload(false);
        setNotice(editing ? "已读取当前版本，保留你的编辑，请核对后保存。" : "");
      }
    } catch (e) {
      if (mounted.current) {
        setNeedsReload(true);
        setNotice(displayError(e));
      }
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  useEffect(() => {
    mounted.current = true;
    if (!recovery.ready) {
      setPending(null);
      setEditing(false);
      return;
    }
    let recoveredValue: Pending | null = null;
    void api<QuestionnaireSettings>(`/instances/${instanceId}/questionnaire-settings`)
      .then((v) => {
        if (mounted.current) {
          apply(v);
          if (recoveredValue) {
            const body = recoveredValue.body;
            setEnabled(body.enabled);
            setScope(body.scope);
            setPurpose(body.privacy_purpose);
            setPrivacy(body.privacy_policy_version);
            setFields(
              questionnaireDraftFields({
                configured: true,
                fields: body.fields.map((f) => ({ ...f, field_id: f.code })),
              }),
            );
          }
        }
      })
      .catch((e) => {
        if (mounted.current) {
          setNotice(displayError(e));
          setNeedsReload(true);
        }
      });
    try {
      const recovered = JSON.parse(recovery.raw || "null") as Pending | null;
      if (
        recovered &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
          recovered.operation,
        ) &&
        Array.isArray(recovered.body?.fields) &&
        Number.isSafeInteger(recovered.body.expected_version)
      ) {
        recoveredValue = recovered;
        setPending(recovered);
        setEditing(true);
        callbacks.current(true);
        setNotice("上次问卷保存结果未知，请使用原操作重试。");
      } else if (recovery.raw) {
        recovery.block();
      }
    } catch {
      /* Keep unreadable records without adopting them. */ recovery.block();
      setNeedsReload(true);
    }
    return () => {
      mounted.current = false;
    };
  }, [instanceId, key, recovery]);
  useEffect(() => {
    let active = true;
    if (!privacy && editing)
      void requestJSON<{ data?: { published_versions?: { kind: string; version: string }[] } }>(
        "/api/v1/xiangwan/public-policies",
        { cache: "no-store" },
      )
        .then((v) => {
          const version = v.data?.published_versions?.find(
            (p: { kind: string }) => p.kind === "privacy",
          )?.version;
          if (active && mounted.current && version) setPrivacy(version);
        })
        .catch(() => {});
    return () => {
      active = false;
    };
  }, [privacy, editing]);
  async function save() {
    if (!recovery.ready || disabled || busy || !state || needsReload || !canSubmit) return;
    const problem = validateQuestionnaireConfig({
      privacyPurpose: purpose,
      privacyPolicyVersion: privacy,
      fields,
    });
    if (!pending && (problem || (enabled && !fields.length))) {
      setNotice("");
      setValidationAttempted(true);
      requestAnimationFrame(() => feedback.current?.focus());
      return;
    }
    const request = pending || {
      operation: operationKey(),
      body: {
        expected_version: state.version,
        expected_series_version: state.series_version,
        enabled,
        scope,
        privacy_purpose: purpose.trim(),
        privacy_policy_version: privacy.trim(),
        fields: payload,
      },
    };
    try {
      recovery.write(JSON.stringify(request));
    } catch {
      setNotice("无法保存恢复记录，尚未提交。请允许本会话存储后重试。");
      return;
    }
    setPending(request);
    setBusy(true);
    setNotice("");
    let confirmed = false;
    try {
      const v = await recovery.request<QuestionnaireSettings>(
        `/instances/${instanceId}/questionnaire-settings`,
        {
          method: "PUT",
          headers: await recovery.headers(request.operation),
          body: JSON.stringify(request.body),
        },
      );
      confirmed = true;
      if (!recovery.clear(JSON.stringify(request))) {
        setNotice("操作结果已返回，但恢复记录尚未清理。请核对原操作并重试；当前输入已保留。");
        return;
      }
      setPending(null);
      apply(v);
      setValidationAttempted(false);
      setEditing(false);
      onEditingChange(false);
      setNotice("报名问卷已保存。");
    } catch (e) {
      if (confirmed) {
        setNeedsReload(true);
        setNotice("已保存，页面同步失败，请重新读取核对。");
      } else if (definitiveFailure(e)) {
        if (!recovery.clear(JSON.stringify(request))) {
          setNotice("操作结果已返回，但恢复记录尚未清理。请核对原操作并重试；当前输入已保留。");
          return;
        }
        setPending(null);
        if (e instanceof ApiError && e.status === 409) setNeedsReload(true);
        setNotice(displayError(e));
      } else setNotice("保存结果未知。题目已保留，请用原操作重试。");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel activity-editor-section" id="activity-questionnaire">
      <div className="panel-head">
        <div>
          <h2>报名问卷</h2>
          <p>按系列复用，或只为本场设置。题目变更后需重新填写。</p>
        </div>
        {!editing && (
          <Button
            tag="button"
            variant="outline"
            disabled={!recovery.ready || disabled || busy || !state || needsReload}
            onClick={() => {
              setNotice("");
              setValidationAttempted(false);
              setEditing(true);
              onEditingChange(true);
            }}
          >
            编辑问卷
          </Button>
        )}
      </div>
      <div style={{ padding: "18px 22px" }}>
        <OwnedRecoveryStatus recovery={recovery} />
        {!editing && notice && (
          <div role="status">
            <Alert theme={needsReload ? "error" : "info"} message={notice} />
          </div>
        )}
        {!editing && needsReload && (
          <Button tag="button" variant="outline" disabled={busy} onClick={() => void reload()}>
            重新读取问卷
          </Button>
        )}
        {state && !editing && (
          <>
            <p>
              {state.enabled ? "已启用" : "已停用"} ·{" "}
              {state.scope === "series" ? "本系列" : "仅本场"} · {state.questionnaire.fields.length}{" "}
              个问题
            </p>
            {state.questionnaire.fields.map((f) => (
              <p key={f.field_id}>
                {f.label}
                {f.required ? "（必填）" : "（选填）"}
              </p>
            ))}
          </>
        )}
        {editing && (
          <>
            <fieldset
              className="questionnaire-settings-fields"
              disabled={fieldsDisabled}
            >
              <Checkbox checked={enabled} onChange={setEnabled}>
                启用报名问卷
              </Checkbox>
              <div className="field-grid">
                <div className="field-group">
                  <span className="field-label">适用范围</span>
                  <ActivitySelect
                    label="适用范围"
                    value={scope}
                    disabled={fieldsDisabled}
                    options={[
                      { value: "series", label: "本系列" },
                      { value: "instance", label: "仅本场" },
                    ]}
                    onChange={(value) => {
                      if (value === "series" || value === "instance") setScope(value);
                    }}
                  />
                </div>
                <label className="field-group">
                  <span className="field-label">信息用途说明</span>
                  <ActivityEditorInput
                    label="信息用途说明"
                    value={purpose}
                    onChange={setPurpose}
                    maxLength={500}
                  />
                </label>
                <label className="field-group">
                  <span className="field-label">隐私政策版本</span>
                  <ActivityEditorInput
                    label="隐私政策版本"
                    value={privacy}
                    onChange={setPrivacy}
                    maxLength={100}
                  />
                </label>
              </div>
              <p>本系列配置同步到采用系列问卷的各期。单独配置的场次保留自己的问卷。</p>
              <QuestionnaireFieldsEditor
                fields={fields}
                onChange={setFields}
                validationAttempted={validationAttempted}
                disabled={fieldsDisabled}
                onTemplate={(purpose, privacy) => {
                  setPurpose(purpose);
                  setPrivacy(privacy);
                }}
              />
            </fieldset>
            {validationMessage && (
              <div
                className="questionnaire-settings-feedback"
                ref={feedback}
                tabIndex={-1}
                role="alert"
              >
                <Alert theme="error" message={validationMessage} />
              </div>
            )}
            {notice && (
              <div className="questionnaire-settings-feedback" role="status">
                <Alert theme={pending || needsReload ? "warning" : "info"} message={notice} />
              </div>
            )}
            <div className="form-actions">
              {needsReload && (
                <Button
                  tag="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void reload()}
                >
                  重新读取问卷
                </Button>
              )}
              <Button
                tag="button"
                theme="primary"
                loading={busy}
                disabled={
                  !recovery.ready || disabled || busy || !state || needsReload || !canSubmit
                }
                onClick={() => void save()}
              >
                {busy ? "保存中…" : pending ? "使用原操作重试" : "保存问卷"}
              </Button>
              <Button
                tag="button"
                variant="outline"
                disabled={busy || !!pending}
                onClick={async () => {
                  if (dirty && !(await requestDiscardChanges())) return;
                  if (state) apply(state);
                  if (!needsReload) setNotice("");
                  setEditing(false);
                  onEditingChange(false);
                }}
              >
                取消
              </Button>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
