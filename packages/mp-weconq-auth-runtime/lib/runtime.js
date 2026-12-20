let authClientPkg = null;
try {
  authClientPkg = require("mp-weconq-auth-client");
} catch (error) {
  authClientPkg = require("../../mp-weconq-auth-client/index.js");
}

let authSessionPkg = null;
try {
  authSessionPkg = require("mp-auth-session");
} catch (error) {
  authSessionPkg = require("../../mp-auth-session/index.js");
}

const { createWeconqAuthClient } = authClientPkg;
const { createSessionStore } = authSessionPkg;
const { createAccountRuntime } = require("./account-runtime");

let activeRuntime = null;

function normalizeText(value, fallback = "") {
  const normalized = String(value || "").trim();
  return normalized || String(fallback || "").trim();
}

function hasOwn(target, key) {
  return !!target && Object.prototype.hasOwnProperty.call(target, key);
}

function resolveGetter(value, fallback = "") {
  if (typeof value === "function") {
    return () => normalizeText(value(), fallback);
  }
  return () => normalizeText(value, fallback);
}

function resolveWx(options = {}) {
  if (options.wx && typeof options.wx.login === "function") {
    return options.wx;
  }
  if (typeof wx !== "undefined" && wx && typeof wx.login === "function") {
    return wx;
  }
  return null;
}

function getMiniProgramAppId(fallback = "") {
  try {
    if (typeof wx === "undefined" || !wx || typeof wx.getAccountInfoSync !== "function") {
      return normalizeText(fallback);
    }
    const info = wx.getAccountInfoSync();
    return normalizeText(info && info.miniProgram && info.miniProgram.appId, fallback);
  } catch (_error) {
    return normalizeText(fallback);
  }
}

function readMiniProgramEnvVersion(fallback = "develop") {
  try {
    if (typeof wx === "undefined" || !wx || typeof wx.getAccountInfoSync !== "function") {
      return normalizeText(fallback, "develop");
    }
    const info = wx.getAccountInfoSync();
    return normalizeText(
      info && info.miniProgram && info.miniProgram.envVersion,
      fallback || "develop",
    );
  } catch (_error) {
    return normalizeText(fallback, "develop");
  }
}

function createWeconqAuthRuntimeError(message, extras = {}) {
  const error = new Error(normalizeText(message, "weconq auth runtime error"));
  Object.keys(extras || {}).forEach((key) => {
    error[key] = extras[key];
  });
  return error;
}

function readErrorMessage(error) {
  return normalizeText(
    error &&
      (error.message || (error.body && error.body.message) || (error.data && error.data.message)),
  ).toLowerCase();
}

function shouldResetAuthSession(error) {
  const statusCode = Number((error && error.statusCode) || 0);
  const errorCode = Number((error && error.code) || 0);
  if (statusCode === 401 || errorCode === 10002 || errorCode === 20003) {
    return true;
  }

  return statusCode === 404;
}

function shouldRetryWechatLogin(error) {
  const statusCode = Number((error && error.statusCode) || 0);
  const errorCode = Number((error && error.code) || 0);
  const message = readErrorMessage(error);

  if (statusCode >= 500 || errorCode === 10006) {
    return true;
  }

  if (statusCode === 401 || errorCode === 10002) {
    return true;
  }

  return [
    "code has been used",
    "code been used",
    "invalid code",
    "invalid js_code",
    "js code is invalid",
    "微信登录 code 已被使用",
    "微信登录 code 无效",
    "code 无效或已过期",
    "暂时不可用",
    "稍后再试",
  ].some((pattern) => message.includes(pattern));
}

function setActiveWeconqAuthRuntime(runtime) {
  activeRuntime = runtime || null;
  return activeRuntime;
}

function getActiveWeconqAuthRuntime() {
  if (activeRuntime) {
    return activeRuntime;
  }
  if (typeof getApp !== "function") {
    return null;
  }
  try {
    const app = getApp();
    return app && app.__weconqAuthRuntime ? app.__weconqAuthRuntime : null;
  } catch (_error) {
    return null;
  }
}

function createWeconqAuthRuntime(options = {}) {
  const sessionStore =
    options.sessionStore ||
    createSessionStore({
      defaultApiBaseUrl: normalizeText(options.defaultApiBaseUrl),
    });
  const wxApi = resolveWx(options);
  const baseUrl = resolveGetter(options.baseUrl, sessionStore.readApiBaseUrl());
  const productName = resolveGetter(options.productName, "WeconQ");
  const productCode = normalizeText(options.productCode);
  const unifiedAccount = [
    "wq-study",
    "wq-schedule",
    "wq-community",
    "wq-compass",
    "wq-classops",
    "wq-chaiquan",
  ].includes(productCode);
  const fallbackAppId = normalizeText(options.appId);
  const resolveAppId =
    typeof options.appId === "function"
      ? () => normalizeText(options.appId(), getMiniProgramAppId(fallbackAppId))
      : () => getMiniProgramAppId(fallbackAppId);
  const allowDevLogin = () =>
    options.allowDevLogin !== undefined
      ? Boolean(options.allowDevLogin)
      : readMiniProgramEnvVersion("develop") === "develop";
  let sessionGeneration = 0;
  const client =
    options.client ||
    createWeconqAuthClient({
      baseUrl,
      productCode: unifiedAccount ? productCode : "",
      unifiedAccount,
      token: () => sessionStore.readAccessToken(),
      sessionContext: () => ({
        generation: sessionGeneration,
        source: sessionStore,
        apiBaseUrl: sessionStore.readApiBaseUrl(),
        principalId: sessionStore.readPrincipalId(),
      }),
      wx: options.wx,
    });

  let hostApp = options.app || null;
  let loginPromise = null;
  const listeners = new Set();

  function captureAuthContext() {
    return {
      generation: sessionGeneration,
      requestBaseUrl: baseUrl(),
      apiBaseUrl: sessionStore.readApiBaseUrl(),
      token: sessionStore.readAccessToken(),
      principalId: sessionStore.readPrincipalId(),
      openId: sessionStore.readOpenId(),
    };
  }

  function assertCurrentAuthContext(expected) {
    const current = captureAuthContext();
    if (Object.keys(expected).some((key) => expected[key] !== current[key])) {
      throw createWeconqAuthRuntimeError("authentication session changed", {
        code: "session_changed",
        sessionChanged: true,
        cancelled: true,
      });
    }
  }

  function getHostApp() {
    if (hostApp) {
      return hostApp;
    }
    if (typeof getApp !== "function") {
      return null;
    }
    try {
      return getApp();
    } catch (_error) {
      return null;
    }
  }

  function getSession() {
    return {
      apiBaseUrl: sessionStore.readApiBaseUrl(),
      accessToken: sessionStore.readAccessToken(),
      accessTokenExpiresAt: sessionStore.readAccessTokenExpiresAt(),
      principalId: sessionStore.readPrincipalId(),
      openId: sessionStore.readOpenId(),
      profile: sessionStore.readProfile(),
      productState:
        typeof sessionStore.readProductState === "function"
          ? sessionStore.readProductState()
          : null,
      nextStep:
        typeof sessionStore.readNextStep === "function" ? sessionStore.readNextStep() : "none",
      productName: productName(),
      hasValidSession: sessionStore.isAccessTokenValid(),
      isAuthenticated: !!sessionStore.readAccessToken(),
    };
  }

  function syncAppGlobalData() {
    const app = getHostApp();
    const session = getSession();
    if (!app) {
      return session;
    }

    if (!app.globalData || typeof app.globalData !== "object") {
      app.globalData = {};
    }

    app.globalData.apiBaseUrl = session.apiBaseUrl;
    app.globalData.accessToken = session.accessToken;
    app.globalData.accessTokenExpiresAt = session.accessTokenExpiresAt;
    app.globalData.principalId = session.principalId;
    app.globalData.openId = session.openId;
    app.globalData.profile = session.profile;
    app.globalData.productState = session.productState;
    app.globalData.nextStep = session.nextStep;
    app.globalData.weconqProductName = session.productName;
    app.__weconqAuthRuntime = runtime;
    return session;
  }

  function emitSessionChange(reason = "updated") {
    const session = syncAppGlobalData();
    if (typeof options.onSessionChange === "function") {
      options.onSessionChange(session, { reason });
    }
    listeners.forEach((listener) => {
      try {
        listener(session, { reason });
      } catch (_error) {
        // ignore listener errors
      }
    });
    return session;
  }

  function clearAuthSession(reason = "logout") {
    sessionGeneration += 1;
    loginPromise = null;
    try {
      sessionStore.clearAuthSession();
    } catch (error) {
      emitSessionChange("session-storage-unavailable");
      throw error;
    }
    return emitSessionChange(reason);
  }

  function hasValidSession() {
    return sessionStore.isAccessTokenValid();
  }

  function preserveAccountProjection(profile, previous, principalId) {
    if (
      !unifiedAccount ||
      previous?.account?.principal_id !== principalId ||
      previous?.account?.product_code !== productCode
    )
      return profile;
    // /me and /verify carry other identity fields but are not newer account
    // projections. Retain the last confirmed account state until its own read.
    return {
      ...profile,
      nickname: previous.account.nickname,
      avatarUrl: previous.avatarUrl,
      avatar_url: previous.avatar_url,
      avatarFileId: null,
      avatar_file_id: null,
      account: previous.account,
    };
  }

  function mergeAuthSession(sessionPatch = {}, reason = "session-updated", replace = false) {
    const previous = replace
      ? {
          accessToken: "",
          accessTokenExpiresAt: "",
          principalId: "",
          openId: "",
          profile: null,
          productState: null,
          nextStep: "none",
        }
      : getSession();
    const merged = {
      token: normalizeText(sessionPatch.accessToken || sessionPatch.token, previous.accessToken),
      expiresAt: normalizeText(
        sessionPatch.expiresAt || sessionPatch.expires_at,
        previous.accessTokenExpiresAt,
      ),
      principalId: normalizeText(
        sessionPatch.principalId || sessionPatch.principal_id,
        previous.principalId,
      ),
      openId: normalizeText(
        // canonical wire field is `openid` (snake); `openId` (camel) kept as legacy fallback
        sessionPatch.openid || sessionPatch.open_id || sessionPatch.openId,
        previous.openId,
      ),
      productState:
        hasOwn(sessionPatch, "productState") || hasOwn(sessionPatch, "product_state")
          ? sessionPatch.productState || sessionPatch.product_state
          : previous.productState,
      nextStep: normalizeText(sessionPatch.nextStep || sessionPatch.next_step, previous.nextStep),
      profile: hasOwn(sessionPatch, "profile") ? sessionPatch.profile : previous.profile,
    };
    merged.profile = preserveAccountProjection(
      merged.profile,
      previous.profile,
      merged.principalId,
    );

    try {
      sessionStore.setAuthSession(merged);
    } catch (error) {
      emitSessionChange("session-storage-unavailable");
      throw error;
    }
    return emitSessionChange(reason);
  }

  function performWxLogin() {
    if (!wxApi || typeof wxApi.login !== "function") {
      return Promise.reject(createWeconqAuthRuntimeError("wx.login is unavailable"));
    }

    return new Promise((resolve, reject) => {
      wxApi.login({
        success(result) {
          const code = normalizeText(result && result.code);
          if (!code) {
            reject(createWeconqAuthRuntimeError("missing wechat login code"));
            return;
          }
          resolve(code);
        },
        fail(error) {
          reject(
            createWeconqAuthRuntimeError(String((error && error.errMsg) || "wx.login failed"), {
              cause: error,
            }),
          );
        },
      });
    });
  }

  async function refreshSessionAccountProjection(context, verifiedProfile) {
    if (!unifiedAccount) return;
    try {
      await accountRuntime.refreshAccountProfile();
    } catch (error) {
      assertCurrentAuthContext(context);
      if (
        options.allowMissingAccountProjection !== true ||
        Number(error?.statusCode) !== 404 ||
        !context.principalId ||
        !hasValidSession() ||
        getSession().profile?.account
      )
        throw error;

      // A supported deployment can issue valid app sessions before its
      // independent account projection is present. Verify the same bearer
      // against the deployment's existing Auth route in that case.
      let profile;
      try {
        profile = verifiedProfile || (await client.getCurrentProfile({ token: context.token }));
      } catch (verificationError) {
        assertCurrentAuthContext(context);
        if (shouldResetAuthSession(verificationError)) clearAuthSession("auth-invalid");
        throw verificationError;
      }
      assertCurrentAuthContext(context);
      if (
        normalizeText(profile?.principalId || profile?.principal_id || profile?.id) !==
        context.principalId
      ) {
        clearAuthSession("auth-invalid");
        throw createWeconqAuthRuntimeError("account identity could not be confirmed", {
          code: "account_scope_mismatch",
          statusCode: 401,
        });
      }
      sessionStore.setProfile(profile);
    }
    assertCurrentAuthContext(context);
  }

  async function refreshProfile() {
    const context = captureAuthContext();
    const token = context.token;
    if (!token) {
      return getSession();
    }

    let profile;
    try {
      profile = await client.getCurrentProfile({ token });
    } catch (error) {
      assertCurrentAuthContext(context);
      if (shouldResetAuthSession(error)) {
        clearAuthSession("auth-invalid");
      }
      throw error;
    }
    assertCurrentAuthContext(context);
    sessionStore.setProfile(
      preserveAccountProjection(profile, getSession().profile, context.principalId),
    );
    await refreshSessionAccountProjection(context, profile);
    return emitSessionChange("profile-refreshed");
  }

  async function loginWithWechat(loginOptions, context) {
    const appId = normalizeText(loginOptions.appId, resolveAppId());
    if (!appId) {
      throw createWeconqAuthRuntimeError("missing mini program app id", {
        code: "missing_app_id",
      });
    }

    for (let attempt = 0; attempt < 2; attempt += 1) {
      assertCurrentAuthContext(context);
      const code = await performWxLogin();
      assertCurrentAuthContext(context);
      try {
        return await client.loginWithWeChat({
          appId,
          code,
          ...(unifiedAccount ? { productCode } : {}),
        });
      } catch (error) {
        assertCurrentAuthContext(context);
        // WeChat login codes are single-use; retries must fetch a brand-new code.
        if (attempt >= 1 || !shouldRetryWechatLogin(error)) {
          throw error;
        }
      }
    }

    throw createWeconqAuthRuntimeError("wechat login failed");
  }

  async function verifySession(verifyOptions = {}) {
    const context = captureAuthContext();
    const token = context.token;
    if (!token) {
      throw createWeconqAuthRuntimeError("auth required", {
        code: "auth_required",
        authRequired: true,
        statusCode: 401,
      });
    }

    let sessionPayload;
    try {
      sessionPayload = await client.verifySession({
        token,
        appId: normalizeText(verifyOptions.appId, resolveAppId()),
        productCode: normalizeText(verifyOptions.productCode),
      });
    } catch (error) {
      assertCurrentAuthContext(context);
      if (shouldResetAuthSession(error)) {
        clearAuthSession("auth-invalid");
      }
      throw error;
    }
    assertCurrentAuthContext(context);
    const verified = mergeAuthSession(sessionPayload, "session-verified");
    // Verification may legitimately renew credentials. Keep the original
    // generation/origin guard while accepting only this committed replacement.
    const verifiedContext = {
      ...context,
      token: verified.accessToken,
      principalId: verified.principalId,
      openId: verified.openId,
    };
    assertCurrentAuthContext(verifiedContext);
    await refreshSessionAccountProjection(verifiedContext);
    assertCurrentAuthContext(verifiedContext);
    return getSession();
  }

  async function login(loginOptions = {}) {
    if (loginPromise) {
      return loginPromise;
    }

    const pending = (async () => {
      const useDevLogin = Boolean(loginOptions.useDevLogin);
      if (useDevLogin && !allowDevLogin()) {
        throw createWeconqAuthRuntimeError(
          "dev login is disabled in this mini program environment",
          { code: "dev_login_disabled", statusCode: 403 },
        );
      }
      // A new interactive authentication supersedes older profile/verify work.
      sessionGeneration += 1;
      const context = captureAuthContext();
      let sessionPayload = null;
      try {
        if (useDevLogin) {
          sessionPayload = await client.devLogin({
            nickname: normalizeText(
              loginOptions.nickname,
              normalizeText(options.devNickname, `${productName().toLowerCase()}-dev`),
            ),
            providerId: normalizeText(
              loginOptions.providerId,
              normalizeText(options.devProviderId, `${productName().toLowerCase()}-dev`),
            ),
            role: normalizeText(loginOptions.role, normalizeText(options.devRole, "student")),
          });
        } else {
          sessionPayload = await loginWithWechat(loginOptions, context);
        }
      } catch (error) {
        assertCurrentAuthContext(context);
        throw error;
      }

      assertCurrentAuthContext(context);
      mergeAuthSession(sessionPayload, useDevLogin ? "dev-login" : "login", true);
      const authenticatedContext = captureAuthContext();

      await refreshSessionAccountProjection(authenticatedContext);

      if (!sessionPayload || !sessionPayload.profile) {
        try {
          await refreshProfile();
        } catch (error) {
          if (error && (error.sessionChanged || error.code === "session_storage_unavailable"))
            throw error;
          // keep session if /me is temporarily unavailable
        }
      }

      assertCurrentAuthContext(authenticatedContext);
      return getSession();
    })().finally(() => {
      if (loginPromise === pending) loginPromise = null;
    });

    loginPromise = pending;
    return pending;
  }

  async function ensureSession(loginOptions = {}) {
    syncAppGlobalData();
    if (hasValidSession()) {
      if (loginOptions.verify) {
        try {
          await verifySession(loginOptions);
        } catch (error) {
          if (error && (error.sessionChanged || error.code === "session_storage_unavailable"))
            throw error;
          // ignore verify failures during restore flows and keep local session if token still looks valid
        }
      }
      if (loginOptions.refreshProfile !== false && !sessionStore.readProfile()) {
        try {
          await refreshProfile();
        } catch (error) {
          if (error && (error.sessionChanged || error.code === "session_storage_unavailable"))
            throw error;
          // ignore profile refresh failures for restore flows
        }
      }
      if (hasValidSession()) return getSession();
    }

    if (sessionStore.readAccessToken() && !hasValidSession()) {
      clearAuthSession("expired");
    }

    if (loginOptions.interactive === false) {
      throw createWeconqAuthRuntimeError("auth required", {
        code: "auth_required",
        authRequired: true,
        statusCode: 401,
      });
    }

    return login(loginOptions);
  }

  function hydrate(hydrateOptions = {}) {
    syncAppGlobalData();
    // App bootstrap observes the current session without authorizing an action.
    // verify/refresh discard obsolete writes; background hydration stays best-effort.
    if (hydrateOptions.verify && sessionStore.readAccessToken()) {
      return verifySession(hydrateOptions).catch(() => getSession());
    }
    if (hydrateOptions.refreshProfile && sessionStore.readAccessToken()) {
      return refreshProfile().catch(() => getSession());
    }
    return Promise.resolve(getSession());
  }

  function subscribe(listener) {
    if (typeof listener !== "function") {
      return () => {};
    }
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  const runtime = {
    client,
    sessionStore,
    clearAuthSession,
    devLogin(loginOptions = {}) {
      return login({
        ...loginOptions,
        useDevLogin: true,
      });
    },
    ensureSession,
    getSession,
    getSessionGeneration() {
      return sessionGeneration;
    },
    hasValidSession,
    hydrate,
    install(app) {
      hostApp = app || hostApp;
      setActiveWeconqAuthRuntime(runtime);
      syncAppGlobalData();
      return runtime;
    },
    login,
    logout() {
      return clearAuthSession("logout");
    },
    isDevLoginEnabled() {
      return allowDevLogin();
    },
    refreshProfile,
    verifySession,
    resolveAppId,
    resolveProductName() {
      return productName();
    },
    subscribe,
    syncAppGlobalData,
  };

  const accountRuntime = unifiedAccount
    ? createAccountRuntime({
        client,
        productCode,
        baseUrl,
        getSession,
        sessionStore,
        capture: captureAuthContext,
        assertCurrent: assertCurrentAuthContext,
        emit: emitSessionChange,
        clear: clearAuthSession,
      })
    : null;
  if (accountRuntime) Object.assign(runtime, accountRuntime);

  if (options.activate !== false) {
    setActiveWeconqAuthRuntime(runtime);
  }
  syncAppGlobalData();

  return runtime;
}

module.exports = {
  createWeconqAuthRuntime,
  createWeconqAuthRuntimeError,
  getActiveWeconqAuthRuntime,
  setActiveWeconqAuthRuntime,
};
