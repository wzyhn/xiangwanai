"use client";
import { OwnedRecoveryStatus } from "@/components/owned-recovery-status";
import { ActivityEditorInput } from "@/components/activity-editor-input";
import {
  activityImageAccept as heroImageAccept,
  prepareActivityImage,
  validateActivityImage,
} from "@/lib/images";
import { useOwnedRecovery } from "@/components/use-owned-recovery";
import type { RecoveryStorage } from "@/lib/owned-recovery";

import {
  ImageAddIcon,
  AddIcon,
  SaveIcon,
  DeleteIcon,
  RefreshIcon,
  TypographyIcon,
} from "tdesign-icons-react";
import { Alert, Button, Image, Loading, Radio, Tag, Textarea } from "tdesign-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  api as readBrandAPI,
  ApiError,
  apiUpload,
  ownedDefinitiveFailure,
  displayError,
  operationHeaders,
  operationKey,
  readOperatorIdentity,
} from "@/lib/api";
import type { BrandProfile, BrandQuickTag } from "@/lib/types";
import { useEditorLeaveGuard } from "@/components/use-editor-leave-guard";
import { formatShanghaiDateTime } from "@/lib/time";

const API_ORIGIN = process.env.NEXT_PUBLIC_API_ORIGIN || "";

function resolveBrandHeroReference(path: string): string {
  const relative = String(path || "").trim();
  if (!relative) return "";
  // The checked-in dev admin runs on HTTPS while the local API is HTTP.
  // Keep the persisted value HTTPS and same-origin in that one case; Next's
  // rewrite serves the public media route without mixed-content blocking.
  if (
    typeof window !== "undefined" &&
    window.location.protocol === "https:" &&
    API_ORIGIN.startsWith("http://")
  ) {
    return new URL(relative, window.location.origin).toString();
  }
  return `${API_ORIGIN.replace(/\/+$/, "")}${relative}`;
}

type BrandForm = Pick<
  BrandProfile,
  | "community_name"
  | "brand_intro"
  | "hero_mode"
  | "hero_eyebrow"
  | "hero_subtitle"
  | "hero_image_url"
  | "hero_image_alt"
  | "quick_tags"
>;

type PendingBrandWrite = { key: string; body: string };

const pendingStorageKey = "xiangwan.admin.brand.pending.v1";
const operationKeyPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const emptyForm: BrandForm = {
  community_name: "",
  brand_intro: "",
  hero_mode: "text",
  hero_eyebrow: "",
  hero_subtitle: "",
  hero_image_url: "",
  hero_image_alt: "",
  quick_tags: [],
};

function profileToForm(profile: BrandProfile): BrandForm {
  return {
    community_name: profile.community_name || "",
    brand_intro: profile.brand_intro || "",
    hero_mode: profile.hero_mode || "text",
    hero_eyebrow: profile.hero_eyebrow || "",
    hero_subtitle: profile.hero_subtitle || "",
    hero_image_url: profile.hero_image_url || "",
    hero_image_alt: profile.hero_image_alt || "",
    quick_tags: Array.isArray(profile.quick_tags) ? profile.quick_tags : [],
  };
}

function rebaseBrandForm(draft: BrandForm, previous: BrandForm, latest: BrandForm): BrandForm {
  return Object.fromEntries(
    (Object.keys(latest) as (keyof BrandForm)[]).map((field) => [
      field,
      JSON.stringify(draft[field]) === JSON.stringify(previous[field])
        ? latest[field]
        : draft[field],
    ]),
  ) as BrandForm;
}

function readPendingBrandWriteFrom(storage: RecoveryStorage): PendingBrandWrite | null {
  // Access errors are distinct from a missing record: callers may read the
  // server, but must not submit an unrecorded write.
  const raw = storage.getItem(pendingStorageKey);
  if (raw === null) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (
      typeof value !== "object" ||
      value === null ||
      !("key" in value) ||
      typeof value.key !== "string" ||
      !operationKeyPattern.test(value.key) ||
      !("body" in value) ||
      typeof value.body !== "string"
    ) {
      throw new Error("原发布恢复记录无法核对，已保留。");
    }
    const payload = JSON.parse(value.body);
    if (
      !payload ||
      typeof payload !== "object" ||
      Array.isArray(payload) ||
      !Number.isSafeInteger(payload.expected_version) ||
      payload.expected_version < 0 ||
      !["text", "image"].includes(payload.hero_mode) ||
      ![
        "community_name",
        "brand_intro",
        "hero_eyebrow",
        "hero_subtitle",
        "hero_image_url",
        "hero_image_alt",
      ].every((k) => typeof payload[k] === "string") ||
      !Array.isArray(payload.quick_tags) ||
      payload.quick_tags.some(
        (v: unknown) =>
          !v ||
          typeof v !== "object" ||
          !("code" in v) ||
          !("label" in v) ||
          typeof v.code !== "string" ||
          typeof v.label !== "string",
      )
    )
      throw new Error("原发布恢复记录无法核对，已保留。");
    return { key: value.key, body: value.body };
  } catch {
    throw new Error("原发布恢复记录无法核对，已保留。");
  }
}
function clearPendingBrandWriteFrom(storage: RecoveryStorage) {
  try {
    storage.removeItem(pendingStorageKey);
    return true;
  } catch {
    // A confirmed or rejected original request remains safe to replay.
    return false;
  }
}

function unicodeLength(value: string): number {
  return Array.from(value).length;
}

function validate(form: BrandForm): string {
  if (unicodeLength(form.community_name.trim()) > 100) return "社区名称不能超过 100 个字符";
  if (unicodeLength(form.brand_intro.trim()) > 2000) return "品牌介绍不能超过 2000 个字符";
  if (unicodeLength(form.hero_eyebrow.trim()) > 100) return "眉题不能超过 100 个字符";
  if (unicodeLength(form.hero_subtitle.trim()) > 200) return "副标题不能超过 200 个字符";
  if (form.hero_mode === "image" && form.hero_image_url.trim()) {
    try {
      const url = new URL(form.hero_image_url);
      if (url.protocol !== "https:" || url.username || url.password || url.hash) throw new Error();
    } catch {
      return "图片地址必须是完整、安全的 HTTPS 地址";
    }
  }
  if (unicodeLength(form.hero_image_alt.trim()) > 200) return "图片说明不能超过 200 个字符";
  if (form.quick_tags.length > 20) return "热门主题最多 20 个";
  const seen = new Set<string>();
  for (const rawTag of form.quick_tags) {
    const tag = { code: rawTag.code.trim(), label: rawTag.label.trim() };
    if (!tag.code.trim() && !tag.label.trim()) continue;
    if (!/^[a-z][a-z0-9_]{0,31}$/.test(tag.code))
      return "主题编码需以小写字母开头，仅含小写字母、数字和下划线";
    if (!tag.label.trim() || unicodeLength(tag.label.trim()) > 40)
      return "主题名称需为 1–40 个字符";
    if (seen.has(tag.code)) return "主题编码不能重复";
    seen.add(tag.code);
  }
  return "";
}

export default function BrandPage() {
  const operationGuard = useOwnedRecovery(pendingStorageKey);
  const api = operationGuard.request;
  const recovery = useMemo(
    () => ({
      read: () => readPendingBrandWriteFrom(operationGuard.storage),
      clear: () => clearPendingBrandWriteFrom(operationGuard.storage),
    }),
    [operationGuard.storage],
  );
  const [profile, setProfile] = useState<BrandProfile | null>(null);
  const [form, setForm] = useState<BrandForm>(emptyForm);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [pendingWrite, setPendingWrite] = useState<PendingBrandWrite | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const formInitialized = useRef(false);
  const [uploadingHero, setUploadingHero] = useState(false);
  const [syncingProfile, setSyncingProfile] = useState(false);
  const [profileStale, setProfileStale] = useState(false);
  const [failedPreview, setFailedPreview] = useState("");
  const profileOperation = useRef(false);
  const heroFileInput = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (!operationGuard.error) return;
    let active = true;
    setError("暂时未完成账号或恢复记录核对；发布前请重新核对原操作。");
    void (async () => {
      const owner = await readOperatorIdentity();
      const value = await readBrandAPI<BrandProfile>("/brand-profile");
      const checked = await readOperatorIdentity();
      if (!active) return;
      if (owner.owner !== checked.owner || owner.csrf !== checked.csrf)
        throw new Error("登录账号已变化，请刷新后查看当前配置。");
      setProfile(value);
      if (!formInitialized.current) {
        setForm(profileToForm(value));
        formInitialized.current = true;
      }
    })()
      .catch((reason) => {
        if (active) setError(displayError(reason));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [operationGuard.error]);
  useEditorLeaveGuard({
    dirty: !!profile && JSON.stringify(form) !== JSON.stringify(profileToForm(profile)),
    pending: !!pendingWrite,
    busy: saving || uploadingHero,
  });

  useEffect(() => {
    if (!operationGuard.ready) return;
    let active = true;
    async function load() {
      let pending: PendingBrandWrite | null = null;
      try {
        pending = recovery.read();
      } catch {
        if (active) {
          operationGuard.block();
          setError("原发布恢复记录无法核对，已保留且暂停发布。");
        }
        return;
      }
      if (pending) {
        setPendingWrite(pending);
        setError(
          "发现上次未确认的发布请求，原内容与操作键已保留。请核对后点击“重试上次发布”，不会自动重新提交。",
        );
      }
      try {
        const value = await api<BrandProfile>("/brand-profile");
        if (!active) return;
        setProfile(value);
        if (pending) {
          setForm(profileToForm(JSON.parse(pending.body) as BrandProfile));
          formInitialized.current = true;
        } else if (!formInitialized.current) {
          setForm(profileToForm(value));
          formInitialized.current = true;
        }
      } catch (reason) {
        if (active) setError(displayError(reason));
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [operationGuard, api, recovery]);

  const imageConfigured = form.hero_mode === "image" && form.hero_image_url.startsWith("https://");
  const previewImage = imageConfigured && failedPreview !== form.hero_image_url;
  const formDisabled =
    !operationGuard.ready ||
    !profile ||
    saving ||
    uploadingHero ||
    syncingProfile ||
    pendingWrite !== null;

  function update<K extends keyof BrandForm>(key: K, value: BrandForm[K]) {
    setForm((current) => ({ ...current, [key]: value }));
    setMessage("");
  }

  // 横幅图片通过真正的文件上传进入服务端存储;运营不再手填外链。
  // 服务端只接受 JPEG/PNG/WebP(魔数校验)、5 MiB 以内,返回相对路径,
  // 这里拼成品牌档案要求的绝对 HTTPS URL。
  async function uploadHeroImage(file: File) {
    const problem = validateActivityImage(file);
    if (problem) {
      setError(problem);
      return;
    }
    setUploadingHero(true);
    setError("");
    try {
      const payload = new FormData();
      payload.append("image", await prepareActivityImage(file));
      const identity = await operationGuard.check();
      const result = await apiUpload<{ url: string }>("/brand-hero-images", payload, {
        "X-Xiangwan-CSRF-Token": identity.csrf,
      });
      await operationGuard.check();
      if (
        !/^\/api\/v1\/xiangwan\/brand-hero\/[0-9a-f]{32}\.(?:jpg|jpeg|png|webp)$/.test(
          result.url || "",
        )
      )
        throw new Error("上传响应缺少有效图片地址，请重新选择；原横幅已保留。");
      update("hero_image_url", resolveBrandHeroReference(result.url));
      setMessage("横幅图片已上传，发布后生效。");
    } catch (reason) {
      setError(displayError(reason));
    } finally {
      setUploadingHero(false);
      if (heroFileInput.current) heroFileInput.current.value = "";
    }
  }

  function updateTag(index: number, field: keyof BrandQuickTag, value: string) {
    update(
      "quick_tags",
      form.quick_tags.map((tag, itemIndex) =>
        itemIndex === index ? { ...tag, [field]: value } : tag,
      ),
    );
  }

  // 放弃一条「结果未知」的旧发布请求:重放失败(如校验被服务端拒绝但按非终态
  // 处理)时,冻结的 payload 会让表单永久锁死在必败重试上(2026-09-19 生产
  // 死锁)。放弃后用当前表单重新发布会生成新的幂等键,不会与旧请求冲突。
  // 旧请求若实际已提交,放弃后立刻对账最新版本,避免下次发布带着陈旧的
  // expected_version 撞 409(codex review 2026-09-19)。
  async function discardPendingWrite() {
    if (profileOperation.current || !operationGuard.ready) return;
    profileOperation.current = true;
    setSyncingProfile(true);
    let discarded = false;
    try {
      await operationGuard.check();
      operationGuard.storage.removeItem(pendingStorageKey);
      discarded = true;
      setProfileStale(true);
      setPendingWrite(null);
      setError("");
      const current = await api<BrandProfile>("/brand-profile");
      setProfile(current);
      setProfileStale(false);
      setMessage("已放弃上次未确认的发布请求，最新版本已同步，请检查内容后重新发布。");
    } catch (reason) {
      setError(
        discarded ? "已放弃原请求。请同步最新版本后继续，当前输入已保留。" : displayError(reason),
      );
    } finally {
      profileOperation.current = false;
      setSyncingProfile(false);
    }
  }

  async function syncProfile() {
    if (profileOperation.current || !operationGuard.ready) return;
    profileOperation.current = true;
    setSyncingProfile(true);
    setError("");
    try {
      const latest = await api<BrandProfile>("/brand-profile");
      setProfile(latest);
      if (!formInitialized.current) {
        setForm(profileToForm(latest));
        formInitialized.current = true;
      } else if (profile) {
        const previousForm = profileToForm(profile);
        const latestForm = profileToForm(latest);
        setForm((draft) => rebaseBrandForm(draft, previousForm, latestForm));
      }
      setProfileStale(false);
      setMessage("最新发布版本已同步。请核对当前内容后发布。");
    } catch (reason) {
      setError(displayError(reason));
    } finally {
      profileOperation.current = false;
      setSyncingProfile(false);
    }
  }

  async function publish() {
    if (profileOperation.current || !operationGuard.ready || uploadingHero) return;
    let pending: PendingBrandWrite | null;
    try {
      pending = pendingWrite || recovery.read();
    } catch {
      setError("浏览器无法保存恢复记录，本次未提交。请允许会话存储后重试。");
      return;
    }
    if (!pending) {
      if (!profile || profileStale) return;
      const validation = validate(form);
      if (validation) {
        setError(validation);
        return;
      }
      const payload = {
        expected_version: profile.version,
        community_name: form.community_name.trim(),
        brand_intro: form.brand_intro.trim(),
        hero_mode: form.hero_mode,
        hero_eyebrow: form.hero_eyebrow.trim(),
        hero_subtitle: form.hero_subtitle.trim(),
        hero_image_url: form.hero_mode === "image" ? form.hero_image_url.trim() : "",
        hero_image_alt: form.hero_mode === "image" ? form.hero_image_alt.trim() : "",
        quick_tags: form.quick_tags
          .filter((tag) => tag.code.trim() || tag.label.trim())
          .map((tag) => ({ code: tag.code.trim(), label: tag.label.trim() })),
      };
      pending = { key: operationKey(), body: JSON.stringify(payload) };
      try {
        operationGuard.storage.setItem(pendingStorageKey, JSON.stringify(pending));
      } catch {
        setError("浏览器无法保存恢复记录，本次未提交。请允许会话存储后重试。");
        return;
      }
      setPendingWrite(pending);
    }
    profileOperation.current = true;
    setSaving(true);
    setError("");
    setMessage("");
    try {
      const value = await api<BrandProfile>("/brand-profile", {
        method: "PATCH",
        headers: operationHeaders(pending.key),
        body: pending.body,
      });
      if (!recovery.clear()) throw new Error("操作已确认，恢复记录尚未清理。");
      setPendingWrite(null);
      setProfile(value);
      setProfileStale(false);
      setForm(profileToForm(value));
      setMessage(`首页品牌区已发布为第 ${value.publication_version} 版`);
    } catch (reason) {
      if (ownedDefinitiveFailure(reason) && recovery.clear()) {
        setPendingWrite(null);
        if (reason instanceof ApiError && reason.status === 409) {
          setProfileStale(true);
          setError("发布版本已变化。请同步最新版本后核对当前内容。");
        } else setError(displayError(reason));
      } else {
        setError(`${displayError(reason)}；原发布请求已保留，请核对后重试原请求。`);
      }
    } finally {
      profileOperation.current = false;
      setSaving(false);
    }
  }

  if (loading)
    return (
      <section className="page-content">
        <Loading text="正在读取首页配置…" />
      </section>
    );

  if (!operationGuard.ready && !operationGuard.error)
    return (
      <div className="page-content">
        <OwnedRecoveryStatus recovery={operationGuard} />
      </div>
    );
  return (
    <section className="brand-editor-page">
      <div className="brand-editor-form">
        <OwnedRecoveryStatus recovery={operationGuard} />
        {error && (
          <div role="alert">
            <Alert theme="error" message={error} />
          </div>
        )}
        {message && (
          <div role="status">
            <Alert theme="success" message={message} />
          </div>
        )}
        {(!profile || profileStale) && operationGuard.ready && !pendingWrite && (
          <Button
            tag="button"
            type="button"
            variant="outline"
            icon={<RefreshIcon aria-hidden="true" />}
            loading={syncingProfile}
            onClick={() => void syncProfile()}
          >
            同步最新版本
          </Button>
        )}

        <fieldset className="editor-fieldset" disabled={formDisabled}>
          <section className="form-section">
            <div className="form-title">
              <div>
                <h2>品牌展示方式</h2>
              </div>
            </div>
            <Radio.Group
              name="brand-mode"
              aria-label="品牌展示方式"
              variant="primary-filled"
              disabled={formDisabled}
              value={form.hero_mode}
              onChange={(mode) => {
                if (mode === "text" || mode === "image") update("hero_mode", mode);
              }}
            >
              <Radio.Button value="text">
                <TypographyIcon aria-hidden="true" /> 文字
              </Radio.Button>
              <Radio.Button value="image">
                <ImageAddIcon aria-hidden="true" /> 图片
              </Radio.Button>
            </Radio.Group>
          </section>

          <section className="form-section">
            <div className="form-title">
              <div>
                <h2>品牌内容</h2>
                <p>填写的内容显示在小程序首页。图片加载失败时，首页会保留文案。</p>
              </div>
            </div>
            <div className="field-grid">
              <label htmlFor="brand-name">
                社区名称
                <ActivityEditorInput
                  id="brand-name"
                  maxLength={100}
                  value={form.community_name}
                  onChange={(value) => update("community_name", value)}
                />
              </label>
              <label htmlFor="brand-eyebrow">
                眉题
                <ActivityEditorInput
                  id="brand-eyebrow"
                  maxLength={100}
                  value={form.hero_eyebrow}
                  onChange={(value) => update("hero_eyebrow", value)}
                />
              </label>
              <label className="full" htmlFor="brand-subtitle">
                副标题
                <ActivityEditorInput
                  id="brand-subtitle"
                  maxLength={200}
                  value={form.hero_subtitle}
                  onChange={(value) => update("hero_subtitle", value)}
                />
              </label>
              <label className="full" htmlFor="brand-intro">
                品牌介绍
                <Textarea
                  id="brand-intro"
                  aria-label="品牌介绍"
                  maxlength={2000}
                  rows={4}
                  value={form.brand_intro}
                  onChange={(value) => update("brand_intro", value)}
                />
              </label>
              {form.hero_mode === "image" && (
                <>
                  <div className="full">
                    <label htmlFor="brand-banner-file">横幅图片</label>
                    <p>JPG、PNG 或 WebP，原图最大 20 MiB。</p>
                    <input
                      hidden
                      id="brand-banner-file"
                      ref={heroFileInput}
                      type="file"
                      accept={heroImageAccept.join(",")}
                      disabled={formDisabled}
                      onChange={(event) => {
                        const file = event.target.files?.[0];
                        if (file) void uploadHeroImage(file);
                      }}
                    />
                    <Button
                      tag="button"
                      type="button"
                      variant="outline"
                      icon={<ImageAddIcon aria-hidden="true" />}
                      loading={uploadingHero}
                      disabled={formDisabled}
                      onClick={() => heroFileInput.current?.click()}
                    >
                      {form.hero_image_url ? "替换横幅图片" : "选择横幅图片"}
                    </Button>
                    {form.hero_image_url && (
                      <Button
                        tag="button"
                        type="button"
                        variant="text"
                        theme="danger"
                        icon={<DeleteIcon aria-hidden="true" />}
                        onClick={() => {
                          update("hero_image_url", "");
                          update("hero_image_alt", "");
                        }}
                      >
                        移除横幅图片
                      </Button>
                    )}
                  </div>
                  <label className="full" htmlFor="brand-image-alt">
                    图片说明
                    <ActivityEditorInput
                      id="brand-image-alt"
                      maxLength={200}
                      placeholder="供无障碍阅读和图片异常时识别"
                      value={form.hero_image_alt}
                      onChange={(value) => update("hero_image_alt", value)}
                    />
                  </label>
                </>
              )}
            </div>
          </section>

          <section className="form-section">
            <div className="form-title brand-tag-title">
              <div>
                <h2>热门主题</h2>
                <p>用于小程序首页快速筛选，已发布的编码可供活动期次选用。</p>
              </div>
              <Button
                tag="button"
                type="button"
                variant="outline"
                icon={<AddIcon aria-hidden="true" />}
                disabled={form.quick_tags.length >= 20}
                onClick={() => update("quick_tags", [...form.quick_tags, { code: "", label: "" }])}
              >
                添加主题
              </Button>
            </div>
            <div className="brand-tag-list">
              {form.quick_tags.length === 0 && <p className="brand-empty-tags">暂未配置热门主题</p>}
              {form.quick_tags.map((tag, index) => (
                <div className="brand-tag-row" key={index}>
                  <label htmlFor={`brand-tag-code-${index}`}>
                    编码{" "}
                    {(tag.code.trim() || tag.label.trim()) && (
                      <span className="required-mark" aria-hidden="true">
                        *
                      </span>
                    )}
                    <ActivityEditorInput
                      id={`brand-tag-code-${index}`}
                      label={`主题 ${index + 1} 编码`}
                      required={Boolean(tag.code.trim() || tag.label.trim())}
                      maxLength={32}
                      placeholder="ai_roundtable"
                      value={tag.code}
                      onChange={(value) => updateTag(index, "code", value)}
                    />
                  </label>
                  <label htmlFor={`brand-tag-label-${index}`}>
                    名称{" "}
                    {(tag.code.trim() || tag.label.trim()) && (
                      <span className="required-mark" aria-hidden="true">
                        *
                      </span>
                    )}
                    <ActivityEditorInput
                      id={`brand-tag-label-${index}`}
                      label={`主题 ${index + 1} 名称`}
                      required={Boolean(tag.code.trim() || tag.label.trim())}
                      maxLength={40}
                      placeholder="AI 圆桌派"
                      value={tag.label}
                      onChange={(value) => updateTag(index, "label", value)}
                    />
                  </label>
                  <Button
                    tag="button"
                    type="button"
                    variant="text"
                    theme="danger"
                    shape="square"
                    icon={<DeleteIcon aria-hidden="true" />}
                    aria-label={`删除主题 ${index + 1}`}
                    onClick={() =>
                      update(
                        "quick_tags",
                        form.quick_tags.filter((_, itemIndex) => itemIndex !== index),
                      )
                    }
                  />
                </div>
              ))}
            </div>
          </section>
        </fieldset>
      </div>

      <aside className="brand-preview-card">
        <div className="preview-head">
          <b>小程序预览</b>
          <Tag size="small" variant="light">
            {profile?.configured ? `已发布 v${profile.publication_version}` : "尚未发布"}
          </Tag>
        </div>
        <div className="brand-phone-preview">
          <div className={`brand-preview-hero${previewImage ? " brand-preview-hero-image" : ""}`}>
            {previewImage && (
              <Image
                key={form.hero_image_url}
                className="brand-preview-image"
                alt={form.hero_image_alt || "品牌横幅预览"}
                fit="cover"
                src={form.hero_image_url}
                onError={() => setFailedPreview(form.hero_image_url)}
              />
            )}
            {(form.hero_eyebrow ||
              form.community_name ||
              form.hero_subtitle ||
              form.brand_intro) && (
              <div className="brand-preview-copy">
                {form.hero_eyebrow && <small>{form.hero_eyebrow}</small>}
                {form.community_name && <h3>{form.community_name}</h3>}
                {form.hero_subtitle && <b>{form.hero_subtitle}</b>}
                {form.brand_intro && <p>{form.brand_intro}</p>}
              </div>
            )}
          </div>
          {!previewImage &&
            !form.hero_eyebrow &&
            !form.community_name &&
            !form.hero_subtitle &&
            !form.brand_intro && <p className="brand-empty-preview">未配置首页品牌内容</p>}
        </div>
        {imageConfigured && !previewImage && (
          <div role="status">
            <Alert theme="warning" message="横幅预览暂时无法加载。请重试查看或替换图片。" />
            <Button
              tag="button"
              type="button"
              variant="text"
              icon={<RefreshIcon aria-hidden="true" />}
              onClick={() => setFailedPreview("")}
            >
              重试加载横幅预览
            </Button>
          </div>
        )}
      </aside>

      <div className="editor-actions">
        <span>
          {profile?.updated_at
            ? `上次发布：${formatShanghaiDateTime(profile.updated_at)}`
            : "首次发布"}
        </span>
        {pendingWrite && !saving && (
          <Button
            tag="button"
            type="button"
            variant="outline"
            disabled={syncingProfile || !operationGuard.ready}
            onClick={discardPendingWrite}
          >
            放弃上次发布
          </Button>
        )}
        <Button
          tag="button"
          type="button"
          theme="primary"
          icon={<SaveIcon aria-hidden="true" />}
          loading={saving}
          disabled={
            !operationGuard.ready ||
            saving ||
            uploadingHero ||
            syncingProfile ||
            (!pendingWrite && (!profile || profileStale))
          }
          onClick={publish}
        >
          {saving
            ? "正在发布…"
            : uploadingHero
              ? "正在上传横幅…"
              : pendingWrite
                ? "重试上次发布"
                : "发布首页配置"}
        </Button>
      </div>
    </section>
  );
}
