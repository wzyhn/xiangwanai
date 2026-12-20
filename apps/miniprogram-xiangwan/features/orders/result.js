"use strict";
const { joinXiangwanMediaUrl } = require("../../utils/media-url");

function successfulOrder(order) {
  return !!(
    order &&
    ["paid_confirmed", "settled_zero"].includes(order.paymentStatus) &&
    order.participationStatus === "confirmed" &&
    order.hasActiveAccess === true &&
    !order.refund
  );
}

function successfulRegistration(raw) {
  const r = raw && raw.registration;
  return !!(
    r &&
    r.participation_status === "confirmed" &&
    r.has_active_access === true &&
    !r.refund &&
    (!r.order || ["paid_confirmed", "settled_zero"].includes(r.order.payment_status))
  );
}

function groupJoinImageForRegistration(raw, registrationId, sessionId, apiBaseUrl) {
  const registration = raw && raw.registration;
  if (
    !successfulRegistration(raw) ||
    registration.registration_id !== registrationId ||
    (sessionId && registration.session_id !== sessionId)
  ) {
    throw new Error("报名状态已变化，请查看最新报名进度");
  }
  return joinXiangwanMediaUrl(apiBaseUrl, raw.group_join_image_url);
}

function registrationSuccessURL(registrationId) {
  return `/pages/registration-success/index?registration_id=${encodeURIComponent(registrationId)}`;
}

module.exports = {
  successfulOrder,
  successfulRegistration,
  groupJoinImageForRegistration,
  registrationSuccessURL,
};
