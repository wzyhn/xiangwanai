import assert from "node:assert/strict";
import test from "node:test";
import { clearOwnedRecoveryString, readOwnedRecoveryString, RecoveryOwnershipError, writeOwnedRecoveryString } from "./owned-recovery.ts";

function fixture() {
  const rows = new Map<string, string>();
  return { rows, storage: { getItem: (key: string) => rows.get(key) ?? null, setItem: (key: string, value: string) => { rows.set(key, value); }, removeItem: (key: string) => { rows.delete(key); } } };
}

test("another account cannot read, replace or clear an unresolved operation", () => {
  const { rows, storage } = fixture();
  const request = JSON.stringify({ operation: "original-operation", expected_version: 7 });
  writeOwnedRecoveryString("operator-a", "pending", request, storage);
  const original = rows.get("pending");
  for (const action of [() => readOwnedRecoveryString("operator-b", "pending", storage), () => writeOwnedRecoveryString("operator-b", "pending", "{}", storage), () => clearOwnedRecoveryString("operator-b", "pending", storage)]) {
    assert.throws(action, RecoveryOwnershipError);
    assert.equal(rows.get("pending"), original);
  }
  assert.equal(readOwnedRecoveryString("operator-a", "pending", storage), request);
});

test("legacy and malformed recovery records remain intact and block writes", () => {
  const { rows, storage } = fixture();
  for (const raw of ['{"operation":"legacy"}', "{broken", '{"owner":"operator-a","request":"{broken"}']) {
    rows.set("pending", raw);
    assert.throws(() => readOwnedRecoveryString("operator-a", "pending", storage), RecoveryOwnershipError);
    assert.throws(() => clearOwnedRecoveryString("operator-a", "pending", storage), RecoveryOwnershipError);
    assert.equal(rows.get("pending"), raw);
  }
});

test("silent storage refusal cannot authorize a write or successful cleanup", () => {
  const { rows, storage } = fixture();
  assert.throws(() => writeOwnedRecoveryString("operator-a", "pending", "{}", { ...storage, setItem() {} }), /未能保存/);
  writeOwnedRecoveryString("operator-a", "pending", "{}", storage);
  const original = rows.get("pending");
  assert.throws(() => clearOwnedRecoveryString("operator-a", "pending", { ...storage, removeItem() {} }), /尚未清理/);
  assert.equal(rows.get("pending"), original);
});
