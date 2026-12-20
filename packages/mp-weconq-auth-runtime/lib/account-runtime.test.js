"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createAccountRuntime } = require("./account-runtime");
const principal = "11111111-1111-4111-8111-111111111111";
function profile(revision = 0, nickname = "共享昵称") {
  return {
    authority_id: "11111111-1111-4111-8111-111111111112",
    principal_id: principal,
    product_code: "wq-study",
    nickname,
    global_nickname: nickname,
    nickname_mode: "inherit",
    avatar_url: "/api/v1/account/avatars/owner/image",
    nickname_revision: revision,
    product_nickname_revision: 0,
    avatar_revision: 0,
    avatar_review_status: "none",
  };
}
function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function fixture(client) {
  let generation = 0;
  let origin = "https://api.example.invalid";
  let session = {
    accessToken: "first-token",
    principalId: principal,
    profile: { nickname: "完整但陈旧" },
  };
  const capture = () => ({
    generation,
    token: session.accessToken,
    principalId: session.principalId,
    origin,
  });
  const runtime = createAccountRuntime({
    client,
    productCode: "wq-study",
    baseUrl: () => origin,
    getSession: () => session,
    sessionStore: {
      setProfile(value) {
        session = { ...session, profile: value };
      },
    },
    capture,
    assertCurrent(expected) {
      if (JSON.stringify(expected) !== JSON.stringify(capture()))
        throw Object.assign(new Error("session changed"), { sessionChanged: true });
    },
    emit() {},
    clear() {
      ++generation;
      session = { accessToken: "", principalId: "", profile: null };
    },
  });
  return {
    runtime,
    session: () => session,
    switchSession() {
      ++generation;
      session = { accessToken: "next-token", principalId: "next-principal", profile: null };
    },
    switchOrigin() {
      origin = "https://other.example.invalid";
    },
  };
}
test("complete cached profile is refreshed and avatar is resolved against the captured origin", async () => {
  const f = fixture({ getAccount: async () => profile(1) });
  await f.runtime.refreshAccountProfile();
  assert.equal(f.session().profile.nickname, "共享昵称");
  assert.equal(
    f.session().profile.avatarUrl,
    "https://api.example.invalid/api/v1/account/avatars/owner/image",
  );
});
test("editing passes independent revisions and invalidates an older GET", async () => {
  const old = deferred();
  let calls = 0;
  let command;
  const f = fixture({
    getAccount: () => (++calls === 1 ? old.promise : Promise.resolve(profile(2, "最新昵称"))),
    setAccountNickname: async (payload) => {
      command = payload.data;
      return profile(2, "最新昵称");
    },
  });
  const stale = f.runtime.refreshAccountProfile();
  const joined = f.runtime.refreshAccountProfile();
  assert.equal(calls, 1);
  await f.runtime.setGlobalNickname("最新昵称", 1);
  old.resolve(profile(1, "旧昵称"));
  await Promise.all([stale, joined]);
  assert.equal(calls, 1);
  assert.equal(f.session().profile.nickname, "最新昵称");
  assert.equal(command.expected_revision, 1);
  assert.match(command.request_id, /^[a-f0-9-]{36}$/);
});
test("a response from another principal is rejected without replacing cached data", async () => {
  const f = fixture({ getAccount: async () => ({ ...profile(), principal_id: "other" }) });
  await assert.rejects(f.runtime.refreshAccountProfile(), { code: "invalid_account_profile" });
  assert.equal(f.session().profile.nickname, "完整但陈旧");
});
test("a late edit result cannot write into a new session or new origin", async () => {
  for (const change of ["switchSession", "switchOrigin"]) {
    const pending = deferred();
    let reads = 0;
    const f = fixture({
      setAccountNickname: () => pending.promise,
      getAccount: async () => {
        ++reads;
        return profile();
      },
    });
    const operation = f.runtime.setGlobalNickname("新昵称", 0);
    f[change]();
    pending.resolve(profile());
    await assert.rejects(operation, { sessionChanged: true });
    assert.equal(reads, 0);
  }
});
test("server logout clears locally after confirmation without cancelling its own success", async () => {
  const pending = deferred();
  let sent;
  const f = fixture({
    logoutAccount: (payload) => {
      sent = payload.data;
      return pending.promise;
    },
  });
  const operation = f.runtime.logoutAccount(true, "11111111-1111-4111-8111-111111111112");
  assert.equal(f.session().accessToken, "first-token");
  pending.resolve({ revoked: true });
  assert.deepEqual(await operation, { revoked: true });
  assert.equal(sent.all_devices, true);
  assert.equal(f.session().accessToken, "");
});
test("rejected custom nickname does not fall back to the global nickname", async () => {
  const f = fixture({
    setProductNickname: async () => {
      throw Object.assign(new Error("not approved"), { statusCode: 400 });
    },
  });
  await assert.rejects(f.runtime.setProductNickname("custom", "独立昵称", 0));
  assert.equal(f.session().profile.nickname, "完整但陈旧");
});

test("an older pending projection cannot hide a published or rejected avatar in the same generation", async () => {
  let remote = {
    ...profile(1),
    avatar_revision: 2,
    avatar_review_status: "published",
    avatar_url: "/approved",
  };
  const f = fixture({ getAccount: async () => ({ ...remote }) });
  await f.runtime.refreshAccountProfile();
  remote = {
    ...profile(2, "更新昵称"),
    avatar_revision: 2,
    avatar_review_status: "pending",
    avatar_url: "/previous",
  };
  await f.runtime.refreshAccountProfile();
  assert.equal(f.session().profile.account.avatar_review_status, "published");
  assert.equal(f.session().profile.account.avatar_url, "/approved");
  assert.equal(f.session().profile.nickname, "更新昵称");
  remote = { ...remote, avatar_review_status: "rejected", avatar_url: "" };
  await f.runtime.refreshAccountProfile();
  remote = { ...remote, avatar_review_status: "published", avatar_url: "/approved" };
  await f.runtime.refreshAccountProfile();
  assert.equal(f.session().profile.account.avatar_review_status, "rejected");
  assert.equal(f.session().profile.avatarUrl, "");
  remote = { ...remote, avatar_revision: 3, avatar_review_status: "pending", avatar_url: "" };
  await f.runtime.refreshAccountProfile();
  assert.equal(f.session().profile.account.avatar_review_status, "pending");
});

test("an unknown avatar status cannot overwrite the current account projection", async () => {
  const f = fixture({
    getAccount: async () => ({ ...profile(), avatar_review_status: "__proto__" }),
  });
  await assert.rejects(f.runtime.refreshAccountProfile(), { code: "invalid_account_profile" });
  assert.equal(f.session().profile.nickname, "完整但陈旧");
});

test("simultaneous foreground and page refreshes share one read without caching a later refresh", async () => {
  let reads = 0;
  const pending = deferred();
  const f = fixture({
    getAccount: () => (++reads === 1 ? pending.promise : Promise.resolve(profile(2))),
  });
  const first = f.runtime.refreshAccountProfile();
  const second = f.runtime.refreshAccountProfile();
  assert.equal(reads, 1);
  pending.resolve(profile(1));
  await Promise.all([first, second]);
  await f.runtime.refreshAccountProfile();
  assert.equal(reads, 2);
});

test("a changed session cannot join an earlier in-flight profile read", async () => {
  let reads = 0;
  const pending = deferred();
  const f = fixture({
    getAccount: () =>
      ++reads === 1
        ? pending.promise
        : Promise.resolve({ ...profile(), principal_id: "next-principal" }),
  });
  const first = f.runtime.refreshAccountProfile();
  f.switchSession();
  await f.runtime.refreshAccountProfile();
  pending.resolve(profile());
  await assert.rejects(first, { sessionChanged: true });
  assert.equal(reads, 2);
  assert.equal(f.session().profile.account.principal_id, "next-principal");
});

test("an acknowledged profile edit does not depend on a second successful request", async () => {
  for (const method of ["setAccountNickname", "setProductNickname", "uploadAccountAvatar"]) {
    let reads = 0;
    const saved = {
      ...profile(3, "已确认昵称"),
      product_nickname_revision: 3,
      avatar_revision: 3,
      ...(method === "setProductNickname" ? { nickname_mode: "custom" } : {}),
    };
    const f = fixture({
      [method]: async () => saved,
      getAccount: async () => {
        ++reads;
        throw Object.assign(new Error("read unavailable"), { statusCode: 503 });
      },
    });
    const result =
      method === "setAccountNickname"
        ? await f.runtime.setGlobalNickname("已确认昵称", 2)
        : method === "setProductNickname"
          ? await f.runtime.setProductNickname("custom", "已确认昵称", 2)
          : await f.runtime.uploadAccountAvatar("/private/avatar.png", 2);
    assert.equal(result.nickname, "已确认昵称");
    assert.equal(f.session().profile.nickname, "已确认昵称");
    assert.equal(reads, 0);
  }
});

test("a malformed edit acknowledgement is not converted into success by a later GET", async () => {
  let reads = 0;
  const f = fixture({
    setAccountNickname: async () => null,
    getAccount: async () => {
      ++reads;
      return profile();
    },
  });
  await assert.rejects(f.runtime.setGlobalNickname("新昵称", 0), {
    code: "invalid_account_profile",
  });
  assert.equal(reads, 0);
  assert.equal(f.session().profile.nickname, "完整但陈旧");
});

test("independent field revisions merge without losing a newer global name or app override", async () => {
  let remote = {
    ...profile(1),
    nickname_mode: "custom",
    nickname: "应用独立名",
    product_nickname_revision: 2,
    avatar_revision: 4,
    avatar_url: "/new-avatar",
    avatar_review_status: "published",
  };
  const f = fixture({ getAccount: async () => ({ ...remote }) });
  await f.runtime.refreshAccountProfile();
  remote = { ...profile(3, "更新全局名"), avatar_url: "/old-avatar" };
  await f.runtime.refreshAccountProfile();
  assert.equal(f.session().profile.account.global_nickname, "更新全局名");
  assert.equal(f.session().profile.account.nickname_revision, 3);
  assert.equal(f.session().profile.nickname, "应用独立名");
  assert.equal(f.session().profile.avatarUrl, "https://api.example.invalid/new-avatar");
  remote = {
    ...profile(2),
    nickname_mode: "inherit",
    product_nickname_revision: 3,
    avatar_revision: 4,
    avatar_url: "/new-avatar",
    avatar_review_status: "published",
  };
  await f.runtime.refreshAccountProfile();
  assert.equal(f.session().profile.nickname, "更新全局名");
  assert.equal(f.session().profile.account.nickname_mode, "inherit");
  assert.equal(f.session().profile.account.product_nickname_revision, 3);
});

test("logout needs an explicit revocation acknowledgement before clearing the local session", async () => {
  for (const result of [null, {}, { revoked: false }, { revoked: "true" }, []]) {
    const f = fixture({ logoutAccount: async () => result });
    await assert.rejects(f.runtime.logoutAccount(true), { code: "invalid_account_logout" });
    assert.equal(f.session().accessToken, "first-token");
  }
});

test("a profile-shaped acknowledgement must confirm the requested field and next revision", async () => {
  for (const result of [profile(0, "新昵称"), profile(1, "其他昵称")]) {
    const f = fixture({ setAccountNickname: async () => result });
    await assert.rejects(f.runtime.setGlobalNickname("新昵称", 0), {
      code: "invalid_account_profile",
    });
    assert.equal(f.session().profile.nickname, "完整但陈旧");
  }
});

test("a changed identity authority cannot be merged into the existing account snapshot", async () => {
  let remote = profile(1);
  const f = fixture({ getAccount: async () => ({ ...remote }) });
  await f.runtime.refreshAccountProfile();
  remote = {
    ...profile(2, "其他身份库昵称"),
    authority_id: "22222222-2222-4222-8222-222222222222",
  };
  await assert.rejects(f.runtime.refreshAccountProfile(), { code: "invalid_account_profile" });
  assert.equal(f.session().profile.nickname, "共享昵称");
});
