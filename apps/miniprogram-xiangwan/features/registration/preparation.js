"use strict";
const { projectSessionDetail } = require("../catalog/model");
const {
  buildRegistrationDraft,
  findPublishedPolicyVersion,
  normalizePhoneE164,
  questionnairePrefillAnswers,
  validateQuestionnaire,
  contactCollectionPolicyBlockMessage,
} = require("./model");
function binding(app) {
  const v = app.getXiangwanAuthBinding
    ? app.getXiangwanAuthBinding()
    : { principalId: app.globalData && app.globalData.principalId, generation: 0 };
  return {
    principalId: String(v.principalId || "").toLowerCase(),
    generation: Number(v.generation || 0),
  };
}
function assertBinding(app, expected) {
  const v = binding(app);
  if (
    !expected.principalId ||
    v.principalId !== expected.principalId ||
    v.generation !== expected.generation
  )
    throw new Error("登录状态已变化，请重新进入报名");
}
function ownedPreparationInput(app, sessionId, owner) {
  const input = app && app._registrationPreparationInputs?.get(sessionId);
  return input &&
    owner &&
    owner.principalId &&
    input.sessionId === sessionId &&
    input.principalId === owner.principalId &&
    input.generation === owner.generation
    ? input
    : null;
}
function hasPendingQuestionnaire(app, sessionId, owner) {
  const input = ownedPreparationInput(app, sessionId, owner);
  return input !== null && input.pending != null;
}
function contactComplete(contact, policies) {
  return !!(
    contact &&
    contact.configured &&
    String(contact.nickname || "").trim() &&
    normalizePhoneE164(contact.phone_e164) &&
    contact.privacy_policy_version === findPublishedPolicyVersion(policies, "privacy") &&
    contact.contact_policy_version === findPublishedPolicyVersion(policies, "manual_contact")
  );
}
async function loadPreparation(api, app, sessionId) {
  const [detail, policies] = await Promise.all([
    api.getSessionDetail(sessionId),
    api.getPublicPolicies(),
  ]);
  const view = projectSessionDetail(detail, {
    apiBaseUrl: (app.globalData && app.globalData.apiBaseUrl) || "",
    now: Date.now(),
    wechatPaymentAvailable:
      policies.capabilities &&
      policies.capabilities.wechat_payment_available === true &&
      policies.capabilities.new_paid_registration_available !== false,
  });
  if (!view.registrationReady) throw new Error(view.registrationNotice || "当前场次暂不可报名");
  const block = contactCollectionPolicyBlockMessage(
    policies,
    typeof wx !== "undefined" && typeof wx.openPrivacyContract === "function",
  );
  if (block) throw new Error(block);
  await app.ensureAuthenticated({ collectContact: false });
  const owner = binding(app);
  assertBinding(app, owner);
  const contact = await api.getRegistrationContact();
  assertBinding(app, owner);
  let questionnaire;
  try {
    questionnaire = await api.getSessionQuestionnaire(sessionId);
  } catch (error) {
    if (Number(error && error.statusCode) !== 404) throw error;
    questionnaire = null;
  }
  assertBinding(app, owner);
  let answers = Object.create(null),
    answered = !questionnaire;
  if (questionnaire) {
    const prefill = await api.getQuestionnairePrefill(sessionId);
    assertBinding(app, owner);
    if (prefill.questionnaire_version_id !== questionnaire.questionnaire_version_id)
      throw new Error("问卷版本已变化，请重新进入报名");
    answers = questionnairePrefillAnswers(questionnaire, prefill);
    answered =
      Object.keys(answers).length === questionnaire.fields.length &&
      validateQuestionnaire(questionnaire, answers).ok;
  }
  return {
    detail,
    view,
    policies,
    contact,
    questionnaire,
    answers,
    answered,
    contactComplete: contactComplete(contact, policies),
    binding: owner,
  };
}
function buildPreparedDraft(preparation, api, values = {}) {
  return buildRegistrationDraft({
    ...preparation,
    contactName: preparation.contact.nickname,
    contactPhone: preparation.contact.phone_e164,
    contactAcknowledged: preparation.contactComplete,
    answers: preparation.answers,
    idempotencyKey: api.newIdempotencyKey(),
    ...values,
  });
}
function sameContact(value, target) {
  return (
    value.configured &&
    value.nickname === target.nickname &&
    value.phone_e164 === target.phone_e164 &&
    value.privacy_policy_version === target.privacy_policy_version &&
    value.contact_policy_version === target.contact_policy_version
  );
}
async function saveContact(api, app, preparation, name, phone, assertCurrent = () => {}) {
  assertBinding(app, preparation.binding);
  const target = {
    nickname: String(name || "").trim(),
    phone_e164: normalizePhoneE164(phone),
    privacy_policy_version: findPublishedPolicyVersion(preparation.policies, "privacy"),
    contact_policy_version: findPublishedPolicyVersion(preparation.policies, "manual_contact"),
  };
  if (sameContact(preparation.contact, target)) return preparation.contact;
  let saved;
  try {
    saved = await api.updateRegistrationContact({
      ...target,
      principal_profile_etag: preparation.contact.principal_profile_etag,
      expected_version: preparation.contact.version,
    });
  } catch (error) {
    assertCurrent();
    assertBinding(app, preparation.binding);
    const current = await api.getRegistrationContact();
    assertCurrent();
    assertBinding(app, preparation.binding);
    if (!sameContact(current, target)) throw error;
    saved = current;
  }
  assertCurrent();
  assertBinding(app, preparation.binding);
  if (!sameContact(saved, target)) throw new Error("资料保存结果不一致，请重新读取");
  return saved;
}
module.exports = {
  loadPreparation,
  buildPreparedDraft,
  saveContact,
  assertBinding,
  binding,
  ownedPreparationInput,
  hasPendingQuestionnaire,
};
