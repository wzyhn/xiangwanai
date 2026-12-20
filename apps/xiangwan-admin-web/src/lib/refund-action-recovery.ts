import {
  clearOwnedRecoveryString,
  readOwnedRecoveryString,
  RecoveryOwnershipError,
  writeOwnedRecoveryString,
} from "./owned-recovery.ts";

export type RefundAction = "start" | "fail" | "complete" | "reject";

export type PendingRefundAction = {
  caseId: string;
  action: RefundAction;
  expectedVersion: number;
  operationKey: string;
  bodyDigest?: string;
};

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const operationPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const actionStatus = { start: "processing", fail: "failed", complete: "refunded", reject: "rejected" } as const;
const refundStatuses = new Set<string>(Object.values(actionStatus));

export async function hashRefundRequest(value: string): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new Error("当前浏览器无法保存安全的操作摘要");
  const hash = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function isRefundCents(value: unknown): value is string {
  return typeof value === "string" && /^(?:0|[1-9][0-9]{0,18})$/.test(value) &&
    BigInt(value) <= 9223372036854775807n;
}

export function refundActionReceiptMatches(
  value: unknown,
  operation: PendingRefundAction,
  requestedCents: string,
): boolean {
  if (!value || typeof value !== "object" || !isRefundCents(requestedCents)) return false;
  const receipt = value as Record<string, unknown>;
  const { status, version, successful_refund_cents: successfulCents } = receipt;
  if (
    receipt.case_id !== operation.caseId ||
    // The original event sequence is expected_version. The case may have moved on.
    receipt.event_sequence !== operation.expectedVersion ||
    typeof version !== "number" || !Number.isSafeInteger(version) || version <= operation.expectedVersion ||
    typeof status !== "string" || !refundStatuses.has(status) ||
    !isRefundCents(successfulCents)
  ) return false;
  if (status === "refunded") {
    if (successfulCents === "0" || BigInt(successfulCents) > BigInt(requestedCents)) return false;
  } else if (successfulCents !== "0") return false;
  if (operation.action === "complete") return status === "refunded" && successfulCents === requestedCents;
  if (operation.action === "reject") return status === "rejected";
  return version > operation.expectedVersion + 1 || status === actionStatus[operation.action];
}

export function refundActionRecoveryKey(caseId: string): string {
  return `xiangwan-admin-refund-action:${caseId}`;
}

export function parsePendingRefundAction(
  value: unknown,
  caseId: string,
): PendingRefundAction | null {
  if (!value || typeof value !== "object" || !uuidPattern.test(caseId)) return null;
  const candidate = value as Record<string, unknown>;
  if (
    candidate.caseId !== caseId ||
    typeof candidate.action !== "string" || !Object.hasOwn(actionStatus, candidate.action) ||
    typeof candidate.expectedVersion !== "number" ||
    !Number.isSafeInteger(candidate.expectedVersion) ||
    candidate.expectedVersion < 1 ||
    typeof candidate.operationKey !== "string" ||
    !operationPattern.test(candidate.operationKey) ||
    (candidate.bodyDigest !== undefined &&
      (typeof candidate.bodyDigest !== "string" || !/^[0-9a-f]{64}$/.test(candidate.bodyDigest)))
  )
    return null;
  return {
    caseId,
    action: candidate.action as RefundAction,
    expectedVersion: candidate.expectedVersion,
    operationKey: candidate.operationKey,
    ...(typeof candidate.bodyDigest === "string" ? { bodyDigest: candidate.bodyDigest } : {}),
  };
}

export function readPendingRefundAction(caseId: string, owner: string): PendingRefundAction | null {
  if (typeof window === "undefined") return null;
  const key = refundActionRecoveryKey(caseId);
  try {
    const raw = readOwnedRecoveryString(owner, key);
    if (!raw) return null;
    const pending = parsePendingRefundAction(JSON.parse(raw), caseId);
    if (!pending) throw new RecoveryOwnershipError();
    return pending;
  } catch (reason) {
    throw reason instanceof RecoveryOwnershipError ? reason : new RecoveryOwnershipError();
  }
}

function samePendingRefundAction(left: PendingRefundAction, right: PendingRefundAction): boolean {
  return (
    left.caseId === right.caseId &&
    left.action === right.action &&
    left.expectedVersion === right.expectedVersion &&
    left.operationKey === right.operationKey &&
    left.bodyDigest === right.bodyDigest
  );
}

export function savePendingRefundAction(pending: PendingRefundAction, owner: string, replay: boolean): void {
  const safe = parsePendingRefundAction(pending, pending.caseId);
  if (!safe) throw new Error("invalid refund action recovery state");
  const stored = readPendingRefundAction(safe.caseId, owner);
  if (replay) {
    if (!stored || !samePendingRefundAction(stored, safe))
      throw new Error("恢复记录已变化，请刷新后使用原操作键核对。");
    return;
  }
  if (stored) throw new Error("已有一笔待核对的退款操作，请刷新后使用原操作键重试。");
  if (!safe.bodyDigest) throw new Error("退款操作缺少请求摘要");
  writeOwnedRecoveryString(owner, refundActionRecoveryKey(safe.caseId), JSON.stringify(safe));
}

export function clearPendingRefundAction(expected: PendingRefundAction, owner: string): boolean {
  try {
    const stored = readPendingRefundAction(expected.caseId, owner);
    if (!stored || !samePendingRefundAction(stored, expected)) return false;
    clearOwnedRecoveryString(owner, refundActionRecoveryKey(expected.caseId));
    return true;
  } catch {
    return false;
  }
}
