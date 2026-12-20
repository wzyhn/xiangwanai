import assert from "node:assert/strict";
import test from "node:test";
import {
  isLeaderDraftList,
  leaderPayload,
  selectedLeader,
  validateLeaders,
  safeAvatarURL,
} from "./leaders.ts";

test("leader payload keeps per-Instance fields and excludes private/master profile fields", () => {
  const user = {
    id: "11111111-1111-4111-8111-111111111111",
    nickname: "小禾",
    avatar_url: "",
    phone_masked: "+86****1234",
    occupation: "长期职业",
    introduction: "长期简介",
    tags: ["长期标签"],
  };
  const draft = selectedLeader(user);
  assert.deepEqual(draft.tags, []);
  draft.description = " 本场说明 ";
  draft.tags = [" 本场标签 "];
  const payload = leaderPayload([draft]);
  assert.deepEqual(payload, [
    { user_id: user.id, role: "leader", description: "本场说明", tags: ["本场标签"] },
  ]);
  assert.equal(validateLeaders(payload), "");
  assert.equal(isLeaderDraftList([draft]), true);
  assert.ok(!JSON.stringify(payload).includes("长期"));
  assert.ok(!JSON.stringify(payload).includes("phone"));
});
test("duplicate users, unsupported roles, invalid tags and injected avatar URLs fail closed", () => {
  const item = {
    user_id: "11111111-1111-4111-8111-111111111111",
    role: "host" as const,
    description: "",
    tags: [],
  };
  assert.ok(validateLeaders([item, item]));
  assert.ok(validateLeaders([{ ...item, tags: ["重复", "重复"] }]));
  assert.ok(validateLeaders([{ ...item, description: "\u0000" }]));
  assert.ok(validateLeaders([{ ...item, role: "course_instructor" as "host" }]));
  assert.equal(safeAvatarURL("javascript:alert(1)"), "");
  assert.equal(safeAvatarURL("https://user:secret@example.com/a.png"), "");
  assert.equal(
    safeAvatarURL("/api/v1/xiangwan/avatars/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.webp"),
    "/api/v1/xiangwan/avatars/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.webp",
  );
});
