"use client";
import { OwnedRecoveryStatus } from "@/components/owned-recovery-status";

import { useEffect, useRef, useState } from "react";
import { Button, Textarea } from "tdesign-react";
import { ApiError, displayError, operationKey, ownedDefinitiveFailure } from "@/lib/api";
import { useOwnedRecovery } from "./use-owned-recovery";
import { AdminDialog } from "./admin-dialog";

type Pending = { operation: string; instance: string; version: number; reason: string };
type Receipt = { instance_id: string; version: number; deleted_at: string };
const recoveryKey = "xiangwan-draft-deletion-v1";
function valid(value: unknown): value is Pending {
  if (!value || typeof value !== "object") return false;
  const p = value as Pending;
  return (
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(p.operation) &&
    /^[0-9a-f-]{36}$/.test(p.instance) &&
    Number.isSafeInteger(p.version) &&
    p.version >= 1 &&
    typeof p.reason === "string" &&
    p.reason.trim().length > 0 &&
    Array.from(p.reason).length <= 500
  );
}

// The one list-level control owns pending deletion independently of filters.
export function DraftDeletionControl({
  candidate,
  onDeleted,
  onCancel,
  onPendingChange,
}: {
  candidate: { id: string; title: string; version: number } | null;
  onDeleted: () => void;
  onCancel: () => void;
  onPendingChange: (value: boolean) => void;
}) {
  const recovery = useOwnedRecovery(recoveryKey);
  const [pending, setPending] = useState<{ request: Pending; raw: string } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState("");
  const inFlight = useRef(false);
  const candidateId = candidate?.id;
  useEffect(() => {
    onPendingChange(!!pending || busy);
  }, [pending, busy, onPendingChange]);
  useEffect(() => {
    setReason("");
    if (candidateId) setError("");
  }, [candidateId]);
  useEffect(() => {
    if (!recovery.ready) return;
    if (recovery.raw) {
      try {
        const p: unknown = JSON.parse(recovery.raw);
        if (!valid(p)) throw Error();
        setPending({ request: p, raw: recovery.raw });
      } catch {
        recovery.block();
      }
    }
  }, [recovery]);
  async function execute(request: Pending, savedRaw?: string) {
    if (inFlight.current || !recovery.ready) return;
    const raw = savedRaw ?? JSON.stringify(request);
    try {
      if (savedRaw && recovery.storage.getItem(recoveryKey) !== savedRaw)
        throw new Error("原恢复记录已变化，请刷新后核对。");
      recovery.write(raw);
    } catch (reason) {
      setError(displayError(reason));
      return;
    }
    inFlight.current = true;
    setPending({ request, raw });
    setBusy(true);
    setError("");
    try {
      const receipt = await recovery.request<Receipt>("/instances/" + request.instance + "/deletions", {
        method: "POST",
        headers: await recovery.headers(request.operation),
        body: JSON.stringify({ expected_version: request.version, reason: request.reason }),
      });
      if (!receipt || receipt.instance_id !== request.instance ||
        receipt.version !== request.version + 1 || typeof receipt.deleted_at !== "string" ||
        !Number.isFinite(Date.parse(receipt.deleted_at))) {
        throw new Error("删除回执与原请求不匹配");
      }
      if (!recovery.clear(raw)) throw Error("结果已返回，恢复记录尚待核对。");
      setPending(null);
      onDeleted();
    } catch (reason) {
      const ambiguousRetry = savedRaw && reason instanceof ApiError && [400, 409].includes(reason.status);
      if (!ambiguousRetry && ownedDefinitiveFailure(reason) && recovery.clear(raw)) {
        setPending(null);
        setError(displayError(reason));
      } else setError("删除结果尚未确认，请使用原请求核对并重试。");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  return (
    <div aria-live="polite">
      <OwnedRecoveryStatus recovery={recovery} />
      {pending && !candidate && (
        <div className="inline-message">
          有一条草稿删除待核对
          <Button type="button" variant="outline" disabled={busy || !recovery.ready}
            onClick={() => void execute(pending.request, pending.raw)}>
            核对并重试原请求
          </Button>
          {error && <p role="alert">{error}</p>}
        </div>
      )}
      {candidate && (
        <AdminDialog
          title={`删除草稿“${candidate.title}”`}
          busy={busy}
          onClose={onCancel}
        >
          <p>
            仅未发布且没有报名、订单、回顾等业务引用的草稿可删除。草稿期号、历史配置和审计保留。
          </p>
          {(error || recovery.error) && (
            <div className="inline-message error" role="alert">
              {error || recovery.error}
              {recovery.canRetry && (
                <Button type="button" variant="text" onClick={() => recovery.retry()}>
                  重新核对账号
                </Button>
              )}
            </div>
          )}
          <label>
            删除原因
            <Textarea
              aria-label="删除原因"
              rows={3}
              maxLength={500}
              value={pending?.request.reason || reason}
              disabled={busy || !!pending}
              onChange={setReason}
            />
          </label>
          <div className="admin-dialog-actions">
          <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>返回</Button>
          <Button
            type="button"
            theme="danger"
            disabled={busy || !recovery.ready || (!pending && !reason.trim())}
            onClick={() =>
              void execute(pending?.request ?? {
                  operation: operationKey(),
                  instance: candidate.id,
                  version: candidate.version,
                  reason: reason.trim(),
                }, pending?.raw)
            }
          >
            {pending ? "核对并重试原删除请求" : "确认删除草稿"}
          </Button>
          </div>
        </AdminDialog>
      )}
    </div>
  );
}
