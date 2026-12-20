"use client";

import { ActivityEditorInput } from "@/components/activity-editor-input";
import { ActivitySelect } from "@/components/activity-select";
import { AdminDialog } from "@/components/admin-dialog";
import { AdminFormDisclosure } from "@/components/admin-form-disclosure";
import { AdminTDesignTable } from "@/components/admin-tdesign-table";
import { OwnedRecoveryStatus } from "@/components/owned-recovery-status";
import { useOwnedRecovery } from "@/components/use-owned-recovery";
import { ApiError, displayError, operationHeaders, operationKey, ownedDefinitiveFailure } from "@/lib/api";
import { canReadAuditLog } from "@/lib/admin-permissions";
import { clearHostPending, hostPendingKey, parseHostPending, storeHostPending, type HostPending } from "@/lib/host-operation";
import { formatShanghaiDateTime } from "@/lib/time";
import type { AuthStatus } from "@/lib/types";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { RefreshIcon } from "tdesign-icons-react";
import { Button, Checkbox, Tag, Textarea } from "tdesign-react";

type Rules = {
  version: number;
  application_cycle: string;
  policy_version: string;
  requirements: string;
  benefits: string;
  enabled: boolean;
};
type Item = {
  id: string;
  application_cycle: string;
  policy_version: string;
  status: string;
  version: number;
  submitted_at: string;
  review_comment?: string;
};
type Detail = Item & {
  personal_introduction: string;
  relevant_experience: string;
  availability: string;
  contact_method: string;
};
type Page = { items: Item[]; total: number; page: number; page_size: number };
type Confirmation =
  | { kind: "reload-rules" }
  | { kind: "publish"; intent: HostPending }
  | { kind: "review"; intent: HostPending; decision: "approved" | "rejected" };

const labels: Record<string, string> = {
  pending: "待审核",
  approved: "已通过",
  rejected: "已拒绝",
  withdrawn: "已撤回",
};
const statusThemes = { pending: "warning", approved: "success", rejected: "danger", withdrawn: "default" } as const;
const statuses = [
  { value: "", label: "全部" },
  ...Object.entries(labels).map(([value, label]) => ({ value, label })),
];
const empty: Rules = {
  version: 0,
  application_cycle: "",
  policy_version: "",
  requirements: "",
  benefits: "",
  enabled: false,
};
const pageSize = 20;
const versionPattern = "[A-Za-z0-9][A-Za-z0-9._:\\-]{0,99}";

function Mark() {
  return <span className="required-mark" aria-hidden="true">*</span>;
}

function matchesReceipt(value: Rules | Item, intent: HostPending) {
  const body = JSON.parse(intent.body);
  if (!value || typeof value !== "object" || value.version !== body.expected_version + 1) return false;
  if (intent.path === "/host-rules") {
    return "requirements" in value &&
      value.application_cycle === body.application_cycle && value.policy_version === body.policy_version &&
      value.requirements === body.requirements && value.benefits === body.benefits && value.enabled === body.enabled;
  }
  return "id" in value && value.id === intent.path.split("/")[2] && value.status === body.decision;
}

export default function HostApplicationsPage() {
  const recovery = useOwnedRecovery("xiangwan-admin:host-operation-scope");
  if (!recovery.ready) return <div className="page-content"><OwnedRecoveryStatus recovery={recovery} /></div>;
  return <HostApplicationsContent key={recovery.owner} recovery={recovery} />;
}

function HostApplicationsContent({ recovery }: { recovery: ReturnType<typeof useOwnedRecovery> }) {
  const api = recovery.request;
  const owner = recovery.owner;
  const [recoveryReady, setRecoveryReady] = useState(false);
  const [pending, setPending] = useState<HostPending | null>(null);
  const [busy, setBusy] = useState(false);
  const [operationError, setOperationError] = useState("");
  const [notice, setNotice] = useState("");
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const working = useRef(false);
  const active = useRef(true);

  const [auth, setAuth] = useState<AuthStatus | null>(null);
  const [publishedRules, setPublishedRules] = useState<Rules | null>(null);
  const [rules, setRules] = useState<Rules>(empty);
  const [reason, setReason] = useState("");
  const [rulesLoading, setRulesLoading] = useState(true);
  const [rulesError, setRulesError] = useState("");
  const rulesRequest = useRef<AbortController | null>(null);
  const latestRulesVersion = useRef(0);

  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("pending");
  const [result, setResult] = useState<Page | null>(null);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState("");
  const listRequest = useRef<AbortController | null>(null);

  const [selected, setSelected] = useState<Item | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [comment, setComment] = useState("");
  const detailRequest = useRef<AbortController | null>(null);
  const reviewStep = useRef<HTMLDivElement>(null);

  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      detailRequest.current?.abort();
    };
  }, []);

  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(hostPendingKey);
      const saved = parseHostPending(raw, owner);
      if (raw !== null && !saved) {
        recovery.block();
        return;
      }
      setPending(saved);
      setRecoveryReady(true);
    } catch {
      recovery.block();
    }
  }, [owner, recovery]);

  const loadRules = useCallback(async () => {
    rulesRequest.current?.abort();
    const request = new AbortController();
    rulesRequest.current = request;
    setRulesLoading(true);
    setRulesError("");
    try {
      const [account, value] = await Promise.all([
        api<AuthStatus>("/auth/status", { signal: request.signal }),
        api<Rules>("/host-rules", { signal: request.signal }),
      ]);
      if (request.signal.aborted) return;
      if (account.principal_id !== owner || !account.authenticated) {
        throw new Error("管理员账号已变化，请重新登录核对原操作。");
      }
      if (!value || !Number.isSafeInteger(value.version) || value.version < latestRulesVersion.current ||
        typeof value.application_cycle !== "string" || typeof value.policy_version !== "string" ||
        typeof value.requirements !== "string" || typeof value.benefits !== "string" || typeof value.enabled !== "boolean") {
        throw new Error("主理人规则与当前记录不匹配，请重新读取。");
      }
      latestRulesVersion.current = value.version;
      setAuth(account);
      setPublishedRules(value);
      setRules(value);
      setReason("");
    } catch (error) {
      if (!request.signal.aborted) setRulesError(displayError(error));
    } finally {
      if (!request.signal.aborted) setRulesLoading(false);
    }
  }, [api, owner]);

  useEffect(() => {
    if (recoveryReady) void loadRules();
    return () => rulesRequest.current?.abort();
  }, [loadRules, recoveryReady]);

  const closeDetail = useCallback(() => {
    detailRequest.current?.abort();
    setSelected(null);
    setDetail(null);
    setDetailLoading(false);
    setDetailError("");
    setComment("");
    setConfirmation((value) => value?.kind === "review" ? null : value);
  }, []);

  const invalidateList = useCallback(() => {
    listRequest.current?.abort();
    setResult(null);
    setListLoading(true);
    setListError("");
    closeDetail();
  }, [closeDetail]);

  const loadList = useCallback(async () => {
    invalidateList();
    const request = new AbortController();
    listRequest.current = request;
    const query = new URLSearchParams({ status, page: String(page), page_size: String(pageSize) });
    try {
      const value = await api<Page>(`/host-applications?${query}`, { signal: request.signal });
      if (request.signal.aborted) return;
      if (!value || value.page !== page || value.page_size !== pageSize ||
        !Array.isArray(value.items) || !Number.isSafeInteger(value.total) || value.total < 0) {
        throw new Error("申请列表与当前页不匹配，请重新读取。");
      }
      const lastPage = Math.max(1, Math.ceil(value.total / pageSize));
      if (page > lastPage) {
        setPage(lastPage);
        return;
      }
      setResult(value);
    } catch (error) {
      if (request.signal.aborted) return;
      setListError(displayError(error));
    }
    setListLoading(false);
  }, [api, invalidateList, page, status]);

  useEffect(() => {
    if (recoveryReady) void loadList();
    return () => listRequest.current?.abort();
  }, [loadList, recoveryReady]);

  const selectedID = selected?.id;
  const reviewConfirmation = confirmation?.kind === "review" ? confirmation : null;
  useEffect(() => {
    if (selectedID) reviewStep.current?.focus();
  }, [selectedID, reviewConfirmation]);
  useEffect(() => {
    function hidePrivateDetail() {
      if (document.visibilityState === "hidden") closeDetail();
    }
    document.addEventListener("visibilitychange", hidePrivateDetail);
    window.addEventListener("pagehide", closeDetail);
    return () => {
      document.removeEventListener("visibilitychange", hidePrivateDetail);
      window.removeEventListener("pagehide", closeDetail);
    };
  }, [closeDetail]);

  async function open(item: Item) {
    if (document.visibilityState === "hidden" || working.current || pending || listLoading ||
      !result?.items.includes(item)) return;
    detailRequest.current?.abort();
    const request = new AbortController();
    detailRequest.current = request;
    setSelected(item);
    setDetail(null);
    setComment("");
    setDetailError("");
    setDetailLoading(true);
    try {
      const value = await api<Detail>(
        `/host-applications/${encodeURIComponent(item.id)}?purpose=host_application_review`,
        { signal: request.signal },
      );
      if (request.signal.aborted) return;
      if (!value || value.id !== item.id || !Number.isSafeInteger(value.version) || value.version < 1) {
        throw new Error("申请详情与当前记录不匹配，请重新读取。");
      }
      setDetail(value);
    } catch (error) {
      if (!request.signal.aborted) setDetailError(displayError(error));
    } finally {
      if (!request.signal.aborted) setDetailLoading(false);
    }
  }

  async function perform(intent: HostPending, replay = false) {
    if (working.current || !recoveryReady) return;
    working.current = true;
    setBusy(true);
    setOperationError("");
    setNotice("");
    const publishingRules = intent.path === "/host-rules";
    let checkpoint: string | null = null;
    try {
      await recovery.check();
      checkpoint = storeHostPending(sessionStorage, intent);
      setPending(intent);
      closeDetail();
      const receipt = await api<Rules | Item>(intent.path, {
        method: "POST",
        headers: operationHeaders(intent.operation),
        body: intent.body,
      });
      if (!matchesReceipt(receipt, intent)) throw new Error("操作回执与原请求不匹配，请重试核对。");
      if (!clearHostPending(sessionStorage, checkpoint)) {
        throw new Error("操作已确认，恢复记录尚未清理，请核对原操作。");
      }
      if (!active.current) return;
      setPending(null);
      setNotice(publishingRules ? "规则版本已保存" : "审核结果已保存");
      if (publishingRules) {
        setReason("");
        void loadRules();
      } else {
        void loadList();
      }
    } catch (error) {
      if (!active.current) return;
      // An exact retry can fail before the stored receipt is read.
      const ambiguous = replay && error instanceof ApiError && [400, 409].includes(error.status);
      if (checkpoint && !ambiguous && ownedDefinitiveFailure(error) &&
        clearHostPending(sessionStorage, checkpoint)) {
        setPending(null);
        if (publishingRules && error instanceof ApiError && error.status === 409) {
          setRulesError("规则版本已变化，请重读规则后核对发布内容。");
        }
      }
      setOperationError(displayError(error));
    } finally {
      working.current = false;
      if (active.current) setBusy(false);
    }
  }

  const blocked = busy || !!pending || !recoveryReady;
  const canPublish = auth && canReadAuditLog(auth);
  const rulesDisabled = blocked || rulesLoading || !!rulesError;
  const dirtyRules = !!reason.trim() ||
    (publishedRules !== null && JSON.stringify(rules) !== JSON.stringify(publishedRules));

  function reloadRules() {
    if (dirtyRules) setConfirmation({ kind: "reload-rules" });
    else void loadRules();
  }

  function startPublish(event: FormEvent) {
    event.preventDefault();
    if (rulesDisabled || !canPublish) return;
    setConfirmation({
      kind: "publish",
      intent: {
        owner, operation: operationKey(), path: "/host-rules",
        body: JSON.stringify({
          expected_version: rules.version,
          application_cycle: rules.application_cycle.trim(),
          policy_version: rules.policy_version.trim(),
          requirements: rules.requirements.trim(),
          benefits: rules.benefits.trim(),
          enabled: rules.enabled,
          reason: reason.trim(),
        }),
      },
    });
  }

  function startReview(decision: "approved" | "rejected") {
    if (!detail || detail.status !== "pending" || blocked || !comment.trim()) return;
    setConfirmation({
      kind: "review", decision,
      intent: {
        owner, operation: operationKey(), path: `/host-applications/${detail.id}/reviews`,
        body: JSON.stringify({ expected_version: detail.version, decision, comment: comment.trim() }),
      },
    });
  }

  function confirm() {
    const current = confirmation;
    if (!current || blocked) return;
    setConfirmation(null);
    if (current.kind === "reload-rules") void loadRules();
    else void perform(current.intent);
  }

  const lastPage = result ? Math.max(1, Math.ceil(result.total / pageSize)) : null;

  return (
    <div className="page-content operations-queue-page">
      {operationError && <p role="alert" className="error-banner">{operationError}</p>}
      {notice && <p role="status" className="success-banner">{notice}</p>}
      {pending && (
        <section className="panel no-top-margin operations-recovery" aria-label="原操作待核对">
          <div className="panel-head">
            <p>上次{pending.path === "/host-rules" ? "规则发布" : "申请审核"}结果未知，请沿用原请求核对。</p>
            <Button tag="button" type="button" theme="primary" disabled={busy} onClick={() => void perform(pending, true)}>
              重试原操作
            </Button>
          </div>
        </section>
      )}
      <section className="panel no-top-margin" aria-labelledby="host-application-queue">
        <div className="panel-head">
          <div>
            <h2 id="host-application-queue">主理人申请</h2>
            <p>打开申请会记录审核用途。联系方式仅在详情中临时展示。</p>
          </div>
        </div>
        <div className="filter-row operations-queue-toolbar">
          <label>
            审核状态
            <ActivitySelect label="审核状态" value={status} options={statuses} disabled={blocked} onChange={(value) => {
              invalidateList();
              setPage(1);
              setStatus(value);
            }} />
          </label>
          <Button tag="button" type="button" variant="outline" disabled={busy || listLoading}
            icon={<RefreshIcon aria-hidden="true" />} onClick={() => void loadList()}>
            {listError ? "重试读取申请" : "刷新申请"}
          </Button>
        </div>
        {listError && <p role="alert" className="inline-message error table-message">{listError}</p>}
        <div className="pagination-row operations-queue-pagination">
          <span aria-live="polite">
            {result && lastPage !== null ? `共 ${result.total} 份 · 第 ${page} / ${lastPage} 页` : `第 ${page} 页`}
          </span>
          <div>
            <Button tag="button" type="button" variant="outline" disabled={page === 1 || listLoading || blocked}
              onClick={() => { invalidateList(); setPage(page - 1); }}>
              上一页
            </Button>
            <Button tag="button" type="button" variant="outline" disabled={lastPage === null || page >= lastPage || listLoading || blocked}
              onClick={() => { invalidateList(); setPage(page + 1); }}>
              下一页
            </Button>
          </div>
        </div>
        <AdminTDesignTable<Item>
          rowKey="id"
          data={result?.items ?? []}
          empty={listLoading ? "正在读取申请…" : listError ? "申请列表读取失败，请重试。" : "当前筛选没有申请。"}
          columns={[
            { colKey: "submitted_at", title: "申请时间", cell: ({ row }) => formatShanghaiDateTime(row.submitted_at) },
            { colKey: "application_cycle", title: "周期" },
            { colKey: "policy_version", title: "规则版本" },
            { colKey: "status", title: "状态", cell: ({ row }) => (
                <Tag size="small" variant="light" theme={statusThemes[row.status as keyof typeof statusThemes] ?? "default"}>
                  {labels[row.status] || "状态待核对"}
                </Tag>
              ) },
            { colKey: "actions", title: "操作", cell: ({ row }) => (
                <Button tag="button" type="button" variant="outline" disabled={blocked} onClick={() => void open(row)}>
                  {row.status === "pending" ? "审核申请" : "查看申请"}
                </Button>
              ) },
          ]}
        />
      </section>
      <AdminFormDisclosure title="主理人规则" summary={publishedRules
        ? `当前版本 ${publishedRules.version} · ${publishedRules.enabled ? "申请已开放" : "申请未开放"}`
        : undefined}>
        <div className="filter-row">
          <Button tag="button" type="button" variant="outline" disabled={blocked || rulesLoading}
            icon={<RefreshIcon aria-hidden="true" />} onClick={reloadRules}>
            重读规则
          </Button>
        </div>
        {rulesLoading && <p role="status" className="inline-message table-message">正在读取规则…</p>}
        {rulesError && <p role="alert" className="inline-message error table-message">{rulesError}</p>}
        {canPublish && publishedRules ? (
          <form onSubmit={startPublish}>
            <fieldset disabled={rulesDisabled} className="field-grid operations-settings-fields">
              <label>
                申请周期 <Mark />
                <ActivityEditorInput label="申请周期" required maxLength={100} pattern={versionPattern}
                  value={rules.application_cycle} onChange={(value) => setRules({ ...rules, application_cycle: value })} />
              </label>
              <label>
                规则版本 <Mark />
                <ActivityEditorInput label="规则版本" required maxLength={100} pattern={versionPattern}
                  value={rules.policy_version} onChange={(value) => setRules({ ...rules, policy_version: value })} />
              </label>
              <label className="full">
                申请要求 <Mark />
                <Textarea aria-label="申请要求" required rows={4} maxLength={4000}
                  value={rules.requirements} onChange={(value) => setRules({ ...rules, requirements: value })} />
              </label>
              <label className="full">
                可获支持 <Mark />
                <Textarea aria-label="可获支持" required rows={4} maxLength={4000}
                  value={rules.benefits} onChange={(value) => setRules({ ...rules, benefits: value })} />
              </label>
              <label className="full">
                发布原因 <Mark />
                <Textarea aria-label="发布原因" required rows={2} maxLength={500} value={reason} onChange={setReason} />
              </label>
              <Checkbox checked={rules.enabled} disabled={rulesDisabled} onChange={(enabled) => setRules({ ...rules, enabled })}>
                开放申请
              </Checkbox>
              <div className="panel-actions">
                <Button tag="button" theme="primary" type="submit" disabled={rulesDisabled}>
                  保存规则版本
                </Button>
              </div>
            </fieldset>
          </form>
        ) : publishedRules && (
          <div className="inline-message table-message">
            <p>{publishedRules.requirements || "规则待发布"}</p>
            {publishedRules.benefits && <p>{publishedRules.benefits}</p>}
          </div>
        )}
      </AdminFormDisclosure>
      {selected && (
        <AdminDialog title={reviewConfirmation ? "确认审核结果" : "申请详情"} placement="drawer" busy={busy}
          onClose={reviewConfirmation ? () => setConfirmation(null) : closeDetail}>
          <div className="operations-review-step" ref={reviewStep} tabIndex={-1}>
            {reviewConfirmation ? (
              <>
                <p>确认{reviewConfirmation.decision === "approved" ? "通过" : "拒绝"}这份申请？审核意见将对本人显示。</p>
                <div className="admin-dialog-actions operations-review-actions">
                  <Button tag="button" type="button" variant="outline" onClick={() => setConfirmation(null)}>取消</Button>
                  <Button tag="button" type="button" theme="primary" disabled={blocked} onClick={confirm}>确认审核</Button>
                </div>
              </>
            ) : (
              <>
                {detailLoading && <p role="status" className="inline-message">正在读取申请详情…</p>}
                {detailError && (
                  <div className="operations-review-error">
                    <p role="alert">{detailError}</p>
                    <Button tag="button" type="button" variant="outline" onClick={() => void open(selected)}>重试读取详情</Button>
                  </div>
                )}
                {detail && (
                  <>
                    <Tag size="small" variant="light" theme={statusThemes[detail.status as keyof typeof statusThemes] ?? "default"}>
                      {labels[detail.status] || "状态待核对"}
                    </Tag>
                    <dl className="operations-review-facts">
                      <dt>个人介绍</dt><dd className="host-private-text">{detail.personal_introduction}</dd>
                      <dt>相关经验</dt><dd className="host-private-text">{detail.relevant_experience}</dd>
                      <dt>可参与时间</dt><dd className="host-private-text">{detail.availability}</dd>
                      <dt>联系方式</dt><dd className="host-private-text">{detail.contact_method}</dd>
                    </dl>
                    {detail.status === "pending" ? (
                      <form className="field-grid" onSubmit={(event) => { event.preventDefault(); startReview("approved"); }}>
                        <label className="full">
                          审核意见 <Mark />
                          <Textarea aria-label="审核意见" required rows={4} maxLength={2000} value={comment}
                            disabled={blocked} onChange={setComment} />
                        </label>
                        <div className="admin-dialog-actions operations-review-actions">
                          <Button tag="button" type="button" variant="outline" disabled={blocked || !comment.trim()}
                            onClick={() => startReview("rejected")}>拒绝申请</Button>
                          <Button tag="button" type="submit" theme="primary" disabled={blocked}>通过申请</Button>
                        </div>
                      </form>
                    ) : <p>审核意见：{detail.review_comment || "无"}</p>}
                  </>
                )}
              </>
            )}
          </div>
        </AdminDialog>
      )}
      {confirmation && confirmation.kind !== "review" && (
        <AdminDialog title={confirmation.kind === "publish" ? "确认发布规则" : "确认重读规则"} placement="compact"
          onClose={() => setConfirmation(null)}>
          <p>{confirmation.kind === "publish" ? "申请人将按新版本确认要求与支持。" : "读取服务器规则会替换当前未保存的修改。"}</p>
          <div className="admin-dialog-actions">
            <Button tag="button" type="button" variant="outline" onClick={() => setConfirmation(null)}>取消</Button>
            <Button tag="button" type="button" theme="primary" disabled={blocked} onClick={confirm}>
              {confirmation.kind === "publish" ? "确认发布" : "确认重读"}
            </Button>
          </div>
        </AdminDialog>
      )}
    </div>
  );
}
