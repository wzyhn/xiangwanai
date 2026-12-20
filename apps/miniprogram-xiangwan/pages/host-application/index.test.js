"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict");
const { createHostApplicationPageDefinition } = require("./index");
const acceptedApplication = {
  application_id: "application",
  application_cycle: "cycle-v1",
  policy_version: "rules-v1",
  application_status: "pending",
  version: 1,
};
const raw = {
  can_apply_for_host: true,
  host_rules: {
    state: "configured",
    application_cycle: "cycle-v1",
    policy_version: "rules-v1",
    requirements: "要求",
    benefits: "支持",
  },
  host_application_history: [],
};
function setup(t, extra = {}) {
  let binding = { principalId: "owner", generation: 1 };
  const old = global.getApp;
  global.getApp = () => ({
    ensureAuthenticated: async () => {},
    weconqAuth: { hasValidSession: () => true },
    getXiangwanAuthBinding: () => binding,
  });
  t.after(() => {
    global.getApp = old;
  });
  const page = createHostApplicationPageDefinition({
    getMyBenefits: async () => raw,
    getPublicPolicies: async () => ({
      published_versions: [{ kind: "privacy", version: "privacy-v1" }],
    }),
    ...extra,
  });
  page.setData = (p) => {
    page.data = { ...page.data, ...p };
  };
  page.onLoad();
  return {
    page,
    switchOwner: () => {
      binding = { principalId: "other", generation: 2 };
    },
  };
}
function fill(p) {
  for (const f of [
    "personal_introduction",
    "relevant_experience",
    "availability",
    "contact_method",
  ])
    p.onInput({ currentTarget: { dataset: { field: f } }, detail: { value: "申请资料" } });
  p.onConsent({ detail: { value: ["consent"] } });
}

test("reshow waits for an old benefits read and then reloads instead of leaving an empty page", async (t) => {
  let finish,
    reads = 0;
  const { page } = setup(t, {
    getMyBenefits() {
      reads += 1;
      return reads === 1
        ? new Promise((resolve) => {
            finish = resolve;
          })
        : Promise.resolve(raw);
    },
  });
  const first = page.load();
  await new Promise((resolve) => setImmediate(resolve));
  page.onHide();
  page.onShow();
  page.onShow();
  assert.equal(reads, 1, "reshow must not overlap the unfinished read");
  assert.equal(page.data.loading, true);
  finish(raw);
  await first;
  assert.equal(reads, 2, "only one reload is queued");
  assert.equal(page.data.benefits.canApplyForHost, true);
  assert.equal(page.data.loading, false);
  assert.equal(page.data.errorMessage, "");
});

test("reshow waits for a submitted application and reads its current status without a second write", async (t) => {
  let finish,
    writes = 0,
    reads = 0,
    submitted = false;
  const { page } = setup(t, {
    async getMyBenefits() {
      reads += 1;
      return submitted
        ? {
            ...raw,
            can_apply_for_host: false,
            current_host_application: acceptedApplication,
            host_application_history: [acceptedApplication],
          }
        : raw;
    },
    applyHostApplication() {
      writes += 1;
      return new Promise((resolve) => {
        finish = resolve;
      });
    },
  });
  await page.load();
  fill(page);
  const submission = page.submit();
  page.onHide();
  page.onShow();
  await page.submit();
  assert.equal(writes, 1);
  assert.equal(reads, 1);
  submitted = true;
  finish({ application: acceptedApplication });
  await submission;
  assert.equal(writes, 1);
  assert.equal(reads, 2);
  assert.equal(page.data.benefits.currentApplication.status, "pending");
  assert.equal(page.data.loading, false);
  assert.equal(page.data.personal_introduction, "");
});

test("a hidden reshow request is discarded and a later failed read can be retried", async (t) => {
  let finish,
    reads = 0;
  const { page } = setup(t, {
    getMyBenefits() {
      reads += 1;
      if (reads === 1)
        return new Promise((resolve) => {
          finish = resolve;
        });
      if (reads === 2) return Promise.reject(new Error("offline"));
      return Promise.resolve(raw);
    },
  });
  const first = page.load();
  await new Promise((resolve) => setImmediate(resolve));
  page.onHide();
  page.onShow();
  page.onHide();
  finish(raw);
  await first;
  assert.equal(reads, 1);
  page.onShow();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(reads, 2);
  assert.match(page.data.errorMessage, /加载失败/);
  await page.load();
  assert.equal(reads, 3);
  assert.equal(page.data.benefits.canApplyForHost, true);
  assert.equal(page.data.loading, false);
  assert.equal(page.data.errorMessage, "");
});
test("host application requires current rules, privacy and explicit consent", async (t) => {
  let writes = 0;
  const { page } = setup(t, {
    applyHostApplication: async (body) => {
      writes++;
      assert.equal(body.expected_policy_version, "rules-v1");
      assert.equal(body.expected_privacy_policy_version, "privacy-v1");
      return { application: acceptedApplication };
    },
  });
  await page.submit();
  assert.equal(writes, 0);
  await page.load();
  await page.submit();
  assert.equal(writes, 0);
  fill(page);
  await page.submit();
  assert.equal(writes, 1);
  assert.equal(page.data.contact_method, "");
});
test("unknown submission freezes original private payload and retries exactly", async (t) => {
  const requests = [];
  const { page } = setup(t, {
    applyHostApplication: async (body) => {
      requests.push({ ...body });
      if (requests.length === 1) throw new Error("lost receipt");
      return { application: acceptedApplication };
    },
  });
  await page.load();
  fill(page);
  await page.submit();
  assert.equal(page.data.pending, true);
  page.onInput({
    currentTarget: { dataset: { field: "contact_method" } },
    detail: { value: "changed" },
  });
  page.onConsent({ detail: { value: [] } });
  await page.retryPending();
  assert.deepEqual(requests[0], requests[1]);
  assert.equal(page.data.pending, false);
});
test("account switch prevents original applicant write", async (t) => {
  let writes = 0;
  const { page, switchOwner } = setup(t, {
    applyHostApplication: async () => {
      writes++;
    },
  });
  await page.load();
  fill(page);
  switchOwner();
  await page.submit();
  assert.equal(writes, 0);
  assert.equal(page.data.benefits, null);
  assert.equal(page.data.personal_introduction, "");
  assert.equal(page.data.contact_method, "");
  assert.equal(page.data.privacyVersion, "");
});

test("host refresh keeps the same owner's draft and clears it before showing a new owner", async (t) => {
  const { page, switchOwner } = setup(t);
  await page.load();
  fill(page);
  await page.load();
  assert.equal(page.data.personal_introduction, "申请资料");
  assert.equal(page.data.contact_method, "申请资料");
  switchOwner();

  await page.load();
  assert.equal(page.data.benefits.canApplyForHost, true);
  assert.equal(page.data.personal_introduction, "");
  assert.equal(page.data.contact_method, "");
  assert.equal(page.data.submitDisabled, true);
});

test("a confirmed host submission stays closed until its authoritative status is readable", async (t) => {
  let reads = 0;
  let writes = 0;
  const { page } = setup(t, {
    async getMyBenefits() {
      if (++reads === 2) throw new Error("offline");
      if (reads <= 3) return raw;
      return {
        ...raw,
        can_apply_for_host: false,
        current_host_application: acceptedApplication,
        host_application_history: [acceptedApplication],
      };
    },
    async applyHostApplication() {
      writes++;
      return { application: acceptedApplication };
    },
  });
  await page.load();
  fill(page);
  await page.submit();
  assert.equal(writes, 1);
  assert.equal(page.data.benefits, null);
  assert.match(page.data.notice, /申请已提交/);
  assert.match(page.data.errorMessage, /加载失败/);
  assert.equal(page.data.submitDisabled, true);
  fill(page);
  await page.submit();
  assert.equal(writes, 1);

  await page.load();
  assert.equal(page.data.benefits, null);
  assert.match(page.data.errorMessage, /尚未同步/);
  await page.load();
  assert.equal(page.data.benefits.currentApplication.status, "pending");
  assert.equal(page.data.errorMessage, "");
  assert.equal(writes, 1);
});
test("hide clears private fields and discards late receipts", async (t) => {
  let finish;
  const { page } = setup(t, {
    applyHostApplication: () =>
      new Promise((r) => {
        finish = r;
      }),
  });
  await page.load();
  fill(page);
  const promise = page.submit();
  page.onHide();
  finish({ application: acceptedApplication });
  await promise;
  assert.equal(page.data.contact_method, "");
  assert.equal(page.data.notice, "");
  assert.equal(page._pending, null);
});
test("double submit sends only one application", async (t) => {
  let finish,
    writes = 0;
  const { page } = setup(t, {
    applyHostApplication: () => {
      writes++;
      return new Promise((r) => {
        finish = r;
      });
    },
  });
  await page.load();
  fill(page);
  const first = page.submit();
  await page.submit();
  assert.equal(writes, 1);
  finish({ application: acceptedApplication });
  await first;
});
test("withdraw confirmation captures exact pending application version", async (t) => {
  let called;
  const { page } = setup(t, {
    getMyBenefits: async () => ({
      ...raw,
      can_apply_for_host: false,
      current_host_application: {
        application_id: "application",
        application_cycle: "cycle-v1",
        policy_version: "rules-v1",
        application_status: "pending",
        version: 1,
      },
      host_application_history: [],
    }),
    withdrawHostApplication: async (id, v) => {
      called = { id, v };
      return {
        application: { ...acceptedApplication, application_status: "withdrawn", version: 2 },
      };
    },
  });
  await page.load();
  await page.withdraw();
  assert.equal(called, undefined);
  assert.ok(page.data.uiDialog);
  page.confirmPageDialog();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(called, { id: "application", v: 1 });
});
