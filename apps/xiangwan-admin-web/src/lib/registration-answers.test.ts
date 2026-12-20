import test from "node:test";
import assert from "node:assert/strict";
import { readRegistrationAnswers } from "./registration-answers.ts";

const target = {
  registrationId: "registration",
  instanceId: "instance",
  sessionId: "session",
  name: "张*",
  title: "活动",
};
const answer = {
  registration_id: "registration",
  instance_id: "instance",
  session_id: "session",
  items: [],
};
const identity = async () => ({ owner: "operator", csrf: "session" });

test("questionnaire read binds exact scope and purpose to the current operator", async () => {
  const value = await readRegistrationAnswers(
    target,
    "event_followup",
    new AbortController().signal,
    identity,
    async (path) => {
      assert.equal(path, "/registrations/registration/answers?purpose=event_followup");
      return answer;
    },
  );
  assert.deepEqual(value.items, []);
  await assert.rejects(
    readRegistrationAnswers(
      target,
      "activity_coordination",
      new AbortController().signal,
      identity,
      async () => ({ ...answer, session_id: "other" }),
    ),
    /不匹配/,
  );
});

test("late answers are discarded after close, owner change or same-owner session change", async () => {
  for (const next of [
    { owner: "other", csrf: "session" },
    { owner: "operator", csrf: "other" },
  ]) {
    let reads = 0;
    await assert.rejects(
      readRegistrationAnswers(
        target,
        "activity_coordination",
        new AbortController().signal,
        async () => (++reads === 1 ? identity() : next),
        async () => answer,
      ),
      /登录状态已改变/,
    );
  }
  const controller = new AbortController();
  await assert.rejects(
    readRegistrationAnswers(
      target,
      "activity_coordination",
      controller.signal,
      identity,
      async () => {
        controller.abort();
        return answer;
      },
    ),
    { name: "AbortError" },
  );
});
