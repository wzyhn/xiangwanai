import test from "node:test";
import assert from "node:assert/strict";
import { parseManagedReviewRecovery, requirePublicationPreview, validateReviewDraft } from "./managed-review.ts";
test("recovery rejects incomplete or mismatched intent and preserves exact body", () => {
  const value = {
    action: "save",
    operation: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    body: JSON.stringify({
      expected_version: 0,
      expected_target_version: 1,
      title: "回顾",
      blocks: [{ type: "text", text: "文字" }],
    }),
  };
  assert.deepEqual(parseManagedReviewRecovery(value), value);
  for (const invalid of [
    null,
    {},
    { ...value, action: "delete" },
    { ...value, operation: "bad" },
    { ...value, body: "{}" },
    { ...value, body: '{"expected_version":-1}' },
  ])
    assert.equal(parseManagedReviewRecovery(invalid), null);
});
test("publication preview keeps photo cover metadata and accepts a result with all photos hidden", () => {
  const token = "a".repeat(64);
  const image = { url: "/api/v1/xiangwan/covers/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png" };
  const preview = { token, blocks: [{ type: "image_group" as const, images: [image], is_cover: true }] };
  assert.deepEqual(requirePublicationPreview(preview), preview);
  assert.deepEqual(requirePublicationPreview({ token, blocks: [] }), { token, blocks: [] });
  assert.throws(() => requirePublicationPreview(undefined));
  assert.throws(() => requirePublicationPreview({ ...preview, token: "invalid" }));
  assert.throws(() => requirePublicationPreview({ token, blocks: [{ type: "image_group", images: [image, image] }] }));
});
test("publication recovery retains the original token and accepts saved requests from older clients", () => {
  const legacy = {
    action: "publish",
    operation: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    body: '{"expected_version":2,"expected_target_version":7}',
  };
  const current = {
    ...legacy,
    body: JSON.stringify({ ...JSON.parse(legacy.body), expected_preview_token: "a".repeat(64) }),
  };
  assert.deepEqual(parseManagedReviewRecovery(legacy), legacy);
  assert.deepEqual(parseManagedReviewRecovery(current), current);
  assert.equal(parseManagedReviewRecovery({ ...current, action: "unpublish" }), null);
  assert.equal(parseManagedReviewRecovery({ ...current, body: current.body.replace(/a{64}/, "") }), null);
});
test("review permits text-only and five ordered kinds, rejects empty groups and insecure links", () => {
  assert.equal(validateReviewDraft("回顾", [{ type: "text", text: "纯文字" }]), "");
  assert.equal(
    validateReviewDraft("回顾", [
      { type: "title", text: "标题" },
      {
        type: "image_group",
        images: [{ url: "/api/v1/xiangwan/covers/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png" }],
      },
      { type: "link", title: "资料", url: "https://feishu.cn/doc" },
      {
        type: "video",
        title: "视频号",
        video_channel: { finder_user_name: "sphExample", feed_id: "123" },
      },
    ]),
    "",
  );
  assert.ok(validateReviewDraft("回顾", [{ type: "image_group", images: [] }]));
  assert.ok(
    validateReviewDraft("回顾", [{ type: "link", title: "链接", url: "http://feishu.cn/doc" }]),
  );
  assert.ok(
    validateReviewDraft("回顾", [
      { type: "video", title: "视频", video_channel: { finder_user_name: "bad", feed_id: "" } },
    ]),
  );
});
