"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  buildRegistrationDraft,
  normalizePhoneE164,
  questionnaireFieldsForView,
  validateQuestionnaire,
} = require("./model");

const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const QUESTIONNAIRE_ID = "22222222-2222-4222-8222-222222222222";
const FIELD_ID = "33333333-3333-4333-8333-333333333333";
const OPERATION_ID = "44444444-4444-4444-8444-444444444444";

test("Other answers validate Unicode limits and render the immutable option label", () => {
  const { questionnaire: q } = fixture();
  q.fields[0].options.push({ code: "other", label: "其他", allow_input: true });
  const valid = validateQuestionnaire(q, { [FIELD_ID]: ["other:" + "中".repeat(200)] });
  assert.equal(valid.ok, true);
  assert.equal(valid.summaries[0].value, "其他：" + "中".repeat(200));
  for (const value of [
    "other",
    "other: ",
    "other:" + "中".repeat(201),
    "builder:注入",
    "unknown:文字",
  ])
    assert.equal(validateQuestionnaire(q, { [FIELD_ID]: [value] }).ok, false, value);
  q.fields[0].type = "multiple_choice";
  q.fields[0].max_selections = 3;
  assert.equal(validateQuestionnaire(q, { [FIELD_ID]: ["builder", "other:教育：AI"] }).ok, true);
  assert.equal(validateQuestionnaire(q, { [FIELD_ID]: ["other:一", "other:二"] }).ok, false);
  const view = questionnaireFieldsForView(q, { [FIELD_ID]: ["other:教育：AI"] })[0];
  assert.equal(view.otherSelected, true);
  assert.equal(view.otherText, "教育：AI");
  assert.deepEqual(view.selectedValues, ["other"]);
});

function fixture() {
  return {
    detail: {
      session_id: SESSION_ID,
      publication_version: 7,
      price_cents: 0,
      instance_title: "AI 共创夜",
      session_title: "第 1 场",
      session_start_at: "2026-09-20T11:00:00Z",
      delivery: { venue_name: "海河实验室", address: "天津市河西区创新路 18 号" },
      cta: { action: "start_registration", label: "register_now", enabled: true },
    },
    policies: {
      published_versions: [
        { kind: "privacy", version: "privacy-v3" },
        { kind: "manual_contact", version: "contact/2026-09" },
      ],
      capabilities: {
        privacy_notice_available: true,
        manual_registration_contact_available: true,
      },
      manual_registration_contact_policy: {
        version: "contact/2026-09",
        content: "联系人信息仅用于本次活动联络。",
      },
    },
    questionnaire: {
      questionnaire_version_id: QUESTIONNAIRE_ID,
      fields: [
        {
          field_id: FIELD_ID,
          type: "single_choice",
          label: "你的角色",
          required: true,
          options: [
            { code: "builder", label: "开发者" },
            { code: "designer", label: "设计师" },
          ],
        },
      ],
    },
    contactName: " 王伟 ",
    contactPhone: "138 1234 5678",
    contactAcknowledged: true,
    answers: { [FIELD_ID]: "builder" },
    idempotencyKey: OPERATION_ID,
  };
}

test("registration draft freezes exact displayed facts and policy version", () => {
  const result = buildRegistrationDraft(fixture());
  assert.equal(result.ok, true);
  assert.deepEqual(result.value.payload, {
    instance_publication_version: 7,
    price_cents: 0,
    privacy_policy_version: "privacy-v3",
    contact: {
      name: "王伟",
      phone_e164: "+8613812345678",
      policy_version: "contact/2026-09",
    },
    questionnaire_version_id: QUESTIONNAIRE_ID,
    answers: [{ field_id: FIELD_ID, values: ["builder"] }],
  });
  assert.equal(result.value.idempotencyKey, OPERATION_ID);
  assert.equal(result.value.presentation.title, "AI 共创夜");
  assert.equal(result.value.presentation.instanceTitle, "AI 共创夜");
  assert.equal(result.value.presentation.sessionTitle, "第 1 场");
  assert.deepEqual(result.value.presentation.questionnaireAnswers[0], {
    fieldId: FIELD_ID,
    label: "你的角色",
    value: "开发者",
  });
  assert.equal(result.value.presentation.privacyPolicyVersion, "privacy-v3");
  assert.equal(result.value.presentation.address, "天津市河西区创新路 18 号");
  assert.equal(result.value.presentation.contactPolicyText, "联系人信息仅用于本次活动联络。");
  assert.equal(result.value.presentation.contactPhoneMasked, "+861****5678");
});

test("registration draft masks short international phone numbers more completely", () => {
  const input = fixture();
  input.contactPhone = "+12345678";

  const result = buildRegistrationDraft(input);

  assert.equal(result.ok, true);
  assert.equal(result.value.payload.contact.phone_e164, "+12345678");
  assert.equal(result.value.presentation.contactPhoneMasked, "+1****78");
});

test("registration presentation falls back to the session title only when the instance title is empty", () => {
  const input = fixture();
  input.detail.instance_title = "";
  const result = buildRegistrationDraft(input);
  assert.equal(result.ok, true);
  assert.equal(result.value.presentation.title, "第 1 场");
});

test("registration draft gates paid submissions on the payment capability", () => {
  const paid = fixture();
  paid.detail.price_cents = 9900;
  assert.equal(buildRegistrationDraft(paid).ok, false);
  paid.policies.capabilities.wechat_payment_available = true;
  const ready = buildRegistrationDraft(paid);
  assert.equal(ready.ok, true);
  assert.equal(ready.value.payload.price_cents, 9900);
});

test("registration draft fails closed for stale policy and invalid answers", () => {
  const unavailable = fixture();
  unavailable.policies.capabilities.manual_registration_contact_available = false;
  assert.equal(buildRegistrationDraft(unavailable).ok, false);

  const contactPolicyTextMissing = fixture();
  delete contactPolicyTextMissing.policies.manual_registration_contact_policy;
  assert.equal(buildRegistrationDraft(contactPolicyTextMissing).ok, false);

  const privacyUnavailable = fixture();
  privacyUnavailable.policies.capabilities.privacy_notice_available = false;
  assert.equal(buildRegistrationDraft(privacyUnavailable).ok, false);

  const privacyVersionMissing = fixture();
  privacyVersionMissing.policies.published_versions =
    privacyVersionMissing.policies.published_versions.filter((item) => item.kind !== "privacy");
  assert.equal(buildRegistrationDraft(privacyVersionMissing).ok, false);

  const unacknowledged = fixture();
  unacknowledged.contactAcknowledged = false;
  assert.equal(buildRegistrationDraft(unacknowledged).ok, false);

  const invalidAnswer = fixture();
  invalidAnswer.answers[FIELD_ID] = "removed-option";
  const result = buildRegistrationDraft(invalidAnswer);
  assert.equal(result.ok, false);
  assert.match(result.errors[FIELD_ID], /选项已变化/);
});

test("questionnaire validation supports optional absence and Unicode lengths", () => {
  assert.deepEqual(validateQuestionnaire(null, {}), {
    ok: true,
    answers: [],
    summaries: [],
    errors: {},
  });
  assert.equal(normalizePhoneE164("+44 7911 123456"), "+447911123456");
  assert.equal(normalizePhoneE164("123"), "");
});

test("questionnaire summaries retain field identity when display labels repeat", () => {
  const input = fixture();
  input.questionnaire.fields.push({
    field_id: "55555555-5555-4555-8555-555555555555",
    type: "single_line",
    label: "你的角色",
    required: true,
    min_length: 1,
    max_length: 20,
    options: [],
  });
  input.answers["55555555-5555-4555-8555-555555555555"] = "组织者";

  const result = buildRegistrationDraft(input);

  assert.equal(result.ok, true);
  assert.deepEqual(
    result.value.presentation.questionnaireAnswers.map((answer) => answer.fieldId),
    [FIELD_ID, "55555555-5555-4555-8555-555555555555"],
  );
  assert.equal(result.value.presentation.questionnaireAnswers[0].label, "你的角色");
  assert.equal(result.value.presentation.questionnaireAnswers[1].label, "你的角色");
});

test("refreshed questionnaire view restores still-valid in-memory answers", () => {
  const values = questionnaireFieldsForView(fixture().questionnaire, {
    [FIELD_ID]: "builder",
  });
  assert.equal(values[0].options[0].checked, true);
  assert.equal(values[0].options[1].checked, false);
  assert.deepEqual(values[0].selectedValues, ["builder"]);
  assert.equal(values[0].selectedValue, "builder");
});

test("reused questionnaire values validate against the current fields and never accept a changed version", () => {
  const { questionnairePrefillAnswers } = require("./model");
  const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const version = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const q = {
    questionnaire_version_id: version,
    fields: [{ field_id: id, type: "single_line", label: "期待", required: true, max_length: 100 }],
  };
  const value = {
    questionnaire_version_id: version,
    answers: [{ field_id: id, values: ["学习 AI"] }],
  };
  assert.equal(questionnairePrefillAnswers(q, value)[id], "学习 AI");
  assert.equal(
    Object.keys(questionnairePrefillAnswers(q, { ...value, questionnaire_version_id: id })).length,
    0,
  );
  assert.equal(
    Object.keys(
      questionnairePrefillAnswers(q, {
        ...value,
        answers: [{ field_id: version, values: ["错位答案"] }],
      }),
    ).length,
    0,
  );
  assert.equal(
    Object.keys(
      questionnairePrefillAnswers(q, {
        ...value,
        answers: [{ field_id: id, values: ["一", "二"] }],
      }),
    ).length,
    0,
  );
});

test("activity notice comes from the current published content, with a common fallback", () => {
  const { activityNoticeForDetail } = require("./model");
  const notice = "提前 10 分钟到场\n携带电脑";
  assert.equal(
    activityNoticeForDetail({
      content_blocks: [
        { type: "title", title: "活动须知" },
        { type: "text", body: notice },
      ],
    }),
    notice,
  );
  assert.equal(
    activityNoticeForDetail({
      content_blocks: [{ type: "text", title: "活动须知", body: notice }],
    }),
    notice,
  );
  assert.match(
    activityNoticeForDetail({
      content_blocks: [
        { type: "title", title: "活动须知" },
        { type: "link", title: "资料", url: "https://example.com" },
      ],
    }),
    /请核对活动时间/,
  );
  const input = fixture();
  input.detail.content_blocks = [
    { type: "title", title: "活动须知" },
    { type: "text", body: notice },
  ];
  assert.equal(buildRegistrationDraft(input).value.presentation.activityNotice, notice);
});

test("question numbers follow display order without altering question or option identities", () => {
  const q = fixture().questionnaire;
  const a = { ...q.fields[0], code: "custom_a", label: "你的行业" };
  const b = {
    ...q.fields[0],
    field_id: "55555555-5555-4555-8555-555555555555",
    code: "custom_b",
    label: "你的期待",
  };
  const view = questionnaireFieldsForView({ ...q, fields: [b, a] });
  assert.deepEqual(
    view.map((field) => field.displayLabel),
    ["1、你的期待", "2、你的行业"],
  );
  assert.deepEqual(
    view.map((field) => field.code),
    ["custom_b", "custom_a"],
  );
  assert.deepEqual(
    view[1].options.map((option) => option.code),
    a.options.map((option) => option.code),
  );
});

test("independent versioned notice wins over a same-title body section", () => {
  const { activityNoticeForDetail, activityNoticeVersionForDetail } = require("./model");
  const detail = {
    registration_notice: { version: 4, text: "独立报名须知" },
    content_blocks: [
      { type: "title", title: "活动须知" },
      { type: "text", body: "保留的正文" },
    ],
  };
  assert.equal(activityNoticeForDetail(detail), "独立报名须知");
  assert.equal(activityNoticeVersionForDetail(detail), 4);
  assert.throws(
    () =>
      activityNoticeForDetail({
        ...detail,
        registration_notice: { version: "4", text: "错误版本" },
      }),
    /无法核对/,
  );
});

test("confirmation carries only the currently published cancellation policy", () => {
  const input = fixture();
  input.policies.published_versions.push({ kind: "cancellation", version: "cancel-current" });
  input.policies.capabilities.paid_self_service_cancellation_available = true;
  input.policies.cancellation_policy = {
    version: "cancel-current",
    content: "活动开始前可取消；取消不代表退款到账。",
  };
  const view = buildRegistrationDraft(input).value.presentation;
  assert.equal(view.cancellationPolicyVersion, "cancel-current");
  assert.equal(view.cancellationPolicyContent, input.policies.cancellation_policy.content);
  input.policies.cancellation_policy.version = "old-unpublished";
  assert.equal(buildRegistrationDraft(input).value.presentation.cancellationPolicyContent, "");
});
