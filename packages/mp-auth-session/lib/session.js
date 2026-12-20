let storage = null;
try {
  storage = require("mp-store");
} catch (error) {
  storage = require("../../mp-store/index.js");
}

const { getJSON, getString, remove, setJSON, setString } = storage;
const { normalizeApiOrigin } = require("./api-origin");

const API_BASE_URL_KEY = "weconq_api_base_url";
const ACCESS_TOKEN_KEY = "weconq_access_token";
const ACCESS_TOKEN_EXPIRES_AT_KEY = "weconq_access_token_expires_at";
const PRINCIPAL_ID_KEY = "weconq_principal_id";
const OPEN_ID_KEY = "weconq_openid";
const PROFILE_KEY = "weconq_profile";
const PRODUCT_STATE_KEY = "weconq_product_state";
const NEXT_STEP_KEY = "weconq_next_step";
const AUTH_STATE_CLOSED = "v1:closed";
const AUTH_STATE_ACTIVE = "v1:active";
// Share a failed local revocation across stores using the same native storage
// adapter. Nothing here claims durability when every storage write fails.
const revocationsByStorage = new WeakMap();
const unavailableStorageRevocations = new Set();

function localRevocations() {
  if (typeof wx === "undefined" || !wx || !["object", "function"].includes(typeof wx))
    return unavailableStorageRevocations;
  let keys = revocationsByStorage.get(wx);
  if (!keys) {
    keys = new Set();
    revocationsByStorage.set(wx, keys);
  }
  return keys;
}

function hasOwn(target, key) {
  return !!target && Object.prototype.hasOwnProperty.call(target, key);
}

function normalizeText(value, fallback = "") {
  const normalized = String(value || "").trim();
  return normalized || String(fallback || "").trim();
}

function normalizeTimestamp(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString();
  }

  if (typeof value === "number" && Number.isFinite(value)) {
    const date = new Date(value);
    if (!Number.isNaN(date.getTime())) {
      return date.toISOString();
    }
  }

  const normalized = normalizeText(value);
  if (!normalized) {
    return "";
  }

  const timestamp = Date.parse(normalized);
  if (!Number.isNaN(timestamp)) {
    return new Date(timestamp).toISOString();
  }

  return normalized;
}

function normalizeProfile(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : null;
}

function normalizeProductState(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : null;
}

function createSessionStore(options = {}) {
  const apiBaseUrlKey = normalizeText(options.apiBaseUrlKey, API_BASE_URL_KEY);
  const accessTokenKey = normalizeText(options.accessTokenKey, ACCESS_TOKEN_KEY);
  const accessTokenExpiresAtKey = normalizeText(
    options.accessTokenExpiresAtKey,
    ACCESS_TOKEN_EXPIRES_AT_KEY,
  );
  const principalIdKey = normalizeText(options.principalIdKey, PRINCIPAL_ID_KEY);
  const openIdKey = normalizeText(options.openIdKey, OPEN_ID_KEY);
  const profileKey = normalizeText(options.profileKey, PROFILE_KEY);
  const productStateKey = normalizeText(options.productStateKey, PRODUCT_STATE_KEY);
  const nextStepKey = normalizeText(options.nextStepKey, NEXT_STEP_KEY);
  const authStateKey = normalizeText(options.authStateKey, `${accessTokenKey}_auth_state`);
  const fixedApiBaseUrl = options.fixedApiBaseUrl
    ? normalizeApiOrigin(options.fixedApiBaseUrl)
    : "";
  const defaultApiBaseUrl = fixedApiBaseUrl || normalizeText(options.defaultApiBaseUrl);
  const identityKeys = [
    accessTokenKey,
    accessTokenExpiresAtKey,
    principalIdKey,
    openIdKey,
    profileKey,
    productStateKey,
    nextStepKey,
  ];

  function readAuthState() {
    try {
      const value = wx.getStorageSync(authStateKey);
      if (value === undefined || value === null || value === "") return "";
      return typeof value === "string" ? value : null;
    } catch (_error) {
      return null;
    }
  }

  function isAuthClosed() {
    if (localRevocations().has(authStateKey)) return true;
    const state = readAuthState();
    return state !== "" && state !== AUTH_STATE_ACTIVE;
  }

  function storageError() {
    const error = new Error("Unable to persist authentication session state");
    error.code = "session_storage_unavailable";
    error.durableRevocation = readAuthState() === AUTH_STATE_CLOSED;
    return error;
  }

  function closeAuthState() {
    localRevocations().add(authStateKey);
    try {
      setString(authStateKey, AUTH_STATE_CLOSED);
    } catch (_error) {}
    if (readAuthState() !== AUTH_STATE_CLOSED) throw storageError();
  }

  function openAuthState() {
    try {
      setString(authStateKey, AUTH_STATE_ACTIVE);
    } catch (_error) {}
    if (readAuthState() !== AUTH_STATE_ACTIVE) {
      try {
        closeAuthState();
      } catch (_error) {}
      throw storageError();
    }
    localRevocations().delete(authStateKey);
  }

  function writeVerified(key, value) {
    try {
      setString(key, value);
    } catch (_error) {}
    if (getString(key, null) !== value) throw storageError();
  }

  function ensureFixedOrigin() {
    if (!fixedApiBaseUrl) return true;
    const stored = getString(apiBaseUrlKey, "");
    let previousOrigin = "";
    try {
      previousOrigin = normalizeApiOrigin(stored);
    } catch (_error) {
      /* unbound */
    }
    if (previousOrigin === fixedApiBaseUrl) return true;
    try {
      // Keep the old origin until every credential/profile field is durably
      // blank. remove() intentionally swallows failures, so do not use it here.
      for (const key of identityKeys) {
        setString(key, "");
        if (getString(key, null) !== "") return false;
      }
      setString(apiBaseUrlKey, fixedApiBaseUrl);
      return getString(apiBaseUrlKey, null) === fixedApiBaseUrl;
    } catch (_error) {
      return false;
    }
  }

  function requireFixedOrigin() {
    if (!ensureFixedOrigin())
      throw new Error("Unable to bind API origin; session remains unavailable");
  }

  function setOptionalString(key, value) {
    requireFixedOrigin();
    const normalized = normalizeText(value);
    if (normalized) {
      setString(key, normalized);
      return normalized;
    }
    remove(key);
    return "";
  }

  function readSnapshot() {
    if (isAuthClosed() || !ensureFixedOrigin()) {
      return {
        apiBaseUrl:
          fixedApiBaseUrl ||
          normalizeText(getString(apiBaseUrlKey, defaultApiBaseUrl), defaultApiBaseUrl),
        accessToken: "",
        accessTokenExpiresAt: "",
        principalId: "",
        openId: "",
        profile: null,
        productState: null,
        nextStep: "none",
      };
    }
    return {
      apiBaseUrl:
        fixedApiBaseUrl ||
        normalizeText(getString(apiBaseUrlKey, defaultApiBaseUrl), defaultApiBaseUrl),
      accessToken: normalizeText(getString(accessTokenKey, "")),
      accessTokenExpiresAt: normalizeText(getString(accessTokenExpiresAtKey, "")),
      principalId: normalizeText(getString(principalIdKey, "")),
      openId: normalizeText(getString(openIdKey, "")),
      profile: normalizeProfile(getJSON(profileKey, null)),
      productState: normalizeProductState(getJSON(productStateKey, null)),
      nextStep: normalizeText(getString(nextStepKey, "none"), "none"),
    };
  }

  return {
    apiBaseUrlKey,
    accessTokenKey,
    accessTokenExpiresAtKey,
    principalIdKey,
    openIdKey,
    profileKey,
    productStateKey,
    nextStepKey,
    authStateKey,
    defaultApiBaseUrl,
    fixedApiBaseUrl,
    readApiBaseUrl() {
      return readSnapshot().apiBaseUrl;
    },
    readAccessToken() {
      return readSnapshot().accessToken;
    },
    readAccessTokenExpiresAt() {
      return readSnapshot().accessTokenExpiresAt;
    },
    readPrincipalId() {
      return readSnapshot().principalId;
    },
    readOpenId() {
      return readSnapshot().openId;
    },
    readProfile() {
      return readSnapshot().profile;
    },
    readProductState() {
      return readSnapshot().productState;
    },
    readNextStep() {
      return readSnapshot().nextStep;
    },
    setApiBaseUrl(url) {
      if (fixedApiBaseUrl) {
        if (normalizeApiOrigin(url || fixedApiBaseUrl) !== fixedApiBaseUrl)
          throw new Error("Cannot change the fixed API origin");
        requireFixedOrigin();
        return fixedApiBaseUrl;
      }
      const normalized = normalizeText(url, defaultApiBaseUrl);
      setString(apiBaseUrlKey, normalized);
      return normalized;
    },
    setAccessToken(token) {
      requireFixedOrigin();
      const normalized = normalizeText(token);
      if (isAuthClosed() && normalized) {
        closeAuthState();
        for (const key of identityKeys) writeVerified(key, "");
        writeVerified(accessTokenKey, normalized);
        openAuthState();
      } else {
        writeVerified(accessTokenKey, normalized);
      }
      return normalized;
    },
    setAccessTokenExpiresAt(value) {
      return setOptionalString(accessTokenExpiresAtKey, normalizeTimestamp(value));
    },
    setPrincipalId(value) {
      return setOptionalString(principalIdKey, value);
    },
    setOpenId(value) {
      return setOptionalString(openIdKey, value);
    },
    setProfile(value) {
      requireFixedOrigin();
      const normalized = normalizeProfile(value);
      if (normalized) {
        setJSON(profileKey, normalized);
        const principalId = normalizeText(
          normalized.principalId || normalized.principal_id || normalized.id,
        );
        if (principalId) {
          setString(principalIdKey, principalId);
        }
        return normalized;
      }
      remove(profileKey);
      return null;
    },
    setProductState(value) {
      requireFixedOrigin();
      const normalized = normalizeProductState(value);
      if (normalized) {
        setJSON(productStateKey, normalized);
        return normalized;
      }
      remove(productStateKey);
      return null;
    },
    setNextStep(value) {
      return setOptionalString(nextStepKey, normalizeText(value, "none"));
    },
    setAuthSession(session = {}) {
      requireFixedOrigin();
      const previous = readSnapshot();
      const profile = normalizeProfile(session.profile);
      const productState = normalizeProductState(session.productState || session.product_state);
      const accessToken = normalizeText(session.accessToken || session.token);
      const expiresAt = normalizeTimestamp(
        session.expiresAt || session.expires_at || session.access_token_expires_at,
      );
      const principalId = normalizeText(
        session.principalId ||
          session.principal_id ||
          (profile && (profile.principalId || profile.principal_id || profile.id)),
      );
      // canonical wire field is `openid` (snake); `openId` (camel) kept as legacy fallback
      const openId = normalizeText(session.openid || session.open_id || session.openId);
      const nextStep = normalizeText(session.nextStep || session.next_step, "none");

      const finalProfile = profile || hasOwn(session, "profile") ? profile : previous.profile;
      const finalProductState =
        productState || hasOwn(session, "productState") || hasOwn(session, "product_state")
          ? productState
          : previous.productState;
      closeAuthState();
      // Retire the previous bearer before writing another identity. The state
      // marker protects current readers; blanking also limits legacy readers.
      writeVerified(accessTokenKey, "");
      writeVerified(accessTokenExpiresAtKey, expiresAt);
      writeVerified(
        principalIdKey,
        profile
          ? normalizeText(profile.principalId || profile.principal_id || profile.id, principalId)
          : principalId,
      );
      writeVerified(openIdKey, openId);
      writeVerified(nextStepKey, nextStep);
      writeVerified(profileKey, finalProfile ? JSON.stringify(finalProfile) : "");
      writeVerified(productStateKey, finalProductState ? JSON.stringify(finalProductState) : "");
      writeVerified(accessTokenKey, accessToken);
      openAuthState();

      return readSnapshot();
    },
    clearAuthSession() {
      let failed = false;
      try {
        closeAuthState();
      } catch (_error) {
        failed = true;
      }
      for (const key of identityKeys) {
        // Refusal/withdrawal can erase data without reading the old identity.
        // Blank writes also handle a native removal that silently does nothing.
        let blanked = false;
        try {
          setString(key, "");
          blanked = true;
        } catch (_error) {}
        try {
          wx.removeStorageSync(key);
        } catch (_error) {
          if (!blanked) failed = true;
        }
      }
      if (failed) throw storageError();
    },
    isAccessTokenValid(bufferMs = 30 * 1000) {
      const snapshot = readSnapshot();
      if (!snapshot.accessToken) {
        return false;
      }
      if (!snapshot.accessTokenExpiresAt) {
        // Conservative: missing expiry means we cannot confirm validity.
        // Force a verify/login pass rather than treating token as perpetually
        // fresh. Prior behaviour (return true) masked stale tokens that had
        // no expiry stored — e.g. setAccessToken("") wrote expiresAt:"".
        return false;
      }
      const expiresAt = Date.parse(snapshot.accessTokenExpiresAt);
      if (Number.isNaN(expiresAt)) {
        // Malformed expiry string — fail closed and trigger re-verification.
        return false;
      }
      return expiresAt - Math.max(0, Number(bufferMs || 0)) > Date.now();
    },
    clearSession() {
      remove(apiBaseUrlKey);
      this.clearAuthSession();
    },
  };
}

function bootstrapSession(options = {}) {
  const store = createSessionStore(options);
  return {
    sessionStore: store,
    apiBaseUrl: store.readApiBaseUrl(),
    accessToken: store.readAccessToken(),
    accessTokenExpiresAt: store.readAccessTokenExpiresAt(),
    principalId: store.readPrincipalId(),
    openId: store.readOpenId(),
    profile: store.readProfile(),
    productState: store.readProductState(),
    nextStep: store.readNextStep(),
    setApiBaseUrl(url) {
      return store.setApiBaseUrl(url);
    },
    setAccessToken(token) {
      return store.setAccessToken(token);
    },
    setAuthSession(session) {
      return store.setAuthSession(session);
    },
    setProfile(profile) {
      return store.setProfile(profile);
    },
    setProductState(productState) {
      return store.setProductState(productState);
    },
    setNextStep(nextStep) {
      return store.setNextStep(nextStep);
    },
    clearAuthSession() {
      store.clearAuthSession();
    },
    clearSession() {
      store.clearSession();
    },
  };
}

module.exports = {
  ACCESS_TOKEN_KEY,
  ACCESS_TOKEN_EXPIRES_AT_KEY,
  API_BASE_URL_KEY,
  NEXT_STEP_KEY,
  OPEN_ID_KEY,
  PRINCIPAL_ID_KEY,
  PROFILE_KEY,
  PRODUCT_STATE_KEY,
  bootstrapSession,
  createSessionStore,
};
