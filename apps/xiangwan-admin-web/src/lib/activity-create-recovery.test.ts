import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeActivityCreateForm,
  reconcileInstanceCheckpoint,
  activityCreateRecoveryKey,
  ActivityCreateRecoveryError,
  openActivityCreateRecovery,
  parseActivityCreateRequest,
  submitActivityCreateRequest,
} from "./activity-create-recovery.ts";
import type { ActivityCreateRequest, ActivityCreateStorage } from "./activity-create-recovery.ts";

test("activity-create recovery fills fields absent from legacy records", () => {
  const legacy = { instanceTitle: "第 1 期", activityType: "course" };
  assert.deepEqual(normalizeActivityCreateForm(legacy), {
    ...legacy,
    questionnairePrivacyPurpose: "用于本次活动报名与现场组织",
    questionnairePrivacyPolicyVersion: "",
    questionnaireFields: [],
    activitySummary: "",
    issueNo: "",
    additionalSessions: [],
    copySource: null,
    leaders: [],
    questionnaireEnabled:false,questionnaireScope:"instance",questionnaireUseSeries:false,questionnaireSeriesVersion:0,
  });
});

test("activity-create recovery does not hide malformed explicit values", () => {
  const malformed = {
    questionnairePrivacyPurpose: null,
    questionnairePrivacyPolicyVersion: 42,
    questionnaireFields: "invalid",
  };
  assert.deepEqual(normalizeActivityCreateForm(malformed), {
    ...malformed,
    activitySummary: "",
    issueNo: "",
    additionalSessions: [],
    copySource: null,
    leaders: [],
    questionnaireEnabled:false,questionnaireScope:"instance",questionnaireUseSeries:false,questionnaireSeriesVersion:0,
  });
  assert.equal(normalizeActivityCreateForm(null), null);
});

test("activity-create conflict recovery reads the nested administrator instance", () => {
  const current = { id: "instance-old", version: 4 };
  const detail = {
    series: { id: "series-1" },
    instance: { id: "instance-new", version: 5 },
    sessions: [],
    questionnaire: { configured: false, fields: [] },
  };
  assert.deepEqual(reconcileInstanceCheckpoint(detail, current), {
    id: "instance-new",
    version: 5,
  });
  assert.equal(
    reconcileInstanceCheckpoint({ instance: { id: "instance-new", version: 4 } }, current),
    null,
  );
  assert.equal(reconcileInstanceCheckpoint({ version: 5 } as never, current), null);
});

function memoryStorage(): ActivityCreateStorage & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
    removeItem: (key) => { values.delete(key); },
  };
}

const operation = "10000000-0000-4000-8000-000000000001";
const instanceID = "20000000-0000-4000-8000-000000000001";
const identity = async () => ({ owner: "operator-a", csrf: "checked-csrf-a" });
const parseRequest = (value: unknown) => parseActivityCreateRequest(value);

test("activity-create rejects foreign and ownerless records before reading private form state", () => {
  const storage = memoryStorage();
  let parsed = 0;
  const parse = () => { parsed++; return { privateInput: "不得显示" }; };
  for (const [raw, reason] of [
    [JSON.stringify({ version: 1, form: { privateInput: "旧账号" }, instanceOperation: operation }), "legacy"],
    [JSON.stringify({ version: 2, owner: "operator-a", request: { privateInput: "另一个账号" } }), "owner"],
    ["{broken", "invalid"],
  ]) {
    storage.values.set(activityCreateRecoveryKey, raw);
    assert.throws(() => openActivityCreateRecovery(storage, "operator-b", parse),
      (error) => error instanceof ActivityCreateRecoveryError && error.reason === reason);
    assert.equal(storage.values.get(activityCreateRecoveryKey), raw, "the original unknown operation must remain recoverable");
  }
  assert.equal(parsed, 0);
});

test("activity-create never sends an effect when storage throws or fails read-back", async () => {
  const request: ActivityCreateRequest = { kind: "instance", operation, path: "/instances", body: '{"title":"一期"}' };
  for (const mode of ["throws", "silent", "changed-read-back"]) {
    const storage = memoryStorage();
    storage.setItem = (key, raw) => {
      if (mode === "throws") throw new Error("quota exceeded");
      if (mode === "changed-read-back") storage.values.set(key, raw + " ");
    };
    const recovery = openActivityCreateRecovery(storage, "operator-a", parseRequest);
    let sent = 0;
    await assert.rejects(submitActivityCreateRequest({
      owner: "operator-a", request, readIdentity: identity, active: () => true,
      persist: () => recovery.write(request),
      send: async () => { sent++; return {}; },
    }), (error) => error instanceof ActivityCreateRecoveryError && error.reason === "storage");
    assert.equal(sent, 0, mode);
  }
  const storage = memoryStorage();
  storage.getItem = () => { throw new Error("storage disabled"); };
  assert.throws(() => openActivityCreateRecovery(storage, "operator-a", parseRequest),
    (error) => error instanceof ActivityCreateRecoveryError && error.reason === "storage");
});

test("activity-create waits for the authenticated owner before persisting or sending", async () => {
  const request: ActivityCreateRequest = { kind: "instance", operation, path: "/instances", body: "{}" };
  let resolveIdentity: (value: { owner: string; csrf: string }) => void = () => {};
  const firstIdentity = new Promise<{ owner: string; csrf: string }>((resolve) => { resolveIdentity = resolve; });
  const storage = memoryStorage();
  const recovery = openActivityCreateRecovery(storage, "operator-a", parseRequest);
  let sent = 0;
  const result = submitActivityCreateRequest({
    owner: "operator-a", request, readIdentity: () => firstIdentity, active: () => true,
    persist: () => recovery.write(request), send: async () => { sent++; return "saved"; },
  });
  await Promise.resolve();
  assert.equal(storage.values.size, 0);
  assert.equal(sent, 0);
  resolveIdentity({ owner: "operator-a", csrf: "ready" });
  assert.equal(await result, "saved");
  assert.equal(sent, 1);
});

test("lost Instance and Session receipts replay the original key, path and exact body bytes", async () => {
  for (const request of [
    { kind: "instance", operation, path: "/instances", body: '{ "expected_series_version": 7, "title": "原始一期", "detail_blocks": [] }' },
    { kind: "instance", operation, path: `/instances/${instanceID}/copies`, body: '{"expected_source_version":3,"title":"复制"}' },
    { kind: "session", operation, path: `/instances/${instanceID}/sessions`, body: '{ "expected_instance_version": 2, "sort_order": 0, "title": "第一场" }' },
    { kind: "session", operation, path: `/instances/${instanceID}/sessions`, body: '{ "expected_instance_version": 4, "sort_order": 2, "title": "第三场" }' },
  ] satisfies ActivityCreateRequest[]) {
    const storage = memoryStorage();
    const first = openActivityCreateRecovery(storage, "operator-a", parseRequest);
    const sent: ActivityCreateRequest[] = [];
    await assert.rejects(submitActivityCreateRequest({
      owner: "operator-a", request, readIdentity: identity, active: () => true,
      persist: () => first.write(request), send: async (original, csrf) => {
        assert.equal(csrf, "checked-csrf-a");
        assert.deepEqual(openActivityCreateRecovery(storage, "operator-a", parseRequest).value, request);
        sent.push({ ...original });
        throw new Error("committed, response lost");
      },
    }));
    const restored = openActivityCreateRecovery(storage, "operator-a", parseRequest);
    assert.ok(restored.value);
    await submitActivityCreateRequest({
      owner: "operator-a", request: restored.value, readIdentity: identity, active: () => true,
      persist: () => restored.write(restored.value!), send: async (original) => { sent.push({ ...original }); return { id: instanceID }; },
    });
    assert.deepEqual(sent, [request, request]);
    restored.clear();
    assert.equal(storage.values.size, 0);
  }
});

test("account changes before sending or before accepting a receipt preserve the original operation", async () => {
  const request: ActivityCreateRequest = { kind: "session", operation, path: `/instances/${instanceID}/sessions`, body: '{"expected_instance_version":2}' };
  for (const changedBeforeSend of [true, false]) {
    const storage = memoryStorage();
    const recovery = openActivityCreateRecovery(storage, "operator-a", parseRequest);
    recovery.write(request);
    const raw = storage.values.get(activityCreateRecoveryKey);
    let sent = 0, reads = 0;
    await assert.rejects(submitActivityCreateRequest({
      owner: "operator-a", request, active: () => true,
      readIdentity: async () => ({ owner: changedBeforeSend || reads++ ? "operator-b" : "operator-a", csrf: "current" }),
      persist: () => recovery.write(request), send: async () => { sent++; return "must not be accepted"; },
    }), (error) => error instanceof ActivityCreateRecoveryError && error.reason === "owner");
    assert.equal(sent, changedBeforeSend ? 0 : 1);
    assert.equal(storage.values.get(activityCreateRecoveryKey), raw);
  }
});

test("replacement recovery and unmounted pages cannot submit or delete an original request", async () => {
  const storage = memoryStorage();
  const request: ActivityCreateRequest = { kind: "instance", operation, path: "/instances", body: "{}" };
  const recovery = openActivityCreateRecovery(storage, "operator-a", parseRequest);
  recovery.write(request);
  const replacement = JSON.stringify({ version: 2, owner: "operator-b", request });
  storage.values.set(activityCreateRecoveryKey, replacement);
  let sent = 0;
  await assert.rejects(submitActivityCreateRequest({
    owner: "operator-a", request, readIdentity: identity, active: () => true,
    persist: () => recovery.write(request), send: async () => { sent++; return {}; },
  }));
  assert.throws(() => recovery.clear());
  assert.equal(storage.values.get(activityCreateRecoveryKey), replacement);
  await assert.rejects(submitActivityCreateRequest({
    owner: "operator-a", request, readIdentity: identity, active: () => false,
    persist: () => { throw new Error("must not persist"); }, send: async () => { sent++; return {}; },
  }), (error) => error instanceof ActivityCreateRecoveryError && error.reason === "inactive");
  assert.equal(sent, 0);
});
