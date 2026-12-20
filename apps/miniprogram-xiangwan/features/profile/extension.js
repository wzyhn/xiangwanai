"use strict";

function validText(value, maximum, allowNewline = false) {
  return (
    Array.from(value).length <= maximum &&
    !/[\u0000-\u0008\u000b-\u001f\u007f]/.test(value) &&
    (allowNewline || !/[\r\n]/.test(value))
  );
}

function parseTags(input) {
  const tags = String(input || "")
    .split(/[,，、\n]/)
    .map((tag) => tag.trim())
    .filter(Boolean);
  if (
    tags.length > 8 ||
    new Set(tags).size !== tags.length ||
    tags.some((tag) => !validText(tag, 30))
  )
    return null;
  return tags;
}

function appendProfileTag(value, draft) {
  const tags = parseTags(value);
  const tag = String(draft || "").trim();
  if (!tags) return { ok: false, message: "请先核对已有标签" };
  if (!tag) return { ok: false, message: "请输入标签名称" };
  if (!validText(tag, 30) || /[,，、]/.test(tag))
    return { ok: false, message: "每次添加一个标签，最多 30 字" };
  if (tags.includes(tag)) return { ok: false, message: "已添加这个标签" };
  if (tags.length >= 8) return { ok: false, message: "最多添加 8 个标签" };
  const next = [...tags, tag];
  return { ok: true, tags: next, value: next.join("，") };
}

function readProfileExtension(raw) {
  const source = raw && raw.profile;
  // Older runtimes serialize a normal empty Go slice as null. Normalize that
  // known representation only; a missing field or malformed array is invalid.
  const profile = source && { ...source, tags: source.tags === null ? [] : source.tags };
  if (
    !profile ||
    !Number.isSafeInteger(profile.version) ||
    profile.version < 0 ||
    typeof profile.occupation !== "string" ||
    typeof profile.introduction !== "string" ||
    !Array.isArray(profile.tags) ||
    profile.tags.some((tag) => typeof tag !== "string") ||
    !profile.visibility ||
    typeof profile.visibility.occupation !== "boolean" ||
    typeof profile.visibility.introduction !== "boolean" ||
    typeof profile.visibility.tags !== "boolean"
  )
    return null;
  const pendingSource = raw.pending_update;
  const pending = pendingSource && {
    ...pendingSource,
    tags: pendingSource.tags === null ? [] : pendingSource.tags,
    moderation_state:
      pendingSource.moderation_state === undefined ? "queued" : pendingSource.moderation_state,
  };
  if (
    pending &&
    (!Number.isSafeInteger(pending.candidate_version) ||
      !["queued", "checking", "retrying", "review", "manual_required"].includes(
        pending.moderation_state,
      ) ||
      typeof pending.introduction !== "string" ||
      !Array.isArray(pending.tags) ||
      pending.tags.some((tag) => typeof tag !== "string"))
  )
    return null;
  return { profile, pending: pending || null };
}

function buildPrivateProfileExtension(raw, introductionInput, tagsInput) {
  const current = readProfileExtension(raw);
  if (!current) return { ok: false, message: "个人资料暂不可读取，请稍后重试" };
  const introduction = String(introductionInput || "")
    .replace(/\r\n/g, "\n")
    .trim();
  const tags = parseTags(tagsInput);
  if (!validText(introduction, 500, true)) {
    return { ok: false, message: "简介不能超过 500 字，且不能包含控制字符" };
  }
  if (!tags) return { ok: false, message: "标签最多 8 个，每个不超过 30 字且不能重复" };
  const canResubmit = current.pending && current.pending.moderation_state === "manual_required";
  if (current.pending && !canResubmit) {
    const samePending =
      introduction === current.pending.introduction &&
      JSON.stringify(tags) === JSON.stringify(current.pending.tags);
    return samePending
      ? { ok: true, unchanged: true }
      : { ok: false, message: "个人资料正在审核，请稍后再修改标签和简介" };
  }
  const profile = current.profile;
  const samePublished =
    introduction === profile.introduction && JSON.stringify(tags) === JSON.stringify(profile.tags);
  if (samePublished && !canResubmit) return { ok: true, unchanged: true };
  return {
    ok: true,
    unchanged: false,
    payload: {
      expected_version: profile.version,
      occupation: profile.occupation,
      introduction,
      tags,
      // A contact setup must never silently publish profile fields.
      visibility: { occupation: profile.visibility.occupation, introduction: false, tags: false },
    },
  };
}

function profileModerationNotice(pending) {
  if (!pending) return "标签和简介仅自己可见；新提交内容会经过审核。";
  return {
    queued: "资料已提交，正在等待安全检查。",
    checking: "正在检查标签和简介，结果会自动更新。",
    retrying: "安全检查暂未完成，系统会自动重试。你也可以查看最新结果。",
    review: "微信建议进一步复核，系统会继续检查；通过后更新资料。",
    manual_required: "本次安全检查未完成。可修改后保存，或重新提交审核；之前已通过的资料仍保留。",
  }[pending.moderation_state || "queued"];
}

module.exports = {
  appendProfileTag,
  buildPrivateProfileExtension,
  parseTags,
  readProfileExtension,
  profileModerationNotice,
};
