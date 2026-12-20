import test from "node:test";
import assert from "node:assert/strict";
import { prepareActivityImage, uploadActivityImage, validateActivityImage } from "./images.ts";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/t0AAAAASUVORK5CYII=", "base64");
test("phone image providers with absent or generic MIME retain bytes and get the correct MIME", async () => {
  for (const type of ["", "application/octet-stream", "image/jpg", "image/png"]) {
    const prepared = await prepareActivityImage(new File([png], "照片.png", { type }));
    assert.equal(prepared.type, "image/png");
    assert.deepEqual(Buffer.from(await prepared.arrayBuffer()), png);
  }
});
test("empty, unsupported, oversized and disguised non-image files fail before upload", async () => {
  assert.match(validateActivityImage(new File([], "empty.png")), /为空/);
  assert.match(validateActivityImage(new File([png], "a.heic", {type:"image/heic"})), /HEIC/);
  assert.match(validateActivityImage(new File([new Uint8Array(21*1024*1024)], "large.png")), /20 MiB/);
  await assert.rejects(prepareActivityImage(new File(["not an image"], "fake.png", {type:"image/png"})), /无法识别/);
});
test("upload binds supplied owner token and rejects a false success without a valid media URL", async t => {
  t.mock.method(globalThis, "fetch", async (_: unknown, init: RequestInit) => {
    assert.equal(new Headers(init.headers).get("X-Xiangwan-CSRF-Token"), "captured-owner");
    assert.equal(new Headers(init.headers).has("Content-Type"), false);
    assert.ok(init.body instanceof FormData);
    return new Response(JSON.stringify({ code: 0, data: { url: "https://unrelated.example/image.png" } }));
  });
  await assert.rejects(uploadActivityImage(new File([png], "a.png"), {"X-Xiangwan-CSRF-Token":"captured-owner"}), /有效图片地址/);
});
