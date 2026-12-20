"use strict";
const { showPageToast } = require("../../utils/tdesign-feedback");
const {
  readOwner: readAuthBinding,
  sameOwner: sameAuthBinding,
} = require("../../utils/owned-list");

const {
  extractAvatarUrl,
  isXiangwanProfile,
  joinAvatarUrl,
  nicknameInitial,
  projectProfileBadge,
  validateNickname,
} = require("../../features/profile/model");
const { xiangwanApi } = require("../../services/xiangwan-api");
const {
  appendProfileTag,
  buildPrivateProfileExtension,
  parseTags,
  readProfileExtension,
  profileModerationNotice,
} = require("../../features/profile/extension");
const {
  contactCollectionPolicyBlockMessage,
  findPublishedPolicyVersion,
  normalizePhoneE164,
} = require("../../features/registration/model");
const { saveContact, binding } = require("../../features/registration/preparation");
const { getUserMessage } = require("../../utils/errors");

function resolveApp() {
  if (typeof getApp !== "function") return null;
  try {
    return getApp();
  } catch (_error) {
    return null;
  }
}

function readProfile(app) {
  if (app && typeof app.getXiangwanProfile === "function") {
    return app.getXiangwanProfile();
  }
  const profile = app && app.globalData && app.globalData.profile;
  return isXiangwanProfile(profile) ? profile : null;
}

function writeProfile(app, patch) {
  const next = { ...(readProfile(app) || { nickname: "", avatarUrl: "", etag: "" }), ...patch };
  if (app && typeof app.setXiangwanProfile === "function") {
    return app.setXiangwanProfile(next) || readProfile(app);
  }
  app.globalData.profile = next;
  return app.globalData.profile;
}

function createMyProfilePageDefinition(api = xiangwanApi, timers = { setTimeout, clearTimeout }) {
  return {
    data: {
      authenticated: false,
      needsLogin: false,
      loading: true,
      avatarUrl: "",
      avatarInitial: "享",
      avatarUploading: false,
      avatarFailed: false,
      avatarChanged: false,
      nickname: "",
      nicknameError: "",
      saving: false,
      canSave: false,
      profileReady: false,
      profileReadError: "",
      profileRetrying: false,
      savedMessage: "",
      errorMessage: "",
      extensionReady: false,
      extensionLoading: false,
      extensionSaving: false,
      extensionIntroduction: "",
      extensionTagsText: "",
      extensionTags: [],
      tagDraft: "",
      tagError: "",
      extensionEdited: false,
      extensionError: "",
      extensionNotice: "",
      extensionModerationState: "",
      extensionPendingOperation: false,
      contactPhone: "",
      contactLoading: false,
      contactError: "",
      contactReady: false,
      contactEdited: false,
      contactPolicyReady: false,
      contactAcknowledged: false,
      contactAcknowledgementError: "",
      phoneError: "",
      profileSaving: false,
      saveFeedback: "",
      textareaSize: { minHeight: 100, maxHeight: 200 },
    },

    onLoad() {
      this._active = true;
      this._nicknameDirty = false;
      this._avatarChanged = false;
      this._extensionDirty = false;
    },

    onShow() {
      this.clearModerationTimer();
      this._moderationPolls = 0;
      this._active = true;
      const version = Number(this._showVersion || 0) + 1;
      this._showVersion = version;
      const app = resolveApp();
      this.setData({
        loading: true,
        profileReady: false,
        profileReadError: "",
        profileRetrying: false,
        canSave: false,
        profileSaving: false,
        errorMessage: "",
      });
      Promise.resolve((app && app.runtimeReady) || null)
        .then(() => {
          if (!this._active || version !== this._showVersion) return;
          const binding = readAuthBinding(app);
          const authenticated = Boolean(binding);
          if (this._editorBinding && !sameAuthBinding(this._editorBinding, binding)) {
            this._nicknameDirty = false;
            this._avatarChanged = false;
            this._extensionDirty = false;
            this._extensionRaw = null;
            this._savedContact = null;
            this._editedPhone = "";
            this._savedNickname = "";
            this._contactPolicies = null;
            this.setData({
              nickname: "",
              nicknameError: "",
              avatarUrl: "",
              avatarInitial: "享",
              avatarUploading: false,
              avatarFailed: false,
              avatarChanged: false,
              saving: false,
              savedMessage: "",
              extensionIntroduction: "",
              extensionTagsText: "",
              extensionTags: [],
              extensionEdited: false,
              extensionPendingOperation: false,
              tagDraft: "",
              tagError: "",
              contactPhone: "",
              contactError: "",
              contactEdited: false,
              contactAcknowledged: false,
              contactReady: false,
              contactLoading: false,
              contactPolicyReady: false,
              extensionReady: false,
              extensionLoading: false,
              extensionSaving: false,
              extensionError: "",
              extensionModerationState: "",
              extensionNotice: "",
              phoneError: "",
              contactAcknowledgementError: "",
              saveFeedback: "",
            });
          }
          this._editorBinding = binding;
          this.setData({ authenticated, needsLogin: !authenticated });
          if (!authenticated) {
            this.setData({ loading: false });
            return;
          }
          void this.loadExtension(app, version);
          void this.loadRegistrationContact(app, version);
          void this.loadContactPolicies(app, version);
          this.presentProfile(app);
          if (isXiangwanProfile(readProfile(app))) {
            this.setData({ loading: false, profileReady: true });
          }
          void this.refreshProfile(app, version, binding);
        })
        .catch((error) => {
          if (!this._active || version !== this._showVersion) return;
          this.setData({
            authenticated: false,
            needsLogin: true,
            loading: false,
            profileReady: false,
            errorMessage: getUserMessage(error, "登录状态读取失败，请稍后重试"),
          });
        });
    },

    isCurrentRead(app, version, owner) {
      if (!this._active || version !== this._showVersion) return false;
      if (sameAuthBinding(owner, readAuthBinding(app))) return true;
      // A 401 recovery can change the auth generation while these reads are
      // pending. Discard the old results and restart the editor's normal
      // read/reset path once, rather than leaving its loading gates locked.
      // onShow advances _showVersion, fencing every other old continuation.
      this.onShow();
      return false;
    },

    currentEditorOwner(app) {
      if (!this._active || this.data.loading) return null;
      const owner = this._editorBinding;
      return owner && this.isCurrentRead(app, this._showVersion, owner) ? owner : null;
    },

    presentProfile(app) {
      const badge = projectProfileBadge(readProfile(app));
      const nickname = this._nicknameDirty ? this.data.nickname : badge.nickname;
      const changes = {
        avatarUrl: badge.avatarUrl,
        avatarInitial: nicknameInitial(nickname),
        avatarFailed: false,
        avatarChanged: Boolean(this._avatarChanged),
      };
      if (!this._nicknameDirty) {
        changes.nickname = badge.nickname;
        this._savedNickname = badge.nickname;
      }
      const validation = validateNickname(nickname);
      changes.canSave = Boolean(
        validation.ok &&
          (this._avatarChanged || validation.nickname !== String(this._savedNickname || "")),
      );
      this.setData(changes);
      this.syncLeaveGuard();
    },

    async loadRegistrationContact(app, version = this._showVersion) {
      if (typeof api.getRegistrationContact !== "function") return;
      const binding = readAuthBinding(app);
      this.setData({ contactLoading: true, contactPhone: "", contactError: "" });
      try {
        const value = await api.getRegistrationContact();
        if (!this.isCurrentRead(app, version, binding)) return;
        this._savedContact = value;
        this.setData({
          contactPhone: this.data.contactEdited
            ? String(this._editedPhone || "")
            : value.phone_e164 || "",
          contactLoading: false,
          contactReady: true,
        });
      } catch (error) {
        if (this.isCurrentRead(app, version, binding))
          this.setData({
            contactLoading: false,
            contactReady: false,
            contactError: getUserMessage(error, "报名资料读取失败，请重试"),
          });
      }
    },

    async editRegistrationContact() {
      const app = resolveApp();
      const owner = this.currentEditorOwner(app);
      if (!owner || typeof app.ensureContactSetup !== "function") return;
      const version = this._showVersion;
      try {
        await app.ensureContactSetup(true);
      } catch (error) {
        if (this.isCurrentRead(app, version, owner))
          this.setData({ contactError: getUserMessage(error, "请填写报名资料后保存") });
      }
    },

    async loadContactPolicies(app, version = this._showVersion) {
      if (typeof api.getPublicPolicies !== "function") return;
      const owner = readAuthBinding(app);
      try {
        const policies = await api.getPublicPolicies();
        if (!this.isCurrentRead(app, version, owner)) return;
        const blocked = contactCollectionPolicyBlockMessage(
          policies,
          typeof wx !== "undefined" && typeof wx.openPrivacyContract === "function",
        );
        const changed =
          this._contactPolicies &&
          ["privacy", "manual_contact"].some(
            (kind) =>
              findPublishedPolicyVersion(policies, kind) !==
              findPublishedPolicyVersion(this._contactPolicies, kind),
          );
        this._contactPolicies = policies;
        this.setData({
          contactPolicyReady: !blocked,
          ...(changed ? { contactAcknowledged: false } : {}),
        });
      } catch (_error) {
        if (this.isCurrentRead(app, version, owner)) this.setData({ contactPolicyReady: false });
      }
    },

    updateContactPhone(event) {
      if (this.data.profileSaving || !this.data.contactPolicyReady || !this.data.contactReady)
        return;
      const value = String((event && event.detail && event.detail.value) || "");
      this._editedPhone = value;
      const normalized = normalizePhoneE164(value);
      const changed =
        !normalized ||
        normalized !== String((this._savedContact && this._savedContact.phone_e164) || "");
      this.clearNavigateBackTimer();
      this.setData({
        contactPhone: value,
        contactEdited: changed,
        phoneError: "",
        contactError: "",
        saveFeedback: "",
      });
      this.syncLeaveGuard();
    },

    updateContactAcknowledgement(event) {
      if (this.data.profileSaving) return;
      const values = (event && event.detail && event.detail.value) || [];
      this.setData({
        contactAcknowledged: Array.isArray(values) && values.includes("acknowledged"),
        contactAcknowledgementError: "",
      });
    },

    openPoliciesPage() {
      if (typeof wx !== "undefined" && typeof wx.navigateTo === "function")
        wx.navigateTo({ url: "/pages/policies/index?section=contact" });
    },

    async refreshProfile(app, version = this._showVersion, owner = readAuthBinding(app)) {
      if (!this.isCurrentRead(app, version, owner)) return;
      const fallback = "基本资料暂时无法读取，请重试";
      if (typeof app.refreshXiangwanProfile !== "function") {
        this.setData({ loading: false, profileReady: false, profileReadError: fallback });
        return;
      }
      try {
        await app.refreshXiangwanProfile();
        if (!this.isCurrentRead(app, version, owner)) return;
        const ready = isXiangwanProfile(readProfile(app));
        this.presentProfile(app);
        this.setData({
          loading: false,
          profileReady: ready,
          profileReadError: ready ? "" : fallback,
        });
      } catch (error) {
        if (!this.isCurrentRead(app, version, owner)) return;
        this.setData({
          loading: false,
          profileReady: false,
          profileReadError: getUserMessage(error, fallback),
        });
      }
    },

    async retryProfile() {
      if (!this.data.profileReadError || this.data.profileRetrying) return;
      const app = resolveApp();
      const owner = this.currentEditorOwner(app);
      if (!owner) return;
      const version = this._showVersion;
      this.setData({ profileRetrying: true });
      try {
        await this.refreshProfile(app, version, owner);
      } finally {
        if (this.isCurrentRead(app, version, owner)) this.setData({ profileRetrying: false });
      }
    },

    onHide() {
      this.clearModerationTimer();
      this._active = false;
      this._showVersion = Number(this._showVersion || 0) + 1;
      // The page can be retained after a background transition. Release the
      // local busy gates immediately; stale continuations remain fenced by
      // _active/_showVersion and cannot write UI state back on return.
      if (this.data.contactEdited) this._editedPhone = this.data.contactPhone;
      this.setData({
        avatarUploading: false,
        saving: false,
        extensionSaving: false,
        contactPhone: "",
        profileSaving: false,
        profileRetrying: false,
      });
      this.clearNavigateBackTimer();
    },

    onUnload() {
      this.clearModerationTimer();
      this._active = false;
      this._showVersion = Number(this._showVersion || 0) + 1;
      this.clearNavigateBackTimer();
    },

    async loadExtension(app, expectedVersion = this._showVersion, moderationRefresh = false) {
      if (!api || typeof api.getMyProfile !== "function") return;
      this.clearModerationTimer();
      const binding = readAuthBinding(app);
      const isCurrent = () => this.isCurrentRead(app, expectedVersion, binding);
      this.setData({ extensionLoading: true, extensionError: "" });
      try {
        const raw = await api.getMyProfile();
        if (!isCurrent()) return;
        const extension = readProfileExtension(raw);
        if (!extension) throw new Error("invalid profile extension");
        this._extensionRaw = raw;
        const display = extension.pending || extension.profile;
        const changes = {
          extensionReady: true,
          extensionPendingOperation: Boolean(
            app &&
              typeof app.getProfileExtensionOperation === "function" &&
              app.getProfileExtensionOperation(),
          ),
          extensionModerationState: extension.pending ? extension.pending.moderation_state : "",
          extensionNotice: profileModerationNotice(extension.pending),
        };
        if (!this._extensionDirty) {
          changes.extensionIntroduction = display.introduction;
          changes.extensionTagsText = display.tags.join("，");
          changes.extensionTags = display.tags;
        }
        this.setData(changes);
        this.syncLeaveGuard();
        this.scheduleModerationRefresh(app, expectedVersion);
      } catch (error) {
        if (isCurrent()) {
          const status = Number(error?.statusCode) || 0;
          const retry =
            moderationRefresh &&
            this.data.extensionReady &&
            (status === 0 || status === 408 || status === 429 || status >= 500);
          this.setData({
            extensionReady: retry,
            extensionError: retry
              ? "暂时无法更新审核结果，可稍后重新读取"
              : getUserMessage(error, "标签和简介暂不可读取，请稍后重试"),
          });
          if (retry) this.scheduleModerationRefresh(app, expectedVersion);
        }
      } finally {
        if (isCurrent()) this.setData({ extensionLoading: false });
      }
    },

    retryExtension() {
      const app = resolveApp();
      if (
        !this._active ||
        this.data.extensionLoading ||
        this.data.profileSaving ||
        this.data.extensionSaving ||
        !this.currentEditorOwner(app)
      )
        return;
      this._moderationPolls = 0;
      return this.loadExtension(app);
    },

    clearModerationTimer() {
      if (this._moderationTimer != null) timers.clearTimeout(this._moderationTimer);
      this._moderationTimer = null;
    },

    scheduleModerationRefresh(app, version) {
      this.clearModerationTimer();
      const owner = readAuthBinding(app);
      const state = this.data.extensionModerationState;
      if (
        !this._active ||
        !state ||
        state === "manual_required" ||
        (this._moderationPolls || 0) >= 12
      )
        return;
      this._moderationTimer = timers.setTimeout(() => {
        this._moderationTimer = null;
        if (
          !this._active ||
          version !== this._showVersion ||
          !sameAuthBinding(owner, readAuthBinding(app))
        )
          return;
        this._moderationPolls = (this._moderationPolls || 0) + 1;
        if (this.data.profileSaving || this.data.extensionSaving || this.data.extensionLoading) {
          this.scheduleModerationRefresh(app, version);
          return;
        }
        void this.loadExtension(app, version, true);
      }, 10000);
      if (this._moderationTimer && typeof this._moderationTimer.unref === "function")
        this._moderationTimer.unref();
    },

    resubmitExtension() {
      if (
        this.data.extensionModerationState !== "manual_required" ||
        this.data.profileSaving ||
        this.data.extensionLoading ||
        this.data.extensionSaving
      )
        return;
      this._moderationPolls = 0;
      return this.saveExtension();
    },

    onExtensionIntroductionInput(event) {
      if (this.data.profileSaving) return;
      this._extensionDirty = true;
      this.clearNavigateBackTimer();
      this.setData({
        extensionIntroduction: String((event && event.detail && event.detail.value) || ""),
        extensionError: "",
        extensionEdited: true,
        saveFeedback: "",
      });
      this.syncLeaveGuard();
    },

    onExtensionTagsInput(event) {
      if (this.data.profileSaving) return;
      this._extensionDirty = true;
      this.clearNavigateBackTimer();
      this.setData({
        extensionTagsText: String((event && event.detail && event.detail.value) || ""),
        extensionTags: parseTags((event && event.detail && event.detail.value) || "") || [],
        extensionEdited: true,
        extensionError: "",
        saveFeedback: "",
      });
      this.syncLeaveGuard();
    },

    updateTagDraft(event) {
      if (!this.data.profileSaving) {
        this.setData({
          tagDraft: String((event.detail && event.detail.value) || ""),
          tagError: "",
        });
        this.syncLeaveGuard();
      }
    },

    addTag() {
      if (this.data.profileSaving || !this.data.extensionReady || this.data.extensionLoading)
        return;
      const result = appendProfileTag(this.data.extensionTagsText, this.data.tagDraft);
      if (!result.ok) return this.setData({ tagError: result.message });
      this.onExtensionTagsInput({ detail: { value: result.value } });
      this.setData({ tagDraft: "", tagError: "" });
    },

    removeTag(event) {
      if (this.data.profileSaving || !this.data.extensionReady || this.data.extensionLoading)
        return;
      const tags = [...this.data.extensionTags];
      const index = Number(event.currentTarget.dataset.index);
      if (!Number.isSafeInteger(index) || index < 0 || index >= tags.length) return;
      tags.splice(index, 1);
      this.onExtensionTagsInput({ detail: { value: tags.join("，") } });
      this.setData({ tagError: "" });
    },

    restoreExtensionOperation() {
      const app = resolveApp();
      if (!this.currentEditorOwner(app)) return;
      const operation =
        typeof app.getProfileExtensionOperation === "function"
          ? app.getProfileExtensionOperation()
          : null;
      if (!operation || !operation.payload) return;
      this._extensionDirty = true;
      this.setData({
        extensionIntroduction: String(operation.payload.introduction || ""),
        extensionTagsText: Array.isArray(operation.payload.tags)
          ? operation.payload.tags.join("，")
          : "",
        extensionError: "",
        extensionPendingOperation: true,
        extensionTags: Array.isArray(operation.payload.tags) ? operation.payload.tags : [],
        extensionEdited: true,
      });
      this.syncLeaveGuard();
    },

    async saveExtension() {
      if (
        !this.data.extensionReady ||
        this.data.extensionSaving ||
        this.data.saving ||
        this.data.avatarUploading
      )
        return;
      const app = resolveApp();
      const binding = this.currentEditorOwner(app);
      if (!binding) return;
      if (typeof app.getProfileExtensionOperation !== "function") {
        this.setData({ extensionError: "登录状态已变化，请重新登录" });
        return;
      }
      const version = Number(this._showVersion || 0);
      const isCurrent = () => this.isCurrentRead(app, version, binding);
      const fingerprint = JSON.stringify([
        this.data.extensionIntroduction,
        this.data.extensionTagsText,
      ]);
      this.setData({ extensionSaving: true, extensionError: "", extensionNotice: "" });
      try {
        let operation = app.getProfileExtensionOperation();
        if (operation && operation.fingerprint !== fingerprint) {
          this.setData({ extensionError: "上次提交结果待确认，请恢复原内容并重试" });
          return;
        }
        if (!operation) {
          const latest = await api.getMyProfile();
          if (!isCurrent()) return;
          const candidate = buildPrivateProfileExtension(
            latest,
            this.data.extensionIntroduction,
            this.data.extensionTagsText,
          );
          if (!candidate.ok) {
            this.setData({ extensionError: candidate.message });
            return;
          }
          if (candidate.unchanged) {
            this._extensionDirty = false;
            this.setData({
              extensionEdited: false,
              extensionModerationState: readProfileExtension(latest).pending
                ? readProfileExtension(latest).pending.moderation_state
                : "",
              extensionNotice: profileModerationNotice(readProfileExtension(latest).pending),
            });
            this.syncLeaveGuard();
            return true;
          }
          operation = app.setProfileExtensionOperation({
            key: api.newIdempotencyKey(),
            fingerprint,
            payload: candidate.payload,
          });
          if (!operation) {
            this.setData({ extensionError: "资料提交暂不可用，请稍后重试" });
            return;
          }
          this.setData({ extensionPendingOperation: true });
        }
        if (!isCurrent()) return;
        const receipt = await api.updateProfileExtension(operation.payload, operation.key);
        if (!isCurrent()) return;
        app.clearProfileExtensionOperation();
        this._moderationPolls = 0;
        this._extensionDirty = false;
        this.setData({
          extensionEdited: false,
          extensionPendingOperation: false,
          extensionNotice:
            receipt.moderation_status === "pending_review"
              ? "资料已提交审核，审核通过后更新"
              : "资料已保存",
        });
        await this.loadExtension(app, version);
        if (!isCurrent()) return;
        this.syncLeaveGuard();
        return true;
      } catch (error) {
        if (isCurrent())
          this.setData({ extensionError: getUserMessage(error, "资料提交失败，请使用原内容重试") });
      } finally {
        if (isCurrent()) this.setData({ extensionSaving: false });
      }
    },

    syncLeaveGuard() {
      if (!this._active || typeof wx === "undefined") return;
      const dirty = Boolean(
        this.data.contactEdited ||
          this.data.extensionEdited ||
          this.data.extensionPendingOperation ||
          this.data.tagDraft ||
          (this._nicknameDirty && this.data.nickname.trim() !== String(this._savedNickname || "")),
      );
      if (dirty === this._leaveGuardEnabled) return;
      const method = dirty ? wx.enableAlertBeforeUnload : wx.disableAlertBeforeUnload;
      if (typeof method !== "function") return;
      try {
        method.call(wx, { message: "内容尚未保存，离开后需要重新填写", fail() {} });
        this._leaveGuardEnabled = dirty;
      } catch (_error) {
        // Older hosts can still edit and save; the optional native leave guard
        // must never prevent the actual form operation.
      }
    },

    async saveEditedContact(app, version, owner) {
      const isCurrent = () => this.isCurrentRead(app, version, owner);
      try {
        const policies = await api.getPublicPolicies();
        if (!isCurrent()) return false;
        const blocked = contactCollectionPolicyBlockMessage(
          policies,
          typeof wx !== "undefined" && typeof wx.openPrivacyContract === "function",
        );
        const changed = ["privacy", "manual_contact"].some(
          (kind) =>
            findPublishedPolicyVersion(policies, kind) !==
            findPublishedPolicyVersion(this._contactPolicies, kind),
        );
        if (blocked || changed) {
          this._contactPolicies = policies;
          this.setData({
            contactPolicyReady: !blocked,
            contactAcknowledged: false,
            contactAcknowledgementError: blocked || "政策已更新，请重新查看并确认后保存",
          });
          return false;
        }
        const latestContact = await api.getRegistrationContact();
        if (!isCurrent()) return false;
        const targetAlreadySaved =
          latestContact.configured &&
          latestContact.nickname === this.data.nickname.trim() &&
          latestContact.phone_e164 === normalizePhoneE164(this.data.contactPhone);
        if (
          this._savedContact &&
          (this._savedContact.version !== latestContact.version ||
            this._savedContact.nickname !== latestContact.nickname) &&
          !targetAlreadySaved
        ) {
          this._savedContact = latestContact;
          this.setData({ contactError: "报名资料已在其他页面更新，请核对当前输入后再次保存" });
          return false;
        }
        this._savedContact = latestContact;
        const assertCurrent = () => {
          if (!isCurrent()) throw new Error("资料编辑状态已变化，请重新进入");
        };
        const saved = await saveContact(
          api,
          app,
          { contact: latestContact, policies, binding: binding(app) },
          this.data.nickname,
          this.data.contactPhone,
          assertCurrent,
        );
        if (!isCurrent()) return false;
        if (typeof app.markXiangwanProfileMutation === "function")
          app.markXiangwanProfileMutation();
        writeProfile(app, { nickname: saved.nickname, etag: saved.principal_profile_etag });
        this._savedContact = saved;
        this._savedNickname = saved.nickname;
        this._nicknameDirty = false;
        this._avatarChanged = false;
        this._editedPhone = "";
        this.setData({
          nickname: saved.nickname,
          contactPhone: saved.phone_e164,
          contactEdited: false,
          canSave: false,
          avatarChanged: false,
          phoneError: "",
          contactError: "",
        });
        this.syncLeaveGuard();
        return true;
      } catch (error) {
        if (isCurrent()) {
          if (Number(error && error.statusCode) === 409) {
            try {
              const latest = await api.getRegistrationContact();
              if (isCurrent()) this._savedContact = latest;
            } catch (_error) {
              /* Keep the draft and retry the authoritative read on the next save. */
            }
          }
          if (isCurrent())
            this.setData({ contactError: getUserMessage(error, "手机号保存失败，请核对后重试") });
        }
        return false;
      }
    },

    async saveProfile() {
      if (
        this.data.profileSaving ||
        this.data.saving ||
        this.data.extensionSaving ||
        this.data.avatarUploading
      )
        return;
      const app = resolveApp();
      const owner = this.currentEditorOwner(app);
      if (!owner) return;
      if (this.data.tagDraft.trim()) {
        this.addTag();
        if (this.data.tagError) return;
      }
      const nickname = validateNickname(this.data.nickname);
      if (!nickname.ok) return this.setData({ nicknameError: nickname.message });
      if (!this.data.profileReady) return;
      if (this.data.contactEdited) {
        const phoneError = normalizePhoneE164(this.data.contactPhone) ? "" : "请填写正确的手机号";
        const acknowledgementError = this.data.contactAcknowledged
          ? ""
          : "请先查看并确认手机号用途";
        this.setData({ phoneError, contactAcknowledgementError: acknowledgementError });
        if (phoneError || acknowledgementError) return;
        if (!this.data.contactReady || !this.data.contactPolicyReady)
          return this.setData({ contactError: "手机号修改暂不可用，请重新读取资料和当前政策" });
      }
      const needsExtension = this.data.extensionEdited || this.data.extensionPendingOperation;
      if (needsExtension) {
        const candidate = buildPrivateProfileExtension(
          this._extensionRaw,
          this.data.extensionIntroduction,
          this.data.extensionTagsText,
        );
        if (!this.data.extensionReady || !candidate.ok) {
          this.setData({ extensionError: candidate.message || "标签和简介暂不可读取，请重试" });
          return;
        }
      }
      const version = this._showVersion;
      const isCurrent = () => this.isCurrentRead(app, version, owner);
      const needsBasics = this.data.canSave || this.data.contactEdited;
      this.clearNavigateBackTimer();
      this.setData({ profileSaving: true, saveFeedback: "", errorMessage: "" });
      try {
        if (this.data.contactEdited) {
          if (!(await this.saveEditedContact(app, version, owner))) return;
        } else if (this.data.canSave) {
          if (!(await this.saveNickname({ stayOnPage: true }))) return;
        }
        if (!isCurrent()) return;
        if (needsExtension && !(await this.saveExtension())) {
          if (isCurrent())
            this.setData({
              saveFeedback: needsBasics
                ? "基础资料已保存，标签与简介尚未完成，请重试。"
                : "标签与简介尚未保存，请核对提示后重试。",
            });
          return;
        }
        if (!isCurrent()) return;
        this.setData({ savedMessage: "修改已保存", saveFeedback: "" });
        this.syncLeaveGuard();
        showPageToast(this, { title: "修改已保存", icon: "success", duration: 1000 });
      } finally {
        if (isCurrent()) this.setData({ profileSaving: false });
      }
    },

    clearNavigateBackTimer() {
      if (this._navigateBackTimer) {
        clearTimeout(this._navigateBackTimer);
        this._navigateBackTimer = null;
      }
    },

    goBack() {
      if (typeof wx === "undefined" || typeof wx.navigateBack !== "function") return;
      wx.navigateBack({
        delta: 1,
        fail() {
          if (typeof wx.switchTab === "function") wx.switchTab({ url: "/pages/my/index" });
        },
      });
    },

    onNicknameInput(event) {
      if (this.data.profileSaving) return;
      this.clearNavigateBackTimer();
      this._nicknameDirty = true;
      const nickname = String((event && event.detail && event.detail.value) || "");
      const validation = validateNickname(nickname);
      this.setData({
        nickname,
        nicknameError: "",
        avatarInitial: nicknameInitial(nickname),
        canSave:
          validation.ok &&
          (this._avatarChanged || validation.nickname !== String(this._savedNickname || "")),
        savedMessage: "",
        saveFeedback: "",
      });
      this.syncLeaveGuard();
    },

    async onChooseAvatar(event) {
      const filePath = String((event && event.detail && event.detail.avatarUrl) || "").trim();
      if (!filePath || this.data.avatarUploading || this.data.saving || this.data.profileSaving)
        return;
      const version = Number(this._showVersion || 0);
      const app = resolveApp();
      const binding = this.currentEditorOwner(app);
      if (!binding) return;
      const isCurrent = () => this.isCurrentRead(app, version, binding);
      this.setData({ avatarUploading: true, errorMessage: "", savedMessage: "" });
      try {
        // Lock before the asynchronous size preflight so a second chooser
        // callback cannot start a competing immutable upload.
        const tooLarge = await this.avatarFileTooLarge(filePath);
        if (!isCurrent()) return;
        if (tooLarge) {
          showPageToast(this, { title: "图片不能超过 1MB，请换一张", icon: "none" });
          return;
        }
        if (typeof app.markXiangwanProfileMutation === "function") {
          app.markXiangwanProfileMutation();
        }
        const result = await api.uploadAvatar(filePath);
        const avatarUrl = joinAvatarUrl(
          app.globalData && app.globalData.apiBaseUrl,
          extractAvatarUrl(result),
        );
        if (!avatarUrl) throw new Error("avatar url missing");
        const current = isCurrent();
        if (!current && !sameAuthBinding(binding, readAuthBinding(app))) return;
        // Invalidate reads started while the upload was in flight as well as
        // reads started before it. Cache belongs to this captured account.
        if (typeof app.markXiangwanProfileMutation === "function")
          app.markXiangwanProfileMutation();
        writeProfile(app, { avatarUrl });
        this._avatarChanged = true;
        if (current)
          this.setData({
            avatarUrl,
            avatarFailed: false,
            avatarChanged: true,
            canSave: validateNickname(this.data.nickname).ok,
            savedMessage: "头像已更新，请点击完成",
          });
      } catch (_error) {
        if (isCurrent()) {
          showPageToast(this, { title: "头像上传失败，请稍后重试", icon: "none" });
        }
      } finally {
        if (isCurrent()) this.setData({ avatarUploading: false });
      }
    },

    avatarFileTooLarge(filePath) {
      return new Promise((resolve) => {
        if (typeof wx === "undefined") return resolve(false);
        const done = (size) => resolve(Number(size) > 1048576);
        const manager =
          typeof wx.getFileSystemManager === "function" ? wx.getFileSystemManager() : null;
        if (manager && typeof manager.getFileInfo === "function") {
          manager.getFileInfo({
            filePath,
            success: (res) => done(res && res.size),
            fail: () => resolve(false),
          });
          return;
        }
        if (typeof wx.getFileInfo === "function") {
          wx.getFileInfo({
            filePath,
            success: (res) => done(res && res.size),
            fail: () => resolve(false),
          });
          return;
        }
        resolve(false);
      });
    },

    onAvatarError(event) {
      if (!this.data.avatarUrl) return;
      const failedUrl =
        event &&
        event.currentTarget &&
        event.currentTarget.dataset &&
        event.currentTarget.dataset.url;
      if (failedUrl && failedUrl !== this.data.avatarUrl) return;
      this.setData({ avatarFailed: true });
    },

    retryAvatar() {
      if (this.data.avatarUploading || this.data.saving) return;
      const app = resolveApp();
      const owner = this.currentEditorOwner(app);
      if (!owner) return;
      this.setData({ avatarFailed: false });
      void this.refreshProfile(app, this._showVersion, owner);
    },

    async saveNickname(options = {}) {
      const stayOnPage = options.stayOnPage === true;
      if (this.data.saving || this.data.avatarUploading) return;
      const app = resolveApp();
      const binding = this.currentEditorOwner(app);
      if (!binding) return;
      const validation = validateNickname(this.data.nickname);
      if (!validation.ok) {
        this.setData({ nicknameError: validation.message });
        return;
      }
      if (!this.data.profileReady || !this.data.canSave) return;
      if (validation.nickname === String(this._savedNickname || "") && this._avatarChanged) {
        this._avatarChanged = false;
        this.setData({ avatarChanged: false, canSave: false, savedMessage: "资料已保存" });
        this.syncLeaveGuard();
        if (!stayOnPage && typeof wx !== "undefined" && typeof wx.navigateBack === "function")
          wx.navigateBack({ delta: 1 });
        return true;
      }
      const version = Number(this._showVersion || 0);
      const isCurrent = () => this.isCurrentRead(app, version, binding);
      this.setData({ saving: true, nicknameError: "", errorMessage: "", savedMessage: "" });
      try {
        if (typeof app.markXiangwanProfileMutation === "function") {
          app.markXiangwanProfileMutation();
        }
        let currentProfile = readProfile(app) || { nickname: "", avatarUrl: "", etag: "" };
        // Nickname/avatar writes share the Principal profile etag. Refresh
        // immediately before PATCH so a profile read started during login or
        // a prior avatar update cannot submit an obsolete compare-and-swap
        // value and surface an avoidable 409.
        if (typeof app.refreshXiangwanProfile === "function") {
          const latestProfile = await app.refreshXiangwanProfile();
          if (isXiangwanProfile(latestProfile)) currentProfile = latestProfile;
        }
        if (!isCurrent()) return;
        const { nickname, principalProfileETag } = await api.updateNickname(
          validation.nickname,
          currentProfile.etag,
        );
        const current = isCurrent();
        if (!current && !sameAuthBinding(binding, readAuthBinding(app))) return;
        if (typeof app.markXiangwanProfileMutation === "function")
          app.markXiangwanProfileMutation();
        writeProfile(app, { nickname, etag: principalProfileETag || currentProfile.etag });
        if (!current) return;
        if (this._savedContact)
          this._savedContact = {
            ...this._savedContact,
            nickname,
            principal_profile_etag: principalProfileETag || currentProfile.etag,
          };
        this._savedNickname = nickname;
        this._nicknameDirty = false;
        this._avatarChanged = false;
        this.setData({ canSave: false, avatarChanged: false, savedMessage: "资料已保存" });
        this.syncLeaveGuard();
        if (stayOnPage) return true;
        showPageToast(this, { title: "资料已更新", icon: "success", duration: 800 });
        this.clearNavigateBackTimer();
        this._navigateBackTimer = setTimeout(() => {
          this._navigateBackTimer = null;
          if (isCurrent() && typeof wx !== "undefined" && typeof wx.navigateBack === "function") {
            wx.navigateBack({ delta: 1 });
          }
        }, 800);
        return true;
      } catch (error) {
        if (isCurrent()) {
          if (Number(error && error.statusCode) === 409) {
            // A concurrent avatar/nickname update is a real CAS conflict. Pull
            // the new etag into the app cache, but keep the user's draft so
            // they can explicitly review and save it again.
            if (typeof app.refreshXiangwanProfile === "function") {
              try {
                await app.refreshXiangwanProfile();
              } catch (_refreshError) {
                // Keep the conflict copy visible even when the follow-up read
                // is unavailable; the next explicit save will retry the read.
              }
            }
            if (!isCurrent()) return;
            this.presentProfile(app);
            this.setData({ errorMessage: "资料已更新，请确认昵称后再保存" });
          } else {
            this.setData({ errorMessage: getUserMessage(error, "保存失败，请稍后重试") });
          }
        }
      } finally {
        if (isCurrent()) this.setData({ saving: false });
      }
    },
  };
}

if (typeof Page === "function") Page(createMyProfilePageDefinition());

module.exports = { createMyProfilePageDefinition };
