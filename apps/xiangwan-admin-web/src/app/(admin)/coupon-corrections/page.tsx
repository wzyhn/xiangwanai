"use client";
import { ActivityEditorInput } from "@/components/activity-editor-input";
import { ActivitySelect } from "@/components/activity-select";
import { AdminDialog } from "@/components/admin-dialog";
import { AdminFormDisclosure } from "@/components/admin-form-disclosure";
import { AdminTDesignTable } from "@/components/admin-tdesign-table";
import { OwnedRecoveryStatus } from "@/components/owned-recovery-status";
import { useOwnedRecovery } from "@/components/use-owned-recovery";

import { RefreshIcon } from "tdesign-icons-react";
import { Button, Tag, Textarea } from "tdesign-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ApiError, displayError, ownedDefinitiveFailure } from "@/lib/api";
import { parseCorrectionAction, type CorrectionAction } from "@/lib/coupon-correction-recovery";
import {
  parsePendingCouponReplenishment,
  type PendingCouponReplenishment,
} from "@/lib/coupon-replenishment-recovery";
import { formatShanghaiDateTime } from "@/lib/time";
import type { CouponCorrectionPage } from "@/lib/types";

const pageSize = 50;
const replenishmentRecoveryKey = "xiangwan:coupon-replenishment:v1";
const correctionRecoveryKey = "xiangwan:coupon-correction-action:v1";
const correctionStatus = {
  pending: { label: "待处理", theme: "warning" },
  processing: { label: "处理中", theme: "primary" },
  resolved: { label: "已登记结案", theme: "success" },
} as const;

type CorrectionItem = CouponCorrectionPage["items"][number];
type CouponCorrectionReceipt = {
  correction_entry_id: string;
  coupon_id: string;
  status: "processing" | "resolved";
  version: number;
  evidence_kind?: "financial" | "entitlement";
  adjustment_cents: string;
  recorded_at: string;
};
type CouponPolicyActivationReceipt = {
  policy_version: string;
  enabled: boolean;
  effective_at: string;
  recorded_at: string;
  duplicate: boolean;
};

type CouponReplenishmentReceipt = {
  source_coupon_id: string;
  business_key: string;
  coupon_ids: string[];
  granted_at: string;
  duplicate: boolean;
};

function sourceStatus(item: CorrectionItem) {
  return item.related_entry_type === "redeemed" ? "已核销" :
    item.related_entry_type === "held" ? "已预占" : item.related_entry_type;
}

function validUUID(value: unknown): value is string {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value) &&
    value !== "00000000-0000-0000-0000-000000000000";
}

function validTimestamp(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function canSelectCorrection(item: CorrectionItem) {
  return (item.handling_status === "pending" && item.handling_version === 0) ||
    (item.handling_status === "processing" && item.handling_version === 1 &&
      (item.can_register_result === true || item.can_register_result === undefined));
}

function independentReviewerRefusal(error: unknown, command: CorrectionAction) {
  return command.body.action === "resolve" &&
    error instanceof ApiError && error.status === 403 && error.code === 30603 &&
    typeof error.data === "object" && error.data !== null && "reason" in error.data &&
    error.data.reason === "coupon_correction_requires_independent_reviewer";
}

function definitiveCouponFailure(error: unknown, replay: boolean) {
  // A failed generation check can return 409 before looking up a receipt.
  if (replay && error instanceof ApiError && error.status === 409) return false;
  return ownedDefinitiveFailure(error);
}

function base64UTF8(value: string): string {
  const bytes = new TextEncoder().encode(value);
  if (bytes.length === 0 || bytes.length > 4096)
    throw new Error("签收策略必须是 1–4096 字节的原始 JSON 文档。");
  return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""));
}

export default function CouponCorrectionsPage() {
  const operationGuard = useOwnedRecovery("xiangwan-admin:coupon-operation-scope:v1");
  if (!operationGuard.ready)
    return <div className="page-content"><OwnedRecoveryStatus recovery={operationGuard} /></div>;
  return <CouponCorrectionsContent key={operationGuard.owner} operationGuard={operationGuard} />;
}

function CouponCorrectionsContent({
  operationGuard,
}: {
  operationGuard: ReturnType<typeof useOwnedRecovery>;
}) {
  const api = operationGuard.request;
  const [pageNumber, setPageNumber] = useState(1);
  const [refreshKey, setRefreshKey] = useState(0);
  const [result, setResult] = useState<CouponCorrectionPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const snapshot = useRef<string | null>(null);
  const listRequest = useRef<AbortController | null>(null);
  const writeInFlight = useRef(false);
  const [policyPayload, setPolicyPayload] = useState("");
  const [policySignature, setPolicySignature] = useState("");
  const [policySubmitting, setPolicySubmitting] = useState(false);
  const [policyMessage, setPolicyMessage] = useState("");
  const [policyReceipt, setPolicyReceipt] = useState<CouponPolicyActivationReceipt | null>(null);
  const [sourceCouponID, setSourceCouponID] = useState("");
  const [replenishmentReason, setReplenishmentReason] = useState("");
  const [caseReference, setCaseReference] = useState("");
  const [pendingReplenishment, setPendingReplenishment] =
    useState<PendingCouponReplenishment | null>(null);
  const [replenishmentSubmitting, setReplenishmentSubmitting] = useState(false);
  const [replenishmentMessage, setReplenishmentMessage] = useState("");
  const [replenishmentReceipt, setReplenishmentReceipt] =
    useState<CouponReplenishmentReceipt | null>(null);
  const [selectedCorrection, setSelectedCorrection] = useState<CorrectionItem | null>(null);
  const [correctionNote, setCorrectionNote] = useState("");
  const [correctionKind, setCorrectionKind] = useState<"financial" | "entitlement">("financial");
  const [correctionReference, setCorrectionReference] = useState("");
  const [correctionCents, setCorrectionCents] = useState("");
  const [pendingCorrection, setPendingCorrection] = useState<CorrectionAction | null>(null);
  const [correctionSubmitting, setCorrectionSubmitting] = useState(false);
  const [correctionMessage, setCorrectionMessage] = useState("");
  const correctionRecovery = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!operationGuard.ready) return;
    try {
      const raw = operationGuard.storage.getItem(correctionRecoveryKey);
      const saved = parseCorrectionAction(raw);
      if (saved) {
        setPendingCorrection(saved);
        setCorrectionMessage("上次更正写入结果未知。请原样重试，服务端会返回原回执。");
      } else if (raw) {
        setCorrectionMessage("上次操作恢复记录不完整，请先核对服务端状态再操作。");
        operationGuard.block();
      }
    } catch {
      operationGuard.block();
      setCorrectionMessage("浏览器无法保存操作恢复记录；请启用会话存储后再提交。");
    }
  }, [operationGuard]);

  useEffect(() => {
    if (!operationGuard.ready) return;
    try {
      const raw = operationGuard.storage.getItem(replenishmentRecoveryKey);
      const saved = parsePendingCouponReplenishment(raw);
      if (!saved) {
        if (raw !== null) throw new Error("原补发恢复记录无法核对。");
        return;
      }
      setPendingReplenishment(saved);
      setSourceCouponID(saved.source_coupon_id);
      setReplenishmentReason(saved.reason);
      setCaseReference(saved.context);
      setReplenishmentMessage("上次补发结果尚未确认。请原样重试，服务端会返回同一批券的回执。");
    } catch {
      operationGuard.block();
    }
  }, [operationGuard]);

  useEffect(() => {
    if (!operationGuard.ready) return;
    const request = new AbortController();
    listRequest.current = request;
    const asOf = snapshot.current;
    const query = new URLSearchParams({ page: String(pageNumber), page_size: String(pageSize) });
    if (asOf) query.set("as_of", asOf);
    setLoading(true);
    setResult(null);
    setError("");
    void api<CouponCorrectionPage>(`/coupon-corrections?${query}`, { signal: request.signal })
      .then((value) => {
        if (request.signal.aborted) return;
        if (!value || value.page !== pageNumber || value.page_size !== pageSize ||
          !Array.isArray(value.items) || !Number.isSafeInteger(value.total) || value.total < 0 ||
          !validTimestamp(value.as_of) || (asOf && value.as_of !== asOf)) {
          throw new Error("异常标记列表与当前页不匹配，请重新读取。");
        }
        snapshot.current = value.as_of;
        setResult(value);
      })
      .catch((reason: unknown) => {
        if (!request.signal.aborted) setError(displayError(reason));
      })
      .finally(() => {
        if (!request.signal.aborted) setLoading(false);
      });
    return () => request.abort();
  }, [pageNumber, refreshKey, operationGuard.ready, api]);

  useEffect(() => {
    if (pendingCorrection && !correctionSubmitting) correctionRecovery.current?.focus();
  }, [pendingCorrection, correctionSubmitting]);

  function invalidateList() {
    listRequest.current?.abort();
    setLoading(true);
    setResult(null);
    setError("");
    if (!pendingCorrection) setSelectedCorrection(null);
  }

  function retryList() {
    invalidateList();
    setRefreshKey((value) => value + 1);
  }

  function refresh() {
    snapshot.current = null;
    setPageNumber(1);
    retryList();
  }

  function moveToPage(page: number) {
    invalidateList();
    setPageNumber(page);
  }

  function clearCheckpoint(key: string, request: string): boolean {
    try {
      if (operationGuard.storage.getItem(key) !== request) return false;
      operationGuard.storage.removeItem(key);
      return true;
    } catch {
      return false;
    }
  }

  async function activatePolicy() {
    if (writeInFlight.current) return;
    writeInFlight.current = true;
    setPolicySubmitting(true);
    setPolicyMessage("");
    setPolicyReceipt(null);
    try {
      const payload = base64UTF8(policyPayload);
      let expected: Pick<CouponPolicyActivationReceipt, "policy_version" | "enabled" | "effective_at">;
      try {
        expected = JSON.parse(policyPayload);
      } catch {
        throw new Error("请粘贴完整的原始签收策略 JSON。");
      }
      if (!expected || typeof expected.policy_version !== "string" ||
        typeof expected.enabled !== "boolean" || !validTimestamp(expected.effective_at)) {
        throw new Error("请粘贴完整的原始签收策略 JSON。");
      }
      const receipt = await api<CouponPolicyActivationReceipt>("/coupon-grant-policies", {
        method: "POST",
        body: JSON.stringify({
          payload_base64: payload,
          signature_base64: policySignature.trim(),
        }),
      });
      if (!receipt || receipt.policy_version !== expected.policy_version ||
        receipt.enabled !== expected.enabled || receipt.effective_at !== expected.effective_at ||
        !validTimestamp(receipt.recorded_at) || typeof receipt.duplicate !== "boolean") {
        throw new Error("签收策略回执与原请求不匹配");
      }
      setPolicyReceipt(receipt);
      setPolicyMessage(
        receipt.duplicate
          ? "已返回这份签收策略的原始登记回执。"
          : "签收策略已登记；请按生效时间和发券运行配置继续验收。",
      );
    } catch (reason) {
      setPolicyMessage(`${displayError(reason)}；若登记结果未知，请保持原 JSON 和签名不变并重试。`);
    } finally {
      writeInFlight.current = false;
      setPolicySubmitting(false);
    }
  }

  async function replenishCoupon() {
    if (writeInFlight.current) return;
    const command = pendingReplenishment ?? {
      source_coupon_id: sourceCouponID.trim(),
      operation_id: crypto.randomUUID(),
      reason: replenishmentReason.trim(),
      context: caseReference.trim(),
    };
    const savedRequest = JSON.stringify(command);
    if (!parsePendingCouponReplenishment(savedRequest)) {
      setReplenishmentMessage("请填写有效的来源优惠券 ID、补发原因和工单引用。");
      return;
    }
    writeInFlight.current = true;
    setReplenishmentSubmitting(true);
    setReplenishmentMessage("");
    setReplenishmentReceipt(null);
    let checkpointSaved = false;
    try {
      operationGuard.storage.setItem(replenishmentRecoveryKey, savedRequest);
      checkpointSaved = true;
      setPendingReplenishment(command);
      const receipt = await api<CouponReplenishmentReceipt>("/coupon-grants", {
        method: "POST",
        body: JSON.stringify({
          source_coupon_id: command.source_coupon_id,
          operation_id: command.operation_id,
          reason: command.reason,
          context: command.context,
        }),
      });
      const sourceID = command.source_coupon_id.toLowerCase();
      const businessKey = `manual:${sourceID}:${command.operation_id.toLowerCase()}`;
      if (!receipt || receipt.source_coupon_id !== sourceID || receipt.business_key !== businessKey ||
        !Array.isArray(receipt.coupon_ids) || receipt.coupon_ids.length !== 5 ||
        new Set(receipt.coupon_ids).size !== 5 || !receipt.coupon_ids.every(validUUID) ||
        !validTimestamp(receipt.granted_at) || typeof receipt.duplicate !== "boolean") {
        throw new Error("补发回执与原请求不匹配");
      }
      if (!clearCheckpoint(replenishmentRecoveryKey, savedRequest)) {
        setReplenishmentMessage("已收到补发回执，恢复记录尚未清理。请核对并重试原请求。");
        return;
      }
      setPendingReplenishment(null);
      setReplenishmentReceipt(receipt);
      setReplenishmentMessage(
        receipt.duplicate ? "已找回同一笔补发的原回执。" : "已登记五张补发券；可在用户端核对权益。",
      );
    } catch (reason) {
      if (!checkpointSaved) {
        setReplenishmentMessage(displayError(reason));
      } else if (definitiveCouponFailure(reason, !!pendingReplenishment)) {
        const cleared = clearCheckpoint(replenishmentRecoveryKey, savedRequest);
        if (cleared) setPendingReplenishment(null);
        setReplenishmentMessage(
          cleared ? displayError(reason) : `${displayError(reason)}；原操作恢复记录尚未清理。`,
        );
      } else {
        setReplenishmentMessage(`${displayError(reason)}；结果未知，请保持原请求并重试。`);
      }
    } finally {
      writeInFlight.current = false;
      setReplenishmentSubmitting(false);
    }
  }

  function selectCorrection(item: CorrectionItem) {
    if (pendingCorrection || writeInFlight.current || loading ||
      !result?.items.includes(item) || !canSelectCorrection(item)) return;
    setSelectedCorrection(item);
    setCorrectionKind(item.related_entry_type === "redeemed" ? "financial" : "entitlement");
    setCorrectionCents(item.related_entry_type === "redeemed" ? item.face_value_cents : "0");
    setCorrectionReference("");
    setCorrectionNote("");
    setCorrectionMessage("");
  }

  async function submitCorrection() {
    if (writeInFlight.current) return;
    if (!pendingCorrection && (!selectedCorrection || loading ||
      !result?.items.includes(selectedCorrection) || !canSelectCorrection(selectedCorrection))) return;
    if (!pendingCorrection && selectedCorrection?.handling_status === "processing" &&
      correctionKind === "financial" && correctionCents.trim() !== selectedCorrection.face_value_cents) {
      setCorrectionMessage("财务凭证金额须等于券面额，请重新核对。");
      return;
    }
    const command =
      pendingCorrection ??
      (selectedCorrection
        ? {
            entry_id: selectedCorrection.entry_id,
            operation_id: crypto.randomUUID(),
            body:
              selectedCorrection.handling_status === "pending"
                ? {
                    action: "start" as const,
                    expected_version: 0,
                    operator_note: correctionNote.trim(),
                  }
                : {
                    action: "resolve" as const,
                    expected_version: 1,
                    evidence_kind: correctionKind,
                    evidence_reference: correctionReference.trim(),
                    adjustment_cents: correctionKind === "financial" ? correctionCents.trim() : "0",
                    operator_note: correctionNote.trim(),
                  },
          }
        : null);
    const savedRequest = JSON.stringify(command);
    if (!command || !parseCorrectionAction(savedRequest)) {
      setCorrectionMessage("请填写有效的处理说明；结案时还需填写凭证引用和整数金额（分）。");
      return;
    }
    try {
      operationGuard.storage.setItem(correctionRecoveryKey, savedRequest);
    } catch {
      setCorrectionMessage("浏览器无法保存操作恢复记录，本次未提交。请启用会话存储后重试。");
      return;
    }
    writeInFlight.current = true;
    setCorrectionSubmitting(true);
    setCorrectionMessage("");
    setPendingCorrection(command);
    try {
      const receipt = await api<CouponCorrectionReceipt>(
        `/coupon-corrections/${command.entry_id}/actions`,
        {
          method: "POST",
          headers: { "Idempotency-Key": command.operation_id },
          body: JSON.stringify(command.body),
        },
      );
      const expectedStatus = command.body.action === "start" ? "processing" : "resolved";
      if (!receipt || receipt.correction_entry_id !== command.entry_id || !validUUID(receipt.coupon_id) ||
        (selectedCorrection && selectedCorrection.coupon_id !== receipt.coupon_id) ||
        receipt.status !== expectedStatus || receipt.version !== command.body.expected_version + 1 ||
        (receipt.evidence_kind ?? "") !== (command.body.evidence_kind ?? "") ||
        receipt.adjustment_cents !== (command.body.adjustment_cents ?? "0") ||
        !validTimestamp(receipt.recorded_at)) {
        throw new Error("处理回执与原请求不匹配");
      }
      if (!clearCheckpoint(correctionRecoveryKey, savedRequest)) {
        setCorrectionMessage("已收到处理回执，恢复记录尚未清理。请核对并重试原请求。");
        return;
      }
      setPendingCorrection(null);
      setSelectedCorrection(null);
      setCorrectionNote("");
      setCorrectionMessage(
        receipt.status === "resolved"
          ? "人工处理证据已登记；原始异常券和交易历史保持可追溯。"
          : "已开始处理；请由另一名超级管理员核验后登记最终凭证。",
      );
      refresh();
    } catch (reason) {
      const requiresReviewer = independentReviewerRefusal(reason, command);
      if (requiresReviewer || definitiveCouponFailure(reason, !!pendingCorrection)) {
        const cleared = clearCheckpoint(correctionRecoveryKey, savedRequest);
        if (cleared) {
          setPendingCorrection(null);
          setSelectedCorrection(null);
          refresh();
        }
        const message = requiresReviewer ? "结案须由另一名超级管理员登记。" : displayError(reason);
        setCorrectionMessage(cleared ? message : `${message} 原操作恢复记录尚未清理。`);
      } else {
        setCorrectionMessage(`${displayError(reason)}；结果未知，请保持原操作并重试。`);
      }
    } finally {
      writeInFlight.current = false;
      setCorrectionSubmitting(false);
    }
  }

  const writeBusy = policySubmitting || replenishmentSubmitting || correctionSubmitting;
  const reviewing = pendingCorrection ? null : selectedCorrection;
  const starting = reviewing?.handling_status === "pending";
  const lastPage = result ? Math.max(1, Math.ceil(result.total / pageSize)) : null;

  return (
    <div className="page-content operations-queue-page">
      {pendingCorrection && (
        <section ref={correctionRecovery} tabIndex={-1} className="panel no-top-margin operations-recovery"
          aria-labelledby="coupon-correction-recovery">
          <div className="panel-head">
            <div>
              <h2 id="coupon-correction-recovery">原异常处理待核对</h2>
              <p>{pendingCorrection.body.action === "start" ? "开始处理" :
                pendingCorrection.body.evidence_kind === "financial" ? "财务结案" : "权益结案"} · 异常标记 <code>{pendingCorrection.entry_id}</code></p>
              {pendingCorrection.body.action === "resolve" && (
                <p>凭证 {pendingCorrection.body.evidence_reference} · {pendingCorrection.body.adjustment_cents} 分</p>
              )}
              <p>处理说明 {pendingCorrection.body.operator_note}</p>
              {correctionMessage && <p role="status">{correctionMessage}</p>}
            </div>
            <Button tag="button" type="button" theme="primary" disabled={writeBusy} onClick={() => void submitCorrection()}>
              {correctionSubmitting ? "正在核对…" : "原样重试"}
            </Button>
          </div>
        </section>
      )}
      {pendingReplenishment && (
        <section className="panel no-top-margin operations-recovery" aria-labelledby="coupon-grant-recovery">
          <div className="panel-head">
            <div>
              <h2 id="coupon-grant-recovery">原补发待核对</h2>
              <p>来源券 <code>{pendingReplenishment.source_coupon_id}</code> · 工单 {pendingReplenishment.context}</p>
              {replenishmentMessage && <p role="status">{replenishmentMessage}</p>}
            </div>
            <Button tag="button" type="button" theme="primary" disabled={writeBusy} onClick={() => void replenishCoupon()}>
              {replenishmentSubmitting ? "正在核对…" : "原样重试上次补发"}
            </Button>
          </div>
        </section>
      )}
      {correctionMessage && !pendingCorrection && !reviewing && (
        <p className="inline-message table-message" role="status">{correctionMessage}</p>
      )}
      {replenishmentReceipt && (
        <div className="inline-message table-message" role="status">
          <p>{replenishmentMessage}</p>
          <p>{replenishmentReceipt.coupon_ids.length} 张券 · {formatShanghaiDateTime(replenishmentReceipt.granted_at)} · 操作键 <code>{replenishmentReceipt.business_key}</code></p>
        </div>
      )}
      <section className="panel no-top-margin" aria-labelledby="coupon-correction-queue">
        <div className="panel-head">
          <div>
            <h2 id="coupon-correction-queue">优惠券异常线索</h2>
            <p>由另一名超级管理员核验凭证并登记结案。</p>
          </div>
        </div>
        <div className="filter-row operations-queue-toolbar">
          <Button tag="button" variant="outline" type="button" disabled={loading}
            icon={<RefreshIcon aria-hidden="true" />} onClick={refresh}>
            刷新
          </Button>
          {error && (
            <Button tag="button" variant="outline" type="button" onClick={retryList}>
              重试读取
            </Button>
          )}
        </div>
        {error && <div className="inline-message error table-message" role="alert">{error}</div>}
        <div className="pagination-row operations-queue-pagination">
          <span aria-live="polite">
            {result && !loading && lastPage !== null
              ? `共 ${result.total} 条 · 第 ${pageNumber} / ${lastPage} 页`
              : `第 ${pageNumber} 页`}
          </span>
          <div>
            <Button tag="button" variant="outline" type="button" disabled={loading || pageNumber <= 1}
              onClick={() => moveToPage(pageNumber - 1)}>
              上一页
            </Button>
            <Button tag="button" variant="outline" type="button"
              disabled={loading || lastPage === null || pageNumber >= lastPage}
              onClick={() => moveToPage(pageNumber + 1)}>
              下一页
            </Button>
          </div>
        </div>
        <AdminTDesignTable<CorrectionItem>
          rowKey="entry_id"
          data={result?.items ?? []}
          empty={loading ? "正在读取异常标记…" : error ? "异常标记读取失败，请重试。" : "当前范围没有异常标记。"}
          columns={[
            { colKey: "recorded_at", title: "记录时间", cell: ({ row }) => formatShanghaiDateTime(row.recorded_at) },
            { colKey: "handling_status", title: "人工处理", cell: ({ row }) => (
                <>
                  <Tag size="small" variant="light" theme={correctionStatus[row.handling_status]?.theme ?? "default"}>
                    {correctionStatus[row.handling_status]?.label ?? "状态待核对"}
                  </Tag>
                  {row.handling_status === "resolved" && (
                    <small>{row.evidence_kind === "financial" ? `外部调整 ${row.adjustment_cents} 分` : "账本已失效"}</small>
                  )}
                  {row.handling_status === "processing" && row.can_register_result === false && (
                    <small>当前暂不可登记，请核对复核人和券状态。</small>
                  )}
                </>
              ) },
            { colKey: "actions", title: "操作", cell: ({ row }) => canSelectCorrection(row) ? (
                <Button tag="button" variant="outline" type="button" disabled={loading || !!pendingCorrection || writeBusy}
                  onClick={() => selectCorrection(row)}>
                  {row.handling_status === "pending" ? "开始处理" : "登记结果"}
                </Button>
              ) : null },
            { colKey: "coupon_id", title: "优惠券", cell: ({ row }) => (
                <>
                  <b>券 <code>{row.coupon_id}</code></b>
                  <small>面额 {row.face_value_cents} 分 · 签到事件 <code>{row.source_checkin_event_id}</code></small>
                </>
              ) },
            { colKey: "transaction", title: "关联交易", cell: ({ row }) => (
                <>
                  {row.order_id ? <Link className="table-link" href={`/orders/${row.order_id}`}>查看订单</Link> : "无关联订单"}
                  {row.registration_id && <small><Link href={`/registrations/${row.registration_id}`}>查看报名</Link></small>}
                </>
              ) },
            { colKey: "related_entry_type", title: "来源状态", cell: ({ row }) => sourceStatus(row) },
          ]}
        />
      </section>
      <AdminFormDisclosure title="人工补发优惠券" summary="按已签收策略为零余额用户补发五张券。">
        <div className="field-grid operations-settings-fields">
          <label className="full">
            用户已有优惠券 ID <span className="required-mark" aria-hidden="true">*</span>
            <ActivityEditorInput label="用户已有优惠券 ID" value={sourceCouponID} disabled={writeBusy || !!pendingReplenishment}
              onChange={setSourceCouponID} required />
          </label>
          <label className="full">
            补发原因 <span className="required-mark" aria-hidden="true">*</span>
            <Textarea aria-label="补发原因" value={replenishmentReason} disabled={writeBusy || !!pendingReplenishment}
              onChange={setReplenishmentReason} rows={2} maxLength={500} required />
          </label>
          <label className="full">
            工单引用 <span className="required-mark" aria-hidden="true">*</span>
            <ActivityEditorInput label="工单引用" value={caseReference} disabled={writeBusy || !!pendingReplenishment}
              onChange={setCaseReference} maxLength={128} required />
          </label>
          {!pendingReplenishment && (
            <div className="operations-settings-submit">
              <Button tag="button" type="button" theme="primary"
                disabled={writeBusy || !sourceCouponID || !replenishmentReason || !caseReference}
                onClick={() => void replenishCoupon()}>
                {replenishmentSubmitting ? "正在核对…" : "核对余额并补发"}
              </Button>
            </div>
          )}
          {replenishmentMessage && !pendingReplenishment && !replenishmentReceipt && (
            <div className="full inline-message" role="status">{replenishmentMessage}</div>
          )}
        </div>
      </AdminFormDisclosure>
      <AdminFormDisclosure title="优惠券签收策略登记" summary="核验并登记客户签名的发券策略版本。">
        <div className="field-grid operations-settings-fields">
          <label className="full">
            已签名的原始 JSON（字节内容必须与客户签名时一致） <span className="required-mark" aria-hidden="true">*</span>
            <Textarea aria-label="已签名的原始 JSON（字节内容必须与客户签名时一致）" value={policyPayload}
              disabled={writeBusy} onChange={setPolicyPayload} rows={8} spellCheck={false} required />
          </label>
          <label className="full">
            Ed25519 签名（标准 Base64） <span className="required-mark" aria-hidden="true">*</span>
            <ActivityEditorInput label="Ed25519 签名（标准 Base64）" value={policySignature}
              disabled={writeBusy} onChange={setPolicySignature} autoComplete="off" required />
          </label>
          <div className="operations-settings-submit">
            <Button tag="button" type="button" theme="primary" disabled={writeBusy || !policyPayload || !policySignature}
              onClick={() => void activatePolicy()}>
              {policySubmitting ? "正在核验签名…" : "核验并登记策略"}
            </Button>
          </div>
          {policyMessage && <div className="full inline-message" role="status">{policyMessage}</div>}
          {policyReceipt && (
            <p className="full brand-hero-hint">
              版本 {policyReceipt.policy_version} · {policyReceipt.enabled ? "启用" : "停用"} · 生效{" "}
              {formatShanghaiDateTime(policyReceipt.effective_at)} · 登记 {formatShanghaiDateTime(policyReceipt.recorded_at)}
            </p>
          )}
        </div>
      </AdminFormDisclosure>
      {reviewing && (
        <AdminDialog title={starting ? "开始人工处理" : "登记人工处理结果"} placement="drawer" busy={writeBusy}
          onClose={() => setSelectedCorrection(null)}>
          <dl className="operations-review-facts">
            <dt>异常标记</dt><dd><code>{reviewing.entry_id}</code></dd>
            <dt>优惠券</dt><dd><code>{reviewing.coupon_id}</code> · {reviewing.face_value_cents} 分</dd>
            <dt>来源状态</dt><dd>{sourceStatus(reviewing)}</dd>
          </dl>
          <div className="field-grid">
            {!starting && (
              <>
                <label>
                  处理类型 <span className="required-mark" aria-hidden="true">*</span>
                  <ActivitySelect label="处理类型" value={correctionKind} disabled={writeBusy}
                    options={[
                      { value: "financial", label: "核销券：外部财务调整" },
                      { value: "entitlement", label: "未核销券：账本已失效" },
                    ]}
                    onChange={(value) => {
                      if (value !== "financial" && value !== "entitlement") return;
                      setCorrectionKind(value);
                      setCorrectionCents(value === "financial" ? reviewing.face_value_cents : "0");
                    }} required />
                </label>
                <label>
                  外部凭证或工单引用 <span className="required-mark" aria-hidden="true">*</span>
                  <ActivityEditorInput label="外部凭证或工单引用" value={correctionReference} disabled={writeBusy}
                    onChange={setCorrectionReference} maxLength={128} required />
                </label>
                {correctionKind === "financial" && (
                  <label>
                    调整金额（分，须等于券面额） <span className="required-mark" aria-hidden="true">*</span>
                    <ActivityEditorInput label="调整金额（分，须等于券面额）" value={correctionCents} disabled={writeBusy}
                      onChange={setCorrectionCents} inputMode="numeric" required />
                  </label>
                )}
              </>
            )}
            <label className="full">
              处理说明 <span className="required-mark" aria-hidden="true">*</span>
              <Textarea aria-label="处理说明" value={correctionNote} disabled={writeBusy} onChange={setCorrectionNote}
                maxLength={500} rows={2} placeholder="说明核对依据，不填写手机号等个人信息" required />
            </label>
            {correctionMessage && <div className="full inline-message error" role="alert">{correctionMessage}</div>}
            <div className="admin-dialog-actions operations-review-actions">
              <Button tag="button" variant="outline" type="button" disabled={writeBusy}
                onClick={() => setSelectedCorrection(null)}>
                取消
              </Button>
              <Button tag="button" theme="primary" type="button" disabled={writeBusy}
                onClick={() => void submitCorrection()}>
                {starting ? "开始处理" : "核验并登记结案"}
              </Button>
            </div>
          </div>
        </AdminDialog>
      )}
    </div>
  );
}
