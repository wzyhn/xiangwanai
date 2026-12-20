const test = require("node:test"), assert = require("node:assert/strict");
const registry = require("./index.js");
test("standalone registry contains only Xiangwan", () => {
  assert.deepEqual(Object.keys(registry.MINI_PROGRAM_REGISTRY), ["wq-xiangwan"]);
  assert.equal(registry.listMiniProgramConfigs().length, 1);
  assert.equal(registry.getMiniProgramConfig("wq-xiangwan").appId, "wx53bc6cde603394ce");
  assert.equal(registry.getMiniProgramConfig("other-product"), null);
  assert.equal(registry.getMiniProgramConfig("__proto__"), null);
  assert.equal(registry.getMiniProgramConfig(" WQ-XIANGWAN ").appId, "wx53bc6cde603394ce");
  assert.equal(registry.lintProductCode("wq-xiangwan").ok, true);
});
