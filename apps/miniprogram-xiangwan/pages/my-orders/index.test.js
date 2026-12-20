"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createMyOrdersPageDefinition } = require("./index");
function page() {
  const value = createMyOrdersPageDefinition();
  value.setData = (changes) => {
    value.data = { ...value.data, ...changes };
  };
  return value;
}
test("legacy orders route opens the unified list without fetching another list", (t) => {
  const calls = [];
  global.wx = { redirectTo: (options) => calls.push(options.url) };
  t.after(() => delete global.wx);
  for (const options of [
    {},
    { state: "pending_payment" },
    { state: "cancelled" },
    { state: "../../unsafe" },
  ]) {
    const value = page();
    value.onLoad(options);
    value.onUnload();
  }
  assert.deepEqual(calls, [
    "/pages/my-registrations/index",
    "/pages/my-registrations/index?state=pending_payment",
    "/pages/my-registrations/index?state=cancelled_any",
    "/pages/my-registrations/index",
  ]);
});
test("legacy route offers retry when replacement navigation fails", (t) => {
  let calls = 0;
  global.wx = {
    redirectTo: (options) => {
      calls++;
      options.fail();
    },
  };
  t.after(() => delete global.wx);
  const value = page();
  value.onLoad();
  assert.equal(value.data.redirecting, false);
  assert.match(value.data.errorMessage, /重试/);
  value.redirect();
  assert.equal(calls, 2);
});

test("legacy route recovers from silent navigation and ignores a stale failure", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const attempts = [];
  global.wx = { redirectTo: (options) => attempts.push(options) };
  t.after(() => delete global.wx);

  const value = page();
  value.onLoad({ state: "cancelled" });
  value.redirect();
  assert.equal(attempts.length, 1);
  t.mock.timers.tick(8000);
  assert.equal(value.data.redirecting, false);
  assert.match(value.data.errorMessage, /重试/);

  value.redirect();
  assert.equal(attempts.length, 2);
  assert.equal(attempts[1].url, "/pages/my-registrations/index?state=cancelled_any");
  attempts[0].fail();
  assert.equal(value.data.redirecting, true);
  value.onUnload();
  attempts[1].fail();
  t.mock.timers.tick(8000);
  assert.equal(value.data.errorMessage, "");
});
