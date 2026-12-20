"use client";
import { OwnedRecoveryStatus } from "@/components/owned-recovery-status";

import { useEffect, useId, useState } from "react";
import { Alert, Button, Tag, Textarea } from "tdesign-react";
import { ChevronDownIcon, ChevronUpIcon, RefreshIcon } from "tdesign-icons-react";
import { ActivityEditorInput } from "@/components/activity-editor-input";
import { ActivitySelect } from "@/components/activity-select";
import { api, displayError, operationKey, ownedDefinitiveFailure } from "@/lib/api";
import { useOwnedRecovery } from "@/components/use-owned-recovery";
import { useEditorLeaveGuard } from "@/components/use-editor-leave-guard";
import { AdminDialog } from "@/components/admin-dialog";
import { formatShanghaiDateTime } from "@/lib/time";

const labels: Record<string, string> = {
  privacy: "隐私政策",
  manual_contact: "报名联系人政策",
  user_agreement: "用户协议",
  cancellation: "取消与退款补充说明",
  customer_service: "客服与联系方式",
  external_links: "外部链接说明",
};
type Publication = { version: string; content: string; reason: string; published_at: string };
type Policy = {
  effective_version?: string;
  effective_content?: string;
  kind: string;
  version: number;
  draft_content: string;
  published_version: string;
  published_content: string;
  history: Publication[];
};
type Pending = {
  operation: string;
  kind: string;
  action: "draft" | "publish" | "restore";
  expected_version: number;
  content: string;
  reason: string;
  source_version: string;
};
type Confirmation =
  | { action: "reload" }
  | { action: "switch"; kind: string }
  | { action: "copy" }
  | { action: "restore"; version: string };

const policyOptions = Object.entries(labels).map(([value, label]) => ({ value, label }));
const confirmationText = {
  reload: {
    title: "重新读取政策",
    body: "读取成功后会载入最新草稿。当前填写的说明会保留。",
    button: "读取最新版本",
  },
  switch: {
    title: "切换政策",
    body: "确认切换后将放弃当前未保存的正文与说明。",
    button: "切换政策",
  },
  copy: {
    title: "替换当前草稿内容",
    body: "确认后将用该版本的正文替换当前输入。",
    button: "替换正文",
  },
  restore: {
    title: "恢复历史正文",
    body: "确认后将把历史正文保存为新草稿。当前生效版本继续使用。",
    button: "恢复为新草稿",
  },
};

function validReason(raw: string): boolean {
  const value = raw.trim();
  return value.length > 0 && [...value].length <= 500 && !/\p{Cc}/u.test(value);
}

function PolicyDisclosure({ label, content }: { label: string; content: string }) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  return (
    <div className="policy-disclosure">
      <Button
        tag="button"
        type="button"
        variant="text"
        aria-expanded={expanded}
        aria-controls={id}
        icon={
          expanded ? <ChevronUpIcon aria-hidden="true" /> : <ChevronDownIcon aria-hidden="true" />
        }
        onClick={() => setExpanded((value) => !value)}
      >
        {label}
      </Button>
      <p id={id} hidden={!expanded} className="policy-text">
        {content}
      </p>
    </div>
  );
}

function valid(value: unknown): value is Pending {
  if (!value || typeof value !== "object") return false;
  const p = value as Pending;
  return (
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(p.operation) &&
    Object.hasOwn(labels, p.kind) &&
    ["draft", "publish", "restore"].includes(p.action) &&
    Number.isSafeInteger(p.expected_version) &&
    p.expected_version >= 0 &&
    typeof p.content === "string" &&
    Array.from(p.content).length <= 4000 &&
    typeof p.reason === "string" &&
    Array.from(p.reason).length <= 500 &&
    typeof p.source_version === "string" &&
    p.source_version.length <= 64
  );
}

export default function PoliciesPage() {
  const recovery = useOwnedRecovery("xiangwan-policy-command-v1");
  const [items, setItems] = useState<Policy[]>([]);
  const [kind, setKind] = useState("privacy");
  const [draftOverride, setDraftOverride] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);
  const [error, setError] = useState("");
  const [readError, setReadError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [preview, setPreview] = useState(false);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [revision, setRevision] = useState(0);
  const current = items.find((item) => item.kind === kind);
  const savedContent = current?.draft_content || "";
  const content = draftOverride ?? savedContent;
  const copySource =
    kind === "cancellation"
      ? current?.published_content
      : current?.published_content || current?.effective_content;
  const dirty = content !== savedContent;
  const hasUnsavedInput = dirty || !!reason.trim();
  useEditorLeaveGuard({ dirty: hasUnsavedInput, pending: !!pending, busy });
  useEffect(() => {
    let active = true;
    setLoading(true);
    setReadError("");
    void api<{ items: Policy[] }>("/policies")
      .then((value) => {
        if (active) {
          setItems(value.items);
          setDraftOverride(null);
        }
      })
      .catch((reason) => {
        if (active) setReadError(displayError(reason));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [revision]);
  useEffect(() => {
    if (!recovery.ready || !recovery.raw) return;
    try {
      const p: unknown = JSON.parse(recovery.raw);
      if (!valid(p)) throw Error();
      setPending(p);
      setKind(p.kind);
    } catch {
      recovery.block();
    }
  }, [recovery]);
  async function execute(request: Pending) {
    if (busy || !recovery.ready) return;
    const raw = JSON.stringify(request);
    try {
      recovery.write(raw);
    } catch (reason) {
      setError(displayError(reason));
      return;
    }
    setPending(request);
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await recovery.request<Policy>(
        `/policies/${request.kind}/${{ draft: "draft", publish: "publications", restore: "restorations" }[request.action]}`,
        {
          method: request.action === "draft" ? "PUT" : "POST",
          headers: await recovery.headers(request.operation),
          body: JSON.stringify({
            expected_version: request.expected_version,
            content: request.content,
            reason: request.reason,
            source_version: request.source_version,
          }),
        },
      );
      if (
        !result ||
        result.kind !== request.kind ||
        result.version !== request.expected_version + 1
      ) {
        throw Error("政策回执与原请求不一致");
      }
      if (!recovery.clear(raw)) throw Error("恢复记录尚待核对");
      setPending(null);
      setItems((old) =>
        old.some((item) => item.kind === result.kind && item.version > result.version)
          ? old
          : [...old.filter((item) => item.kind !== result.kind), result],
      );
      setKind(result.kind);
      setDraftOverride(null);
      setReason("");
      setPreview(false);
      setConfirmation(null);
      setNotice(
        request.action === "publish"
          ? "新版本已发布。旧同意记录保留原版本，新的报名将核对当前版本。"
          : request.action === "restore"
            ? "历史正文已恢复为新草稿，请预览后另行发布。"
            : "草稿已保存，尚未影响小程序。",
      );
    } catch (reason) {
      if (ownedDefinitiveFailure(reason) && recovery.clear(raw)) {
        setPending(null);
        setError(displayError(reason));
      } else setError("操作结果尚未确认，请核对并重试原请求。");
    } finally {
      setBusy(false);
    }
  }
  function command(action: Pending["action"], source = "") {
    if (
      !current ||
      disabled ||
      (action === "draft" ? !content.trim() || [...content].length > 4000 : !validReason(reason))
    )
      return;
    void execute({
      operation: operationKey(),
      kind,
      action,
      expected_version: current.version,
      content: action === "draft" ? content.trim() : "",
      reason: reason.trim(),
      source_version: source,
    });
  }
  function runConfirmation(next: Confirmation) {
    setError("");
    setNotice("");
    if (next.action === "restore") {
      command("restore", next.version);
      return;
    }
    setConfirmation(null);
    if (next.action === "reload") {
      setLoading(true);
      setRevision((version) => version + 1);
    } else if (next.action === "switch") {
      setKind(next.kind);
      setDraftOverride(null);
      setReason("");
    } else if (copySource) {
      setDraftOverride(copySource);
    }
  }

  function requestConfirmation(next: Confirmation, needsConfirmation: boolean) {
    if (needsConfirmation) setConfirmation(next);
    else runConfirmation(next);
  }

  const disabled = busy || !!pending || !recovery.ready || loading || !!readError;
  const showingPreview = preview && !!current;
  const dialog = confirmation && confirmationText[confirmation.action];
  const operationError = error && (
    <div role="alert">
      <Alert theme={pending ? "warning" : "error"} message={error} />
    </div>
  );
  const retryOperation = pending && (
    <Button
      tag="button"
      type="button"
      variant="outline"
      loading={busy}
      disabled={busy || loading || !recovery.ready}
      onClick={() => void execute(pending)}
    >
      核对并重试原请求
    </Button>
  );
  return (
    <div className="page-content managed-settings-page policy-editor-page">
      <section className="panel">
        <div className="policy-toolbar">
          <div className="target-select">
            <span>选择政策</span>
            <ActivitySelect
              label="选择政策"
              value={kind}
              options={policyOptions}
              disabled={busy || !!pending || loading || !recovery.ready}
              onChange={(next) =>
                requestConfirmation({ action: "switch", kind: next }, hasUnsavedInput)
              }
            />
          </div>
          <Button
            tag="button"
            type="button"
            variant="outline"
            icon={<RefreshIcon aria-hidden="true" />}
            disabled={busy || !!pending || loading}
            onClick={() => requestConfirmation({ action: "reload" }, dirty)}
          >
            重新读取政策
          </Button>
        </div>
        <OwnedRecoveryStatus recovery={recovery} />
        {readError && (
          <div role="alert">
            <Alert theme="error" message={readError} />
          </div>
        )}
        {!showingPreview && !dialog && operationError}
        {notice && (
          <div className="inline-message" role="status">
            {notice}
          </div>
        )}
        {pending && !showingPreview && !dialog && (
          <div className="inline-message warning">
            <p role="status">{labels[pending.kind]}有一条操作待核对</p>
            {retryOperation}
          </div>
        )}
        {loading ? (
          <p role="status">正在读取政策…</p>
        ) : (
          current && (
            <>
              <p>
                当前生效版本{" "}
                <Tag variant="light">
                  {current.effective_version || current.published_version || "尚未配置"}
                </Tag>
              </p>
              {kind === "privacy" && <p>微信隐私保护指引在微信公众平台维护。</p>}
              {kind === "external_links" && (
                <div role="note">
                  <Alert
                    theme="info"
                    message="此处维护用户能看到的说明。允许打开的域名由服务器白名单管理。"
                  />
                </div>
              )}
              {kind === "cancellation" && (
                <div role="note">
                  <Alert
                    theme="info"
                    message="这里编辑活动方补充说明。从「查看当前生效正文」可核对实际取消时限和退款规则。"
                  />
                </div>
              )}
              <label>
                草稿正文
                <Textarea
                  aria-label="草稿正文"
                  rows={8}
                  maxlength={4000}
                  count
                  value={content}
                  disabled={disabled}
                  onChange={(value) => setDraftOverride(String(value))}
                />
              </label>
              <Button
                tag="button"
                type="button"
                variant="outline"
                disabled={disabled || !copySource}
                onClick={() => requestConfirmation({ action: "copy" }, dirty)}
              >
                {kind === "cancellation" ? "复制已发布补充说明" : "复制当前正文到草稿"}
              </Button>
              <label>
                修改或发布说明
                <ActivityEditorInput
                  label="修改或发布说明"
                  maxLength={500}
                  value={reason}
                  disabled={disabled}
                  placeholder="发布与恢复历史时必填"
                  onChange={setReason}
                />
              </label>
              <div className="editor-actions">
                <Button
                  tag="button"
                  type="button"
                  theme="primary"
                  loading={busy}
                  disabled={disabled || !content.trim() || [...content].length > 4000}
                  onClick={() => command("draft")}
                >
                  保存草稿
                </Button>
                <Button
                  tag="button"
                  type="button"
                  variant="outline"
                  disabled={disabled || dirty || !current.draft_content}
                  onClick={() => setPreview(true)}
                >
                  预览并发布
                </Button>
              </div>
              <PolicyDisclosure
                key={kind}
                label="查看当前生效正文"
                content={
                  current.effective_content || current.published_content || "当前暂无应用内正文。"
                }
              />
              <h3>最近发布记录</h3>
              {current.history.length ? (
                current.history.map((item) => (
                  <article className="leader-edit-card" key={item.version}>
                    <b>{formatShanghaiDateTime(item.published_at)}</b>
                    <p>
                      {item.version} · {item.reason}
                    </p>
                    <PolicyDisclosure label="查看正文" content={item.content} />
                    <Button
                      tag="button"
                      type="button"
                      variant="outline"
                      disabled={disabled || !validReason(reason)}
                      onClick={() => setConfirmation({ action: "restore", version: item.version })}
                    >
                      恢复为新草稿
                    </Button>
                  </article>
                ))
              ) : (
                <p>暂无后台发布记录。</p>
              )}
            </>
          )
        )}
        {showingPreview && current && (
          <AdminDialog
            title={labels[kind] + "发布预览"}
            busy={busy || !!pending}
            onClose={() => setPreview(false)}
          >
            <p>发布会生成新版本。当前版本 {current.published_version || "部署配置"}。</p>
            {kind === "cancellation" && <p>系统规则会显示在这份补充说明之前。</p>}
            <p className="policy-text">{current.draft_content}</p>
            <p>{reason ? "发布说明 " + reason : "返回填写发布说明后即可发布。"}</p>
            {operationError}
            <div className="admin-dialog-actions">
              <Button
                tag="button"
                type="button"
                variant="outline"
                disabled={busy || !!pending}
                onClick={() => setPreview(false)}
              >
                返回编辑
              </Button>
              {retryOperation || (
                <Button
                  tag="button"
                  type="button"
                  theme="primary"
                  disabled={disabled || !validReason(reason) || dirty}
                  onClick={() => command("publish")}
                >
                  确认发布新版本
                </Button>
              )}
            </div>
          </AdminDialog>
        )}
        {confirmation && dialog && (
          <AdminDialog
            title={dialog.title}
            placement="compact"
            busy={busy || !!pending}
            onClose={() => setConfirmation(null)}
          >
            <p>{dialog.body}</p>
            {confirmation.action === "restore" && (
              <>
                <p>历史版本 {confirmation.version}</p>
                {dirty && <p>当前未保存的正文会一并被替换。</p>}
              </>
            )}
            {operationError}
            <div className="admin-dialog-actions">
              <Button
                tag="button"
                type="button"
                variant="outline"
                disabled={busy || !!pending}
                onClick={() => setConfirmation(null)}
              >
                取消
              </Button>
              {retryOperation || (
                <Button
                  tag="button"
                  type="button"
                  theme="primary"
                  disabled={busy || !!pending}
                  onClick={() => runConfirmation(confirmation)}
                >
                  {dialog.button}
                </Button>
              )}
            </div>
          </AdminDialog>
        )}
      </section>
    </div>
  );
}
