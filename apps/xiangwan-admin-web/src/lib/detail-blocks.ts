import type { DetailBlockImage, InstanceDetailBlock } from "./types.ts";

export const detailBlockTitleMaxRunes = 120;
export const detailBlockBodyMaxRunes = 4000;
export const detailBlockCaptionMaxRunes = 200;
export const detailBlockMaxCount = 20;
export const detailBlockImageMaxCount = 20;

// Candidate detection for the explicit legacy migration action only. A title
// is not proof of ownership: callers must require operator confirmation.
export function splitActivityNotice(blocks: InstanceDetailBlock[]) {
  const canonical = canonicalDetailBlocks(blocks);
  const position = canonical.findIndex(
    (block, index) =>
      block.type === "title" &&
      block.title.trim() === "活动须知" &&
      canonical[index + 1]?.type === "text",
  );
  const text = position < 0 ? null : canonical[position + 1];
  return {
    position: position < 0 ? canonical.length : position,
    notice: text?.type === "text" ? text.body : "",
    blocks:
      position < 0
        ? canonical
        : canonical.filter((_, index) => index !== position && index !== position + 1),
  };
}


const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
export function isDetailBlock(value: unknown): value is InstanceDetailBlock {
  if (!record(value)) return false;
  if (value.type === "title") return typeof value.title === "string";
  if (value.type === "text")
    return (
      typeof value.body === "string" &&
      (value.title === undefined || typeof value.title === "string")
    );
  if (value.type === "link")
    return typeof value.title === "string" && typeof value.url === "string";
  if (value.type === "image")
    return Array.isArray(value.images)
      ? value.images.every(
          (item) =>
            record(item) &&
            typeof item.url === "string" &&
            (item.caption === undefined || typeof item.caption === "string"),
        )
      : typeof value.url === "string" &&
          (value.caption === undefined || typeof value.caption === "string");
  return false;
}
export function isDetailBlockList(value: unknown): value is InstanceDetailBlock[] {
  return Array.isArray(value) && value.every(isDetailBlock);
}
export function detailBlockImages(
  block: Extract<InstanceDetailBlock, { type: "image" }>,
): DetailBlockImage[] {
  return block.images || (block.url ? [{ url: block.url, caption: block.caption }] : []);
}
export function canonicalDetailBlocks(blocks: InstanceDetailBlock[]): InstanceDetailBlock[] {
  return blocks.flatMap((block): InstanceDetailBlock[] => {
    if (block.type === "text")
      return [
        ...(block.title ? [{ type: "title" as const, title: block.title }] : []),
        { type: "text", body: block.body },
      ];
    if (block.type === "image")
      return [{ type: "image", images: detailBlockImages(block).map((image) => ({ ...image })) }];
    return [{ ...block }];
  });
}
export function validDetailLink(value: string): boolean {
  if (value.length > 2048 || /[\s\x00-\x1f\x7f]|%(?:00|0a|0d)/i.test(value)) return false;
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" && !!url.hostname && !url.username && !url.password && !url.hash
    );
  } catch {
    return false;
  }
}
function validImage(value: string): boolean {
  return (
    /^\/api\/v1\/xiangwan\/covers\/[0-9a-f]{32}\.(jpg|png|webp)$/.test(value) ||
    validDetailLink(value)
  );
}
export function validateDetailBlocks(blocks: InstanceDetailBlock[]): string {
  if (blocks.length > detailBlockMaxCount) return `活动详情最多 ${detailBlockMaxCount} 个内容块`;
  for (const [index, block] of blocks.entries()) {
    const prefix = `第 ${index + 1} 个内容块`;
    if (
      (block.type === "title" || block.type === "link") &&
      (!block.title.trim() ||
        [...block.title.trim()].length > detailBlockTitleMaxRunes ||
        /[\x00-\x1f\x7f]/.test(block.title.trim()))
    )
      return `${prefix}需要填写有效标题（最多 ${detailBlockTitleMaxRunes} 字）`;
    if (
      block.type === "text" &&
      (!block.body.trim() || [...block.body.trim()].length > detailBlockBodyMaxRunes)
    )
      return `${prefix}需要填写文本（最多 ${detailBlockBodyMaxRunes} 字）`;
    if (block.type === "link" && !validDetailLink(block.url.trim()))
      return `${prefix}需要填写 HTTPS 链接，不能含账号、密码、片段或空白`;
    if (block.type === "image") {
      const images = detailBlockImages(block);
      if (!images.length || images.length > detailBlockImageMaxCount)
        return `${prefix}需要上传 1–${detailBlockImageMaxCount} 张图片`;
      for (const image of images) {
        if (!validImage(image.url.trim())) return `${prefix}含无效图片地址`;
        if (
          [...(image.caption || "").trim()].length > detailBlockCaptionMaxRunes ||
          /[\x00-\x1f\x7f]/.test((image.caption || "").trim())
        )
          return `${prefix}图片说明最多 ${detailBlockCaptionMaxRunes} 字，不能含换行`;
      }
    }
  }
  return "";
}
export function serializeDetailBlocks(blocks: InstanceDetailBlock[]): InstanceDetailBlock[] {
  return canonicalDetailBlocks(blocks).map((block) => {
    if (block.type === "title") return { type: "title", title: block.title.trim() };
    if (block.type === "text") return { type: "text", body: block.body.trim() };
    if (block.type === "link")
      return { type: "link", title: block.title.trim(), url: block.url.trim() };
    return {
      type: "image",
      images: detailBlockImages(block).map((image) => ({
        url: image.url.trim(),
        ...((image.caption || "").trim() ? { caption: image.caption!.trim() } : {}),
      })),
    };
  });
}
