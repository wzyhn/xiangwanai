import assert from "node:assert/strict";
import test from "node:test";
import { sessionBasicDraft, sessionBasicPayload } from "./session-basic.ts";
import type { Session } from "./types.ts";

const session: Session = {
  id: "s",
  instance_id: "i",
  title: "内部名称",
  status: "draft",
  version: 1,
  sort_order: 0,
  registration_start_at: "2027-01-10T01:00:00Z",
  registration_end_at: "2027-01-10T02:00:00Z",
  session_start_at: "2027-01-10T03:00:00Z",
  session_end_at: "2027-01-10T04:00:00Z",
  price_cents: 990,
  capacity: 30,
  group_minimum: 4,
  low_stock_threshold: 5,
  delivery_mode: "offline",
  area: "heping",
  venue_name: "咖啡馆",
  address: "天津地址",
  longitude: 117.2,
  latitude: 39.08,
  confirmed_registration_count: 0,
};

test("existing data remains unchanged when edited with Shanghai time and yuan", () => {
  const draft = sessionBasicDraft(session);
  assert.equal(draft.priceYuan, "9.90");
  assert.equal(draft.sessionStartAt, "2027-01-10T11:00");
  const result = sessionBasicPayload(draft);
  assert.equal(result.payload?.price_cents, 990);
  assert.equal(result.payload?.session_start_at, new Date(session.session_start_at!).toISOString());
  assert.equal(result.payload?.longitude, 117.2);
});

test("changing a price preserves the seconds and milliseconds of existing times", () => {
  const original = {
    ...session,
    registration_end_at: "2027-01-10T02:00:39.1Z",
    session_start_at: "2027-01-10T03:00:45.123Z",
  };
  const draft = sessionBasicDraft(original);
  assert.equal(draft.registrationEndAt, "2027-01-10T10:00:39.100");
  assert.equal(draft.sessionStartAt, "2027-01-10T11:00:45.123");
  const { payload } = sessionBasicPayload({ ...draft, priceYuan: "18.90" });
  assert.equal(payload?.price_cents, 1890);
  assert.equal(payload?.registration_end_at, "2027-01-10T02:00:39.100Z");
  assert.equal(payload?.session_start_at, "2027-01-10T03:00:45.123Z");
});

test("invalid dates, money and coordinates cannot become a save request", () => {
  const draft = sessionBasicDraft(session);
  for (const patch of [
    { registrationEndAt: "2027-01-10T11:30" },
    { sessionEndAt: draft.sessionStartAt },
    { sessionStartAt: "2027-02-30T11:00" },
    { priceYuan: "9.999" },
    { longitude: "" },
    { latitude: "91" },
    { capacity: "3", groupMinimum: "4" },
  ]) {
    assert.ok(sessionBasicPayload({ ...draft, ...patch }).error, JSON.stringify(patch));
  }
});
