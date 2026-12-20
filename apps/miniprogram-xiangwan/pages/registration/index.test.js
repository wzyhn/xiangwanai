"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { questionnaireFieldsForView } = require("../../features/registration/model");
const { ownedPreparationInput } = require("../../features/registration/preparation");
const {
  createRegistrationPageDefinition,
  policyVersionsRequireAcknowledgementReset,
  registrationPolicyBlockMessage,
  reusableDraftForSession,
  sameRegistrationPayload,
} = require("./index");
const { createXiangwanAppDefinition, handleXiangwanAuthSessionChange } = require("../../app");

const TEXT_FIELD_ID = "11111111-1111-4111-8111-111111111111";
const CHOICE_FIELD_ID = "22222222-2222-4222-8222-222222222222";

test("Other input follows selection, clears on deselection and ignores locked edits", () => {
  const page = pageHarness();
  const q = {
    fields: [
      {
        field_id: CHOICE_FIELD_ID,
        type: "multiple_choice",
        options: [
          { code: "a", label: "产品" },
          { code: "other", label: "其他", allow_input: true },
        ],
      },
    ],
  };
  page._context = { questionnaire: q };
  page.data.fields = questionnaireFieldsForView(q);
  const event = (value) => ({
    currentTarget: { dataset: { fieldId: CHOICE_FIELD_ID } },
    detail: { value },
  });
  page.updateChoiceAnswer(event(["a", "other"]));
  assert.equal(page.data.fields[0].otherSelected, true);
  page.updateOtherAnswer(event("教育：AI"));
  assert.deepEqual(page._answers[CHOICE_FIELD_ID], ["a", "other:教育：AI"]);
  page.updateChoiceAnswer(event(["a"]));
  assert.equal(page.data.fields[0].otherText, "");
  page.updateChoiceAnswer(event(["other"]));
  assert.deepEqual(page._answers[CHOICE_FIELD_ID], ["other:"]);
  page.data.preparationLocked = true;
  page.updateOtherAnswer(event("不得修改"));
  page.updateChoiceAnswer(event(["a"]));
  assert.deepEqual(page._answers[CHOICE_FIELD_ID], ["other:"]);
});

test("an optional single-choice selection can be cleared by the TDesign radio event", () => {
  const page = pageHarness();
  const questionnaire = {
    fields: [
      {
        field_id: CHOICE_FIELD_ID,
        type: "single_choice",
        options: [{ code: "a", label: "选项甲" }],
      },
    ],
  };
  page._context = { questionnaire };
  page.data.fields = questionnaireFieldsForView(questionnaire);
  const select = (value) =>
    page.updateChoiceAnswer({
      currentTarget: { dataset: { fieldId: CHOICE_FIELD_ID } },
      detail: { value },
    });
  select("a");
  assert.equal(page.data.fields[0].selectedValue, "a");
  select(null);
  assert.equal(page.data.fields[0].selectedValue, "");
  assert.deepEqual(page._answers[CHOICE_FIELD_ID], []);
});

function pageHarness() {
  const page = createRegistrationPageDefinition({});
  page.data = {
    ...page.data,
    fields: questionnaireFieldsForView({
      fields: [
        {
          field_id: TEXT_FIELD_ID,
          type: "single_line",
          options: [],
        },
        {
          field_id: CHOICE_FIELD_ID,
          type: "multiple_choice",
          options: [
            { code: "builder", label: "开发者" },
            { code: "designer", label: "设计师" },
          ],
        },
      ],
    }),
  };
  page._answers = Object.create(null);
  page.setData = (changes) => {
    page.data = { ...page.data, ...changes };
  };
  return page;
}

test("questionnaire input remains controlled while field errors are cleared", () => {
  const page = pageHarness();
  page.data.fields[0].error = "此项为必填";
  page.updateTextAnswer({
    currentTarget: { dataset: { fieldId: TEXT_FIELD_ID } },
    detail: { value: "我想学习智能体" },
  });
  assert.equal(page._answers[TEXT_FIELD_ID], "我想学习智能体");
  assert.equal(page.data.fields[0].answerText, "我想学习智能体");
  assert.equal(page.data.fields[0].error, "");

  page.updateChoiceAnswer({
    currentTarget: { dataset: { fieldId: CHOICE_FIELD_ID } },
    detail: { value: ["builder"] },
  });
  assert.deepEqual(page._answers[CHOICE_FIELD_ID], ["builder"]);
  assert.equal(page.data.fields[1].options[0].checked, true);
  assert.equal(page.data.fields[1].options[1].checked, false);

  page.updateContactAcknowledgement({ detail: { value: ["acknowledged"] } });
  assert.equal(page.data.contactAcknowledged, true);
});

test("unchanged drafts retain their operation identity but edited payloads do not", () => {
  const previous = {
    sessionId: TEXT_FIELD_ID,
    idempotencyKey: "33333333-3333-4333-8333-333333333333",
    payload: { contact: { name: "甲" }, answers: [] },
  };
  const app = { getRegistrationDraft: () => previous };
  assert.equal(reusableDraftForSession(app, TEXT_FIELD_ID), previous);
  assert.equal(
    sameRegistrationPayload(previous.payload, { contact: { name: "甲" }, answers: [] }),
    true,
  );
  assert.equal(
    sameRegistrationPayload(previous.payload, { contact: { name: "乙" }, answers: [] }),
    false,
  );
});

test("a refreshed contact policy requires a fresh acknowledgement without resetting other input", () => {
  const versions = (privacy, contact) => ({
    published_versions: [
      { kind: "privacy", version: privacy },
      { kind: "manual_contact", version: contact },
    ],
  });
  assert.equal(
    policyVersionsRequireAcknowledgementReset(
      true,
      versions("privacy-v1", "contact-v1"),
      versions("privacy-v1", "contact-v2"),
    ),
    true,
  );
  assert.equal(
    policyVersionsRequireAcknowledgementReset(
      true,
      versions("privacy-v1", "contact-v2"),
      versions("privacy-v2", "contact-v2"),
    ),
    true,
  );
  assert.equal(
    policyVersionsRequireAcknowledgementReset(
      false,
      versions("privacy-v1", "contact-v1"),
      versions("privacy-v2", "contact-v2"),
    ),
    false,
  );
});

test("registration policy blocking explains the missing customer configuration", () => {
  const message = registrationPolicyBlockMessage({
    published_versions: [{ kind: "privacy", version: "privacy-v1" }],
    capabilities: {
      privacy_notice_available: true,
      manual_registration_contact_available: false,
    },
  });
  assert.match(message, /报名联系人政策/);
  assert.match(message, /重新检查/);
});

test("contact validation exposes inline errors, scrolls to the first field and clears errors when edited", (t) => {
  const scrolls = [];
  global.wx = { pageScrollTo: (value) => scrolls.push(value) };
  t.after(() => {
    delete global.wx;
  });
  const page = createRegistrationPageDefinition({
    newIdempotencyKey: () => "33333333-3333-4333-8333-333333333333",
  });
  page.data = { ...page.data, fields: [] };
  page.setData = (changes, callback) => {
    page.data = { ...page.data, ...changes };
    if (callback) callback();
  };
  page._active = true;
  page._sessionId = TEXT_FIELD_ID;
  page._answers = Object.create(null);
  page._context = {
    detail: {
      session_id: TEXT_FIELD_ID,
      publication_version: 1,
      price_cents: 0,
      cta: { action: "start_registration", label: "register_now", enabled: true },
    },
    policies: {
      published_versions: [
        { kind: "privacy", version: "privacy-v1" },
        { kind: "manual_contact", version: "contact-v1" },
      ],
      capabilities: {
        privacy_notice_available: true,
        manual_registration_contact_available: true,
      },
      manual_registration_contact_policy: {
        version: "contact-v1",
        content: "联系人信息仅用于本次活动联络。",
      },
    },
    questionnaire: null,
  };

  page.continueToConfirmation();
  assert.equal(page.data.contactNameError, "请输入 1–100 个字符的联系人姓名");
  assert.equal(page.data.contactPhoneError, "请输入有效的中国大陆手机号或国际号码");
  assert.equal(page.data.contactAcknowledgementError, "请先确认报名联系人信息的使用说明");
  assert.equal(scrolls[0].selector, "#registration-contact-name");

  page.updateContactName({ detail: { value: "小林" } });
  page.updateContactPhone({ detail: { value: "13812345678" } });
  page.updateContactAcknowledgement({ detail: { value: ["acknowledged"] } });
  assert.equal(page.data.contactNameError, "");
  assert.equal(page.data.contactPhoneError, "");
  assert.equal(page.data.contactAcknowledgementError, "");
});

const { loadPreparation } = require("../../features/registration/preparation");
const { createSessionDetailPageDefinition } = require("../session-detail/index");
const { createRegistrationConfirmPageDefinition } = require("../registration-confirm/index");
const OWNER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  Q = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
function fixture(t, { complete = false, questionnaire = false, answered = false } = {}) {
  const navigations = [],
    calls = [];
  let sequence = 0;
  const state = { answered, privacy: "privacy-v1", contactPolicy: "contact-v1" };
  const app = {
    globalData: { principalId: OWNER },
    generation: 1,
    ensureAuthenticated: async (options) => {
      calls.push("login");
      assert.equal(options.collectContact, false);
    },
    getXiangwanAuthBinding() {
      return { principalId: this.globalData.principalId, generation: this.generation };
    },
    setRegistrationDraft(v) {
      this.draft = v;
    },
    getRegistrationDraft() {
      return this.draft;
    },
    setRegistrationContactDefaults() {},
  };
  const contact = {
    configured: complete,
    nickname: complete ? "小林" : "",
    phone_e164: complete ? "+8613812345678" : "",
    principal_profile_etag: "etag-1",
    version: complete ? 1 : 0,
    privacy_policy_version: complete ? "privacy-v1" : "",
    contact_policy_version: complete ? "contact-v1" : "",
  };
  const q = {
    scope: "series",
    questionnaire_version_id: Q,
    privacy_purpose: "活动安排",
    fields: [
      {
        field_id: TEXT_FIELD_ID,
        code: "expectation",
        type: "single_line",
        label: "期待",
        required: true,
        max_length: 100,
        options: [],
      },
    ],
  };
  const api = {
    async getSessionDetail(sessionId = TEXT_FIELD_ID) {
      calls.push("detail");
      return {
        session_id: sessionId,
        instance_id: CHOICE_FIELD_ID,
        series_id: Q,
        publication_version: 1,
        price_cents: 0,
        session_start_at: "2999-10-08T01:00:00Z",
        session_end_at: "2999-10-08T03:00:00Z",
        registration_start_at: "2026-01-01T00:00:00Z",
        registration_end_at: "2999-10-07T23:59:00Z",
        delivery: { mode: "online" },
        display: { state: "open", registration_allowed: true, sellable_capacity: 10 },
        cta: { action: "start_registration", label: "register_now", enabled: true },
      };
    },
    async getPublicPolicies() {
      return {
        published_versions: [
          { kind: "privacy", version: state.privacy },
          { kind: "manual_contact", version: state.contactPolicy },
        ],
        capabilities: {
          privacy_notice_available: true,
          manual_registration_contact_available: true,
          wechat_payment_available: true,
        },
        manual_registration_contact_policy: {
          version: state.contactPolicy,
          content: "仅用于本次活动通知",
        },
      };
    },
    async getRegistrationContact() {
      calls.push("contact-read");
      return { ...contact };
    },
    async updateRegistrationContact(input) {
      calls.push("contact-save");
      assert.equal(input.expected_version, contact.version);
      Object.assign(contact, input, {
        configured: true,
        version: contact.version + 1,
        principal_profile_etag: "etag-2",
      });
      return { ...contact };
    },
    async getSessionQuestionnaire() {
      calls.push("questionnaire-read");
      return questionnaire ? JSON.parse(JSON.stringify(q)) : null;
    },
    async getQuestionnairePrefill() {
      calls.push("answer-read");
      return {
        questionnaire_version_id: q.questionnaire_version_id,
        answers: state.answered ? [{ field_id: TEXT_FIELD_ID, values: ["学习智能体"] }] : [],
      };
    },
    async saveQuestionnaireAnswers(session, body, key) {
      calls.push("answer-save");
      state.answered = true;
      state.last = { session, body, key };
      return { saved: true };
    },
    newIdempotencyKey() {
      sequence++;
      return `33333333-3333-4333-8333-${String(sequence).padStart(12, "0")}`;
    },
  };
  global.getApp = () => app;
  global.wx = {
    openPrivacyContract() {},
    navigateTo(v) {
      navigations.push(v.url);
    },
    setNavigationBarTitle() {},
  };
  t.after(() => {
    delete global.getApp;
    delete global.wx;
  });
  function page(sessionId = TEXT_FIELD_ID) {
    const p = createRegistrationPageDefinition(api);
    p.data = { ...p.data };
    p.setData = (v) => {
      p.data = { ...p.data, ...v };
    };
    p._active = true;
    p._sessionId = sessionId;
    p._answers = {};
    return p;
  }
  function detailPage() {
    const detail = createSessionDetailPageDefinition(api);
    detail.setData = (changes) => {
      detail.data = { ...detail.data, ...changes };
    };
    detail._active = true;
    detail._sessionId = TEXT_FIELD_ID;
    t.after(() => detail.clearStatusRefreshTimer());
    return detail;
  }
  return { api, app, contact, q, state, calls, navigations, page, detailPage };
}

function savedPreparation(f, sessionId = TEXT_FIELD_ID) {
  return ownedPreparationInput(f.app, sessionId, f.app.getXiangwanAuthBinding());
}

test("questionnaire changes and updated policies preserve contact input without carrying obsolete answers or consent", async (t) => {
  const f = fixture(t, { questionnaire: true });
  const first = f.page();
  await first.loadForm();
  first.updateContactName({ detail: { value: "现场昵称" } });
  first.updateContactPhone({ detail: { value: "13812345678" } });
  first.updateContactAcknowledgement({ detail: { value: ["acknowledged"] } });
  first.updateTextAnswer({
    currentTarget: { dataset: { fieldId: TEXT_FIELD_ID } },
    detail: { value: "旧版问卷" },
  });
  first.onUnload();
  f.q.questionnaire_version_id = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

  const reopened = f.page();
  await reopened.loadForm();
  assert.equal(reopened.data.contactName, "现场昵称");
  assert.equal(reopened.data.contactPhone, "13812345678");
  assert.equal(reopened.data.contactAcknowledged, true);
  assert.equal(reopened.data.fields[0].answerText, "");

  f.state.privacy = "privacy-v2";
  await reopened.loadForm(true);
  assert.equal(reopened.data.contactName, "现场昵称");
  assert.equal(reopened.data.contactPhone, "13812345678");
  assert.equal(reopened.data.contactAcknowledged, false);
});
for (const [complete, questionnaire, answered, contactVisible, questionnaireVisible] of [
  [false, false, false, true, false],
  [false, true, false, true, true],
  [true, true, false, false, true],
  [true, true, true, false, false],
]) {
  test(`registration branches contact=${complete} questionnaire=${questionnaire} saved=${answered}`, async (t) => {
    const f = fixture(t, { complete, questionnaire, answered }),
      p = f.page();
    await p.loadForm();
    assert.equal(p.data.errorMessage, "");
    assert.equal(p.data.showContact, contactVisible);
    assert.equal(p.data.showQuestionnaire, questionnaireVisible);
    assert.deepEqual(f.calls.slice(0, 4), [
      "detail",
      "login",
      "contact-read",
      "questionnaire-read",
    ]);
  });
}
for (const questionnaire of [false, true])
  test(`complete saved preparation opens confirmation directly, questionnaire=${questionnaire}`, async (t) => {
    const f = fixture(t, { complete: true, questionnaire, answered: true });
    const p = createSessionDetailPageDefinition(f.api);
    p.data = {
      ...p.data,
      loading: false,
      detail: { registrationReady: true, sessionId: TEXT_FIELD_ID },
    };
    p.setData = (v) => {
      p.data = { ...p.data, ...v };
    };
    p._active = true;
    p._requestVersion = 0;
    p.loadDetail = async () => {
      p._requestVersion++;
      return p.data.detail;
    };
    await p.startRegistration();
    assert.match(f.navigations[0], /registration-confirm/);
    assert.ok(f.app.draft);
    assert.equal(f.calls.includes("contact-save"), false);
    assert.equal(f.calls.includes("answer-save"), false);
  });
test("missing privacy notice blocks authentication and private reads", async (t) => {
  const f = fixture(t);
  const original = f.api.getPublicPolicies;
  f.api.getPublicPolicies = async () => {
    const p = await original();
    p.capabilities.privacy_notice_available = false;
    return p;
  };
  const p = f.page();
  await p.loadForm();
  assert.match(p.data.errorMessage, /隐私/);
  assert.equal(f.calls.includes("login"), false);
  assert.equal(f.calls.includes("contact-read"), false);
});
test("only questionnaire 404 means no questionnaire; other failures block", async (t) => {
  const f = fixture(t);
  f.api.getSessionQuestionnaire = async () => {
    throw { statusCode: 404 };
  };
  const p = f.page();
  await p.loadForm();
  assert.equal(p.data.errorMessage, "");
  f.api.getSessionQuestionnaire = async () => {
    throw { statusCode: 500 };
  };
  await p.loadForm();
  assert.ok(p.data.errorMessage);
  assert.equal(p._context, null);
});
test("owner-answer read errors cannot masquerade as an unanswered questionnaire", async (t) => {
  const f = fixture(t, { complete: true, questionnaire: true });
  f.api.getQuestionnairePrefill = async () => {
    throw { statusCode: 500 };
  };
  const p = f.page();
  await p.loadForm();
  assert.ok(p.data.errorMessage);
  assert.equal(p._context, null);
});
function fill(p) {
  p.updateContactName({ detail: { value: "小林" } });
  p.updateContactPhone({ detail: { value: "13812345678" } });
  p.updateContactAcknowledgement({ detail: { value: ["acknowledged"] } });
  p.updateTextAnswer({
    currentTarget: { dataset: { fieldId: TEXT_FIELD_ID } },
    detail: { value: "学习智能体" },
  });
}
test("combined save keeps one submission boundary and retries the same questionnaire operation", async (t) => {
  const f = fixture(t, { questionnaire: true }),
    p = f.page();
  await p.loadForm();
  fill(p);
  let attempts = 0,
    keys = [];
  const save = f.api.saveQuestionnaireAnswers;
  f.api.saveQuestionnaireAnswers = async (...args) => {
    keys.push(args[2]);
    if (++attempts === 1) throw { statusCode: 500 };
    return save(...args);
  };
  await p.continueToConfirmation();
  assert.equal(f.contact.configured, true);
  assert.equal(f.navigations.length, 0);
  assert.ok(p.data.formError);
  assert.equal(p.data.contactName, "小林");
  assert.equal(p._answers[TEXT_FIELD_ID], "学习智能体");
  assert.equal(p.data.preparationLocked, true);
  await p.continueToConfirmation();
  assert.equal(keys[0], keys[1]);
  assert.equal(f.calls.filter((v) => v === "contact-save").length, 1);
  assert.match(f.navigations[0], /registration-confirm/);
  assert.equal(f.app.draft.payload.answers[0].values[0], "学习智能体");
});
test("unknown contact save reconciles the exact target before confirmation", async (t) => {
  const f = fixture(t),
    p = f.page();
  await p.loadForm();
  fill(p);
  const save = f.api.updateRegistrationContact;
  f.api.updateRegistrationContact = async (input) => {
    await save(input);
    throw { statusCode: 500 };
  };
  await p.continueToConfirmation();
  assert.match(f.navigations[0], /registration-confirm/);
  assert.equal(f.calls.filter((v) => v === "contact-save").length, 1);
});
test("double clicks perform one write and cannot enter confirmation before saves finish", async (t) => {
  const f = fixture(t, { questionnaire: true }),
    p = f.page();
  await p.loadForm();
  fill(p);
  let release;
  const save = f.api.saveQuestionnaireAnswers;
  f.api.saveQuestionnaireAnswers = (...args) =>
    new Promise((resolve) => {
      release = async () => resolve(await save(...args));
    });
  const pending = p.continueToConfirmation();
  await new Promise(setImmediate);
  await p.continueToConfirmation();
  assert.equal(f.navigations.length, 0);
  assert.equal(p.data.continuing, true);
  await release();
  await pending;
  assert.equal(f.calls.filter((v) => v === "answer-save").length, 1);
  assert.equal(f.navigations.length, 1);
});
test("returning from detail restores only the same owner and current questionnaire input", async (t) => {
  const f = fixture(t, { questionnaire: true }),
    p = f.page();
  await p.loadForm();
  fill(p);
  p.onHide();
  const next = f.page();
  await next.loadForm();
  assert.equal(next.data.contactName, "小林");
  assert.equal(next._answers[TEXT_FIELD_ID], "学习智能体");
  f.app.generation++;
  const switched = f.page();
  await switched.loadForm();
  assert.equal(switched.data.contactName, "");
  assert.equal(Object.keys(switched._answers).length, 0);
});
test("a late private response after account change never renders answers", async (t) => {
  const f = fixture(t, { questionnaire: true });
  let release;
  f.api.getQuestionnairePrefill = () =>
    new Promise((resolve) => {
      release = resolve;
    });
  const p = f.page(),
    pending = p.loadForm();
  await new Promise(setImmediate);
  f.app.globalData.principalId = Q;
  release({
    questionnaire_version_id: Q,
    answers: [{ field_id: TEXT_FIELD_ID, values: ["秘密"] }],
  });
  await pending;
  assert.equal(p._context, null);
  assert.equal(p.data.fields.length, 0);
  assert.match(p.data.errorMessage, /登录状态/);
});
test("version changes during save preserve input and require a reload", async (t) => {
  const f = fixture(t, { questionnaire: true }),
    p = f.page();
  await p.loadForm();
  fill(p);
  const save = f.api.saveQuestionnaireAnswers;
  f.api.saveQuestionnaireAnswers = async (...args) => {
    await save(...args);
    f.q.questionnaire_version_id = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  };
  await p.continueToConfirmation();
  assert.equal(f.navigations.length, 0);
  assert.equal(p.data.needsReload, true);
  assert.equal(p._answers[TEXT_FIELD_ID], "学习智能体");
});

test("unknown questionnaire operation survives returning to the detail page", async (t) => {
  const f = fixture(t, { questionnaire: true }),
    p = f.page();
  await p.loadForm();
  fill(p);
  const save = f.api.saveQuestionnaireAnswers;
  let first = true,
    keys = [];
  f.api.saveQuestionnaireAnswers = async (...args) => {
    keys.push(args[2]);
    if (first) {
      first = false;
      throw { statusCode: 500 };
    }
    return save(...args);
  };
  await p.continueToConfirmation();
  p.onHide();
  p.onUnload();
  const next = f.page();
  await next.loadForm();
  assert.equal(next.data.preparationLocked, true);
  await next.continueToConfirmation();
  assert.equal(keys[0], keys[1]);
  assert.equal(f.navigations.length, 1);
});

test("contact editing saves independently and returns to the existing confirmation", async (t) => {
  const f = fixture(t, { complete: true, questionnaire: true, answered: true }),
    p = f.page();
  p._contactOnly = true;
  p._returnToConfirmation = true;
  global.wx.navigateBack = ({ delta }) => f.navigations.push(`back:${delta}`);
  await p.loadForm();
  assert.equal(p.data.showContact, true);
  assert.equal(p.data.showQuestionnaire, false);
  p.updateContactName({ detail: { value: "新昵称" } });
  await p.continueToConfirmation();
  assert.deepEqual(f.navigations, ["back:1"]);
  assert.equal(f.contact.nickname, "新昵称");
  assert.equal(f.calls.includes("answer-save"), false);
  assert.equal(f.app.draft.payload.contact.name, "新昵称");
});

test("questionnaire editing returns to confirmation after saving the current version", async (t) => {
  const f = fixture(t, { complete: true, questionnaire: true, answered: true }),
    p = f.page();
  p._forceQuestionnaireEdit = true;
  p._returnToConfirmation = true;
  global.wx.navigateBack = ({ delta }) => f.navigations.push(`back:${delta}`);
  await p.loadForm();
  assert.equal(p.data.showQuestionnaire, true);
  p.updateTextAnswer({
    currentTarget: { dataset: { fieldId: TEXT_FIELD_ID } },
    detail: { value: "学习智能体" },
  });
  await p.continueToConfirmation();
  assert.deepEqual(f.navigations, ["back:1"]);
  assert.equal(f.calls.filter((v) => v === "answer-save").length, 1);
  assert.equal(f.calls.includes("contact-save"), false);
});

test("retry after an initial questionnaire failure hydrates hidden saved contact before submit", async (t) => {
  const f = fixture(t, { complete: true, questionnaire: true }),
    p = f.page();
  const read = f.api.getSessionQuestionnaire;
  f.api.getSessionQuestionnaire = async () => {
    throw { statusCode: 503 };
  };
  await p.loadForm();
  assert.ok(p.data.errorMessage);
  assert.equal(p._context, null);
  f.api.getSessionQuestionnaire = read;
  await p.loadForm(true);
  assert.equal(p.data.showContact, false);
  assert.equal(p.data.contactName, "小林");
  assert.equal(p.data.contactPhone, "+8613812345678");
  p.updateTextAnswer({
    currentTarget: { dataset: { fieldId: TEXT_FIELD_ID } },
    detail: { value: "学习智能体" },
  });
  await p.continueToConfirmation();
  assert.equal(f.calls.filter((v) => v === "answer-save").length, 1);
  assert.equal(f.calls.includes("contact-save"), false);
  assert.equal(f.navigations.length, 1);
});

test("a remembered empty contact cannot override complete hidden server contact", async (t) => {
  const f = fixture(t, { questionnaire: true }),
    first = f.page();
  await first.loadForm();
  first.updateTextAnswer({
    currentTarget: { dataset: { fieldId: TEXT_FIELD_ID } },
    detail: { value: "保留同账号问卷" },
  });
  first.onHide();
  Object.assign(f.contact, {
    configured: true,
    nickname: "已完善联系人",
    phone_e164: "+8613812345678",
    version: 1,
    privacy_policy_version: "privacy-v1",
    contact_policy_version: "contact-v1",
  });
  const next = f.page();
  await next.loadForm();
  assert.equal(next.data.showContact, false);
  assert.equal(next.data.contactName, "已完善联系人");
  assert.equal(next.data.contactPhone, "+8613812345678");
  assert.equal(next._answers[TEXT_FIELD_ID], "保留同账号问卷");
});

test("retry under a changed auth binding cannot preserve prior contact or answers", async (t) => {
  const f = fixture(t, { questionnaire: true }),
    p = f.page();
  await p.loadForm();
  fill(p);
  f.app.globalData.principalId = Q;
  await p.loadForm(true);
  assert.equal(p.data.contactName, "");
  assert.equal(p.data.contactPhone, "");
  assert.equal(Object.keys(p._answers).length, 0);
});

test("an unknown answer write survives a newer questionnaire without changing its original request", async (t) => {
  const f = fixture(t, { complete: true, questionnaire: true }),
    first = f.page();
  await first.loadForm();
  first.updateTextAnswer({
    currentTarget: { dataset: { fieldId: TEXT_FIELD_ID } },
    detail: { value: "原版本答案" },
  });
  const requests = [];
  f.api.saveQuestionnaireAnswers = async (session, body, key) => {
    requests.push({ session, body: JSON.parse(JSON.stringify(body)), key });
    if (requests.length === 1) throw { statusCode: 503 };
    return { saved: true };
  };
  await first.continueToConfirmation();
  first.onHide();
  first.onUnload();
  const original = requests[0];
  f.q.questionnaire_version_id = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const next = f.page();
  await next.loadForm();
  assert.equal(next.data.preparationLocked, true);
  assert.equal(next._questionnairePending.key, original.key);
  await next.continueToConfirmation();
  assert.deepEqual(requests[1], original);
  assert.equal(
    f.navigations.length,
    0,
    "reconciling an old answer must not confirm the new questionnaire",
  );
  assert.equal(next.data.showQuestionnaire, true);
  assert.equal(next.data.preparationLocked, false);
  assert.equal(next._questionnairePending, null);
});

async function pendingAnswerFixture(t, { stay = false } = {}) {
  const f = fixture(t, { complete: true, questionnaire: true }),
    first = f.page(),
    requests = [];
  await first.loadForm();
  first.updateTextAnswer({
    currentTarget: { dataset: { fieldId: TEXT_FIELD_ID } },
    detail: { value: "原提交答案" },
  });
  f.api.saveQuestionnaireAnswers = async (session, body, key) => {
    requests.push({ session, body: JSON.parse(JSON.stringify(body)), key });
    if (requests.length === 1) throw { statusCode: 503 };
    return f.replay ? f.replay() : { saved: true };
  };
  await first.continueToConfirmation();
  if (!stay) {
    first.onHide();
    first.onUnload();
  }
  f.q.questionnaire_version_id = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  return Object.assign(f, { requests, first });
}

test("an on-page refresh checkpoints its live unknown answer before reading a new version", async (t) => {
  const f = await pendingAnswerFixture(t, { stay: true });
  await f.first.loadForm(true);
  assert.equal(f.first.data.questionnaireRecoveryOnly, true);
  assert.equal(f.first._questionnairePending.key, f.requests[0].key);
  await f.first.continueToConfirmation();
  assert.deepEqual(f.requests[1], f.requests[0]);
  assert.equal(f.navigations.length, 0);
});

test("an interrupted read after saving an answer reuses the acknowledged operation", async (t) => {
  const f = fixture(t, { complete: true, questionnaire: true });
  const page = f.page();
  await page.loadForm();
  page.updateTextAnswer({
    currentTarget: { dataset: { fieldId: TEXT_FIELD_ID } },
    detail: { value: "保持原操作" },
  });
  const readContact = f.api.getRegistrationContact;
  const writes = [];
  let failRead = false;
  f.api.saveQuestionnaireAnswers = async (session, body, key) => {
    writes.push({ session, body, key });
    f.state.answered = true;
    failRead = writes.length === 1;
  };
  f.api.getRegistrationContact = async () => {
    if (failRead) {
      failRead = false;
      throw { statusCode: 503 };
    }
    return readContact();
  };
  await page.continueToConfirmation();
  assert.equal(f.navigations.length, 0);
  assert.equal(savedPreparation(f).pending.key, writes[0].key);
  await page.continueToConfirmation();
  assert.deepEqual(writes[1], writes[0]);
  assert.match(f.navigations[0], /registration-confirm/);
});

test("a changed contact policy lets the user verify the frozen answer before renewing consent", async (t) => {
  const f = await pendingAnswerFixture(t);
  f.q.questionnaire_version_id = f.requests[0].body.questionnaire_version_id;
  f.state.contactPolicy = "contact-v2";
  const page = f.page();
  await page.loadForm();
  assert.equal(page.data.showContact, true);
  assert.equal(page.data.questionnaireRecoveryOnly, true);
  assert.equal(page.data.contactAcknowledged, false);
  await page.continueToConfirmation();
  assert.deepEqual(f.requests[1], f.requests[0]);
  assert.equal(page.data.preparationLocked, false);
  assert.equal(page.data.contactAcknowledged, false);
  assert.equal(f.navigations.length, 0);
});

test("registration reentry reconciles the original answer before offering confirmation", async (t) => {
  const f = await pendingAnswerFixture(t);
  f.q.questionnaire_version_id = f.requests[0].body.questionnaire_version_id;
  f.state.answered = true;
  const detail = f.detailPage();
  await detail.loadDetail();
  await detail.startRegistration();
  assert.deepEqual(f.navigations, [`/pages/registration/index?session_id=${TEXT_FIELD_ID}`]);
  assert.equal(f.app.draft, undefined);
  const p = f.page();
  await p.loadForm();
  assert.equal(p.data.showQuestionnaire, false);
  assert.equal(p.data.questionnaireRecoveryOnly, true);
  await p.continueToConfirmation();
  assert.deepEqual(f.requests[1], f.requests[0]);
  assert.equal(p._questionnairePending, null);
  assert.equal(f.navigations.length, 1, "receipt reconciliation does not confirm on its own");
  await p.continueToConfirmation();
  assert.match(f.navigations[1], /registration-confirm/);
});

test("changing sessions and unloading a stale page cannot replace a frozen questionnaire submission", async (t) => {
  const f = fixture(t, { complete: true, questionnaire: true });
  const older = f.page();
  await older.loadForm();
  const current = f.page();
  await current.loadForm();
  current.updateTextAnswer({
    currentTarget: { dataset: { fieldId: TEXT_FIELD_ID } },
    detail: { value: "甲场答案" },
  });
  const writes = [];
  f.api.saveQuestionnaireAnswers = async (session, body, key) => {
    writes.push({ session, body, key });
    f.state.answered = true;
    if (writes.length === 1) throw { statusCode: 503 };
  };
  await current.continueToConfirmation();
  current.onUnload();

  const other = f.page(CHOICE_FIELD_ID);
  await other.loadForm();
  other.onUnload();
  older.onUnload();
  assert.equal(savedPreparation(f).pending.key, writes[0].key);
  assert.equal(savedPreparation(f, CHOICE_FIELD_ID).pending, null);

  const detail = f.detailPage();
  await detail.loadDetail();
  await detail.startRegistration();
  assert.deepEqual(f.navigations, [`/pages/registration/index?session_id=${TEXT_FIELD_ID}`]);
  const resumed = f.page();
  await resumed.loadForm();
  assert.equal(resumed.data.questionnaireRecoveryOnly, true);
  await resumed.continueToConfirmation();
  assert.deepEqual(writes[1], writes[0]);
  assert.equal(savedPreparation(f).pending, null);
  assert.equal(f.navigations.length, 1);
});

test("opening a removed questionnaire from confirmation shows the current readiness", async (t) => {
  const f = fixture(t, { complete: true });
  const page = f.page();
  page._forceQuestionnaireEdit = true;
  await page.loadForm();
  assert.equal(page.data.questionnaireRemoved, true);
  assert.equal(page.data.showQuestionnaire, false);
  assert.equal(page.data.showContact, false);
  assert.equal(page.data.questionnaireRecoveryOnly, false);
});

test("returning to an open confirmation cannot skip an unresolved questionnaire edit", async (t) => {
  const f = await pendingAnswerFixture(t);
  f.q.questionnaire_version_id = f.requests[0].body.questionnaire_version_id;
  f.state.answered = true;
  const confirmation = createRegistrationConfirmPageDefinition(f.api);
  confirmation.setData = (changes) => {
    confirmation.data = { ...confirmation.data, ...changes };
  };
  confirmation._active = true;
  confirmation._sessionId = TEXT_FIELD_ID;
  confirmation._binding = f.app.getXiangwanAuthBinding();
  confirmation._draft = {
    sessionId: TEXT_FIELD_ID,
    payload: {
      instance_publication_version: 1,
      price_cents: 0,
      questionnaire_version_id: f.q.questionnaire_version_id,
    },
    presentation: {},
    idempotencyKey: f.api.newIdempotencyKey(),
  };
  f.app.setRegistrationDraft(confirmation._draft);
  let writes = 0;
  f.api.createRegistration = async () => {
    writes++;
  };
  await confirmation.refreshPreparation();
  assert.equal(confirmation.data.conflictAction, "refresh_form");
  assert.match(confirmation.data.submitMessage, /上次问卷提交还未确认/);
  assert.equal(confirmation.data.quote, null);
  await confirmation.submitRegistration();
  assert.equal(writes, 0);
  assert.equal(savedPreparation(f).pending.key, f.requests[0].key);
});

test("pull-to-refresh invalidates a stale preparation without permanently locking registration", async (t) => {
  const f = fixture(t, { complete: true });
  const detail = f.detailPage();
  await detail.loadDetail();
  const readContact = f.api.getRegistrationContact;
  let notifyReading, releaseContact;
  const reading = new Promise((resolve) => {
    notifyReading = resolve;
  });
  const paused = new Promise((resolve) => {
    releaseContact = resolve;
  });
  f.api.getRegistrationContact = async () => {
    notifyReading();
    await paused;
    return readContact();
  };
  const pending = detail.startRegistration();
  await reading;
  assert.equal(detail.data.registrationStarting, true);
  await detail.onPullDownRefresh();
  releaseContact();
  await pending;
  assert.equal(f.navigations.length, 0);
  assert.equal(detail.data.registrationStarting, false);
  await detail.startRegistration();
  assert.match(f.navigations[0], /registration-confirm/);
});

test("a disabled questionnaire still reconciles its original unknown answer before continuing", async (t) => {
  const f = await pendingAnswerFixture(t);
  f.api.getSessionQuestionnaire = async () => null;
  const p = f.page();
  await p.loadForm();
  assert.equal(p.data.questionnaireRecoveryOnly, true);
  await p.continueToConfirmation();
  assert.deepEqual(f.requests[1], f.requests[0]);
  assert.equal(p.data.showQuestionnaire, false);
  assert.equal(p._questionnairePending, null);
  assert.equal(f.navigations.length, 0);
  await p.continueToConfirmation();
  assert.equal(f.navigations.length, 1);
});

test("uncertain reconciliation survives another reentry with exact old version and body", async (t) => {
  const f = await pendingAnswerFixture(t);
  f.replay = async () => {
    throw { statusCode: 503 };
  };
  const p = f.page();
  await p.loadForm();
  await p.continueToConfirmation();
  assert.deepEqual(f.requests[1], f.requests[0]);
  assert.equal(p.data.preparationLocked, true);
  assert.ok(p.data.formError);
  p.onHide();
  p.onUnload();
  const again = f.page();
  await again.loadForm();
  assert.equal(again.data.questionnaireRecoveryOnly, true);
  assert.equal(again._questionnairePending.key, f.requests[0].key);
  assert.deepEqual(again._questionnairePending.body, f.requests[0].body);
  assert.equal(f.navigations.length, 0);
});

test("a definitive old-answer rejection unlocks current review without automatically saving it", async (t) => {
  const f = await pendingAnswerFixture(t);
  f.replay = async () => {
    throw { statusCode: 409 };
  };
  const p = f.page();
  await p.loadForm();
  await p.continueToConfirmation();
  assert.deepEqual(f.requests[1], f.requests[0]);
  assert.equal(f.requests.length, 2);
  assert.equal(p._questionnairePending, null);
  assert.equal(p.data.preparationLocked, false);
  assert.equal(p.data.showQuestionnaire, true);
  assert.equal(f.navigations.length, 0);
});

for (const statusCode of [401, 403, 408, 429]) {
  test(`answer reconciliation ${statusCode} cannot settle an earlier unknown write`, async (t) => {
    const f = await pendingAnswerFixture(t);
    f.replay = async () => {
      throw { statusCode };
    };
    const p = f.page();
    await p.loadForm();
    await p.continueToConfirmation();
    assert.deepEqual(f.requests[1], f.requests[0]);
    assert.equal(p.data.preparationLocked, true);
    assert.equal(p._questionnairePending.key, f.requests[0].key);
    assert.equal(savedPreparation(f).pending.key, f.requests[0].key);
    assert.equal(f.navigations.length, 0);
  });
}

test("corrupt owned answer recovery stays blocked without a replacement write", async (t) => {
  const f = await pendingAnswerFixture(t);
  savedPreparation(f).pending.key = "corrupt-operation";
  const p = f.page();
  await p.loadForm();
  await p.continueToConfirmation();
  assert.match(p.data.errorMessage, /提交记录/);
  assert.equal(p._context, null);
  assert.equal(f.requests.length, 1);
  assert.equal(savedPreparation(f).pending.key, "corrupt-operation");
});

test("an account switch during old-answer reconciliation clears all retained page input", async (t) => {
  const f = await pendingAnswerFixture(t);
  let release;
  f.replay = () =>
    new Promise((resolve) => {
      release = resolve;
    });
  const p = f.page();
  await p.loadForm();
  const pending = p.continueToConfirmation();
  await new Promise(setImmediate);
  f.app.globalData.principalId = Q;
  release({ saved: true });
  await pending;
  assert.equal(p._questionnairePending, null);
  assert.equal(p.data.fields.length, 0);
  assert.equal(p.data.continuing, false);
  assert.equal(p.data.preparationLocked, false);
  assert.equal(f.navigations.length, 0);
});
