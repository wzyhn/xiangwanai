"use client";
import { withRequest } from "@/lib/request";

import { ActivityEditorInput } from "@/components/activity-editor-input";
import { ActivitySelect } from "@/components/activity-select";
import { AdminTDesignTable } from "@/components/admin-tdesign-table";
import { AdminDialog } from "@/components/admin-dialog";

import {
  CopyIcon,
  Edit1Icon,
  AddIcon,
  RefreshIcon,
  SaveIcon,
  DeleteIcon,
} from "tdesign-icons-react";
import { Alert, Button, Tag, Textarea } from "tdesign-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { allPages, api, displayError } from "@/lib/api";
import { useOperatorWrite } from "@/components/use-operator-write";
import { OperatorWriteStatus } from "@/components/operator-write-status";
import { useEditorLeaveGuard, discardEditingPrompt } from "@/components/use-editor-leave-guard";
import type { QuestionnaireSettings } from "@/lib/scoped-questionnaire";
import type { OperatorWrite } from "@/lib/operator-write-recovery";
import { QuestionnaireFieldsEditor } from "@/components/questionnaire-fields-editor";
import {
  newQuestionnaireField,
  questionnaireDraftFields,
  questionnaireFieldPayload,
} from "@/lib/scoped-questionnaire";
import type { CustomQuestionnaireField } from "@/lib/scoped-questionnaire";
import { validateQuestionnaireConfig } from "@/lib/questionnaire-config";
import type { InstanceDetail, InstanceListItem, QuestionnaireTemplate } from "@/lib/types";

type FormState = {
  id: string;
  expectedVersion: number;
  name: string;
  description: string;
  privacyPurpose: string;
  privacyPolicyVersion: string;
  fields: CustomQuestionnaireField[];
};

type TemplateDialog =
  | { kind: "discard"; next: FormState }
  | {
      kind: "write";
      title: string;
      description: string;
      action: string;
      command: Omit<OperatorWrite, "version" | "operation" | "owner">;
    };

function blankForm(): FormState {
  return {
    id: "",
    expectedVersion: 0,
    name: "",
    description: "",
    privacyPurpose: "用于本次活动报名与现场组织",
    privacyPolicyVersion: "",
    fields: [newQuestionnaireField()],
  };
}

function draftFromTemplate(template: QuestionnaireTemplate): FormState {
  return {
    id: template.id,
    expectedVersion: template.version,
    name: template.name,
    description: template.description,
    privacyPurpose: template.privacy_purpose,
    privacyPolicyVersion: template.privacy_policy_version,
    fields: questionnaireDraftFields({ configured: true, fields: template.fields }),
  };
}

export default function QuestionnaireTemplatesPage() {
  const [templates, setTemplates] = useState<QuestionnaireTemplate[]>([]);
  const [instances, setInstances] = useState<InstanceListItem[]>([]);
  const [form, setForm] = useState<FormState>(() => blankForm());
  const [targetInstance, setTargetInstance] = useState("");
  const [dialog, setDialog] = useState<TemplateDialog | null>(null);
  const [loading, setLoading] = useState(true);
  const write = useOperatorWrite("templates");
  const [preparing, setPreparing] = useState(false);
  const [validationAttempted, setValidationAttempted] = useState(false);
  const preparingRef = useRef(false);
  const saving = write.busy || preparing;
  const blocked = write.blocked || preparing;
  const [baseline, setBaseline] = useState(form);
  const dirty = JSON.stringify(form) !== JSON.stringify(baseline);
  const readRequest = useRef<AbortController | null>(null);
  const editorFields = useRef<HTMLFieldSetElement>(null);
  const editorTitle = useRef<HTMLHeadingElement>(null);
  useEditorLeaveGuard({ dirty, pending: !!write.pending, busy: saving });
  function chooseForm(next: FormState) {
    setValidationAttempted(false);
    setForm(next);
    setBaseline(next);
  }
  function focusTemplateEditor() {
    requestAnimationFrame(() => {
      editorTitle.current?.focus({ preventScroll: true });
      editorTitle.current?.scrollIntoView({ block: "nearest" });
    });
  }
  function openForm(next: FormState) {
    chooseForm(next);
    setNotice("");
    setError("");
    focusTemplateEditor();
  }
  function switchForm(next: FormState) {
    if (blocked) return;
    if (dirty) setDialog({ kind: "discard", next });
    else openForm(next);
  }
  useEffect(() => {
    const request = write.pending;
    if (!request || !["template.create", "template.update"].includes(request.kind)) return;
    const body = JSON.parse(request.body);
    setForm(
      draftFromTemplate({
        ...body,
        id: request.kind === "template.update" ? request.path.split("/")[2] : "",
        version: body.expected_version || 0,
      }),
    );
  }, [write.pending]);
  const [error, setError] = useState("");
  const [listError, setListError] = useState("");
  const [notice, setNotice] = useState("");
  function editForm(patch: Partial<FormState>) {
    setError("");
    setForm((current) => ({ ...current, ...patch }));
  }
  const [policyLoading, setPolicyLoading] = useState(false);
  const [policyError, setPolicyError] = useState("");
  const [loadedPolicyVersion, setLoadedPolicyVersion] = useState("");
  const [policyRevision, setPolicyRevision] = useState(0);

  useEffect(() => {
    // A saved template and an unknown write retain their exact policy version.
    if (form.id || form.privacyPolicyVersion || blocked) return;
    let active = true;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 10000);
    setPolicyLoading(true);
    setPolicyError("");
    void withRequest(
      "/api/v1/xiangwan/public-policies",
      { cache: "no-store", signal: controller.signal },
      async (response) => {
        if (!response.ok) throw new Error("policy-unavailable");
        const body = await response.json();
        const version =
          body.code === 0 && Array.isArray(body.data?.published_versions)
            ? body.data.published_versions.find(
                (item: { kind?: unknown; version?: unknown }) =>
                  item.kind === "privacy" &&
                  typeof item.version === "string" &&
                  /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(item.version),
              )?.version
            : null;
        if (typeof version !== "string") throw new Error("policy-unavailable");
        if (!active) return;
        setLoadedPolicyVersion(version);
        setForm((current) =>
          current.id || current.privacyPolicyVersion
            ? current
            : { ...current, privacyPolicyVersion: version },
        );
        setBaseline((current) =>
          current.id || current.privacyPolicyVersion
            ? current
            : { ...current, privacyPolicyVersion: version },
        );
      },
    )
      .catch(() => {
        if (active)
          setPolicyError(
            "当前隐私政策版本读取失败，现有输入已保留。请重试读取，或填写已发布的政策版本。",
          );
      })
      .finally(() => {
        window.clearTimeout(timeout);
        if (active) setPolicyLoading(false);
      });
    return () => {
      active = false;
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [form.id, form.privacyPolicyVersion, blocked, policyRevision]);

  const load = useCallback(async () => {
    readRequest.current?.abort();
    const request = new AbortController();
    readRequest.current = request;
    setLoading(true);
    setListError("");
    try {
      const [templatePage, instancePage] = await Promise.all([
        allPages<QuestionnaireTemplate>("/questionnaire-templates", { signal: request.signal }),
        allPages<InstanceListItem>("/instances", { signal: request.signal }),
      ]);
      if (request.signal.aborted) return;
      setTemplates(templatePage.items);
      setInstances(instancePage.items);
    } catch (reason) {
      if (request.signal.aborted) return;
      setTemplates([]);
      setInstances([]);
      setListError(displayError(reason));
    } finally {
      if (!request.signal.aborted) setLoading(false);
    }
  }, [setListError]);

  useEffect(() => {
    void load();
    return () => readRequest.current?.abort();
  }, [load]);

  const activeInstanceOptions = useMemo(
    () =>
      instances
        .filter((item) => ["draft", "pending_publish", "published"].includes(item.instance.status))
        .map((item) => ({
          value: item.instance.id,
          label: `${item.instance.title} · ${item.series_title}`,
        })),
    [instances],
  );
  const activeTarget = activeInstanceOptions.some(({ value }) => value === targetInstance)
    ? targetInstance
    : "";

  async function finishWrite(value: QuestionnaireTemplate | object, kind: OperatorWrite["kind"]) {
    if (kind === "template.create" || kind === "template.update") {
      chooseForm(draftFromTemplate(value as QuestionnaireTemplate));
      setNotice("模板已保存为新版本，历史报名不受影响。");
    } else if (kind === "template.archive") {
      if (form.id === (value as QuestionnaireTemplate).id) chooseForm(blankForm());
      setNotice("模板归档已确认，历史报名和问卷保留。");
    } else setNotice("已将保存的模板版本复制到目标期次，仅本场启用；历史报名不受影响。");
    await load();
  }
  async function retryWrite() {
    if (!write.pending) return;
    const kind = write.pending.kind;
    const result = await write.execute<QuestionnaireTemplate | object>();
    if (result) await finishWrite(result, kind);
  }
  async function saveTemplate() {
    if (blocked || loading) return;
    setValidationAttempted(true);
    setError("");
    setNotice("");
    try {
      const payload = {
        name: form.name.trim(),
        description: form.description.trim(),
        privacy_purpose: form.privacyPurpose.trim(),
        privacy_policy_version: form.privacyPolicyVersion.trim(),
        fields: questionnaireFieldPayload(form.fields),
      };
      if (!payload.name || !payload.privacy_purpose || !payload.privacy_policy_version)
        throw new Error("请填写模板名称、隐私用途和政策版本。");
      if (!form.fields.length) throw new Error("请至少添加一个问题。");
      const validation = validateQuestionnaireConfig({
        privacyPurpose: form.privacyPurpose,
        privacyPolicyVersion: form.privacyPolicyVersion,
        fields: form.fields,
      });
      if (validation) throw new Error(validation);
      const kind = form.id ? "template.update" : "template.create";
      const result = await write.execute<QuestionnaireTemplate>({
        kind,
        label: `${form.id ? "保存" : "新增"}问卷模板：${payload.name}`,
        path: form.id ? `/questionnaire-templates/${form.id}` : "/questionnaire-templates",
        method: form.id ? "PATCH" : "POST",
        body: JSON.stringify({
          ...payload,
          ...(form.id ? { expected_version: form.expectedVersion } : {}),
        }),
      });
      if (result) await finishWrite(result, kind);
    } catch (reason) {
      setError(displayError(reason));
      requestAnimationFrame(() => {
        const invalid = Array.from(
          editorFields.current?.querySelectorAll<
            HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
          >("input, select, textarea") || [],
        ).find((input) => input.willValidate && !input.validity.valid && !input.closest("[hidden]"));
        if (invalid) {
          invalid.focus();
          invalid.scrollIntoView({ behavior: "smooth", block: "center" });
          invalid.reportValidity();
          return;
        }
        const target =
          document.querySelector<HTMLElement>("[data-questionnaire-error]") ||
          document.getElementById("questionnaire-template-error");
        target?.focus();
        target?.scrollIntoView({ behavior: "smooth", block: "center" });
      });
    }
  }
  function archiveTemplate(template: QuestionnaireTemplate) {
    if (blocked || loading) return;
    setDialog({
      kind: "write",
      title: "确认归档模板",
      description: `归档「${template.name}」后将从可用模板中移除。历史问卷和报名记录会保留。${dirty && form.id === template.id ? "本模板未保存的修改将丢弃。" : ""}`,
      action: "归档模板",
      command: {
        kind: "template.archive",
        label: `归档模板：${template.name}`,
        path: `/questionnaire-templates/${template.id}`,
        method: "DELETE",
        body: JSON.stringify({ expected_version: template.version }),
      },
    });
  }
  async function confirmDialog() {
    if (!dialog || blocked) return;
    setDialog(null);
    if (dialog.kind === "discard") {
      openForm(dialog.next);
      return;
    }
    setError("");
    setNotice("");
    const result = await write.execute<QuestionnaireTemplate | object>(dialog.command);
    if (result) await finishWrite(result, dialog.command.kind);
  }
  async function applyTemplate() {
    if (blocked || loading || preparingRef.current) return;
    if (dirty) {
      setError("请先保存模板修改，再复制已保存的版本。");
      return;
    }
    if (!form.id || !activeTarget) {
      setError("请先选择模板和目标期次");
      return;
    }
    preparingRef.current = true;
    setPreparing(true);
    setError("");
    setNotice("");
    try {
      const target = activeTarget,
        templateId = form.id,
        templateVersion = form.expectedVersion;
      const [detail, settings] = await Promise.all([
        api<InstanceDetail>(`/instances/${target}`),
        api<QuestionnaireSettings>(`/instances/${target}/questionnaire-settings`),
      ]);
      setDialog({
        kind: "write",
        title: "确认复制问卷",
        description: `将「${form.name}」v${templateVersion} 复制到「${detail.instance.title}」。替换后的问卷仅用于本场的后续报名。历史报名记录会保留。`,
        action: "复制并启用",
        command: {
          kind: "template.apply",
          label: `复制模板 ${form.name} v${templateVersion} 到 ${detail.instance.title}`,
          path: `/questionnaire-templates/${templateId}/assignments`,
          method: "POST",
          body: JSON.stringify({
            instance_id: target,
            expected_instance_version: detail.instance.version,
            expected_template_version: templateVersion,
            expected_assignment_version: settings.version,
          }),
        },
      });
    } catch (reason) {
      setError(displayError(reason));
    } finally {
      preparingRef.current = false;
      setPreparing(false);
    }
  }

  return (
    <div className="editor-page questionnaire-template-page">
      <div className="editor-form">
        <OperatorWriteStatus
          pending={write.pending}
          busy={write.busy}
          error={write.error}
          onRetry={() => void retryWrite()}
        />
        <div className="panel-head" style={{ padding: 0, marginBottom: 18 }}>
          <div>
            <h2>问卷库</h2>
            <p>模板只用于快速创建；复制到期次后会形成独立快照。</p>
          </div>
          <Button
            tag="button"
            type="button"
            variant="outline"
            icon={<AddIcon />}
            disabled={blocked}
            onClick={() => switchForm(blankForm())}
          >
            新建模板
          </Button>
        </div>
        {error && (
          <div id="questionnaire-template-error" tabIndex={-1} role="alert">
            <Alert theme="error" message={error} />
          </div>
        )}
        {notice && (
          <div role="status">
            <Alert theme="success" message={notice} />
          </div>
        )}
        <fieldset
          ref={editorFields}
          className="editor-fieldset questionnaire-template-fields"
          data-validation-attempted={validationAttempted || undefined}
          disabled={blocked}
        >
          <section className="form-section">
            <div className="form-title">
              <div>
                <h2 className="questionnaire-template-editor-title" ref={editorTitle} tabIndex={-1}>
                  {form.id ? `编辑：${form.name}` : "模板基本信息"}
                </h2>
                <p>名称和隐私用途会随模板版本保留。</p>
              </div>
            </div>
            <div className="field-grid">
              <label>
                模板名称 <span className="required-mark">*</span>
                <ActivityEditorInput
                  label="模板名称"
                  value={form.name}
                  onChange={(name) => editForm({ name })}
                  maxLength={200}
                  disabled={blocked}
                  required
                />
              </label>
              <div>
                <label>
                  隐私政策版本 <span className="required-mark">*</span>
                  <ActivityEditorInput
                    label="隐私政策版本"
                    value={form.privacyPolicyVersion}
                    onChange={(privacyPolicyVersion) => editForm({ privacyPolicyVersion })}
                    placeholder="例如 privacy-v1"
                    maxLength={100}
                    disabled={blocked}
                    required
                  />
                </label>
                {!form.id && !form.privacyPolicyVersion && policyLoading && (
                  <small role="status">正在读取当前公开隐私政策版本…</small>
                )}
                {!form.id && !form.privacyPolicyVersion && policyError && (
                  <div role="alert" className="questionnaire-template-policy-feedback">
                    <Alert theme="warning" message={policyError} />
                    <Button
                      tag="button"
                      type="button"
                      variant="text"
                      theme="primary"
                      disabled={blocked || policyLoading}
                      onClick={() => setPolicyRevision((value) => value + 1)}
                    >
                      重试读取隐私政策版本
                    </Button>
                  </div>
                )}
                {!form.id &&
                  form.privacyPolicyVersion === loadedPolicyVersion &&
                  loadedPolicyVersion && <small>已带入当前发布的政策版本。</small>}
              </div>
              <label className="full">
                信息用途说明 <span className="required-mark">*</span>
                <ActivityEditorInput
                  label="信息用途说明"
                  value={form.privacyPurpose}
                  onChange={(privacyPurpose) => editForm({ privacyPurpose })}
                  maxLength={500}
                  disabled={blocked}
                  required
                />
              </label>
              <label className="full">
                模板说明
                <Textarea
                  aria-label="模板说明"
                  rows={2}
                  value={form.description}
                  onChange={(description) => editForm({ description })}
                  maxLength={500}
                  disabled={blocked}
                />
              </label>
            </div>
          </section>
          <section className="form-section">
            <div className="form-title">
              <div>
                <h2>报名字段</h2>
                <p>昵称、手机号由小程序平台报名流程自动要求；这里维护活动专属字段。</p>
              </div>
            </div>
            <QuestionnaireFieldsEditor
              validationAttempted={validationAttempted}
              showTemplatePicker={false}
              disabled={blocked}
              fields={form.fields}
              onChange={(fields) => editForm({ fields })}
            />
          </section>
        </fieldset>
        <div className="editor-actions questionnaire-template-actions">
          {(error || write.error) && (
            <p className="activity-action-feedback" role="status">
              {error || write.error}
            </p>
          )}
          <Button
            tag="button"
            type="button"
            theme="primary"
            icon={<SaveIcon aria-hidden />}
            loading={saving}
            disabled={write.pending ? write.busy || !write.ready : blocked || loading || !dirty}
            onClick={() => void (write.pending ? retryWrite() : saveTemplate())}
          >
            {saving
              ? "保存中…"
              : write.pending
                ? "核对结果并重试"
                : form.id
                  ? "保存新版本"
                  : "创建模板"}
          </Button>
        </div>
      </div>
      <aside className="editor-side-column">
        <section className="panel" style={{ marginTop: 0, padding: 18 }}>
          <div className="preview-head">
            <b>复制到活动期次</b>
            <CopyIcon />
          </div>
          <p className="brand-hero-hint">
            复制后会生成新的期次问卷版本，模板后续修改不会追改历史。
          </p>
          {dirty && <p className="brand-hero-hint">有未保存修改，请先保存模板再复制。</p>}
          {form.id && (
            <p>
              当前保存版本{" "}
              <Tag variant="light" theme="primary">
                v{form.expectedVersion}
              </Tag>
            </p>
          )}
          <div className="target-select">
            <span>
              目标期次{" "}
              <span className="required-mark" aria-hidden="true">
                *
              </span>
            </span>
            <ActivitySelect
              label="目标期次"
              disabled={blocked || loading}
              value={activeTarget}
              onChange={setTargetInstance}
              options={activeInstanceOptions}
              required
              filterable
            />
          </div>
          <Button
            tag="button"
            type="button"
            theme="primary"
            block
            icon={<CopyIcon aria-hidden />}
            style={{ marginTop: 12 }}
            onClick={() => void applyTemplate()}
            disabled={!form.id || blocked || loading || dirty || !activeTarget}
          >
            复制并启用
          </Button>
        </section>
        <section className="panel" style={{ marginTop: 0 }}>
          <div className="panel-head">
            <div>
              <h2>模板库</h2>
              {(!loading || templates.length > 0) && (
                <p>{loading ? "加载中…" : `${templates.length} 个活动专属模板`}</p>
              )}
            </div>
            <Button
              tag="button"
              type="button"
              variant="text"
              shape="square"
              icon={<RefreshIcon aria-hidden />}
              disabled={blocked || loading}
              onClick={() => void load()}
              aria-label="刷新"
            />
          </div>
          {listError && (
            <div role="alert">
              <Alert theme="warning" message={listError} />
            </div>
          )}
          <AdminTDesignTable<QuestionnaireTemplate>
            rowKey="id"
            data={templates}
            loadingText={loading ? "正在读取模板…" : undefined}
            empty={listError ? "模板读取失败，请重试。" : "暂无模板"}
            columns={[
              { colKey: "name", title: "模板", cell: ({ row }) => (
                  <>
                    <b>{row.name}</b>
                    <small>{row.fields.length} 个字段</small>
                  </>
                ) },
              { colKey: "version", title: "版本", cell: ({ row }) => (
                  <Tag variant="light" theme="primary">v{row.version}</Tag>
                ) },
              { colKey: "actions", title: "操作", cell: ({ row }) => (
                  <div className="panel-actions">
                    <Button tag="button" type="button" variant="text" shape="square" icon={<Edit1Icon />}
                      disabled={blocked} aria-label="编辑模板" onClick={() => switchForm(draftFromTemplate(row))} />
                    <Button tag="button" type="button" variant="text" shape="square" theme="danger"
                      icon={<DeleteIcon aria-hidden />} disabled={blocked || loading}
                      aria-label="归档模板" onClick={() => archiveTemplate(row)} />
                  </div>
                ) },
            ]}
          />
        </section>
      </aside>
      {dialog && (
        <AdminDialog
          title={dialog.kind === "discard" ? "确认放弃修改" : dialog.title}
          onClose={() => setDialog(null)}
          placement="compact"
        >
          <p>{dialog.kind === "discard" ? discardEditingPrompt : dialog.description}</p>
          <div className="panel-actions questionnaire-template-dialog-actions">
            <Button tag="button" type="button" variant="outline" onClick={() => setDialog(null)}>
              取消
            </Button>
            <Button
              tag="button"
              type="button"
              theme={
                dialog.kind === "write" && dialog.command.kind === "template.apply"
                  ? "primary"
                  : "danger"
              }
              disabled={blocked}
              onClick={() => void confirmDialog()}
            >
              {dialog.kind === "discard" ? "放弃修改" : dialog.action}
            </Button>
          </div>
        </AdminDialog>
      )}
    </div>
  );
}
