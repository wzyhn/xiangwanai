"use strict";

const {
  loadPreparation,
  saveContact,
  assertBinding,
  ownedPreparationInput,
} = require("../../features/registration/preparation");
const {
  buildRegistrationDraft,
  normalizePhoneE164,
  contactCollectionPolicyBlockMessage,
  findManualContactPolicy,
  findPublishedPolicyVersion,
  questionnaireFieldsForView,
} = require("../../features/registration/model");
const { canonicalUUID, xiangwanApi } = require("../../services/xiangwan-api");
const { getUserMessage } = require("../../utils/errors");

function resolveApp() {
  if (typeof getApp !== "function") return null;
  try {
    return getApp();
  } catch (_error) {
    return null;
  }
}

function readPrincipalId(app) {
  return String((app && app.globalData && app.globalData.principalId) || "")
    .trim()
    .toLowerCase();
}

function readAuthBinding(app) {
  if (app && typeof app.getXiangwanAuthBinding === "function") {
    const binding = app.getXiangwanAuthBinding();
    return {
      principalId: String((binding && binding.principalId) || "")
        .trim()
        .toLowerCase(),
      generation: Number(binding && binding.generation),
    };
  }
  return { principalId: readPrincipalId(app), generation: 0 };
}

function sameAuthBinding(app, expected) {
  if (!expected) return true;
  const current = readAuthBinding(app);
  if (expected.principalId && current.principalId !== expected.principalId) return false;
  return !expected.generation || current.generation === expected.generation;
}

function readRegistrationContactDefaults(app) {
  if (!app || typeof app.getRegistrationContactDefaults !== "function") return null;
  try {
    const value = app.getRegistrationContactDefaults();
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const contactName = String(value.contactName || "").trim();
    const contactPhone = normalizePhoneE164(value.contactPhone);
    if (!contactName || !contactPhone) return null;
    return { contactName, contactPhone };
  } catch (_error) {
    return null;
  }
}

function registrationPolicyBlockMessage(policies) {
  return contactCollectionPolicyBlockMessage(
    policies,
    typeof wx !== "undefined" && typeof wx.openPrivacyContract === "function",
  );
}

function policyVersionsRequireAcknowledgementReset(preserveInput, previousPolicies, nextPolicies) {
  if (!preserveInput) return false;
  return ["privacy", "manual_contact"].some(
    (kind) =>
      findPublishedPolicyVersion(previousPolicies, kind) !==
      findPublishedPolicyVersion(nextPolicies, kind),
  );
}

function sameRegistrationPayload(left, right) {
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
  try {
    return JSON.stringify(left) === JSON.stringify(right);
  } catch (_error) {
    return false;
  }
}

function pendingQuestionnaireSubmission(value) {
  if (value === null || value === undefined) return null;
  try {
    const key = canonicalUUID(value.key, "问卷保存操作");
    const version = canonicalUUID(value.body.questionnaire_version_id, "问卷版本");
    if (
      key !== value.key ||
      key[14] !== "4" ||
      version !== value.body.questionnaire_version_id ||
      !Array.isArray(value.body.answers)
    )
      throw new Error();
    return value;
  } catch (_) {
    throw new Error("上次问卷提交记录暂无法读取，请返回活动详情核对后重试");
  }
}

function definitiveAnswerRejection(status) {
  return status >= 400 && status < 500 && ![401, 403, 408, 429].includes(status);
}

function reusableDraftForSession(app, sessionId) {
  if (!app || typeof app.getRegistrationDraft !== "function") return null;
  const draft = app.getRegistrationDraft();
  try {
    if (!draft || canonicalUUID(draft.sessionId, "活动场次") !== sessionId) return null;
    const operationKey = canonicalUUID(draft.idempotencyKey, "报名操作");
    if (operationKey[14] !== "4") return null;
    return draft;
  } catch (_error) {
    return null;
  }
}

function createRegistrationPageDefinition(api = xiangwanApi) {
  return {
    data: {
      showContact: true,
      showQuestionnaire: false,
      questionnaireRemoved: false,
      preparationLocked: false,
      questionnaireRecoveryOnly: false,
      needsReload: false,
      loading: true,
      questionnaireLoading: false,
      prefillNotice: "",
      blockedMessage: "",
      errorMessage: "",
      formError: "",
      detail: null,
      fields: [],
      privacyPurpose: "",
      privacyPolicyVersion: "",
      contactPolicyVersion: "",
      contactPolicyText: "",
      contactName: "",
      contactPhone: "",
      contactNameError: "",
      contactPhoneError: "",
      contactAcknowledgementError: "",
      profileNickname: "",
      profileAvatarUrl: "",
      profileAvatarInitial: "享",
      contactAcknowledged: false,
      contactAcknowledgementOptions: [
        { value: "acknowledged", label: "我已查看并知悉隐私与联系人政策" },
      ],
      choiceKeys: { value: "code", label: "label" },
      textareaAutosize: { minHeight: 110, maxHeight: 240 },
      formNotice: "",
      continuing: false,
    },

    onLoad(options = {}) {
      this._forceQuestionnaireEdit = options.edit_questionnaire === "1";
      this._contactOnly = options.edit_contact === "1";
      this._returnToConfirmation = options.return_confirmation === "1";
      this._active = true;
      this._loadGeneration = Number(this._loadGeneration || 0) + 1;
      this._answers = Object.create(null);
      this._questionnairePending = null;
      this._contactNameEdited = false;
      this._contactPhoneEdited = false;
      this._contactNameAutoPrefilled = false;
      this._contactPhoneAutoPrefilled = false;
      try {
        this._sessionId = canonicalUUID(options.session_id, "活动场次");
      } catch (error) {
        this.setData({ loading: false, errorMessage: getUserMessage(error, "活动链接无效") });
        return;
      }
      void this.loadForm();
    },

    onShow() {
      this._preparationTransferred = false;
      const app = resolveApp();
      if (this._authBinding && !sameAuthBinding(app, this._authBinding)) {
        this.scrubForAuthChange();
        return;
      }
      if (
        this._sessionId &&
        app &&
        typeof app.consumeRegistrationConflict === "function" &&
        app.consumeRegistrationConflict(this._sessionId)
      ) {
        if (typeof app.clearRegistrationDraft === "function") app.clearRegistrationDraft();
        void this.loadForm(true);
      }
    },

    onHide() {
      this.rememberPreparationInput();
    },
    onUnload() {
      this.rememberPreparationInput();
      this._active = false;
      this._loadGeneration = Number(this._loadGeneration || 0) + 1;
    },

    scrubForAuthChange() {
      this._loadGeneration = Number(this._loadGeneration || 0) + 1;
      this._authBinding = null;
      this._context = null;
      this._answers = Object.create(null);
      this._questionnairePending = null;
      this._contactNameEdited = false;
      this._contactPhoneEdited = false;
      this._contactNameAutoPrefilled = false;
      this._contactPhoneAutoPrefilled = false;
      this.setData({
        loading: false,
        questionnaireLoading: false,
        detail: null,
        fields: [],
        contactName: "",
        contactPhone: "",
        contactAcknowledged: false,
        profileNickname: "",
        profileAvatarUrl: "",
        profileAvatarInitial: "享",
        errorMessage: "登录状态已变化，请重新加载报名信息",
        formError: "",
        formNotice: "",
        continuing: false,
        preparationLocked: false,
        questionnaireRecoveryOnly: false,
      });
    },

    async loadForm(preserveInput = false) {
      if (this._context && this._questionnairePending) this.rememberPreparationInput();
      const version = Number(this._loadGeneration || 0) + 1;
      this._loadGeneration = version;
      const current = () => this._active && version === this._loadGeneration;
      const prior = this._context;
      const priorAnswers = this._answers;
      this.setData({
        loading: true,
        errorMessage: "",
        blockedMessage: "",
        formError: "",
        needsReload: false,
      });
      try {
        const app = resolveApp();
        if (!app) throw new Error("登录服务暂不可用");
        const context = await loadPreparation(api, app, this._sessionId);
        if (!current()) return;
        this._authBinding = context.binding;
        this._context = context;
        const remembered = ownedPreparationInput(app, this._sessionId, context.binding);
        const restored =
          remembered &&
          remembered.questionnaireVersionId ===
            ((context.questionnaire && context.questionnaire.questionnaire_version_id) || "")
            ? remembered
            : null;
        const pending = pendingQuestionnaireSubmission(remembered && remembered.pending);
        const questionnaireRecoveryOnly = Boolean(
          pending &&
            (this._contactOnly ||
              !context.contactComplete ||
              (context.answered && !this._forceQuestionnaireEdit) ||
              pending.body.questionnaire_version_id !==
                ((context.questionnaire && context.questionnaire.questionnaire_version_id) || "")),
        );
        const preserve =
          preserveInput &&
          prior &&
          sameAuthBinding(app, prior.binding) &&
          prior.questionnaire &&
          context.questionnaire &&
          prior.questionnaire.questionnaire_version_id ===
            context.questionnaire.questionnaire_version_id;
        this._answers = preserve ? priorAnswers : restored ? restored.answers : context.answers;
        const contactPolicy = findManualContactPolicy(context.policies);
        const privacyVersion = findPublishedPolicyVersion(context.policies, "privacy");
        const showContact = this._contactOnly || !context.contactComplete;
        const preserveContactInput =
          showContact && preserveInput && prior && sameAuthBinding(app, prior.binding);
        const restoredContact = showContact ? remembered : null;
        const previousConsent = preserveContactInput
          ? {
              privacyVersion: this.data.privacyPolicyVersion,
              contactVersion: this.data.contactPolicyVersion,
              contactAcknowledged: this.data.contactAcknowledged,
            }
          : restoredContact;
        this._questionnairePending = pending;
        this.setData({
          detail: context.view,
          showContact,
          showQuestionnaire:
            !this._contactOnly &&
            !!context.questionnaire &&
            (!context.answered || this._forceQuestionnaireEdit === true),
          questionnaireRemoved: this._forceQuestionnaireEdit === true && !context.questionnaire,
          contactName: preserveContactInput
            ? this.data.contactName
            : restoredContact
              ? restoredContact.contactName
              : context.contact.nickname,
          contactPhone: preserveContactInput
            ? this.data.contactPhone
            : restoredContact
              ? restoredContact.contactPhone
              : context.contact.phone_e164,
          contactAcknowledged:
            context.contactComplete ||
            (previousConsent &&
              previousConsent.privacyVersion === privacyVersion &&
              previousConsent.contactVersion === contactPolicy.version &&
              previousConsent.contactAcknowledged) ||
            false,
          fields: questionnaireFieldsForView(context.questionnaire, this._answers),
          privacyPurpose: (context.questionnaire && context.questionnaire.privacy_purpose) || "",
          privacyPolicyVersion: privacyVersion,
          contactPolicyVersion: contactPolicy.version,
          contactPolicyText: contactPolicy.content,
          formNotice: questionnaireRecoveryOnly
            ? "上次提交结果还未确认，请先核对，再确认当前报名资料。"
            : preserveInput
              ? "已重新读取当前配置，请核对后保存继续"
              : "",
          preparationLocked: !!pending,
          questionnaireRecoveryOnly,
        });
        if (this._contactOnly && !context.answered && !questionnaireRecoveryOnly)
          this.setData({ blockedMessage: "问卷版本已变化，请返回确认页刷新报名资料" });
        if (typeof wx !== "undefined" && wx.setNavigationBarTitle)
          wx.setNavigationBarTitle({
            title: this._contactOnly
              ? "报名人信息"
              : this._forceQuestionnaireEdit
                ? "报名问卷"
                : "完善报名信息",
          });
      } catch (error) {
        if (current()) {
          this._context = null;
          this.setData({ errorMessage: getUserMessage(error, "报名信息读取失败，请重试") });
        }
      } finally {
        if (current()) this.setData({ loading: false });
      }
    },
    rememberPreparationInput(resolvedPending = null) {
      const app = resolveApp();
      if (
        !app ||
        !this._context ||
        this._preparationTransferred ||
        !sameAuthBinding(app, this._authBinding)
      )
        return;
      const previous = ownedPreparationInput(app, this._sessionId, this._authBinding);
      // An older page in the navigation stack can unload after a new edit.
      // Keep the frozen request until a page holding that request resolves it.
      if (
        previous?.pending != null &&
        previous.pending !== this._questionnairePending &&
        previous.pending !== resolvedPending
      )
        return;
      const q = this._context.questionnaire;
      app._registrationPreparationInputs ||= new Map();
      app._registrationPreparationInputs.set(this._sessionId, {
        sessionId: this._sessionId,
        ...this._authBinding,
        questionnaireVersionId: (q && q.questionnaire_version_id) || "",
        contactName: this.data.contactName,
        contactPhone: this.data.contactPhone,
        contactAcknowledged: this.data.contactAcknowledged,
        privacyVersion: this.data.privacyPolicyVersion,
        contactVersion: this.data.contactPolicyVersion,
        answers: { ...this._answers },
        pending: this._questionnairePending || null,
      });
    },

    updateContactName(event) {
      this._contactNameEdited = true;
      this._contactNameAutoPrefilled = false;
      this.setData({
        contactName: String(event.detail.value || ""),
        contactNameError: "",
        formError: "",
      });
    },

    updateContactPhone(event) {
      this._contactPhoneEdited = true;
      this._contactPhoneAutoPrefilled = false;
      this.setData({
        contactPhone: String(event.detail.value || ""),
        contactPhoneError: "",
        formError: "",
      });
    },

    // tdesign 的清除按钮只触发 clear 事件,不带 change;若不在此同步置空,
    // 确认页与提交体会保留清除前的旧值(与所见不一致)。
    clearContactName() {
      this._contactNameEdited = true;
      this._contactNameAutoPrefilled = false;
      this.setData({ contactName: "", contactNameError: "", formError: "" });
    },

    clearContactPhone() {
      this._contactPhoneEdited = true;
      this._contactPhoneAutoPrefilled = false;
      this.setData({ contactPhone: "", contactPhoneError: "", formError: "" });
    },

    updateContactAcknowledgement(event) {
      const values = Array.isArray(event.detail.value) ? event.detail.value : [];
      this.setData({
        contactAcknowledged: values.includes("acknowledged"),
        contactAcknowledgementError: "",
        formError: "",
      });
    },

    openPrivacyContract() {
      if (typeof wx === "undefined" || typeof wx.openPrivacyContract !== "function") {
        this.setData({ formError: "微信隐私保护指引暂不可查看，请稍后重试" });
        return;
      }
      wx.openPrivacyContract({
        success: () => {
          if (this._active) this.setData({ formError: "" });
        },
        fail: () => {
          if (this._active) {
            this.setData({ formError: "微信隐私保护指引打开失败，请稍后重试" });
          }
        },
      });
    },

    openPoliciesPage() {
      if (typeof wx !== "undefined" && typeof wx.navigateTo === "function") {
        wx.navigateTo({ url: "/pages/policies/index?section=contact" });
      }
    },

    updateTextAnswer(event) {
      const fieldId = String(event.currentTarget.dataset.fieldId || "").trim();
      if (!fieldId) return;
      const answerText = String(event.detail.value || "");
      this._answers[fieldId] = answerText;
      this.updateFieldState(fieldId, { answerText });
    },

    updateChoiceAnswer(event) {
      if (this.data.preparationLocked || this.data.continuing) return;
      const fieldId = String(event.currentTarget.dataset.fieldId || "").trim();
      if (!fieldId) return;
      const value = event.detail.value;
      const selectedValues = Array.isArray(value) ? value : value ? [value] : [];
      const field = this.data.fields.find((f) => f.field_id === fieldId);
      if (!field) return;
      this._answers[fieldId] = selectedValues.map((code) =>
        code === field.otherCode ? `${code}:${field.otherText || ""}` : code,
      );
      this.refreshAnswerField(fieldId);
    },

    updateOtherAnswer(event) {
      if (this.data.preparationLocked || this.data.continuing) return;
      const fieldId = String(event.currentTarget.dataset.fieldId || "");
      const field = this.data.fields.find((f) => f.field_id === fieldId);
      if (!field || !field.otherSelected) return;
      this._answers[fieldId] = (this._answers[fieldId] || []).map((v) =>
        v.split(":")[0] === field.otherCode
          ? `${field.otherCode}:${String(event.detail.value || "")}`
          : v,
      );
      this.refreshAnswerField(fieldId);
    },

    refreshAnswerField(fieldId) {
      const view = questionnaireFieldsForView(
        (this._context && this._context.questionnaire) || { fields: this.data.fields },
        this._answers,
      );
      this.setData({
        fields: this.data.fields.map((field) =>
          field.field_id === fieldId ? view.find((f) => f.field_id === fieldId) || field : field,
        ),
      });
    },

    updateFieldState(fieldId, nextState) {
      const selected = new Set(nextState.selectedValues || []);
      const hasSelectedValues = Object.prototype.hasOwnProperty.call(nextState, "selectedValues");
      const fields = this.data.fields.map((field) => {
        if (field.field_id !== fieldId) return field;
        return {
          ...field,
          ...(Object.prototype.hasOwnProperty.call(nextState, "answerText")
            ? { answerText: nextState.answerText }
            : {}),
          ...(hasSelectedValues
            ? {
                selectedValues: nextState.selectedValues,
                selectedValue: nextState.selectedValues[0] || "",
              }
            : {}),
          options: Array.isArray(field.options)
            ? field.options.map((option) => ({
                ...option,
                checked: selected.has(option.code),
              }))
            : [],
          error: "",
        };
      });
      this.setData({ fields, formError: "" });
    },

    async continueToConfirmation() {
      if (!this._context || this.data.continuing || this.data.needsReload) return;
      const app = resolveApp();
      if (this._authBinding && !sameAuthBinding(app, this._authBinding)) {
        this.scrubForAuthChange();
        return;
      }
      const stored = ownedPreparationInput(app, this._sessionId, this._authBinding);
      if (stored?.pending != null && stored.pending !== this._questionnairePending) {
        await this.loadForm(true);
        return;
      }
      if (this.data.questionnaireRecoveryOnly) {
        await this.reconcileQuestionnaireSubmission();
        return;
      }
      if (Array.from(String(this.data.contactName || "").trim()).length > 64) {
        this.setData({ contactNameError: "昵称最多填写64个字" });
        return;
      }
      const previousDraft = reusableDraftForSession(app, this._sessionId);
      const draftInput = {
        ...this._context,
        contactName: this.data.contactName,
        contactPhone: this.data.contactPhone,
        contactAcknowledged: this.data.contactAcknowledged,
        answers: this._answers,
      };
      let result = buildRegistrationDraft({
        ...draftInput,
        idempotencyKey: previousDraft ? previousDraft.idempotencyKey : api.newIdempotencyKey(),
      });
      if (
        result.ok &&
        previousDraft &&
        !sameRegistrationPayload(previousDraft.payload, result.value.payload)
      ) {
        result = buildRegistrationDraft({
          ...draftInput,
          idempotencyKey: api.newIdempotencyKey(),
        });
      }
      if (!result.ok) {
        const fields = this.data.fields.map((field) => ({
          ...field,
          error: result.errors[field.field_id] || "",
        }));
        const firstErrorKey = Object.keys(result.errors)[0];
        const firstError = (firstErrorKey && result.errors[firstErrorKey]) || "请检查报名信息";
        const contactSelectors = {
          contactName: "#registration-contact-name",
          contactPhone: "#registration-contact-phone",
          contactAcknowledged: "#registration-contact-consent",
        };
        const questionIndex = fields.findIndex((field) => field.field_id === firstErrorKey);
        const selector =
          contactSelectors[firstErrorKey] ||
          (questionIndex >= 0 ? `#question-field-${questionIndex}` : "");
        this.setData(
          {
            fields,
            contactNameError: result.errors.contactName || "",
            contactPhoneError: result.errors.contactPhone || "",
            contactAcknowledgementError: result.errors.contactAcknowledged || "",
            formError: firstError,
          },
          () => {
            if (
              this._active &&
              selector &&
              typeof wx !== "undefined" &&
              typeof wx.pageScrollTo === "function"
            )
              wx.pageScrollTo({ selector, offsetTop: -20, duration: 200 });
          },
        );
        return;
      }
      if (!app || typeof app.setRegistrationDraft !== "function") {
        this.setData({ formError: "报名确认页暂不可用，请稍后重试" });
        return;
      }
      this.rememberPreparationInput();
      this.setData({ continuing: true, formError: "", preparationLocked: true });
      const context = this._context;
      let submittedQuestionnaire = null;
      const assertCurrent = () => {
        if (!this._active || this._context !== context) throw new Error("请重新进入报名页");
        assertBinding(app, this._authBinding);
      };
      try {
        context.contact = await saveContact(
          api,
          app,
          context,
          result.value.payload.contact.name,
          result.value.payload.contact.phone_e164,
          assertCurrent,
        );
        assertCurrent();
        if (context.questionnaire && this.data.showQuestionnaire) {
          if (!this._questionnairePending)
            this._questionnairePending = {
              key: api.newIdempotencyKey(),
              body: {
                questionnaire_version_id: context.questionnaire.questionnaire_version_id,
                answers: result.value.payload.answers,
              },
            };
          submittedQuestionnaire = this._questionnairePending;
          this.rememberPreparationInput();
          await api.saveQuestionnaireAnswers(
            this._sessionId,
            submittedQuestionnaire.body,
            submittedQuestionnaire.key,
          );
          assertCurrent();
        }
        const fresh = await loadPreparation(api, app, this._sessionId);
        assertCurrent();
        if (
          ((fresh.questionnaire && fresh.questionnaire.questionnaire_version_id) || "") !==
            ((context.questionnaire && context.questionnaire.questionnaire_version_id) || "") ||
          !fresh.contactComplete ||
          !fresh.answered
        )
          throw Object.assign(new Error("问卷或资料已变化，请重新读取后继续"), { statusCode: 409 });
        if (submittedQuestionnaire) {
          this._questionnairePending = null;
          this.rememberPreparationInput(submittedQuestionnaire);
        }
        if (this._returnToConfirmation && previousDraft && previousDraft.payload.coupon_id) {
          result.value.payload.coupon_id = previousDraft.payload.coupon_id;
          if (!sameRegistrationPayload(previousDraft.payload, result.value.payload))
            result.value.idempotencyKey = api.newIdempotencyKey();
        }
        app.setRegistrationDraft(result.value);
        if (ownedPreparationInput(app, this._sessionId, this._authBinding)?.pending == null) {
          app._registrationPreparationInputs?.delete(this._sessionId);
          this._preparationTransferred = true;
        }
        if (app.setRegistrationContactDefaults)
          app.setRegistrationContactDefaults({
            contactName: context.contact.nickname,
            contactPhone: context.contact.phone_e164,
          });
        if (this._returnToConfirmation && wx.navigateBack) {
          wx.navigateBack({
            delta: 1,
            fail: () =>
              wx.redirectTo({
                url: `/pages/registration-confirm/index?session_id=${encodeURIComponent(this._sessionId)}`,
              }),
          });
          return;
        }
        wx.navigateTo({
          url: `/pages/registration-confirm/index?session_id=${encodeURIComponent(this._sessionId)}`,
        });
      } catch (error) {
        if (this._active && !sameAuthBinding(app, this._authBinding)) {
          this.scrubForAuthChange();
          return;
        }
        if (this._active && sameAuthBinding(app, this._authBinding)) {
          const status = Number(error && error.statusCode);
          const definitive = definitiveAnswerRejection(status);
          if (
            definitive &&
            submittedQuestionnaire &&
            this._questionnairePending === submittedQuestionnaire
          ) {
            this._questionnairePending = null;
            this.rememberPreparationInput(submittedQuestionnaire);
          }
          this.setData({
            formError: getUserMessage(error, "保存未完成，请重试后继续"),
            needsReload: status === 409,
            preparationLocked: !!this._questionnairePending,
          });
        }
      } finally {
        if (this._active)
          this.setData({ continuing: false, preparationLocked: !!this._questionnairePending });
      }
    },

    async reconcileQuestionnaireSubmission() {
      const app = resolveApp(),
        owner = this._authBinding,
        context = this._context;
      const pending = this._questionnairePending;
      if (!this._active || !context || !pending || this.data.continuing) return;
      this.setData({ continuing: true, preparationLocked: true, formError: "" });
      try {
        assertBinding(app, owner);
        await api.saveQuestionnaireAnswers(this._sessionId, pending.body, pending.key);
        assertBinding(app, owner);
        if (!this._active || this._context !== context) return;
        this._questionnairePending = null;
        this.rememberPreparationInput(pending);
        await this.loadForm();
        if (this._active && sameAuthBinding(app, owner))
          this.setData({ formNotice: "上次提交已核对，请确认当前报名信息后继续。" });
      } catch (error) {
        if (!this._active) return;
        if (!sameAuthBinding(app, owner)) {
          this.scrubForAuthChange();
          return;
        }
        if (this._context !== context) return;
        const status = Number(error && error.statusCode);
        const definitive = definitiveAnswerRejection(status);
        if (definitive) {
          this._questionnairePending = null;
          this.rememberPreparationInput(pending);
          await this.loadForm();
          if (this._active && sameAuthBinding(app, owner))
            this.setData({ formNotice: "上次请求已返回明确结果，请核对当前报名信息后继续。" });
        } else {
          this.rememberPreparationInput();
          this.setData({
            formError: `${getUserMessage(error, "暂时无法核对")}。上次提交还未确认，请稍后再核对。`,
          });
        }
      } finally {
        if (this._active && sameAuthBinding(app, owner))
          this.setData({ continuing: false, preparationLocked: !!this._questionnairePending });
      }
    },

    retry() {
      void this.loadForm(true);
    },
  };
}

if (typeof Page === "function") Page(createRegistrationPageDefinition());

module.exports = {
  createRegistrationPageDefinition,
  policyVersionsRequireAcknowledgementReset,
  registrationPolicyBlockMessage,
  readRegistrationContactDefaults,
  reusableDraftForSession,
  sameRegistrationPayload,
};
