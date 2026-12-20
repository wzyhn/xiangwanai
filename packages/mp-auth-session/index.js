const {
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
} = require("./lib/session");

module.exports = {
  normalizeApiOrigin: require("./lib/api-origin").normalizeApiOrigin,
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
