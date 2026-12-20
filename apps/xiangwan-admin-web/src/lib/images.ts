"use client";

import { apiUpload } from "./api.ts";

export const activityImageAccept = ["image/jpeg", "image/png", "image/webp"];
export const activityImageMaxBytes = 5 * 1024 * 1024;
export const activityImageInputMaxBytes = 20 * 1024 * 1024;

async function readImagePart<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("图片处理超时，请重新选择或缩小图片后重试。")), 15_000);
    })]);
  } finally { clearTimeout(timer); }
}

// 活动封面与图文详情图片同一条上传链路:服务端只接受 JPEG/PNG/WebP(魔数校验)、
// 5 MiB 以内,返回站内相对路径(/api/v1/xiangwan/covers/<32hex>.<ext>)。
// 表单里保存相对路径或 https 绝对 URL 均可;预览时 resolveActivityImageUrl
// 把站内相对路径原样交给浏览器,由同源 Next rewrite(next.config.mjs)代理到
// API_ORIGIN——dev 下管理台是 https、后端是 http,拼绝对 http 地址会触发
// mixed-content 并被 CSP img-src 拦截,https 绝对 URL 则原样返回。
const coverPathPattern = /^\/api\/v1\/xiangwan\/covers\/[0-9a-f]{32}\.[a-z0-9]+$/i;

export function isActivityImageRef(value: string): boolean {
  const trimmed = value.trim();
  if (coverPathPattern.test(trimmed)) return true;
  try {
    const url = new URL(trimmed);
    return url.protocol === "https:" && !url.username && !url.password && !url.hash;
  } catch {
    return false;
  }
}

export function resolveActivityImageUrl(value: string): string {
  return value;
}

export function validateActivityImage(file: File): string {
  // Some phone/file providers omit MIME or return image/jpg. The byte check
  // below remains authoritative; a missing browser MIME is not a rejection.
  if (!file.size) return "图片文件为空，请重新选择。";
  if (file.type && ![...activityImageAccept, "image/jpg", "application/octet-stream"].includes(file.type))
    return "图片仅支持 JPG、PNG 或 WebP；请将 HEIC 等格式转换后再选择。";
  if (file.size > activityImageInputMaxBytes) return "原图不能超过 20 MiB，请缩小图片后重试。";
  return "";
}

export async function prepareActivityImage(file: File): Promise<File> {
  const error = validateActivityImage(file);
  if (error) throw new Error(error);
  const head = new Uint8Array(await readImagePart(file.slice(0, 12).arrayBuffer()));
  const signature = (...bytes: number[]) => bytes.every((v, i) => head[i] === v);
  const mime = signature(0xff, 0xd8, 0xff) ? "image/jpeg"
    : signature(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a) ? "image/png"
    : signature(0x52, 0x49, 0x46, 0x46) && String.fromCharCode(...head.slice(8, 12)) === "WEBP" ? "image/webp" : "";
  if (!mime) throw new Error("无法识别这张图片，请选择有效的 JPG、PNG 或 WebP 文件。");
  if (file.size <= activityImageMaxBytes) return new File([file], file.name, { type: mime });
  const url = URL.createObjectURL(file);
  try {
    const picture = new Image();
    picture.src = url;
    try { await readImagePart(picture.decode()); } catch { throw new Error("图片无法读取，请重新导出为 JPG 或 PNG 后上传。"); }
    if (!picture.naturalWidth || !picture.naturalHeight || picture.naturalWidth * picture.naturalHeight > 64_000_000)
      throw new Error("图片尺寸过大，请缩小后上传。");
    const scale = Math.min(1, 2560 / Math.max(picture.naturalWidth, picture.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(picture.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(picture.naturalHeight * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("浏览器无法处理图片，请缩小到 5 MiB 以内后上传。");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(picture, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.9, 0.75, 0.6]) {
      const blob = await readImagePart(new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", quality)));
      if (blob && blob.size <= activityImageMaxBytes)
        return new File([blob], "activity-image.jpg", { type: "image/jpeg" });
    }
    throw new Error("图片压缩后仍超过 5 MiB，请缩小尺寸后重试。");
  } finally { URL.revokeObjectURL(url); }
}

export async function uploadActivityImage(file: File, headers?: HeadersInit): Promise<string> {
  const payload = new FormData();
  payload.append("image", await prepareActivityImage(file));
  const result = await apiUpload<{ url: string }>("/cover-images", payload, headers);
  if (typeof result?.url !== "string" || !coverPathPattern.test(result.url))
    throw new Error("上传响应缺少有效图片地址，请重试；原封面已保留。");
  return result.url;
}
