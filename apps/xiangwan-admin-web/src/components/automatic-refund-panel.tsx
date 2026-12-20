"use client";
import { OwnedRecoveryStatus } from "@/components/owned-recovery-status";

import { useEffect, useRef, useState } from "react";
import { RefreshIcon } from "tdesign-icons-react";
import { Alert, Button, Checkbox, Input, Textarea, type CheckboxProps } from "tdesign-react";
import { displayError, operationKey, ownedDefinitiveFailure } from "@/lib/api";
import { formatCentsAsYuan, yuanToCents } from "@/lib/money";
import { hashRefundRequest } from "@/lib/refund-action-recovery";
import { useOwnedRecovery } from "./use-owned-recovery";

type Execution = {
  status: string;
  out_refund_no: string;
  refund_cents: string;
  attempt_count: number;
  last_error: string;
  updated_at: string;
};
type Status = { available: boolean; unavailable_reason?: string; execution?: Execution };
type Pending = {
  operation: string;
  case_id: string;
  version: number;
  refund_cents: string;
  note_hash: string;
};
const statusLabels: Record<string, string> = {
  queued: "已批准 · 等待提交",
  unknown: "渠道结果待核实",
  PROCESSING: "微信退款处理中",
  ABNORMAL: "退款异常 · 需核对渠道",
  CLOSED: "退款已关闭",
  SUCCESS: "微信确认退款成功",
};
const errorLabels: Record<string, string> = {
  insufficient_funds: "商户退款资金不足",
  funding_unavailable: "资金核验暂不可用",
  payment_not_eligible: "原支付单待核实",
  coupon_adjustment_pending: "微信退款已完成，优惠券仍待处理",
  query_unavailable: "渠道查单暂不可用",
  accepted_refund_not_found: "已受理退款待核对",
  lease_expiring: "等待下一次安全处理",
  submission_unknown: "提交结果待核实",
  submission_unconfirmed: "提交结果待核实",
  invalid_provider_result: "渠道回执不匹配，正在继续核对",
};
function valid(value: unknown): value is Pending {
  if (!value || typeof value !== "object") return false;
  const p = value as Pending;
  return (
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(p.operation) &&
    /^[0-9a-f-]{36}$/.test(p.case_id) &&
    Number.isSafeInteger(p.version) &&
    p.version >= 1 &&
    /^[1-9][0-9]*$/.test(p.refund_cents) &&
    p.refund_cents.length <= 19 &&
    /^[0-9a-f]{64}$/.test(p.note_hash)
  );
}

function matchesApprovalReceipt(result: Execution | null, request: Pending): boolean {
  // POST returns the original approval. The current channel status comes from GET.
  return result?.status === "queued" &&
    result.out_refund_no === "XWR" + request.case_id.replaceAll("-", "") &&
    result.refund_cents === request.refund_cents &&
    result.attempt_count === 0 && result.last_error === "" &&
    typeof result.updated_at === "string" && Number.isFinite(Date.parse(result.updated_at));
}

export function RefundConfirmationCheckbox({ children, ...props }: Pick<CheckboxProps, "children" | "checked" | "disabled" | "onChange">) {
  return (
    <Checkbox
      {...props}
      className="refund-evidence-check"
      ref={(label) => {
        const input = label?.querySelector("input");
        if (!label || !input) return;
        // TDesign places the tab stop on the label. The native checkbox handles Space.
        label.removeAttribute("tabindex");
        input.tabIndex = 0;
        input.required = true;
        input.setAttribute("aria-required", "true");
      }}
    >
      <span aria-hidden="true" className="required-mark">*</span>{" "}
      {children}
    </Checkbox>
  );
}

export function AutomaticRefundPanel({
  caseId,
  version,
  caseStatus,
  maximum,
  disabled,
  manualActionsAllowed,
  onBlocked,
  onCaseRefresh,
}: {
  caseId: string;
  version: number;
  caseStatus: string;
  maximum: string;
  disabled: boolean;
  manualActionsAllowed?: boolean;
  onBlocked: (value: boolean) => void;
  onCaseRefresh: () => void;
}) {
  const recoveryKey = "xiangwan-automatic-refund-v1:" + caseId;
  const recovery = useOwnedRecovery(recoveryKey);
  const [state, setState] = useState<Status | null>(null);
  const [revision, setRevision] = useState(0);
  const [pending, setPending] = useState<Pending | null>(null);
  const [clearedRecoveryRaw, setClearedRecoveryRaw] = useState("");
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const approvalInFlight = useRef(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [statusError, setStatusError] = useState("");
  const lastTerminalRefresh = useRef("");
  const executionStatus = state?.execution?.status;
  const formDisabled = disabled || busy || !recovery.ready;
  useEffect(() => {
    if (!recovery.ready) {
      setState(null);
      return;
    }
    setStatusError("");
    let active = true;
    void recovery
      .request<Status>(`/refund-cases/${caseId}/automatic-execution`)
      .then((result) => {
        if (
          typeof result.available !== "boolean" ||
          (result.execution &&
            (!statusLabels[result.execution.status] ||
              !/^[1-9][0-9]*$/.test(result.execution.refund_cents) ||
              !result.execution.out_refund_no))
        ) {
          throw new Error("退款渠道状态无法核对，请重试读取。");
        }
        if (!active) return;
        setState(result);
        const execution = result.execution;
        if (execution && ["SUCCESS", "CLOSED"].includes(execution.status)) {
          const terminalRead = `${caseId}/${revision}/${execution.out_refund_no}/${execution.status}`;
          if (lastTerminalRefresh.current !== terminalRead) {
            lastTerminalRefresh.current = terminalRead;
            onCaseRefresh();
          }
        }
      })
      .catch((reason) => {
        if (active) setStatusError(displayError(reason));
      });
    return () => {
      active = false;
    };
  }, [caseId, version, revision, recovery, onCaseRefresh]);
  useEffect(() => {
    const channelOwnsCase = state?.execution && state.execution.status !== "CLOSED";
    const initialRecoveryUnresolved = recovery.raw && recovery.raw !== clearedRecoveryRaw;
    const pendingApproval = !recovery.ready || Boolean(initialRecoveryUnresolved || pending || busy);
    const unavailable = manualActionsAllowed !== true && (!state || Boolean(statusError));
    onBlocked(Boolean(channelOwnsCase) || pendingApproval || unavailable);
  }, [
    recovery.ready,
    recovery.raw,
    clearedRecoveryRaw,
    state,
    pending,
    busy,
    statusError,
    manualActionsAllowed,
    onBlocked,
  ]);
  useEffect(() => {
    if (!recovery.ready || !recovery.raw || recovery.raw === clearedRecoveryRaw) return;
    try {
      const p: unknown = JSON.parse(recovery.raw);
      if (!valid(p) || p.case_id !== caseId) throw Error();
      setPending(p);
      setAmount(formatCentsAsYuan(p.refund_cents).slice(1));
      onBlocked(true);
    } catch {
      recovery.block();
    }
  }, [caseId, recovery, clearedRecoveryRaw, onBlocked]);
  useEffect(() => {
    setAmount(formatCentsAsYuan(maximum).slice(1));
  }, [caseId, maximum]);
  useEffect(() => {
    if (
      !executionStatus ||
      ["SUCCESS", "CLOSED"].includes(executionStatus) ||
      busy ||
      !recovery.ready
    )
      return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") setRevision((value) => value + 1);
    }, 15000);
    return () => window.clearInterval(timer);
  }, [executionStatus, busy, recovery.ready]);
  async function approve() {
    if (
      approvalInFlight.current ||
      disabled ||
      !recovery.ready ||
      (!pending &&
        (!state?.available || state.execution || caseStatus !== "pending_manual" || version !== 1))
    )
      return;
    const cents = pending ? pending.refund_cents : String(yuanToCents(amount) || 0);
    if (!/^[1-9][0-9]*$/.test(cents) || !/^\d+$/.test(maximum) || BigInt(cents) > BigInt(maximum)) {
      setError("请输入不超过申请金额的退款金额，最多两位小数。");
      return;
    }
    const operatorNote = note.trim();
    if (!operatorNote || Array.from(operatorNote).length > 1000 || !checked) {
      setError("请填写 1 至 1000 字的审核说明并确认金额；部分退款请说明依据和差额处理。");
      return;
    }
    const replay = pending !== null;
    approvalInFlight.current = true;
    setBusy(true);
    setError("");
    setSuccess("");
    let raw = "";
    let dispatched = false;
    try {
      const hash = await hashRefundRequest(operatorNote);
      if (pending && hash !== pending.note_hash)
        throw Error("请逐字重新填写原审核说明，原操作键和金额已保留。");
      const request = pending || {
        operation: operationKey(),
        case_id: caseId,
        version,
        refund_cents: cents,
        note_hash: hash,
      };
      raw = JSON.stringify(request);
      const headers = await recovery.headers(request.operation);
      if (replay) {
        if (recovery.storage.getItem(recoveryKey) !== raw)
          throw new Error("恢复记录已变化，请刷新后使用原操作键核对。");
      } else {
        recovery.write(raw);
      }
      setPending(request);
      onBlocked(true);
      dispatched = true;
      const result = await recovery.request<Execution>(
        `/refund-cases/${request.case_id}/automatic-approvals`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            expected_version: request.version,
            refund_cents: request.refund_cents,
            operator_note: operatorNote,
          }),
        },
      );
      if (!matchesApprovalReceipt(result, request))
        throw Error("微信退款批准回执无法核对，请使用原操作键重试。");
      if (!recovery.clear(raw)) throw Error("恢复记录尚待核对");
      setClearedRecoveryRaw(raw);
      setPending(null);
      setChecked(false);
      setNote("");
      setSuccess("已核对微信退款批准回执。");
      setRevision((n) => n + 1);
      onCaseRefresh();
    } catch (reason) {
      if (!replay && dispatched && ownedDefinitiveFailure(reason)) {
        const ownerVerified = await recovery.check().then(() => true, () => false);
        if (ownerVerified && recovery.clear(raw)) {
          setClearedRecoveryRaw(raw);
          setPending(null);
          setRevision((n) => n + 1);
        }
      }
      setError(displayError(reason));
    } finally {
      approvalInFlight.current = false;
      setBusy(false);
    }
  }
  return (
    <section className="panel automatic-refund-panel">
      <OwnedRecoveryStatus recovery={recovery} />
      <div className="panel-head">
        <div>
          <h2>微信原路退款</h2>
          <p>
            批准前核对原支付单，微信按商户资金受理退款。批准与到账分别记录，结果不明时按原退款单号核对。
          </p>
        </div>
        <Button
          tag="button"
          type="button"
          variant="outline"
          icon={<RefreshIcon aria-hidden />}
          disabled={busy || !recovery.ready}
          onClick={() => {
            setStatusError("");
            setRevision((n) => n + 1);
          }}
        >
          刷新渠道状态
        </Button>
      </div>
      {(error || statusError) && (
        <div role="alert" className="refund-panel-notice">
          <Alert theme="error" message={error || statusError} />
        </div>
      )}
      {success && (
        <div role="status" className="refund-panel-notice">
          <Alert theme="success" message={success} />
        </div>
      )}
      {recovery.ready && !state && !statusError && (
        <p role="status" className="refund-panel-notice">正在核对退款处理方式…</p>
      )}
      {state?.execution && (
        <div className="automatic-refund-status">
          <b>{statusLabels[state.execution.status] || "状态待核对"}</b>
          <p>批准金额：{formatCentsAsYuan(state.execution.refund_cents)}</p>
          <p>商户退款单号：{state.execution.out_refund_no}</p>
          {state.execution.last_error && (
            <p>{errorLabels[state.execution.last_error] || "渠道结果待核对，请保留原单继续查询"}</p>
          )}
          <p>
            {state.execution.status === "CLOSED"
              ? "微信已关闭原退款单。财务核对原商户后，可按人工流程继续处理并登记新退款凭证。"
              : "此退款单由微信执行，处理结果以渠道回执为准。"}
          </p>
        </div>
      )}
      {state && !state.available && !state.execution && !pending && (
        <div className="refund-panel-notice">
          <Alert theme="info" message={state.unavailable_reason || "当前尚未启用自动退款，请按下方人工流程处理。"} />
        </div>
      )}
      {(pending ||
        (state?.available &&
          !state.execution &&
          caseStatus === "pending_manual" &&
          version === 1)) && (
        <div className="automatic-refund-form">
          {pending && (
            <Alert theme="warning" message="上次批准结果尚未核对。本页面只保存操作键、金额和说明摘要，请重新填写原审核说明后核对同一请求。" />
          )}
          <div className="refund-form-field refund-amount-field">
            <label htmlFor="automatic-refund-amount">
              退款金额（元） <span className="required-mark" aria-hidden="true">*</span>
            </label>
            <Input
              ref={(control) => {
                const input = control?.inputElement;
                if (!input) return;
                input.id = "automatic-refund-amount";
                input.inputMode = "decimal";
                input.required = true;
                input.setAttribute("aria-required", "true");
                input.setAttribute("aria-describedby", "automatic-refund-maximum");
              }}
              value={amount}
              disabled={formDisabled || !!pending}
              onChange={setAmount}
            />
            <p id="automatic-refund-maximum">申请金额 {formatCentsAsYuan(maximum)}。</p>
          </div>
          {/^\d+$/.test(maximum) &&
            yuanToCents(amount) !== null &&
            BigInt(yuanToCents(amount) || 0) < BigInt(maximum) && (
              <Alert theme="warning" message="本次为部分退款。当前退款单结案后无法再次批准差额，请在审核说明中写清差额处理依据。" />
            )}
          <div className="refund-form-field">
            <label htmlFor="automatic-refund-note">
              审核说明 <span className="required-mark" aria-hidden="true">*</span>
            </label>
            <Textarea
              id="automatic-refund-note"
              rows={3}
              maxLength={1000}
              value={note}
              disabled={formDisabled}
              onChange={setNote}
              required
              aria-required={true}
            />
          </div>
          <RefundConfirmationCheckbox checked={checked} disabled={formDisabled} onChange={setChecked}>
            已核对本笔金额及处理依据，确认发起微信原路退款
          </RefundConfirmationCheckbox>
          <Button
            tag="button"
            type="button"
            theme="primary"
            disabled={formDisabled || !checked || !note.trim()}
            loading={busy}
            onClick={() => void approve()}
          >
            {busy ? "正在核对并提交批准…" : pending ? "核对并重试原批准请求" : "核对并批准退款"}
          </Button>
        </div>
      )}
    </section>
  );
}
