"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  appendProfileTag,
  buildPrivateProfileExtension,
  parseTags,
  readProfileExtension,
  profileModerationNotice,
} = require("./extension");

test("tag editor preserves Unicode labels and rejects duplicates, invalid separators and limits", () => {
  assert.deepEqual(appendProfileTag("徒步", "  AI 创作  "), {
    ok: true,
    tags: ["徒步", "AI 创作"],
    value: "徒步，AI 创作",
  });
  for (const [value, draft] of [
    ["徒步", "徒步"],
    ["", ""],
    ["", "AI，摄影"],
    ["", "a\n标签"],
    ["", "长".repeat(31)],
    ["", "不安全\u0000"],
    [Array.from({ length: 8 }, (_, i) => `标签${i}`).join("，"), "第九个"],
  ])
    assert.equal(appendProfileTag(value, draft).ok, false);
  assert.equal(appendProfileTag("", "🙂".repeat(30)).ok, true);
});

const current = {
  profile: {
    version: 2,
    occupation: "设计师",
    introduction: "旧简介",
    tags: ["咖啡"],
    visibility: { occupation: true, introduction: true, tags: true },
  },
};

test("optional tags and introduction preserve occupation and default to private", () => {
  const result = buildPrivateProfileExtension(current, "  喜欢交流  ", "徒步，AI");
  assert.deepEqual(result, {
    ok: true,
    unchanged: false,
    payload: {
      expected_version: 2,
      occupation: "设计师",
      introduction: "喜欢交流",
      tags: ["徒步", "AI"],
      visibility: { occupation: true, introduction: false, tags: false },
    },
  });
  assert.equal(parseTags("AI,AI"), null);
  assert.equal(buildPrivateProfileExtension(current, "x".repeat(501), "").ok, false);
});

test("pending profile updates are not overwritten by onboarding", () => {
  const pending = {
    ...current,
    pending_update: { candidate_version: 3, introduction: "待审核", tags: ["AI"] },
  };
  assert.deepEqual(buildPrivateProfileExtension(pending, "待审核", "AI"), {
    ok: true,
    unchanged: true,
  });
  assert.match(buildPrivateProfileExtension(pending, "新内容", "AI").message, /正在审核/);
});

test("exhausted checks can be explicitly resubmitted and unknown states fail closed", () => {
  const raw = {
    ...current,
    pending_update: {
      candidate_version: 3,
      introduction: "待审核",
      tags: ["AI"],
      moderation_state: "manual_required",
    },
  };
  const retry = buildPrivateProfileExtension(raw, "待审核", "AI");
  assert.equal(retry.ok, true);
  assert.equal(retry.unchanged, false);
  assert.equal(retry.payload.expected_version, current.profile.version);
  assert.match(profileModerationNotice(readProfileExtension(raw).pending), /重新提交/);
  for (const state of ["unknown", "", null, 0]) {
    assert.equal(
      readProfileExtension({
        ...raw,
        pending_update: { ...raw.pending_update, moderation_state: state },
      }),
      null,
    );
  }
  assert.match(profileModerationNotice({ moderation_state: "retrying" }), /自动重试/);
  assert.match(profileModerationNotice({ moderation_state: "review" }), /微信/);
  assert.doesNotMatch(profileModerationNotice({ moderation_state: "retrying" }), /微信.*审核中/);
});

test("empty tags from older profile responses remain editable without weakening shape validation", () => {
  const raw = { profile: { ...current.profile, version: 0, tags: null } };
  assert.deepEqual(readProfileExtension(raw).profile.tags, []);
  const result = buildPrivateProfileExtension(raw, "新简介", "AI");
  assert.equal(result.ok, true);
  assert.deepEqual(result.payload.tags, ["AI"]);
  assert.equal(result.payload.expected_version, 0);
  assert.equal(raw.profile.tags, null, "do not rewrite the API snapshot");
  const pending = {
    ...raw,
    pending_update: { candidate_version: 1, introduction: "待审核", tags: null },
  };
  assert.deepEqual(readProfileExtension(pending).pending.tags, []);
  assert.deepEqual(buildPrivateProfileExtension(pending, "待审核", ""), {
    ok: true,
    unchanged: true,
  });
  for (const tags of [undefined, "", {}, [null], [1]]) {
    assert.equal(readProfileExtension({ profile: { ...current.profile, tags } }), null);
    assert.equal(
      readProfileExtension({
        ...current,
        pending_update: { candidate_version: 1, introduction: "", tags },
      }),
      null,
    );
  }
});
