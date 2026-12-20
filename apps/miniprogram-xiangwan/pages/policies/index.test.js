"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createPoliciesPageDefinition } = require("./index");

const flush = () => new Promise((resolve) => setImmediate(resolve));

function policyPage(api) {
  const page = createPoliciesPageDefinition(api);
  page.setData = (patch, complete) => {
    Object.assign(page.data, patch);
    complete?.();
  };
  return page;
}

test("managed policy links read the current published copy and keep native WeChat privacy separate", async (t) => {
  const selected = [];
  let privacyOpens = 0;
  global.wx = {
    pageScrollTo: ({ selector }) => selected.push(selector),
    openPrivacyContract: () => privacyOpens++,
  };
  t.after(() => delete global.wx);

  const customerCopy = "客服第一行\n\n第二行  原样保留";
  const page = policyPage({
    async getPublicPolicies() {
      return {
        capabilities: { customer_service_available: false },
        published_versions: [
          { kind: "customer_service", version: "managed-customer-v2" },
          { kind: "privacy", version: "managed-privacy-v1" },
          { kind: "cancellation", version: "managed-cancellation-v1" },
        ],
        policy_texts: [
          { kind: "customer_service", version: "managed-customer-v1", content: "历史客服" },
          { kind: "customer_service", version: "managed-customer-v2", content: customerCopy },
          { kind: "privacy", version: "managed-privacy-v1", content: "应用隐私政策" },
          { kind: "cancellation", version: "managed-cancellation-v1", content: "退款补充说明" },
          { kind: "external_links", version: "draft-only", content: "未发布外链说明" },
        ],
      };
    },
  });
  page.onLoad({ section: "customer_service" });
  await flush();

  assert.deepEqual(selected, ["#policy-customer_service"]);
  assert.deepEqual(
    page.data.managedPolicies.find(({ section }) => section === "customer_service"),
    {
      section: "customer_service",
      title: "客服与联系方式",
      version: "managed-customer-v2",
      content: customerCopy,
    },
  );
  assert.equal(
    page.data.sectionLinks.some(({ section }) => section === "external_links"),
    false,
  );
  assert.match(
    page.data.managedPolicies.find(({ section }) => section === "user_agreement").content,
    /尚未发布/,
  );
  assert.equal(page.data.cancellationText, "退款补充说明");
  assert.equal(page.data.cancellationSupplementOnly, true);
  page.scrollToSection("app_privacy");
  page.scrollToSection("privacy");
  assert.deepEqual(selected, [
    "#policy-customer_service",
    "#policy-app_privacy",
    "#policy-privacy",
  ]);
  assert.equal(privacyOpens, 0);
  page.openPrivacyContract();
  assert.equal(privacyOpens, 1);
});

test("an unpublished customer service anchor survives a superseded section jump", async (t) => {
  const ticks = [];
  const selected = [];
  global.wx = {
    nextTick: (callback) => ticks.push(callback),
    pageScrollTo: ({ selector }) => selected.push(selector),
  };
  t.after(() => delete global.wx);
  const page = policyPage({
    async getPublicPolicies() {
      return { published_versions: [], capabilities: {} };
    },
  });
  page.onLoad({ section: "customer_service" });
  await flush();
  await page.loadPolicies();
  assert.equal(ticks.length, 2);
  ticks.shift()();
  assert.deepEqual(selected, []);
  ticks.shift()();
  assert.deepEqual(selected, ["#policy-customer_service"]);
  assert.match(
    page.data.managedPolicies.find(({ section }) => section === "customer_service").content,
    /尚未发布/,
  );
});
