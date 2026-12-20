"use client";
import {
  AutomaticRefundPanel,
  RefundConfirmationCheckbox,
} from "@/components/automatic-refund-panel";
import { AdminDialog } from "@/components/admin-dialog";
import { OwnedRecoveryStatus } from "@/components/owned-recovery-status";
import { useOwnedRecovery } from "@/components/use-owned-recovery";
import { RecordContact } from "@/components/record-contact";

import { AdminTDesignTable } from "@/components/admin-tdesign-table";

import { ArrowLeftIcon, ArrowRightIcon, RefreshIcon } from "tdesign-icons-react";
import { Alert, Button, Input, Textarea, type InputRef } from "tdesign-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ownedDefinitiveFailure,
  displayError,
  operationHeaders,
  operationKey,
} from "@/lib/api";
import { canReadAuditLog, canReadFinance } from "@/lib/admin-permissions";
import { formatCentsAsYuan } from "@/lib/money";
import { refundStatusLabel } from "@/lib/refund-display";
import {
  clearPendingRefundAction,
  hashRefundRequest,
  readPendingRefundAction,
  refundActionReceiptMatches,
  savePendingRefundAction,
  type PendingRefundAction,
  type RefundAction,
} from "@/lib/refund-action-recovery";
import { formatShanghaiDateTime } from "@/lib/time";
import type { AuthStatus, RefundCaseDetail } from "@/lib/types";

const statusLabels: Record<string, string> = {
  pending_manual: "待人工处理",
  processing: "处理中",
  failed: "处理失败",
  refunded: "已退款",
  rejected: "不予退款",
};

const reasonLabels: Record<string, string> = {
  hold_expired_after_payment: "支付后名额已过期",
  order_closed_after_payment: "订单关闭后到账",
  session_unavailable_after_payment: "活动场次不可参加",
  user_cancelled: "用户取消报名",
  session_cancelled: "活动场次取消",
  instance_cancelled: "整期活动下架",
  operator_adjustment: "人工更正",
};

const eventLabels: Record<string, string> = {
  processing_started: "开始处理",
  refund_completed: "退款完成",
  refund_failed: "处理失败",
  refund_rejected: "退款驳回",
};

const actionLabels: Record<RefundAction, string> = {
  start: "开始处理",
  fail: "登记处理失败",
  complete: "确认已退款",
  reject: "登记不予退款",
};

type RefundConfirmation = {
  kind: "complete" | "reject" | "discard";
  scope: string;
  version: number;
  operationKey?: string;
};

function availableActions(detail: RefundCaseDetail, auth: AuthStatus | null): RefundAction[] {
  if (!auth) return [];
  const actions: RefundAction[] = [];
  if (canReadFinance(auth)) {
    if (["pending_manual", "failed"].includes(detail.case.status)) actions.push("start");
    if (detail.case.status === "processing") actions.push("fail");
  }
  if (canReadAuditLog(auth)) {
    if (detail.case.status === "processing") actions.push("complete");
    if (["pending_manual", "processing", "failed"].includes(detail.case.status))
      actions.push("reject");
  }
  return actions;
}

function hasActionGrant(action: RefundAction, auth: AuthStatus): boolean {
  return action === "complete" || action === "reject"
    ? canReadAuditLog(auth)
    : canReadFinance(auth);
}

function configureProofInput(control: InputRef | null, id: string, maxLength: number) {
  const input = control?.inputElement;
  if (!input) return;
  // Set the label and validation attributes on TDesign's native input.
  input.id = id;
  input.maxLength = maxLength;
  input.required = true;
  input.setAttribute("aria-required", "true");
}

export default function RefundCasePage() {
  const params = useParams<{ caseId: string }>();
  const operationGuard = useOwnedRecovery(
    `xiangwan-admin:refund-operation-scope:v1:${params.caseId}`,
  );
  const api = operationGuard.request;
  const verifyOwner = operationGuard.check;
  const readScope = `${params.caseId}/${operationGuard.owner}`;
  const [recoveryError, setRecoveryError] = useState("");
  const [snapshot, setSnapshot] = useState<{
    scope: string;
    detail: RefundCaseDetail;
    auth: AuthStatus;
  } | null>(null);
  const currentSnapshot = snapshot?.scope === readScope ? snapshot : null;
  const detail = currentSnapshot?.detail ?? null;
  const auth = currentSnapshot?.auth ?? null;
  const [refreshKey, setRefreshKey] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [pending, setPending] = useState<PendingRefundAction | null>(null);
  const [action, setAction] = useState<RefundAction | "">("");
  const [failureReason, setFailureReason] = useState("");
  const [externalRefundID, setExternalRefundID] = useState("");
  const [evidenceReference, setEvidenceReference] = useState("");
  const [evidenceChecked, setEvidenceChecked] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const actionInFlight = useRef(false);
  const [actionError, setActionError] = useState("");
  const [actionSuccess, setActionSuccess] = useState("");
  const [confirmation, setConfirmation] = useState<RefundConfirmation | null>(null);
  const [automaticBlocked, setAutomaticBlocked] = useState(true);
  const legacyReviewOnly = !!pending && !pending.bodyDigest && pending.action !== "start";
  const manualFormDisabled = submitting || loading || !!error;
  const manualBlocked =
    loading || !!error || detail?.manual_actions_allowed === false || automaticBlocked;
  const refreshCase = useCallback(() => setRefreshKey((value) => value + 1), []);

  useEffect(() => {
    if (!operationGuard.ready) return;
    let restored: PendingRefundAction | null;
    try {
      restored = readPendingRefundAction(params.caseId, operationGuard.owner);
      setRecoveryError("");
    } catch (reason) {
      setRecoveryError(displayError(reason));
      return;
    }
    setPending(restored);
    setAction(restored?.action || "");
    setFailureReason("");
    setExternalRefundID("");
    setEvidenceReference("");
    setEvidenceChecked(false);
    setActionError("");
    setActionSuccess("");
  }, [params.caseId, operationGuard.ready, operationGuard.owner]);

  useEffect(() => {
    if (!operationGuard.ready || recoveryError) return;
    const request = new AbortController();
    setLoading(true);
    setError("");
    void Promise.all([
      api<RefundCaseDetail>(`/refund-cases/${encodeURIComponent(params.caseId)}`, {
        signal: request.signal,
      }),
      api<AuthStatus>("/auth/status", { signal: request.signal }),
    ])
      .then(([value, status]) => {
        if (request.signal.aborted) return;
        if (value.case.case_id !== params.caseId || !Array.isArray(value.events)) {
          throw new Error("退款详情与当前记录不匹配");
        }
        setSnapshot({ scope: readScope, detail: value, auth: status });
      })
      .catch(async (reason: unknown) => {
        if (request.signal.aborted) return;
        try {
          await verifyOwner();
        } catch {
          if (!request.signal.aborted) setSnapshot(null);
        }
        if (!request.signal.aborted) setError(displayError(reason));
      })
      .finally(() => {
        if (!request.signal.aborted) setLoading(false);
      });
    return () => request.abort();
  }, [params.caseId, readScope, refreshKey, operationGuard.ready, api, verifyOwner, recoveryError]);

  function chooseAction(next: RefundAction) {
    if (pending || actionInFlight.current) return;
    setAction(next);
    setFailureReason("");
    setExternalRefundID("");
    setEvidenceReference("");
    setEvidenceChecked(false);
    setActionError("");
    setActionSuccess("");
  }

  function openConfirmation(kind: RefundConfirmation["kind"], version: number) {
    setConfirmation({ kind, scope: readScope, version, operationKey: pending?.operationKey });
  }

  async function submitAction(confirmed?: "complete" | "reject") {
    if (
      !operationGuard.ready ||
      recoveryError ||
      loading ||
      !!error ||
      (manualBlocked && !pending) ||
      !detail ||
      !auth ||
      !action ||
      actionInFlight.current ||
      !hasActionGrant(action, auth) ||
      (!pending && !availableActions(detail, auth).includes(action)) ||
      legacyReviewOnly ||
      (pending && (pending.action !== action || pending.caseId !== detail.case.case_id))
    )
      return;
    const reason = failureReason.trim();
    const refundID = externalRefundID.trim();
    const reference = evidenceReference.trim();
    if ((action === "fail" || action === "reject") && !reason) {
      setActionError("请填写处理原因。");
      return;
    }
    if (action === "complete" && (!refundID || !reference || !evidenceChecked)) {
      setActionError("请核对商户渠道的最终成功结果，并填写退款单号和官方记录引用。");
      return;
    }
    if ((action === "complete" || action === "reject") && confirmed !== action) {
      openConfirmation(action, detail.case.version);
      return;
    }
    const replay = pending !== null;
    let operation: PendingRefundAction = pending || {
      caseId: detail.case.case_id,
      action,
      expectedVersion: detail.case.version,
      operationKey: operationKey(),
    };
    const body = JSON.stringify({
      action,
      expected_version: operation.expectedVersion,
      successful_refund_cents: action === "complete" ? detail.case.requested_refund_cents : "0",
      external_refund_id: action === "complete" ? refundID : "",
      evidence_reference: action === "complete" ? reference : "",
      failure_reason: action === "fail" || action === "reject" ? reason : "",
    });
    actionInFlight.current = true;
    setSubmitting(true);
    setActionError("");
    setActionSuccess("");
    try {
      try {
        if (!replay || operation.bodyDigest) {
          const bodyDigest = await hashRefundRequest(body);
          if (replay && operation.bodyDigest !== bodyDigest) {
            throw new Error("填写的内容与原退款请求不一致，请核对上次的处理原因或财务凭证。");
          }
          if (!replay) operation = { ...operation, bodyDigest };
        }
        await operationGuard.check();
        savePendingRefundAction(operation, operationGuard.owner, replay);
      } catch (reason) {
        setActionError(`${displayError(reason)}。本次尚未提交退款操作。`);
        return;
      }
      setPending(operation);
      const receipt = await api<unknown>(
        `/refund-cases/${encodeURIComponent(operation.caseId)}/actions`,
        {
          method: "POST",
          headers: operationHeaders(operation.operationKey),
          body,
        },
      );
      if (!refundActionReceiptMatches(receipt, operation, detail.case.requested_refund_cents)) {
        throw new Error("服务返回的退款回执与当前记录不匹配，请核对时间线。");
      }
      if (!clearPendingRefundAction(operation, operationGuard.owner)) {
        setActionError("服务端已返回回执，但本地恢复记录未能清理。请继续核对原操作。");
        return;
      }
      setPending(null);
      setAction("");
      setFailureReason("");
      setExternalRefundID("");
      setEvidenceReference("");
      setEvidenceChecked(false);
      setActionSuccess(`${actionLabels[action]}的回执已核对。`);
      refreshCase();
    } catch (reason: unknown) {
      if (!replay && ownedDefinitiveFailure(reason)) {
        const ownerVerified = await operationGuard.check().then(() => true, () => false);
        if (ownerVerified && clearPendingRefundAction(operation, operationGuard.owner)) {
          setPending(null);
          setActionError(displayError(reason));
          refreshCase();
        } else setActionError("本地恢复记录未能清理，请继续核对原操作。");
      } else {
        setActionError(
          `${displayError(reason)}。结果尚未确认，请核对时间线后使用原操作键重试。`,
        );
        refreshCase();
      }
    } finally {
      actionInFlight.current = false;
      setSubmitting(false);
    }
  }

  async function discardPendingAction() {
    if (!pending || loading || error || actionInFlight.current) return;
    actionInFlight.current = true;
    setSubmitting(true);
    try {
      await operationGuard.check();
      if (!clearPendingRefundAction(pending, operationGuard.owner))
        throw new Error("恢复记录已变化或未能清理，请刷新时间线核对。");
      setPending(null);
      setAction("");
      setActionError("");
      refreshCase();
    } catch (reason) {
      setActionError(displayError(reason));
    } finally {
      actionInFlight.current = false;
      setSubmitting(false);
    }
  }

  function confirmRefundAction() {
    const current = confirmation;
    setConfirmation(null);
    if (!current || !detail || current.scope !== readScope) return;
    if (current.version !== detail.case.version || current.operationKey !== pending?.operationKey) {
      setActionError("退款详情已更新，请核对当前金额和操作后重新确认。");
      return;
    }
    if (current.kind === "discard") void discardPendingAction();
    else if (current.kind === action) void submitAction(current.kind);
  }

  const actions = detail && !manualBlocked ? availableActions(detail, auth) : [];
  if (!operationGuard.ready || recoveryError)
    return (
      <div className="page-content">
        <Link className="back-link" href="/refunds">
          返回退款管理
        </Link>
        <OwnedRecoveryStatus recovery={operationGuard} />
        {recoveryError && (
          <p role="alert" className="inline-message">
            {recoveryError}
          </p>
        )}
      </div>
    );
  const pendingVersionChanged = Boolean(
    pending && detail && pending.expectedVersion !== detail.case.version,
  );

  return (
    <div className="page-content detail-page">
      <Link className="back-link" href="/refunds">
        <ArrowLeftIcon /> 返回退款管理
      </Link>
      {detail && loading && (
        <div role="status" className="inline-message">
          正在更新退款详情…
        </div>
      )}
      {detail && error && (
        <div role="alert">
          <Alert theme="warning" message={`刷新未完成，当前显示上次读取的退款详情。${error}`} />
        </div>
      )}
      {loading && !detail ? (
        <div role="status" className="inline-message">
          正在读取退款详情…
        </div>
      ) : error && !detail ? (
        <div role="alert">
          <Alert theme="warning" message={error} />
          <Button tag="button" variant="outline" onClick={refreshCase}>
            重新读取退款详情
          </Button>
        </div>
      ) : (
        detail && (
          <>
            <section className="detail-hero">
              <div>
                <span className="eyebrow">退款记录</span>
                <h2>{detail.case.instance_title}</h2>
                <p>
                  {detail.case.series_title} · {detail.case.session_title}
                </p>
              </div>
              <span className={`status-pill ${detail.case.status}`}>
                {refundStatusLabel(detail.case)}
              </span>
            </section>
            <div className="fact-grid">
              <article>
                <span>退款原因</span>
                <b>{reasonLabels[detail.case.reason_code] || detail.case.reason_code}</b>
                <small>以服务端登记为准</small>
              </article>
              <article>
                <span>应退金额</span>
                <b>{formatCentsAsYuan(detail.case.requested_refund_cents)}</b>
                <small>人民币</small>
              </article>
              <article>
                <span>已退金额</span>
                <b>{formatCentsAsYuan(detail.case.successful_refund_cents)}</b>
                <small>仅在退款完成后计入</small>
              </article>
              <article>
                <span>最近更新</span>
                <b>{formatShanghaiDateTime(detail.case.updated_at)}</b>
                <small>创建于 {formatShanghaiDateTime(detail.case.created_at)}</small>
              </article>
            </div>
            {detail.coupon_adjustment_pending && (
              <p className="inline-message warning" role="status">
                现金退款已登记成功，优惠券正在补记。刷新可查看处理结果。
              </p>
            )}
            <AutomaticRefundPanel
              key={"automatic-" + params.caseId}
              caseId={params.caseId}
              version={detail.case.version}
              caseStatus={detail.case.status}
              maximum={detail.case.requested_refund_cents}
              disabled={manualFormDisabled || !!pending}
              manualActionsAllowed={detail.manual_actions_allowed}
              onBlocked={setAutomaticBlocked}
              onCaseRefresh={refreshCase}
            />
            {(actions.length > 0 || pending || actionSuccess) && (
              <section className="panel refund-action-panel">
                <div className="panel-head">
                  <div>
                    <h3>人工退款处理</h3>
                    <p>先在订单的原支付商户办理退款，再登记渠道结果。</p>
                    {detail.original_payment_merchant_suffix && (
                      <p>
                        原支付商户尾号 {detail.original_payment_merchant_suffix}
                        。更换收款商户后，历史订单仍由原商户退款。
                      </p>
                    )}
                  </div>
                </div>
                {actionSuccess && (
                  <div role="status" className="refund-panel-notice">
                    <Alert theme="success" message={actionSuccess} />
                  </div>
                )}
                {pending && (
                  <div className="refund-panel-notice">
                    <Alert
                      theme="warning"
                      message={
                        <>
                          检测到上次提交结果未确认：{actionLabels[pending.action]}，基于版本{" "}
                          {pending.expectedVersion}。
                          {legacyReviewOnly
                            ? "这条旧记录缺少请求摘要。请核对服务端时间线及相关凭证，确认后可清除操作键。"
                            : pendingVersionChanged
                              ? "当前记录版本已变化，可核对时间线后重试原请求。"
                              : "请核对时间线后重试原请求。"}
                          {!legacyReviewOnly && pending.action !== "start" &&
                            "重新打开页面后，请逐字填写与上次相同的原因或凭证。"}
                        </>
                      }
                    />
                  </div>
                )}
                {actionError && (
                  <div role="alert" className="refund-panel-notice">
                    <Alert theme="error" message={actionError} />
                  </div>
                )}
                {pending && (
                  <Button
                    tag="button"
                    type="button"
                    variant="outline"
                    disabled={manualFormDisabled}
                    onClick={() => openConfirmation("discard", detail.case.version)}
                  >
                    已核对，清除待核对操作
                  </Button>
                )}
                {!pending && (
                  <div className="refund-action-choices">
                    {actions.map((option) => (
                      <Button
                        key={option}
                        tag="button"
                        type="button"
                        theme="default"
                        variant={action === option ? "base" : "outline"}
                        aria-pressed={action === option}
                        disabled={manualFormDisabled}
                        onClick={() => chooseAction(option)}
                      >
                        {actionLabels[option]}
                      </Button>
                    ))}
                  </div>
                )}
                {action &&
                  !legacyReviewOnly &&
                  auth &&
                  hasActionGrant(action, auth) &&
                  (pending || actions.includes(action)) && (
                    <div className="refund-action-form">
                      <h4>{actionLabels[action]}</h4>
                      {action === "start" && (
                        <p>财务人员领取该退款单，核对关联订单和应退金额后开始在外部渠道办理。</p>
                      )}
                      {(action === "fail" || action === "reject") && (
                        <div className="refund-form-field">
                          <label htmlFor="manual-refund-reason">
                            {action === "fail"
                              ? "渠道失败或无法核实的原因"
                              : "确实无需退款的业务依据"}{" "}
                            <span className="required-mark" aria-hidden="true">
                              *
                            </span>
                          </label>
                          <Textarea
                            id="manual-refund-reason"
                            rows={3}
                            maxLength={500}
                            value={failureReason}
                            disabled={manualFormDisabled}
                            onChange={setFailureReason}
                            required
                            aria-required={true}
                          />
                        </div>
                      )}
                      {action === "complete" && (
                        <>
                          <p>
                            只有另一名超级管理员核对商户渠道的最终成功结果后，才能确认完成。应退金额：
                            <b>{formatCentsAsYuan(detail.case.requested_refund_cents)}</b>。
                          </p>
                          <div className="refund-form-fields">
                            <div className="refund-form-field">
                              <label htmlFor="external-refund-id">
                                外部退款单号{" "}
                                <span className="required-mark" aria-hidden="true">
                                  *
                                </span>
                              </label>
                              <Input
                                ref={(control) =>
                                  configureProofInput(control, "external-refund-id", 128)
                                }
                                value={externalRefundID}
                                disabled={manualFormDisabled}
                                onChange={setExternalRefundID}
                              />
                            </div>
                            <div className="refund-form-field">
                              <label htmlFor="refund-evidence-reference">
                                官方记录引用{" "}
                                <span className="required-mark" aria-hidden="true">
                                  *
                                </span>
                              </label>
                              <Input
                                ref={(control) =>
                                  configureProofInput(control, "refund-evidence-reference", 500)
                                }
                                value={evidenceReference}
                                disabled={manualFormDisabled}
                                onChange={setEvidenceReference}
                              />
                            </div>
                          </div>
                          <RefundConfirmationCheckbox
                            checked={evidenceChecked}
                            disabled={manualFormDisabled}
                            onChange={setEvidenceChecked}
                          >
                            我已核对渠道状态为最终成功、退款单号和成功金额均一致。
                          </RefundConfirmationCheckbox>
                        </>
                      )}
                      <Button
                        tag="button"
                        type="button"
                        theme="primary"
                        disabled={manualFormDisabled}
                        loading={submitting}
                        onClick={() => void submitAction()}
                      >
                        {submitting
                          ? "正在提交…"
                          : pending
                            ? `使用原操作键重试${actionLabels[action]}`
                            : actionLabels[action]}
                      </Button>
                    </div>
                  )}
              </section>
            )}
            <section className="panel">
              <div className="panel-head">
                <div>
                  <h3>处理时间线</h3>
                  <p>记录服务端状态变化；财务凭证和经办备注不在本页展示。</p>
                </div>
                <Button
                  tag="button"
                  type="button"
                  variant="outline"
                  icon={<RefreshIcon aria-hidden />}
                  disabled={loading}
                  onClick={refreshCase}
                >
                  刷新
                </Button>
              </div>
              <AdminTDesignTable
                rowKey="historyKey"
                data={[
                  {
                    historyKey: `${detail.case.case_id}:created`,
                    occurredAt: detail.case.created_at,
                    eventLabel: "创建退款记录",
                    statusChange: statusLabels.pending_manual,
                    refundAmount: "—",
                  },
                  ...detail.events.map((event) => ({
                    historyKey: `${detail.case.case_id}:event:${event.sequence}`,
                    occurredAt: event.occurred_at,
                    eventLabel: eventLabels[event.type] || event.type,
                    statusChange: `${statusLabels[event.from_status] || event.from_status} → ${statusLabels[event.to_status] || event.to_status}`,
                    refundAmount: event.type === "refund_completed" ? formatCentsAsYuan(event.successful_refund_cents) : "—",
                  })),
                ]}
                columns={[
                  { colKey: "occurredAt", title: "时间", cell: ({ row }) => formatShanghaiDateTime(row.occurredAt) },
                  { colKey: "eventLabel", title: "事件" },
                  { colKey: "statusChange", title: "状态变化" },
                  { colKey: "refundAmount", title: "已退金额" },
                ]}
              />
            </section>
            <RecordContact
              key={"contact-" + detail.case.case_id}
              path={`/refund-cases/${detail.case.case_id}/contact`}
              registrationId={detail.case.registration_id}
              name={detail.case.contact_name}
              phone={detail.case.contact_phone}
            />
            <section className="panel">
              <h3>关联记录</h3>
              <p>退款单号：{detail.case.case_id}</p>
              <p>报名号：{detail.case.registration_id}</p>
              <Link className="table-link" href={`/orders/${detail.case.order_id}`}>
                查看关联订单 <ArrowRightIcon />
              </Link>
            </section>
          </>
        )
      )}
      {detail && confirmation && confirmation.scope === readScope && (
        <AdminDialog title="确认退款操作" onClose={() => setConfirmation(null)} placement="compact">
          <p>
            {confirmation.kind === "complete"
              ? `确认已在商户渠道核实退款成功，金额为 ${formatCentsAsYuan(detail.case.requested_refund_cents)}。此操作无法撤销。`
              : confirmation.kind === "reject"
                ? "请确认有明确业务依据，确实无需退款。此操作无法撤销。"
                : "请先核对退款时间线和商户渠道记录。清除操作键后，退款状态仍以服务端记录为准。"}
          </p>
          <div className="panel-actions refund-confirmation-actions">
            <Button tag="button" variant="outline" onClick={() => setConfirmation(null)}>
              取消
            </Button>
            <Button
              tag="button"
              theme="danger"
              disabled={submitting || loading || !!error}
              onClick={confirmRefundAction}
            >
              {confirmation.kind === "discard" ? "清除操作键" : "确认登记"}
            </Button>
          </div>
        </AdminDialog>
      )}
    </div>
  );
}
