export type ReviewImage = { url: string; caption?: string };
export type ReviewBlock = {
  type: "title" | "text" | "image_group" | "link" | "video" | "file";
  file?: {
    file_id: string;
    kind: "photo" | "video" | "audio" | "material";
    sha256: string;
    reviewed: boolean;
  };
  text?: string;
  title?: string;
  url?: string;
  images?: ReviewImage[];
  video_channel?: { finder_user_name: string; feed_id: string };
};
export type ReviewPreviewBlock = ReviewBlock & { is_cover?: boolean };
export type ReviewPublicationPreview = { token: string; blocks: ReviewPreviewBlock[] };
export type ReviewState = {
  version: number;
  expected_target_version: number;
  draft_relation_id: string | null;
  published_relation_id: string | null;
  title: string;
  blocks: ReviewBlock[];
  has_unpublished_changes: boolean;
  publication_preview?: ReviewPublicationPreview;
};
export type ReviewCandidate = {
  instance_id: string;
  title: string;
  completed_at: string;
  available: boolean;
  images: string[];
};
export type ReviewSelection = {
  version: number;
  selected_instance_id: string | null;
  selected: ReviewCandidate | null;
};
export type ReviewRecovery = {
  action: "save" | "publish" | "unpublish" | "selection";
  operation: string;
  body: string;
};
const previewTokenPattern = /^[0-9a-f]{64}$/;

export function requirePublicationPreview(value?: ReviewPublicationPreview): ReviewPublicationPreview {
  if (!value || typeof value.token !== "string" || !previewTokenPattern.test(value.token) ||
    !Array.isArray(value.blocks) || value.blocks.some((block) => !block ||
      !["title", "text", "image_group", "link", "video", "file"].includes(block.type) ||
      (block.type === "image_group" && (!Array.isArray(block.images) || block.images.length !== 1 ||
        typeof block.images[0]?.url !== "string" || !block.images[0].url)))) {
    throw new Error("发布预览暂不可读取，请重试。");
  }
  return value;
}
export function parseManagedReviewRecovery(raw: unknown): ReviewRecovery | null {
  if (!raw || typeof raw !== "object") return null;
  const v = raw as ReviewRecovery;
  if (
    !["save", "publish", "unpublish", "selection"].includes(v.action) ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v.operation) ||
    typeof v.body !== "string"
  )
    return null;
  try {
    const body = JSON.parse(v.body);
    if (!Number.isSafeInteger(body.expected_version) || body.expected_version < 0) return null;
    if (v.action === "selection") {
      if (!(body.selected_instance_id === null || typeof body.selected_instance_id === "string"))
        return null;
    } else if (
      !Number.isSafeInteger(body.expected_target_version) ||
      body.expected_target_version < 1
    )
      return null;
    if (v.action === "save" && (typeof body.title !== "string" || !Array.isArray(body.blocks)))
      return null;
    if (body.expected_preview_token !== undefined && (v.action !== "publish" ||
      typeof body.expected_preview_token !== "string" || !previewTokenPattern.test(body.expected_preview_token))) return null;
    return v;
  } catch {
    return null;
  }
}
export function validateReviewDraft(title: string, blocks: ReviewBlock[]): string {
  if (!title.trim()) return "请填写回顾标题";
  if (!blocks.length || blocks.length > 20) return "请添加 1 至 20 个内容块";
  if (blocks.reduce((n, b) => n + (b.images?.length || 0), 0) > 30) return "回顾最多 30 张图片";
  for (const b of blocks) {
    if (
      b.type === "file" &&
      (!b.title?.trim() || !b.file?.reviewed || !/^[0-9a-f]{64}$/.test(b.file.sha256))
    )
      return "请先完成原始文件的私有审核并填写标题";
    if ((b.type === "title" || b.type === "text") && !b.text?.trim()) return "请填写标题或文字内容";
    if (b.type === "image_group" && (!b.images?.length || b.images.length > 20))
      return "每个图片组需 1 至 20 张图片";
    if (b.type === "link" || b.type === "video") {
      if (!b.title?.trim()) return "请填写链接或视频标题";
      if (b.video_channel) {
        if (!b.video_channel.finder_user_name.startsWith("sph") || !b.video_channel.feed_id)
          return "请填写完整的视频号与视频 ID";
      } else if (!b.url?.startsWith("https://")) return "请填写 HTTPS 地址，服务器会校验域名白名单";
    }
  }
  return "";
}
