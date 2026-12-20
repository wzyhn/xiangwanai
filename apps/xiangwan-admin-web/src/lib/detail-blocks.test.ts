import test from "node:test";
import assert from "node:assert/strict";
import {
  canonicalDetailBlocks,
  serializeDetailBlocks,
  validateDetailBlocks,
  validDetailLink,
  splitActivityNotice,
} from "./detail-blocks.ts";

test("legacy notice candidate detection preserves the original and other content", () => {
 const original = serializeDetailBlocks([{type:"text",body:"简介"},{type:"title",title:"活动须知"},{type:"text",body:"候选须知"},{type:"link",title:"资料",url:"https://example.com/docs"}]);
 const snapshot = JSON.stringify(original);
 const candidate = splitActivityNotice(original);
 assert.equal(candidate.notice,"候选须知");
 assert.deepEqual(candidate.blocks,[original[0],original[3]]);
 assert.equal(JSON.stringify(original),snapshot,"detection cannot rewrite a genuine same-title body section");
});

test("four independent types preserve group image order and normalize payload", () => {
  const blocks = serializeDetailBlocks([
    { type: "title", title: " 标题 " },
    { type: "text", body: " 第一行\n第二行 " },
    {
      type: "image",
      images: [
        { url: "https://example.com/b.jpg", caption: " B " },
        { url: "https://example.com/a.jpg" },
      ],
    },
    { type: "link", title: " 资料 ", url: " https://example.com/a?x=1&y=2 " },
  ]);
  assert.equal(validateDetailBlocks(blocks), "");
  assert.deepEqual(blocks[0], { type: "title", title: "标题" });
  assert.deepEqual(blocks[1], { type: "text", body: "第一行\n第二行" });
  assert.deepEqual(blocks[2], {
    type: "image",
    images: [
      { url: "https://example.com/b.jpg", caption: "B" },
      { url: "https://example.com/a.jpg" },
    ],
  });
  assert.deepEqual(blocks[3], {
    type: "link",
    title: "资料",
    url: "https://example.com/a?x=1&y=2",
  });
});
test("invalid links and incomplete groups cannot be saved", () => {
  for (const url of [
    "javascript:alert(1)",
    "http://example.com/a",
    "https://user:pass@example.com/a",
    "https://example.com/a#b",
    "https://example.com/%0d%0a",
    "https://example.com/a b",
  ])
    assert.equal(validDetailLink(url), false, url);
  assert.match(validateDetailBlocks([{ type: "image", images: [] }]), /上传/);
  assert.match(validateDetailBlocks([{ type: "title", title: "" }]), /标题/);
  assert.match(validateDetailBlocks([{ type: "text", body: "" }]), /文本/);
  assert.match(
    validateDetailBlocks([
      {
        type: "image",
        images: Array.from({ length: 21 }, () => ({ url: "https://example.com/a.jpg" })),
      },
    ]),
    /20/,
  );
});
test("opening existing content separates title from body without losing images", () => {
  assert.deepEqual(
    canonicalDetailBlocks([
      { type: "text", title: "简介", body: "正文" },
      { type: "image", url: "https://example.com/a.jpg", caption: "现场" },
    ]),
    [
      { type: "title", title: "简介" },
      { type: "text", body: "正文" },
      { type: "image", images: [{ url: "https://example.com/a.jpg", caption: "现场" }] },
    ],
  );
});
