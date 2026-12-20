import test from "node:test";
import assert from "node:assert/strict";
import { RequestTimeoutError, withRequest } from "./request.ts";
import { api, readOperatorIdentity, definitiveFailure } from "./api.ts";

test("deadline terminates an unresponsive network without retrying a write", async t => {
  let calls = 0;
  let signal: AbortSignal | undefined;
  t.mock.method(globalThis, "fetch", (_: unknown, init: RequestInit) => {
    calls++; signal = init.signal as AbortSignal;
    return new Promise(() => {});
  });
  await assert.rejects(withRequest("https://example.test", { method: "POST" }, r => r.json(), 15), RequestTimeoutError);
  assert.equal(calls, 1);
  assert.equal(signal?.aborted, true);
  assert.equal(definitiveFailure(new RequestTimeoutError()), false);
});

test("deadline also bounds a stalled response body", async t => {
  t.mock.method(globalThis, "fetch", async () => ({ json: () => new Promise(() => {}) }));
  await assert.rejects(withRequest("https://example.test", {}, r => r.json(), 15), RequestTimeoutError);
});

test("caller cancellation rejects immediately, including before fetch", async t => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", () => { calls++; return new Promise(() => {}); });
  const controller = new AbortController();
  const result = withRequest("https://example.test", { signal: controller.signal }, r => r.json());
  await Promise.resolve();
  controller.abort();
  await assert.rejects(result, { name: "AbortError" });
  await assert.rejects(withRequest("https://example.test", { signal: controller.signal }, r => r.json()), { name: "AbortError" });
  assert.equal(calls, 1);
});

test("successful parsing and HTTP error retain their original semantics", async t => {
  t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({ code: 0, data: { version: 3 } })));
  assert.deepEqual(await api("/instances"), { version: 3 });
  t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({ code: 409, message: "版本冲突" }), { status: 409 }));
  await assert.rejects(api("/instances"), e => definitiveFailure(e));
});

test("identity only coalesces in-flight reads of the same session and never caches completed identity", async t => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "document");
  const doc = { cookie: "__Host-xiangwan_admin_csrf=session-a" };
  Object.defineProperty(globalThis, "document", { configurable: true, value: doc });
  t.after(() => { if (original) Object.defineProperty(globalThis, "document", original); else Reflect.deleteProperty(globalThis, "document"); });
  let calls = 0;
  const finish: ((response: Response) => void)[] = [];
  t.mock.method(globalThis, "fetch", () => { calls++; return new Promise<Response>(resolve => finish.push(resolve)); });
  const a = readOperatorIdentity(), b = readOperatorIdentity();
  assert.equal(a, b);
  await Promise.resolve();
  finish.shift()!(new Response(JSON.stringify({ code: 0, data: { authenticated: true, principal_id: "owner-a" } })));
  assert.equal((await a).owner, "owner-a");
  await b;
  const stale = readOperatorIdentity();
  doc.cookie = "__Host-xiangwan_admin_csrf=session-b";
  const newer = readOperatorIdentity();
  await Promise.resolve();
  finish.shift()!(new Response(JSON.stringify({ code: 0, data: { authenticated: true, principal_id: "owner-a" } })));
  await assert.rejects(stale, /登录状态已改变/);
  finish.shift()!(new Response(JSON.stringify({ code: 0, data: { authenticated: true, principal_id: "owner-b" } })));
  assert.equal((await newer).owner, "owner-b");
  assert.equal(calls, 3);
});
