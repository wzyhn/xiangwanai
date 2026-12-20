import { test } from "node:test";
import assert from "node:assert/strict";
import { clearHostPending, hostPendingKey, parseHostPending, storeHostPending } from "./host-operation.ts";
const owner = "owner",
  operation = "11111111-1111-4111-8111-111111111111";
const p = {
  owner,
  operation,
  path: "/host-applications/22222222-2222-4222-8222-222222222222/reviews",
  body: JSON.stringify({ expected_version: 1, decision: "approved", comment: "审核意见" }),
};

test("host recovery retains exact operator intent and refuses applicant private fields", () => {
  assert.deepEqual(parseHostPending(JSON.stringify(p), owner), p);
  assert.equal(parseHostPending(JSON.stringify(p), "other"), null);
  assert.equal(
    parseHostPending(
      JSON.stringify({
        ...p,
        body: JSON.stringify({ ...JSON.parse(p.body), contact_method: "private" }),
      }),
      owner,
    ),
    null,
  );
  assert.equal(parseHostPending(JSON.stringify({ ...p, path: "/people" }), owner), null);
});

test("host recovery retains an existing plain record until the exact request is settled", () => {
  const original = JSON.stringify(p, null, 2);
  const values = new Map([[hostPendingKey, original]]);
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
  assert.throws(() => storeHostPending(storage, { ...p, owner: "other" }), /使用原账号处理/);
  assert.throws(() => storeHostPending(storage, { ...p, body: p.body + " " }), /尚未提交/);
  assert.equal(storeHostPending(storage, p), original);
  assert.equal(clearHostPending(storage, JSON.stringify(p)), false);
  assert.equal(clearHostPending({ ...storage, removeItem() { throw new Error("blocked"); } }, original), false);
  assert.equal(storage.getItem(hostPendingKey), original);
  assert.equal(clearHostPending(storage, original), true);
  assert.equal(storage.getItem(hostPendingKey), null);
});

test("host rule recovery can retain the exact request at the form's text limits", () => {
  const intent = {
    ...p,
    path: "/host-rules",
    body: JSON.stringify({
      expected_version: 1,
      application_cycle: "cycle-v1",
      policy_version: "rules-v1",
      requirements: "\\".repeat(4000),
      benefits: '"'.repeat(4000),
      enabled: true,
      reason: "审核说明",
    }),
  };
  const encoded = JSON.stringify(intent);
  assert.ok(encoded.length > 20000);
  assert.deepEqual(parseHostPending(encoded, owner), intent);
});
