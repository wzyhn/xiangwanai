"use strict";

// Request identifiers provide retry identity only; they are never credentials.
function createAccountRequestId() {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (letter) => {
    const value = Math.floor(Math.random() * 16);
    return (letter === "x" ? value : (value & 3) | 8).toString(16);
  });
}

function createAccountRuntime({
  client,
  productCode,
  baseUrl,
  getSession,
  sessionStore,
  capture,
  assertCurrent,
  emit,
  clear,
}) {
  let readGeneration = 0;
  let profileRead = null;
  // Within one candidate generation, publication can only advance; a late
  // risk verdict dominates a previous pass. A new selection increments the
  // server's avatar_revision and starts this order again.
  const avatarStates = {
    none: 0,
    pending: 1,
    review: 2,
    published: 3,
    expired: 4,
    superseded: 5,
    rejected: 6,
  };
  function validate(profile, context) {
    if (
      !profile ||
      typeof profile.authority_id !== "string" ||
      !/^[a-f0-9-]{36}$/i.test(profile.authority_id) ||
      profile.principal_id !== context.principalId ||
      profile.product_code !== productCode ||
      !["inherit", "custom"].includes(profile.nickname_mode) ||
      typeof profile.nickname !== "string" ||
      typeof profile.global_nickname !== "string" ||
      (profile.nickname_mode === "inherit" && profile.nickname !== profile.global_nickname) ||
      typeof profile.avatar_url !== "string" ||
      !Object.prototype.hasOwnProperty.call(avatarStates, profile.avatar_review_status) ||
      ![
        profile.nickname_revision,
        profile.product_nickname_revision,
        profile.avatar_revision,
      ].every((value) => Number.isSafeInteger(value) && value >= 0)
    ) {
      throw Object.assign(new Error("账号资料响应无效"), { code: "invalid_account_profile" });
    }
    return profile;
  }
  function publish(profile, context) {
    assertCurrent(context);
    validate(profile, context);
    const current = getSession().profile?.account;
    if (current?.principal_id === context.principalId && current.product_code === productCode) {
      if (current.authority_id !== profile.authority_id)
        throw Object.assign(new Error("账号资料来源已变化，请重新登录"), {
          code: "invalid_account_profile",
        });
      const global = current.nickname_revision > profile.nickname_revision ? current : profile;
      const product =
        current.product_nickname_revision > profile.product_nickname_revision ? current : profile;
      const avatar =
        current.avatar_revision > profile.avatar_revision ||
        (current.avatar_revision === profile.avatar_revision &&
          avatarStates[current.avatar_review_status] > avatarStates[profile.avatar_review_status])
          ? current
          : profile;
      profile = {
        ...profile,
        global_nickname: global.global_nickname,
        nickname_revision: global.nickname_revision,
        nickname_mode: product.nickname_mode,
        product_nickname_revision: product.product_nickname_revision,
        nickname: product.nickname_mode === "custom" ? product.nickname : global.global_nickname,
        avatar_revision: avatar.avatar_revision,
        avatar_url: avatar.avatar_url,
        avatar_review_status: avatar.avatar_review_status,
      };
    }
    const avatar = profile.avatar_url.startsWith("/")
      ? `${baseUrl().replace(/\/+$/, "")}${profile.avatar_url}`
      : profile.avatar_url;
    sessionStore.setProfile({
      ...(getSession().profile || {}),
      nickname: profile.nickname,
      avatarUrl: avatar,
      avatar_url: avatar,
      avatarFileId: null,
      avatar_file_id: null,
      account: profile,
    });
    emit("account-refreshed");
    return profile;
  }
  async function guarded(work) {
    const context = capture();
    if (!context.token || !context.principalId)
      throw Object.assign(new Error("请先登录"), { code: "auth_required", statusCode: 401 });
    try {
      const result = await work(context);
      assertCurrent(context);
      return result;
    } catch (error) {
      assertCurrent(context);
      if (Number(error.statusCode) === 401 || Number(error.code) === 20003)
        clear("account-session-invalid");
      throw error;
    }
  }
  function refreshAccountProfile() {
    if (!getSession().token && !getSession().accessToken) return Promise.resolve(null);
    if (profileRead?.generation === readGeneration) {
      try {
        assertCurrent(profileRead.context);
        return profileRead.promise;
      } catch (_error) {
        /* A new session must start its own read. */
      }
    }
    const generation = ++readGeneration;
    const flight = { generation, context: capture() };
    flight.promise = guarded(async (context) => {
      const profile = await client.getAccount({ token: context.token });
      assertCurrent(context);
      if (generation !== readGeneration) return null;
      return publish(profile, context);
    }).finally(() => {
      if (profileRead === flight) profileRead = null;
    });
    profileRead = flight;
    return flight.promise;
  }
  async function mutate(method, data, extras = {}) {
    ++readGeneration; // an older GET must not overwrite a completed edit
    return guarded(async (context) => {
      const profile = await client[method]({ token: context.token, data, ...extras });
      assertCurrent(context);
      validate(profile, context);
      const revisionField = {
        setAccountNickname: "nickname_revision",
        setProductNickname: "product_nickname_revision",
        uploadAccountAvatar: "avatar_revision",
      }[method];
      if (
        profile[revisionField] !== Number(data.expected_revision) + 1 ||
        (method === "setAccountNickname" && profile.global_nickname !== data.nickname) ||
        (method === "setProductNickname" &&
          (profile.nickname_mode !== data.mode ||
            (data.mode === "custom" && profile.nickname !== data.nickname)))
      )
        throw Object.assign(new Error("账号修改结果尚未确认，请重试原请求"), {
          code: "invalid_account_profile",
        });
      // The command and this snapshot commit atomically. A second GET must not
      // turn an acknowledged write into a failed/unknown command.
      ++readGeneration;
      return publish(profile, context);
    });
  }
  return {
    refreshAccountProfile,
    getAccountProfile() {
      return getSession().profile?.account || null;
    },
    setGlobalNickname(nickname, expectedRevision, requestId = createAccountRequestId()) {
      return mutate("setAccountNickname", {
        request_id: requestId,
        expected_revision: expectedRevision,
        nickname,
      });
    },
    setProductNickname(mode, nickname, expectedRevision, requestId = createAccountRequestId()) {
      return mutate("setProductNickname", {
        request_id: requestId,
        expected_revision: expectedRevision,
        mode,
        ...(mode === "custom" ? { nickname } : {}),
      });
    },
    uploadAccountAvatar(filePath, expectedRevision, requestId = createAccountRequestId()) {
      return mutate(
        "uploadAccountAvatar",
        { request_id: requestId, expected_revision: String(expectedRevision) },
        { filePath },
      );
    },
    async logoutAccount(allDevices = false, requestId = createAccountRequestId()) {
      const result = await guarded(async (context) => {
        const result = await client.logoutAccount({
          token: context.token,
          data: { request_id: requestId, all_devices: Boolean(allDevices) },
        });
        assertCurrent(context);
        if (!result || Array.isArray(result) || result.revoked !== true)
          throw Object.assign(new Error("退出结果尚未确认，请重试原请求"), {
            code: "invalid_account_logout",
          });
        return result;
      });
      try {
        clear(allDevices ? "account-logout-all" : "account-logout");
      } catch (error) {
        error.remoteLogoutConfirmed = true;
        throw error;
      }
      return result;
    },
  };
}

module.exports = { createAccountRequestId, createAccountRuntime };
