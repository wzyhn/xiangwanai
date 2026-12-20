import assert from "node:assert/strict";
import test from "node:test";
import {
  clearPendingRefundAction,
  hashRefundRequest,
  parsePendingRefundAction,
  readPendingRefundAction,
  refundActionReceiptMatches,
  refundActionRecoveryKey,
  savePendingRefundAction,
  type PendingRefundAction,
} from "./refund-action-recovery.ts";

const caseId = "4bd1612e-f38a-4c97-8e1c-f9303f451201";
const operationKey = "39f612b3-940b-45ef-888f-b0b069591801";
const otherOperation = "00000000-0000-4000-8000-000000000002";
const bodyDigest = "a".repeat(64);

test("refund recovery accepts only the exact case and a valid operation key", () => {
  const pending = { caseId, action: "complete", expectedVersion: 2, operationKey };
  assert.deepEqual(parsePendingRefundAction(pending, caseId), pending);
  assert.equal(parsePendingRefundAction(pending, "5bd1612e-f38a-4c97-8e1c-f9303f451201"), null);
  assert.equal(parsePendingRefundAction({ ...pending, expectedVersion: 1.5 }, caseId), null);
  assert.equal(parsePendingRefundAction({ ...pending, action: ["complete"] }, caseId), null);
  assert.equal(parsePendingRefundAction({ ...pending, bodyDigest: "plaintext" }, caseId), null);
  assert.equal(
    parsePendingRefundAction(
      { ...pending, operationKey: "00000000-0000-1000-8000-000000000000" },
      caseId,
    ),
    null,
  );
});

test("refund recovery stores the digest with the original marker and rejects replacing either", () => {
  const saved = new Map<string, string>();
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      sessionStorage: {
        getItem: (key: string) => saved.get(key) ?? null,
        setItem: (key: string, value: string) => saved.set(key, value),
        removeItem: (key: string) => saved.delete(key),
      },
    },
  });
  try {
    const legacy: PendingRefundAction = { caseId, action: "complete", expectedVersion: 2, operationKey };
    const original = { ...legacy, bodyDigest };
    const key = refundActionRecoveryKey(caseId);
    assert.throws(() => savePendingRefundAction(legacy, "operator-a", false), /缺少请求摘要/);
    assert.throws(() => savePendingRefundAction(original, "operator-a", true), /已变化/);
    savePendingRefundAction(
      {
        ...original,
        evidence_reference: "private merchant reference",
        external_refund_id: "private refund ID",
      } as PendingRefundAction,
      "operator-a",
      false,
    );
    const raw = saved.get(key) ?? "";
    assert.equal(raw.includes("private"), false);
    assert.deepEqual(readPendingRefundAction(caseId, "operator-a"), original);
    const newer = { ...original, operationKey: otherOperation };
    assert.throws(() => savePendingRefundAction(newer, "operator-a", false), /待核对/);
    const differentDigest = { ...original, bodyDigest: "b".repeat(64) };
    assert.throws(() => savePendingRefundAction(differentDigest, "operator-a", true), /已变化/);
    assert.equal(clearPendingRefundAction(differentDigest, "operator-a"), false);
    assert.equal(clearPendingRefundAction(newer, "operator-a"), false);
    assert.deepEqual(readPendingRefundAction(caseId, "operator-a"), original);
    savePendingRefundAction(original, "operator-a", true);
    assert.equal(saved.get(key), raw);
    assert.equal(clearPendingRefundAction(original, "operator-a"), true);
    assert.equal(readPendingRefundAction(caseId, "operator-a"), null);
    const oldRaw = JSON.stringify({ owner: "operator-a", request: JSON.stringify(legacy) });
    saved.set(key, oldRaw);
    assert.deepEqual(readPendingRefundAction(caseId, "operator-a"), legacy);
    assert.throws(() => savePendingRefundAction(original, "operator-a", true), /已变化/);
    assert.equal(saved.get(key), oldRaw);
  } finally {
    if (oldWindow) Object.defineProperty(globalThis, "window", oldWindow);
    else Reflect.deleteProperty(globalThis, "window");
  }
});

test("refund request digest covers the exact serialized bytes", async () => {
  assert.equal(await hashRefundRequest("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assert.notEqual(await hashRefundRequest('{"reason":"A"}'), await hashRefundRequest('{"reason":"a"}'));
});

test("manual replay receipt ties the original event to the latest valid case projection", () => {
  const operation: PendingRefundAction = { caseId, action: "start", expectedVersion: 2, operationKey };
  const receipt = { case_id: caseId, status: "processing", version: 3, event_sequence: 2, successful_refund_cents: "0" };
  assert.equal(refundActionReceiptMatches(receipt, operation, "100"), true);
  const later = { ...receipt, status: "refunded", version: 6, successful_refund_cents: "50" };
  assert.equal(refundActionReceiptMatches(later, operation, "100"), true);
  for (const value of [
    { case_id: caseId },
    { ...receipt, status: "failed" },
    { ...later, event_sequence: 5 },
    { ...later, version: "6" },
    { ...later, status: "pending_manual" },
    { ...later, successful_refund_cents: 50 },
    { ...later, successful_refund_cents: "101" },
  ]) {
    assert.equal(refundActionReceiptMatches(value, operation, "100"), false);
  }
  const completion = { ...operation, action: "complete" } as const;
  assert.equal(refundActionReceiptMatches(later, completion, "100"), false);
  assert.equal(refundActionReceiptMatches({ ...later, successful_refund_cents: "100" }, completion, "100"), true);
});
