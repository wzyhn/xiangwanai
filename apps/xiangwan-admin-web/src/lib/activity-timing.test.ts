import assert from "node:assert/strict";
import test from "node:test";
import { activityTimingIssue, suggestRegistrationTimes } from "./activity-timing.ts";
const times = {
  registrationStartAt: "2027-01-31T23:00",
  registrationEndAt: "2027-02-01T12:00",
  sessionStartAt: "2027-02-01T14:00",
  sessionEndAt: "2027-02-01T16:00",
};
test("time errors identify the exact input while retaining valid boundaries", () => {
  assert.equal(activityTimingIssue(times), null);
  assert.equal(activityTimingIssue({ ...times, registrationEndAt: times.sessionStartAt }), null);
  for (const [patch, field] of [
    [{ registrationStartAt: "" }, "registrationStartAt"],
    [{ registrationEndAt: times.registrationStartAt }, "registrationEndAt"],
    [{ registrationEndAt: "2027-02-01T15:00" }, "registrationEndAt"],
    [{ sessionStartAt: "2027-02-30T14:00" }, "sessionStartAt"],
    [{ sessionEndAt: times.sessionStartAt }, "sessionEndAt"],
  ] as const)
    assert.equal(activityTimingIssue({ ...times, ...patch })?.field, field);
});
test("explicit suggestions use Shanghai time across midnight and preserve entered times", () => {
  const blank = { ...times, registrationStartAt: "", registrationEndAt: "" };
  const result = suggestRegistrationTimes(blank, new Date("2027-01-31T16:30:59Z"));
  assert.deepEqual(result.patch, {
    registrationStartAt: "2027-02-01T00:30",
    registrationEndAt: times.sessionStartAt,
  });
  assert.equal(activityTimingIssue({ ...blank, ...result.patch }), null);
  assert.deepEqual(suggestRegistrationTimes(times, new Date("2027-01-30T00:00:00Z")).patch, {});
  assert.equal(blank.registrationStartAt, "");
});
test("suggestions reject past activities or contradictory manually entered windows", () => {
  assert.ok(suggestRegistrationTimes(times, new Date("2028-01-01T00:00:00Z")).error);
  assert.ok(
    suggestRegistrationTimes(
      { ...times, registrationEndAt: "2027-02-01T15:00" },
      new Date("2027-01-30T00:00:00Z"),
    ).error,
  );
  assert.ok(suggestRegistrationTimes({ ...times, sessionStartAt: "" }).error);
});
