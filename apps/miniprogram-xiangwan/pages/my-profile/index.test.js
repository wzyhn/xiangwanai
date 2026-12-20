"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { createMyProfilePageDefinition } = require("./index");

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

function createPage(definition) {
  definition.setData = (changes) => {
    definition.data = { ...definition.data, ...changes };
  };
  return definition;
}

function createApp(overrides = {}) {
  return {
    runtimeReady: Promise.resolve(true),
    weconqAuth: { hasValidSession: () => true },
    binding: { principalId: "user", generation: 1 },
    getXiangwanAuthBinding() {
      return this.binding;
    },
    globalData: {
      apiBaseUrl: "https://api.xiangwanai.cn",
      profile: { nickname: "旧名", avatarUrl: "", etag: "e1" },
    },
    async refreshXiangwanProfile() {
      return this.globalData.profile;
    },
    ...overrides,
  };
}

for (const principalId of ["user", "another-user"]) {
  test(`profile reads recover loading gates after authentication changes to ${principalId}`, async (t) => {
    const { page, api, app } = await unifiedEditor(t);
    const raw = await api.getMyProfile();
    const contact = await api.getRegistrationContact();
    const finish = [];
    const counts = { profile: 0, contact: 0, basic: 0 };
    api.getMyProfile = async () => {
      if (++counts.profile === 1) return new Promise((resolve) => finish.push(() => resolve(raw)));
      return { profile: { ...raw.profile, introduction: "当前资料" } };
    };
    api.getRegistrationContact = async () => {
      if (++counts.contact === 1)
        return new Promise((resolve) => finish.push(() => resolve(contact)));
      return { ...contact, phone_e164: "+8613900000000" };
    };
    app.globalData.profile = null;
    app.refreshXiangwanProfile = async () => {
      if (++counts.basic === 1) return new Promise((resolve) => finish.push(resolve));
      app.globalData.profile = { nickname: "当前昵称", avatarUrl: "", etag: "current" };
    };
    page.onExtensionIntroductionInput({ detail: { value: "旧会话草稿" } });
    page.onShow();
    await flush();
    assert.equal(page.data.loading, true);
    assert.equal(page.data.contactLoading, true);
    assert.equal(page.data.extensionLoading, true);
    app.binding = { principalId, generation: 2 };
    finish.forEach((resolve) => resolve());
    await flush();
    await flush();
    assert.equal(page.data.loading, false);
    assert.equal(page.data.contactLoading, false);
    assert.equal(page.data.extensionLoading, false);
    assert.equal(page.data.nickname, "当前昵称");
    assert.equal(page.data.extensionIntroduction, "当前资料");
    assert.equal(page.data.contactPhone, "+8613900000000");
    assert.deepEqual(counts, { profile: 2, contact: 2, basic: 2 });
  });
}

test("profile reads stop all loading indicators when their session is cleared", async (t) => {
  const { page, api, app } = await unifiedEditor(t);
  const failures = [];
  const pending = () => new Promise((_, reject) => failures.push(reject));
  api.getMyProfile = pending;
  api.getRegistrationContact = pending;
  app.globalData.profile = null;
  app.refreshXiangwanProfile = pending;
  page.onShow();
  await flush();
  app.binding = { principalId: "", generation: 2 };
  app.weconqAuth.hasValidSession = () => false;
  failures.forEach((reject) =>
    reject(Object.assign(new Error("login expired"), { statusCode: 401 })),
  );
  await flush();
  assert.equal(page.data.loading, false);
  assert.equal(page.data.contactLoading, false);
  assert.equal(page.data.extensionLoading, false);
  assert.equal(page.data.needsLogin, true);
  assert.equal(page.data.nickname, "");
  assert.equal(page.data.contactPhone, "");
  assert.equal(page.data.extensionIntroduction, "");
});

async function unifiedEditor(t, timers) {
  let operation = null;
  let contact = {
    configured: true,
    nickname: "旧名",
    phone_e164: "+8613800000000",
    version: 1,
    principal_profile_etag: "e1",
    privacy_policy_version: "p1",
    contact_policy_version: "c1",
  };
  const raw = {
    profile: {
      version: 0,
      occupation: "",
      introduction: "",
      tags: [],
      visibility: { occupation: false, introduction: false, tags: false },
    },
  };
  const app = createApp({
    getProfileExtensionOperation: () => operation,
    setProfileExtensionOperation(value) {
      operation = value;
      return value;
    },
    clearProfileExtensionOperation() {
      operation = null;
    },
  });
  const calls = [];
  const api = {
    getPublicPolicies: async () => ({
      published_versions: [
        { kind: "privacy", version: "p1" },
        { kind: "manual_contact", version: "c1" },
      ],
      capabilities: { privacy_notice_available: true, manual_registration_contact_available: true },
      manual_registration_contact_policy: { version: "c1", content: "用于活动通知" },
    }),
    getRegistrationContact: async () => ({ ...contact }),
    updateRegistrationContact: async (payload) => {
      calls.push({ kind: "contact", payload });
      contact = { ...payload, configured: true, version: 2, principal_profile_etag: "e2" };
      return contact;
    },
    updateNickname: async (nickname) => {
      calls.push({ kind: "nickname", nickname });
      return { nickname, principalProfileETag: "e2" };
    },
    getMyProfile: async () => raw,
    newIdempotencyKey: () => "33333333-3333-4333-8333-333333333333",
    updateProfileExtension: async (payload, key) => {
      calls.push({ kind: "extension", payload, key });
      return { moderation_status: "pending_review" };
    },
  };
  global.getApp = () => app;
  global.wx = {
    openPrivacyContract() {},
    enableAlertBeforeUnload() {},
    disableAlertBeforeUnload() {},
  };
  const page = createPage(createMyProfilePageDefinition(api, timers));
  t.after(() => {
    page.onUnload();
    delete global.getApp;
    delete global.wx;
  });
  page.onLoad();
  page.onShow();
  await flush();
  await flush();
  return { page, app, api, calls };
}

test("one profile save writes nickname and phone together, then the private moderated introduction", async (t) => {
  const { page, app, calls } = await unifiedEditor(t);
  page.onNicknameInput({ detail: { value: "新昵称" } });
  page.updateContactPhone({ detail: { value: "13900000000" } });
  page.updateTagDraft({ detail: { value: "AI 创作" } });
  await page.saveProfile();
  assert.deepEqual(calls, [], "phone purpose requires a fresh explicit acknowledgement");
  page.updateContactAcknowledgement({ detail: { value: ["acknowledged"] } });
  await page.saveProfile();
  assert.deepEqual(
    calls.map((v) => v.kind),
    ["contact", "extension"],
  );
  assert.equal(calls[0].payload.nickname, "新昵称");
  assert.equal(calls[0].payload.phone_e164, "+8613900000000");
  assert.deepEqual(calls[1].payload.tags, ["AI 创作"]);
  assert.equal(calls[1].payload.visibility.tags, false);
  assert.equal(app.globalData.profile.nickname, "新昵称");
  assert.equal(page.data.contactEdited, false);
  assert.equal(page.data.extensionEdited, false);
  assert.equal(page.data.profileSaving, false);
});

test("a changed contact policy prevents all profile writes and resets purpose acknowledgement", async (t) => {
  const { page, api, calls } = await unifiedEditor(t);
  page.onNicknameInput({ detail: { value: "新昵称" } });
  page.updateContactPhone({ detail: { value: "13900000000" } });
  page.updateContactAcknowledgement({ detail: { value: ["acknowledged"] } });
  const original = api.getPublicPolicies;
  api.getPublicPolicies = async () => {
    const policies = await original();
    policies.published_versions[0].version = "p2";
    return policies;
  };
  await page.saveProfile();
  assert.deepEqual(calls, []);
  assert.equal(page.data.contactAcknowledged, false);
  assert.match(page.data.contactAcknowledgementError, /政策已更新/);
  assert.equal(page.data.contactPhone, "13900000000");
});

test("partial profile save stays on the page and retries only the pending original extension operation", async (t) => {
  const { page, api, calls } = await unifiedEditor(t);
  let attempts = 0;
  api.updateProfileExtension = async (payload, key) => {
    calls.push({ kind: "extension", key });
    if (++attempts === 1) throw new Error("response lost");
    return { moderation_status: "pending_review" };
  };
  page.onNicknameInput({ detail: { value: "新昵称" } });
  page.onExtensionIntroductionInput({ detail: { value: "新的个人介绍" } });
  await page.saveProfile();
  assert.match(page.data.saveFeedback, /基础资料已保存/);
  assert.equal(page.data.extensionEdited, true);
  assert.equal(page.data.extensionPendingOperation, true);
  assert.equal(page._navigateBackTimer, undefined);
  await page.saveProfile();
  assert.deepEqual(
    calls.map((v) => v.kind),
    ["nickname", "extension", "extension"],
  );
  assert.equal(calls[1].key, calls[2].key);
  assert.equal(page.data.saveFeedback, "");
});

test("unified save locks all edited values and duplicate presses until the operation finishes", async (t) => {
  const { page, api, calls } = await unifiedEditor(t);
  let finish;
  api.updateNickname = (nickname) =>
    new Promise((resolve) => {
      calls.push({ kind: "nickname" });
      finish = () => resolve({ nickname, principalProfileETag: "e2" });
    });
  page.onNicknameInput({ detail: { value: "原提交" } });
  const first = page.saveProfile();
  await flush();
  page.onNicknameInput({ detail: { value: "不能覆盖" } });
  page.updateContactPhone({ detail: { value: "13900000000" } });
  page.onExtensionIntroductionInput({ detail: { value: "不能覆盖" } });
  await page.saveProfile();
  assert.equal(page.data.nickname, "原提交");
  assert.equal(page.data.extensionEdited, false);
  assert.equal(page.data.contactEdited, false);
  assert.equal(calls.length, 1);
  finish();
  await first;
});

test("an account change between profile save stages cannot submit the old introduction", async (t) => {
  const { page, api, app, calls } = await unifiedEditor(t);
  let finish;
  api.updateNickname = (nickname) =>
    new Promise((resolve) => {
      finish = () => resolve({ nickname, principalProfileETag: "old-owner" });
    });
  page.onNicknameInput({ detail: { value: "甲的名字" } });
  page.onExtensionIntroductionInput({ detail: { value: "甲的私密介绍" } });
  const pending = page.saveProfile();
  await flush();
  app.binding = { principalId: "other", generation: 2 };
  app.globalData.profile = { nickname: "乙", avatarUrl: "", etag: "b1" };
  finish();
  await pending;
  assert.deepEqual(calls, []);
  assert.equal(app.globalData.profile.nickname, "乙");
  page.onShow();
  await flush();
  assert.equal(page.data.extensionEdited, false);
  assert.equal(page.data.extensionIntroduction, "");
  assert.equal(page.data.profileSaving, false);
});

for (const principalId of ["other", "user"]) {
  test(`profile save rejects old rendered drafts before a tap by ${principalId} in a new generation`, async (t) => {
    const { page, app, calls } = await unifiedEditor(t);
    page.onNicknameInput({ detail: { value: "旧会话昵称" } });
    page.onExtensionIntroductionInput({ detail: { value: "旧会话私密介绍" } });
    assert.equal(page.data.canSave, true);
    app.binding = { principalId, generation: 2 };
    app.globalData.profile = { nickname: "当前昵称", avatarUrl: "", etag: "current-etag" };

    await page.saveProfile();
    await flush();
    assert.deepEqual(calls, []);
    assert.equal(page.data.nickname, "当前昵称");
    assert.equal(page.data.extensionIntroduction, "");
    assert.equal(page.data.profileSaving, false);
  });
}

test("a private phone draft survives policy reading but is cleared for a different account", async (t) => {
  const { page, app } = await unifiedEditor(t);
  page.updateContactPhone({ detail: { value: "+44 7700 900123" } });
  page.onHide();
  assert.equal(page.data.contactPhone, "");
  page.onShow();
  await flush();
  assert.equal(page.data.contactPhone, "+44 7700 900123");
  page.onHide();
  app.binding = { principalId: "other", generation: 2 };
  page.onShow();
  await flush();
  assert.equal(page.data.contactEdited, false);
  assert.notEqual(page.data.contactPhone, "+44 7700 900123");
});

test("a nickname draft stays saveable after returning from the privacy policy", async (t) => {
  const { page, calls } = await unifiedEditor(t);
  page.onNicknameInput({ detail: { value: "返回后保留的昵称" } });
  page.onHide();
  page.onShow();
  await flush();
  await flush();
  assert.equal(page.data.nickname, "返回后保留的昵称");
  assert.equal(page.data.canSave, true);
  await page.saveProfile();
  assert.deepEqual(
    calls.map((value) => value.kind),
    ["nickname"],
  );
  assert.equal(calls[0].nickname, "返回后保留的昵称");
  assert.equal(page.data.canSave, false);
});

test("phone editing reads the current profile etag after an avatar update", async (t) => {
  const { page, api, calls } = await unifiedEditor(t);
  const readContact = api.getRegistrationContact;
  api.getRegistrationContact = async () => ({
    ...(await readContact()),
    principal_profile_etag: "after-avatar",
  });
  page.updateContactPhone({ detail: { value: "13900000000" } });
  page.updateContactAcknowledgement({ detail: { value: ["acknowledged"] } });
  await page.saveProfile();
  assert.equal(calls[0].payload.principal_profile_etag, "after-avatar");
});

test("saving a nickname then editing the phone does not report the editor's own save as a conflict", async (t) => {
  const { page, api, app, calls } = await unifiedEditor(t);
  const readContact = api.getRegistrationContact;
  api.getRegistrationContact = async () => ({
    ...(await readContact()),
    nickname: app.globalData.profile.nickname,
    principal_profile_etag: app.globalData.profile.etag,
  });
  page.onNicknameInput({ detail: { value: "先修改昵称" } });
  await page.saveProfile();
  page.updateContactPhone({ detail: { value: "13900000000" } });
  page.updateContactAcknowledgement({ detail: { value: ["acknowledged"] } });
  await page.saveProfile();
  assert.deepEqual(
    calls.map((value) => value.kind),
    ["nickname", "contact"],
  );
  assert.equal(calls[1].payload.expected_version, 1);
  assert.equal(page.data.contactError, "");
  assert.equal(page.data.contactEdited, false);
});

test("a concurrent contact edit requires review before retrying with the new version", async (t) => {
  const { page, api, calls } = await unifiedEditor(t);
  const readContact = api.getRegistrationContact;
  api.getRegistrationContact = async () => ({
    ...(await readContact()),
    version: 2,
    phone_e164: "+8613700000000",
  });
  page.updateContactPhone({ detail: { value: "13900000000" } });
  page.updateContactAcknowledgement({ detail: { value: ["acknowledged"] } });
  await page.saveProfile();
  assert.deepEqual(calls, []);
  assert.match(page.data.contactError, /其他页面更新/);
  assert.equal(page.data.contactPhone, "13900000000");
  await page.saveProfile();
  assert.equal(calls[0].payload.expected_version, 2);
});

test("profile editor requires authentication and offers only a way back", async (t) => {
  const app = createApp({ weconqAuth: { hasValidSession: () => false } });
  global.getApp = () => app;
  t.after(() => delete global.getApp);
  const page = createPage(createMyProfilePageDefinition());
  page.onLoad();
  page.onShow();
  await flush();

  assert.equal(page.data.authenticated, false);
  assert.equal(page.data.needsLogin, true);
  assert.equal(page.data.loading, false);
});

test("profile editor hides an owner-bound profile after the principal changes", async (t) => {
  const app = createApp({
    getXiangwanProfile() {
      return null;
    },
    async refreshXiangwanProfile() {
      return null;
    },
  });
  global.getApp = () => app;
  t.after(() => delete global.getApp);
  const page = createPage(createMyProfilePageDefinition());
  page.onLoad();
  page.onShow();
  await flush();
  await flush();

  assert.equal(page.data.profileReady, false);
  assert.equal(page.data.nickname, "");
  assert.equal(page.data.avatarUrl, "");
});

test("the basic profile retry restores editing with the recovered ETag and keeps the draft", async (t) => {
  let basicReads = 0;
  let extensionReads = 0;
  let finishRetry;
  const writes = [];
  const app = createApp({
    globalData: { profile: null },
    async refreshXiangwanProfile() {
      basicReads++;
      if (basicReads === 2) {
        await new Promise((resolve) => {
          finishRetry = resolve;
        });
        this.globalData.profile = { nickname: "当前昵称", avatarUrl: "", etag: "recovered-etag" };
      }
      return this.globalData.profile;
    },
  });
  global.getApp = () => app;
  const page = createPage(
    createMyProfilePageDefinition({
      async getMyProfile() {
        extensionReads++;
        return {
          profile: {
            version: 0,
            occupation: "",
            introduction: "",
            tags: [],
            visibility: { occupation: false, introduction: false, tags: false },
          },
        };
      },
      async updateNickname(nickname, etag) {
        writes.push({ nickname, etag });
        return { nickname, principalProfileETag: "saved-etag" };
      },
    }),
  );
  t.after(() => {
    page.onUnload();
    delete global.getApp;
  });
  page.onLoad();
  page.onShow();
  await flush();

  assert.equal(page.data.profileReady, false);
  assert.equal(page.data.extensionReady, true);
  assert.match(page.data.profileReadError, /无法读取/);
  assert.match(
    readFileSync(join(__dirname, "index.wxml"), "utf8"),
    /<t-button[^>]*id="profile-basics-retry"[^>]*bindtap="retryProfile"/s,
  );
  page.updateTagDraft({ detail: { value: "待添加标签" } });
  const retry = page.retryProfile();
  await page.retryProfile();
  assert.equal(basicReads, 2);
  assert.equal(page.data.profileRetrying, true);
  finishRetry();
  await retry;

  assert.equal(page.data.profileReady, true);
  assert.equal(page.data.profileReadError, "");
  assert.equal(page.data.profileRetrying, false);
  assert.equal(page.data.nickname, "当前昵称");
  assert.equal(page.data.tagDraft, "待添加标签");
  assert.equal(extensionReads, 1);
  page.updateTagDraft({ detail: { value: "" } });
  page.onNicknameInput({ detail: { value: "新昵称" } });
  await page.saveProfile();
  assert.deepEqual(writes, [{ nickname: "新昵称", etag: "recovered-etag" }]);
});

for (const principalId of ["user", "another-user"]) {
  test(`a late basic retry is discarded for ${principalId} in a new generation`, async (t) => {
    const { page, app, calls } = await unifiedEditor(t);
    app.globalData.profile = null;
    app.refreshXiangwanProfile = async () => {
      throw Object.assign(new Error("unavailable"), { statusCode: 503 });
    };
    page.onShow();
    await flush();
    assert.match(page.data.profileReadError, /无法读取/);

    page.onExtensionIntroductionInput({ detail: { value: "旧会话草稿" } });
    let finishRetry;
    const reads = [];
    app.refreshXiangwanProfile = () => {
      reads.push(app.binding.generation);
      if (app.binding.generation === 1) {
        return new Promise((resolve) => {
          finishRetry = () => {
            app.globalData.profile = { nickname: "过期资料", avatarUrl: "", etag: "stale-etag" };
            resolve(app.globalData.profile);
          };
        });
      }
      app.globalData.profile = { nickname: "当前会话资料", avatarUrl: "", etag: "current-etag" };
      return Promise.resolve(app.globalData.profile);
    };
    const retry = page.retryProfile();
    app.binding = { principalId, generation: 2 };
    finishRetry();
    await retry;
    await flush();

    assert.deepEqual(reads, [1, 2]);
    assert.equal(page.data.nickname, "当前会话资料");
    assert.equal(page.data.extensionIntroduction, "");
    assert.equal(page.data.profileRetrying, false);
    assert.equal(page.data.profileReadError, "");
    assert.deepEqual(calls, []);
  });
}

test("profile editor fills current values and validates nickname before saving", async (t) => {
  const saved = [];
  const api = {
    async updateNickname(value) {
      saved.push(value);
      return { nickname: value };
    },
    async uploadAvatar() {
      throw new Error("unused");
    },
  };
  const app = createApp();
  global.getApp = () => app;
  global.wx = {
    showToast() {},
    navigateBack() {},
  };
  t.after(() => {
    delete global.getApp;
    delete global.wx;
  });
  const page = createPage(createMyProfilePageDefinition(api));
  page.onLoad();
  page.onShow();
  await flush();

  assert.equal(page.data.nickname, "旧名");
  assert.equal(page.data.avatarInitial, "旧");

  page.onNicknameInput({ detail: { value: "   " } });
  await page.saveNickname();
  assert.equal(page.data.nicknameError, "昵称需为 1–64 个字符");
  assert.deepEqual(saved, []);

  page.onNicknameInput({ detail: { value: ` ${"长".repeat(65)} ` } });
  await page.saveNickname();
  assert.equal(page.data.nicknameError, "昵称需为 1–64 个字符");
  assert.deepEqual(saved, []);

  page.onNicknameInput({ detail: { value: "  新昵称  " } });
  await page.saveNickname();
  assert.deepEqual(saved, ["新昵称"]);
  assert.equal(page.data.nicknameError, "");
  assert.equal(app.globalData.profile.nickname, "新昵称");
  assert.equal(app.globalData.profile.etag, "e1");
  assert.equal(page.data.saving, false);
  page.onUnload();
});

test("profile editor refreshes the latest etag immediately before saving", async (t) => {
  const requests = [];
  const app = createApp({
    async refreshXiangwanProfile() {
      this.globalData.profile = { nickname: "旧名", avatarUrl: "", etag: "fresh-etag" };
      return this.globalData.profile;
    },
  });
  const api = {
    async updateNickname(nickname, etag) {
      requests.push({ nickname, etag });
      return { nickname, principalProfileETag: "next-etag" };
    },
    async uploadAvatar() {
      throw new Error("unused");
    },
  };
  global.getApp = () => app;
  global.wx = { showToast() {}, navigateBack() {} };
  t.after(() => {
    delete global.getApp;
    delete global.wx;
  });

  const page = createPage(createMyProfilePageDefinition(api));
  page.onLoad();
  page.onShow();
  await flush();
  page.onNicknameInput({ detail: { value: "新昵称" } });
  await page.saveNickname();

  assert.deepEqual(requests, [{ nickname: "新昵称", etag: "fresh-etag" }]);
  page.onUnload();
});

test("profile editor preserves the draft after a concurrent profile conflict", async (t) => {
  let refreshes = 0;
  const app = createApp({
    async refreshXiangwanProfile() {
      refreshes += 1;
      this.globalData.profile = {
        nickname: "服务端名字",
        avatarUrl: "",
        etag: `fresh-etag-${refreshes}`,
      };
      return this.globalData.profile;
    },
  });
  const api = {
    async updateNickname() {
      const error = new Error("conflict");
      error.statusCode = 409;
      throw error;
    },
    async uploadAvatar() {
      throw new Error("unused");
    },
  };
  global.getApp = () => app;
  t.after(() => delete global.getApp);

  const page = createPage(createMyProfilePageDefinition(api));
  page.onLoad();
  page.onShow();
  await flush();
  page.onNicknameInput({ detail: { value: "我的新昵称" } });
  await page.saveNickname();

  assert.equal(refreshes, 3);
  assert.equal(page.data.nickname, "我的新昵称");
  assert.equal(page.data.canSave, true);
  assert.equal(page.data.errorMessage, "资料已更新，请确认昵称后再保存");
  page.onUnload();
});

test("profile editor keeps the edited nickname when a background refresh lands", async (t) => {
  const app = createApp({ globalData: { apiBaseUrl: "https://api.xiangwanai.cn", profile: null } });
  global.getApp = () => app;
  t.after(() => delete global.getApp);
  const page = createPage(createMyProfilePageDefinition());
  page.onLoad();
  page.onShow();
  await flush();

  page.onNicknameInput({ detail: { value: "正在输入的名字" } });
  app.globalData.profile = { nickname: "服务端名字", avatarUrl: "", etag: "e2" };
  await page.refreshProfile(app);
  assert.equal(page.data.nickname, "正在输入的名字");
  assert.equal(page.data.avatarInitial, "正");
});

test("profile editor clears busy gates and fences a save after hide", async (t) => {
  let resolveSave;
  const api = {
    updateNickname() {
      return new Promise((resolve) => {
        resolveSave = resolve;
      });
    },
    async uploadAvatar() {
      throw new Error("unused");
    },
  };
  const app = createApp();
  global.getApp = () => app;
  t.after(() => delete global.getApp);
  const page = createPage(createMyProfilePageDefinition(api));
  page.onLoad();
  page.onShow();
  await flush();

  page.onNicknameInput({ detail: { value: "新昵称" } });
  const pending = page.saveNickname();
  await flush();
  assert.equal(page.data.saving, true);
  page.onHide();
  assert.equal(page.data.saving, false);
  page.onShow();
  resolveSave({ nickname: "新昵称", principalProfileETag: "e2" });
  await pending;
  assert.equal(app.globalData.profile.nickname, "新昵称");
  assert.equal(app.globalData.profile.etag, "e2");
  assert.equal(page.data.savedMessage, "", "late save updates owner cache but not hidden UI");
});

test("profile editor uploads the chosen avatar and echoes the joined url", async (t) => {
  const uploads = [];
  const api = {
    async updateNickname() {
      throw new Error("unused");
    },
    async uploadAvatar(filePath) {
      uploads.push(filePath);
      return { avatar_url: "/api/v1/xiangwan/avatars/new.png" };
    },
  };
  const app = createApp();
  global.getApp = () => app;
  t.after(() => delete global.getApp);
  const page = createPage(createMyProfilePageDefinition(api));
  page.onLoad();
  page.onShow();
  await flush();

  await page.onChooseAvatar({ detail: { avatarUrl: "wxfile://tmp/avatar.png" } });
  assert.deepEqual(uploads, ["wxfile://tmp/avatar.png"]);
  assert.equal(page.data.avatarUrl, "https://api.xiangwanai.cn/api/v1/xiangwan/avatars/new.png");
  assert.equal(page.data.canSave, true, "changing only the avatar enables completion");
  assert.equal(
    app.globalData.profile.avatarUrl,
    "https://api.xiangwanai.cn/api/v1/xiangwan/avatars/new.png",
  );
  let completed = 0;
  global.wx = {
    navigateBack() {
      completed += 1;
    },
  };
  t.after(() => delete global.wx);
  await page.saveNickname();
  assert.equal(completed, 1, "completion does not require a nickname PATCH");
  assert.equal(page.data.avatarUploading, false);
});

test("profile editor locks avatar selection during asynchronous size preflight", async (t) => {
  const uploads = [];
  let finishPreflight;
  const api = {
    async updateNickname() {
      throw new Error("unused");
    },
    async uploadAvatar(filePath) {
      uploads.push(filePath);
      return { avatar_url: "/api/v1/xiangwan/avatars/new.png" };
    },
  };
  const app = createApp();
  global.getApp = () => app;
  global.wx = {
    getFileSystemManager() {
      return {
        getFileInfo({ success }) {
          finishPreflight = success;
        },
      };
    },
  };
  t.after(() => {
    delete global.getApp;
    delete global.wx;
  });
  const page = createPage(createMyProfilePageDefinition(api));
  page.onLoad();
  page.onShow();
  await flush();

  const first = page.onChooseAvatar({ detail: { avatarUrl: "wxfile://tmp/first.png" } });
  const second = page.onChooseAvatar({ detail: { avatarUrl: "wxfile://tmp/second.png" } });
  assert.equal(page.data.avatarUploading, true);
  finishPreflight({ size: 1024 });
  await Promise.all([first, second]);

  assert.deepEqual(uploads, ["wxfile://tmp/first.png"]);
  assert.equal(page.data.avatarUploading, false);
});

test("profile editor does not save a nickname while the avatar is uploading", async (t) => {
  let finishPreflight;
  const updates = [];
  const api = {
    async updateNickname(value) {
      updates.push(value);
      return { nickname: value, principalProfileETag: "e2" };
    },
    async uploadAvatar() {
      return { avatar_url: "/api/v1/xiangwan/avatars/new.png" };
    },
  };
  const app = createApp();
  global.getApp = () => app;
  global.wx = {
    getFileSystemManager() {
      return {
        getFileInfo({ success }) {
          finishPreflight = success;
        },
      };
    },
  };
  t.after(() => {
    delete global.getApp;
    delete global.wx;
  });

  const page = createPage(createMyProfilePageDefinition(api));
  page.onLoad();
  page.onShow();
  await flush();
  page.onNicknameInput({ detail: { value: "新昵称" } });
  const pendingAvatar = page.onChooseAvatar({ detail: { avatarUrl: "wxfile://tmp/avatar.png" } });
  await page.saveNickname();
  assert.deepEqual(updates, []);
  finishPreflight({ size: 1024 });
  await pendingAvatar;
  page.onUnload();
});

test("profile editor blocks oversized avatars before upload", async (t) => {
  const toasts = [];
  const uploads = [];
  const api = {
    async updateNickname() {
      throw new Error("unused");
    },
    async uploadAvatar(filePath) {
      uploads.push(filePath);
      return { avatar_url: "/api/v1/xiangwan/avatars/new.png" };
    },
  };
  const app = createApp();
  global.getApp = () => app;
  global.wx = {
    showToast(options) {
      toasts.push(options);
    },
    getFileSystemManager() {
      return {
        getFileInfo({ success }) {
          success({ size: 1048577 });
        },
      };
    },
  };
  t.after(() => {
    delete global.getApp;
    delete global.wx;
  });
  const page = createPage(createMyProfilePageDefinition(api));
  page.selectComponent = () => ({ show: (options) => toasts.push(options) });
  page.onLoad();
  page.onShow();
  await flush();

  await page.onChooseAvatar({ detail: { avatarUrl: "wxfile://tmp/big.png" } });
  assert.deepEqual(uploads, []);
  assert.deepEqual(toasts, [
    { message: "图片不能超过 1MB，请换一张", theme: "text", duration: 2000 },
  ]);
  assert.equal(page.data.avatarUploading, false);
});

test("profile editor toasts on avatar upload failure and keeps the old avatar", async (t) => {
  const toasts = [];
  const api = {
    async updateNickname() {
      throw new Error("unused");
    },
    async uploadAvatar() {
      throw new Error("network down");
    },
  };
  const app = createApp({
    globalData: {
      apiBaseUrl: "https://api.xiangwanai.cn",
      profile: {
        nickname: "小林",
        avatarUrl: "https://api.xiangwanai.cn/api/v1/xiangwan/avatars/old.png",
        etag: "e1",
      },
    },
  });
  global.getApp = () => app;
  global.wx = {
    showToast(options) {
      toasts.push(options);
    },
  };
  t.after(() => {
    delete global.getApp;
    delete global.wx;
  });
  const page = createPage(createMyProfilePageDefinition(api));
  page.selectComponent = () => ({ show: (options) => toasts.push(options) });
  page.onLoad();
  page.onShow();
  await flush();

  await page.onChooseAvatar({ detail: { avatarUrl: "wxfile://tmp/avatar.png" } });
  assert.deepEqual(toasts, [
    { message: "头像上传失败，请稍后重试", theme: "text", duration: 2000 },
  ]);
  assert.equal(page.data.avatarUrl, "https://api.xiangwanai.cn/api/v1/xiangwan/avatars/old.png");
  assert.equal(page.data.avatarUploading, false);

  await page.onChooseAvatar({ detail: {} });
  assert.deepEqual(toasts, [
    { message: "头像上传失败，请稍后重试", theme: "text", duration: 2000 },
  ]);
});

test("profile editor can correct private tags and introduction through the moderated owner endpoint", async (t) => {
  let operation = null;
  const writes = [];
  const app = createApp({
    getXiangwanAuthBinding: () => ({ principalId: "user", generation: 1 }),
    getProfileExtensionOperation: () => operation,
    setProfileExtensionOperation: (value) => {
      operation = value;
      return value;
    },
    clearProfileExtensionOperation: () => {
      operation = null;
    },
  });
  const api = {
    getMyProfile: async () => ({
      profile: {
        version: 0,
        occupation: "",
        introduction: "",
        tags: [],
        visibility: { occupation: false, introduction: false, tags: false },
      },
    }),
    newIdempotencyKey: () => "33333333-3333-4333-8333-333333333333",
    updateProfileExtension: async (payload, key) => {
      writes.push({ payload, key });
      return { moderation_status: "pending_review" };
    },
  };
  global.getApp = () => app;
  t.after(() => {
    delete global.getApp;
  });
  const page = createPage(createMyProfilePageDefinition(api));
  page.onLoad();
  page.onShow();
  await flush();
  await flush();
  assert.equal(page.data.extensionReady, true);
  page.onExtensionTagsInput({ detail: { value: "徒步，AI" } });
  page.onExtensionIntroductionInput({ detail: { value: "喜欢探索" } });
  await page.saveExtension();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].key, "33333333-3333-4333-8333-333333333333");
  assert.deepEqual(writes[0].payload.tags, ["徒步", "AI"]);
  assert.equal(writes[0].payload.visibility.tags, false);
  assert.equal(operation, null);
  page.onUnload();
});

test("avatar errors from an obsolete image cannot hide the new image", () => {
  const page = createPage(createMyProfilePageDefinition());
  page.data.avatarUrl = "https://api.xiangwanai.cn/api/v1/xiangwan/avatars/new.png";
  page.onAvatarError({
    currentTarget: {
      dataset: { url: "https://api.xiangwanai.cn/api/v1/xiangwan/avatars/old.png" },
    },
  });
  assert.equal(page.data.avatarFailed, false);
  page.onAvatarError({ currentTarget: { dataset: { url: page.data.avatarUrl } } });
  assert.equal(page.data.avatarFailed, true);
  assert.ok(page.data.avatarUrl);
});

test("an avatar upload finishing after hide still updates its owner cache, but never another account", async (t) => {
  const app = createApp({
    binding: { principalId: "owner-a", generation: 1 },
    getXiangwanAuthBinding() {
      return this.binding;
    },
    mutations: 0,
    markXiangwanProfileMutation() {
      this.mutations++;
    },
  });
  global.getApp = () => app;
  t.after(() => delete global.getApp);
  let finish;
  const api = {
    uploadAvatar() {
      return new Promise((resolve) => {
        finish = resolve;
      });
    },
  };
  const page = createPage(createMyProfilePageDefinition(api));
  page.onLoad();
  page.onShow();
  await flush();
  let pending = page.onChooseAvatar({ detail: { avatarUrl: "wxfile://first" } });
  await flush();
  page.onHide();
  finish({ avatar_url: "/api/v1/xiangwan/avatars/first.png" });
  await pending;
  assert.equal(
    app.globalData.profile.avatarUrl,
    "https://api.xiangwanai.cn/api/v1/xiangwan/avatars/first.png",
  );
  assert.equal(page.data.avatarChanged, false);
  assert.equal(app.mutations, 2);
  page.onShow();
  await flush();
  assert.equal(page.data.canSave, true);
  pending = page.onChooseAvatar({ detail: { avatarUrl: "wxfile://second" } });
  await flush();
  app.binding = { principalId: "owner-b", generation: 2 };
  app.globalData.profile = { nickname: "乙", avatarUrl: "", etag: "b1" };
  finish({ avatar_url: "/api/v1/xiangwan/avatars/second.png" });
  await pending;
  assert.equal(app.globalData.profile.avatarUrl, "");
  assert.equal(app.globalData.profile.nickname, "乙");
  page.onUnload();
});

test("profile recovers legacy empty tags and retry preserves unsaved introduction", async (t) => {
  const { page, api } = await unifiedEditor(t);
  const raw = {
    profile: {
      version: 0,
      occupation: "",
      introduction: "",
      tags: null,
      visibility: { occupation: false, introduction: false, tags: false },
    },
  };
  api.getMyProfile = async () => raw;
  await page.retryExtension();
  assert.equal(page.data.extensionReady, true);
  assert.deepEqual(page.data.extensionTags, []);
  assert.equal(page.data.extensionError, "");
  page.onExtensionIntroductionInput({ detail: { value: "未保存的简介" } });
  api.getMyProfile = async () => {
    throw new Error("读取失败");
  };
  await page.retryExtension();
  assert.equal(page.data.extensionReady, false);
  assert.ok(page.data.extensionError);
  api.getMyProfile = async () => raw;
  await page.retryExtension();
  assert.equal(page.data.extensionReady, true);
  assert.equal(page.data.extensionIntroduction, "未保存的简介");
  assert.equal(page.data.extensionEdited, true);
  page.onHide();
  api.getMyProfile = async () => assert.fail("hidden editor must not reread profile");
  await page.retryExtension();
});

test("moderation refresh is bounded, preserves edits, stops on hide and fences account changes", async (t) => {
  const scheduled = new Map();
  let sequence = 0;
  const timers = {
    setTimeout(callback) {
      scheduled.set(++sequence, callback);
      return sequence;
    },
    clearTimeout(id) {
      scheduled.delete(id);
    },
  };
  const { page, api, app } = await unifiedEditor(t, timers);
  const base = await api.getMyProfile();
  let reads = 0;
  api.getMyProfile = async () => {
    reads++;
    return {
      ...base,
      pending_update: {
        candidate_version: 1,
        introduction: "待审核",
        tags: ["AI"],
        moderation_state: "retrying",
      },
    };
  };
  await page.retryExtension();
  assert.match(page.data.extensionNotice, /自动重试/);
  assert.equal(scheduled.size, 1);
  page.onExtensionIntroductionInput({ detail: { value: "未保存草稿" } });
  const fire = async () => {
    const [id, callback] = scheduled.entries().next().value;
    scheduled.delete(id);
    callback();
    await flush();
  };
  for (let i = 0; i < 12; i++) await fire();
  assert.equal(reads, 13);
  assert.equal(page.data.extensionIntroduction, "未保存草稿");
  assert.equal(scheduled.size, 0, "stop automatic refresh after two minutes");
  await page.retryExtension();
  app.binding = { principalId: "another-owner", generation: 2 };
  const before = reads;
  await fire();
  assert.equal(reads, before, "old owner's timer cannot read new owner's profile");
  page.onHide();
  assert.equal(scheduled.size, 0);
});

test("a transient moderation refresh preserves edits and polls again", async (t) => {
  const scheduled = new Map();
  let sequence = 0;
  const timers = {
    setTimeout(callback) {
      scheduled.set(++sequence, callback);
      return sequence;
    },
    clearTimeout(id) {
      scheduled.delete(id);
    },
  };
  const { page, api } = await unifiedEditor(t, timers);
  const base = await api.getMyProfile();
  let reads = 0;
  api.getMyProfile = async () => {
    reads++;
    if (reads === 2) throw Object.assign(new Error("timeout"), { statusCode: 503 });
    if (reads === 3) return base;
    return {
      ...base,
      pending_update: {
        candidate_version: 1,
        introduction: "待审核",
        tags: [],
        moderation_state: "retrying",
      },
    };
  };
  const fire = async () => {
    const [id, callback] = scheduled.entries().next().value;
    scheduled.delete(id);
    callback();
    await flush();
  };
  await page.retryExtension();
  page.onExtensionIntroductionInput({ detail: { value: "未保存草稿" } });
  await fire();
  assert.equal(page.data.extensionReady, true);
  assert.equal(scheduled.size, 1);
  assert.ok(page.data.extensionError);
  await fire();
  assert.equal(page.data.extensionError, "");
  assert.equal(page.data.extensionModerationState, "");
  assert.equal(page.data.extensionIntroduction, "未保存草稿");
  assert.equal(scheduled.size, 0);
});

test("exhausted checks offer explicit resubmission through the normal idempotent endpoint", async (t) => {
  const { page, api, calls } = await unifiedEditor(t);
  const base = await api.getMyProfile();
  api.getMyProfile = async () => ({
    ...base,
    pending_update: {
      candidate_version: 1,
      introduction: "原内容",
      tags: ["AI"],
      moderation_state: "manual_required",
    },
  });
  await page.retryExtension();
  assert.equal(page._moderationTimer, null);
  assert.match(page.data.extensionNotice, /重新提交/);
  await page.resubmitExtension();
  const submitted = calls.filter((call) => call.kind === "extension");
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0].payload.introduction, "原内容");
  assert.equal(submitted[0].payload.expected_version, base.profile.version);
  assert.ok(submitted[0].key);
});
