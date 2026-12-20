"use strict";
const {
  showPageDialog,
  resolvePageDialog,
  dialogPageMethods,
} = require("../../utils/tdesign-feedback");
const { readOwner, sameOwner } = require("../../utils/owned-list");
const { xiangwanApi } = require("../../services/xiangwan-api");
const { projectMyBenefits } = require("../../features/benefits/model");
const { findPublishedPolicyVersion } = require("../../features/registration/model");
const { getUserMessage } = require("../../utils/errors");
function runtime() {
  try {
    return typeof getApp === "function" ? getApp() : null;
  } catch (_e) {
    return null;
  }
}
function isSubmitDisabled(state) {
  return Boolean(
    state.loading ||
      state.submitting ||
      !state.benefits?.canApplyForHost ||
      !state.privacyVersion ||
      (!state.consent && !state.pending),
  );
}
const EMPTY_APPLICATION_DRAFT = {
  personal_introduction: "",
  relevant_experience: "",
  availability: "",
  contact_method: "",
};
function createHostApplicationPageDefinition(api = xiangwanApi) {
  return {
    ...dialogPageMethods,
    data: {
      uiDialog: null,
      benefits: null,
      loading: false,
      submitting: false,
      consent: false,
      privacyVersion: "",
      submitDisabled: true,
      ...EMPTY_APPLICATION_DRAFT,
      errorMessage: "",
      notice: "",
      pending: false,
    },
    onLoad() {
      this._active = true;
      this._unloaded = false;
      this._revision = 0;
    },
    onShow() {
      this._active = true;
      if (this._owner) this.hasCurrentOwner(this._owner);
      if (this._working) {
        this._reloadAfterWork = true;
        this.setData({ loading: true, errorMessage: "" });
        return;
      }
      void this.load();
    },
    onHide() {
      this.clear();
    },
    onUnload() {
      this._unloaded = true;
      this._receipt = null;
      this.clear();
    },
    clear() {
      this._active = false;
      this._reloadAfterWork = false;
      this.clearApplicant();
    },
    clearApplicant(errorMessage = "") {
      resolvePageDialog(this, false);
      this._revision++;
      this._pending = null;
      this._owner = null;
      this.setData({
        benefits: null,
        consent: false,
        privacyVersion: "",
        ...EMPTY_APPLICATION_DRAFT,
        pending: false,
        submitting: false,
        submitDisabled: true,
        loading: false,
        notice: "",
        errorMessage,
      });
    },
    hasCurrentOwner(owner = this._owner) {
      if (!this._active || !sameOwner(owner, this._owner)) return false;
      if (sameOwner(owner, readOwner(runtime()))) return true;
      this._receipt = null;
      this.clearApplicant("登录状态已变化，请重新加载");
      return false;
    },
    async load() {
      if (!this._active) return;
      if (this._owner) this.hasCurrentOwner(this._owner);
      if (this._working || this._pending) return;
      this._working = true;
      const rev = ++this._revision;
      this.setData({ loading: true, errorMessage: "", consent: false, submitDisabled: true });
      let owner;
      try {
        const app = runtime();
        if (!app || typeof app.ensureAuthenticated !== "function") throw new Error("请重新登录");
        await app.ensureAuthenticated();
        if (!this._active || rev !== this._revision) return;
        owner = readOwner(app);
        if (this._owner && !sameOwner(this._owner, owner)) {
          this.hasCurrentOwner(this._owner);
          this._reloadAfterWork = true;
          return;
        }
        if (!owner) throw new Error("请重新登录");
        this._owner = owner;
        const receipt = sameOwner(this._receipt?.owner, owner) ? this._receipt : null;
        this._receipt = receipt;
        if (receipt) this.setData({ notice: receipt.notice });
        const [raw, policies] = await Promise.all([api.getMyBenefits(), api.getPublicPolicies()]);
        if (rev !== this._revision || !this.hasCurrentOwner(owner)) return;
        const benefits = projectMyBenefits(raw);
        if (
          receipt &&
          ![benefits.currentApplication, ...benefits.applicationHistory].some(
            (application) =>
              application?.applicationId === receipt.id && application.version >= receipt.version,
          )
        ) {
          this.setData({
            benefits: null,
            errorMessage: "操作已确认，最新申请状态尚未同步，请重新加载",
          });
          return;
        }
        this._receipt = null;
        const privacy = findPublishedPolicyVersion(policies, "privacy");
        this.setData({
          benefits,
          privacyVersion: privacy,
        });
      } catch (e) {
        if (this._active && rev === this._revision && (!owner || this.hasCurrentOwner(owner)))
          this.setData({ errorMessage: getUserMessage(e, "申请信息加载失败，请重试") });
      } finally {
        this._working = false;
        if (this._active && this._reloadAfterWork) {
          this._reloadAfterWork = false;
          await this.load();
        } else if (this._active && rev === this._revision) this.setData({ loading: false });
      }
    },
    onInput(e) {
      if (
        this._pending ||
        this._working ||
        !this.hasCurrentOwner() ||
        !this.data.benefits?.canApplyForHost
      )
        return;
      const field = e.currentTarget.dataset.field;
      if (
        ["personal_introduction", "relevant_experience", "availability", "contact_method"].includes(
          field,
        )
      )
        this.setData({ [field]: String(e.detail.value || "") });
    },
    onConsent(e) {
      if (
        !this._pending &&
        !this._working &&
        this.hasCurrentOwner() &&
        this.data.benefits?.canApplyForHost
      ) {
        const consent = (e.detail.value || []).includes("consent");
        this.setData({
          consent,
          submitDisabled: isSubmitDisabled({ ...this.data, consent }),
        });
      }
    },
    openPrivacy() {
      const owner = this._owner;
      if (!this.hasCurrentOwner(owner)) return;
      const rev = this._revision;
      if (typeof wx !== "undefined" && typeof wx.openPrivacyContract === "function")
        wx.openPrivacyContract({
          fail: () => {
            if (rev === this._revision && this.hasCurrentOwner(owner))
              this.setData({ errorMessage: "隐私指引暂时无法打开" });
          },
        });
      else this.setData({ errorMessage: "请更新微信后查看隐私指引" });
    },
    async submit() {
      if (this._working || !this.hasCurrentOwner()) return;
      const benefits = this.data.benefits;
      if (!this._pending) {
        if (
          !benefits ||
          !benefits.canApplyForHost ||
          !benefits.hostRules.cycle ||
          !benefits.hostRules.policyVersion ||
          !this.data.privacyVersion ||
          !this.data.consent
        ) {
          this.setData({ errorMessage: "请先确认当前规则与隐私用途" });
          return;
        }
        const payload = {
          expected_cycle: benefits.hostRules.cycle,
          expected_policy_version: benefits.hostRules.policyVersion,
          expected_privacy_policy_version: this.data.privacyVersion,
          consent: true,
        };
        for (const [field, max] of [
          ["personal_introduction", 4000],
          ["relevant_experience", 4000],
          ["availability", 1000],
          ["contact_method", 500],
        ]) {
          payload[field] = this.data[field].trim();
          if (!payload[field] || Array.from(payload[field]).length > max) {
            this.setData({ errorMessage: "请完整填写申请资料并检查字数" });
            return;
          }
        }
        this._pending = { kind: "apply", payload };
      }
      await this.runPending();
    },
    async withdraw() {
      if (this._working || this._pending || !this.hasCurrentOwner()) return;
      const a = this.data.benefits && this.data.benefits.currentApplication;
      if (!a || a.status !== "pending") return;
      const rev = this._revision,
        binding = this._owner;
      showPageDialog(this, {
        title: "撤回申请",
        content: "确认撤回当前待审核申请？申请记录将保留。",
        success: (res) => {
          if (
            res.confirm &&
            this._active &&
            rev === this._revision &&
            !this._working &&
            !this._pending &&
            this.hasCurrentOwner(binding)
          ) {
            this._pending = { kind: "withdraw", id: a.applicationId, version: a.version };
            void this.runPending();
          }
        },
      });
    },
    async runPending() {
      const owner = this._owner;
      if (this._working || !this._pending || !this.hasCurrentOwner(owner)) return;
      this._working = true;
      const rev = this._revision,
        pending = this._pending;
      const isCurrent = () => rev === this._revision && this.hasCurrentOwner(owner);
      this.setData({
        submitting: true,
        pending: true,
        submitDisabled: true,
        errorMessage: "",
        notice: "",
      });
      try {
        const result =
          pending.kind === "apply"
            ? await api.applyHostApplication(pending.payload)
            : await api.withdrawHostApplication(pending.id, pending.version);
        const application = result.application;
        const notice =
          application.application_status === "pending"
            ? "申请已提交"
            : application.application_status === "withdrawn"
              ? "申请已撤回"
              : "申请已有审核结果，请查看记录";
        if (!this._unloaded && sameOwner(owner, readOwner(runtime()))) {
          this._receipt = {
            owner,
            id: application.application_id,
            version: application.version,
            notice,
          };
        }
        if (!isCurrent()) return;
        this._pending = null;
        this.setData({
          benefits: null,
          pending: false,
          consent: false,
          submitDisabled: true,
          ...EMPTY_APPLICATION_DRAFT,
          notice,
        });
      } catch (e) {
        if (isCurrent()) {
          if (
            [400, 401, 403, 404, 409, 413, 415, 422].includes(
              Number((e && e.status) || (e && e.statusCode)),
            )
          ) {
            this._pending = null;
            this.setData({ pending: false });
          }
          this.setData({
            errorMessage: getUserMessage(
              e,
              "操作结果未知，请重试原请求；离开后可在我的权益核对记录",
            ),
          });
        }
      } finally {
        this._working = false;
        if (this._active && this._reloadAfterWork) {
          this._reloadAfterWork = false;
          await this.load();
        } else if (isCurrent()) {
          this.setData({
            submitting: false,
            submitDisabled: isSubmitDisabled({ ...this.data, submitting: false }),
          });
          if (!this._pending) await this.load();
        }
      }
    },
    retryPending() {
      return this.runPending();
    },
  };
}
if (typeof Page === "function") Page(createHostApplicationPageDefinition());
module.exports = { createHostApplicationPageDefinition };
