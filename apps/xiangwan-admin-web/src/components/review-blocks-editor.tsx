"use client";
import { ArrowDownIcon, ArrowUpIcon, DeleteIcon, ImageAddIcon, LinkIcon, PlayCircleIcon } from "tdesign-icons-react";
import { Button, Empty, Image, Loading, Tag, Textarea } from "tdesign-react";
import { useEffect, useRef, useState } from "react";
import { activityImageAccept, uploadActivityImage, validateActivityImage } from "@/lib/images";
import type { ReviewBlock, ReviewPreviewBlock } from "@/lib/managed-review";
import { displayError } from "@/lib/api";
import { ActivityEditorInput } from "./activity-editor-input";
import { ActivitySelect } from "./activity-select";
const names = {
  title: "标题",
  text: "文字",
  image_group: "图片组",
  link: "链接",
  video: "视频",
  file: "原始文件",
};
export function ReviewBlocksEditor({
  blocks,
  disabled,
  onChange,
  onError,
  onBusy,
  uploadImage = uploadActivityImage,
}: {
  blocks: ReviewBlock[];
  disabled: boolean;
  onChange: (blocks: ReviewBlock[]) => void;
  onError: (s: string) => void;
  onBusy: (b: boolean) => void;
  uploadImage?: (file: File) => Promise<string>;
}) {
  const [uploading, setUploading] = useState(false);
  const uploadInFlight = useRef(false);
  const fileInputs = useRef(new Map<number, HTMLInputElement>());
  const latest = useRef(blocks);
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  useEffect(() => {
    latest.current = blocks;
  }, [blocks]);
  const locked = disabled || uploading;
  function update(i: number, b: ReviewBlock) {
    const next = latest.current.map((v, j) => (j === i ? b : v));
    latest.current = next;
    onChange(next);
  }
  function move(i: number, d: number) {
    const next = [...blocks];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    onChange(next);
  }
  async function upload(i: number, files: File[], input: HTMLInputElement) {
    if (locked || uploadInFlight.current || !files.length) return;
    const count = blocks.reduce((n, b) => n + (b.images?.length || 0), 0);
    const error = files.map(validateActivityImage).find(Boolean);
    if (error || count + files.length > 30 || (blocks[i].images?.length || 0) + files.length > 20) {
      onError(error || "每组最多 20 张，回顾最多 30 张图片");
      input.value = "";
      return;
    }
    uploadInFlight.current = true;
    setUploading(true);
    onBusy(true);
    onError("");
    let added = 0;
    try {
      for (const file of files) {
        if (!active.current) return;
        const url = await uploadImage(file);
        if (!active.current) return;
        const current = latest.current[i];
        if (current?.type !== "image_group") return;
        update(i, { ...current, images: [...(current.images || []), { url }] });
        added++;
      }
    } catch (reason) {
      if (active.current)
        onError(
          `已上传 ${added}/${files.length} 张。${displayError(reason)} 已成功图片保留，请重选剩余文件。`,
        );
    } finally {
      uploadInFlight.current = false;
      if (active.current) {
        setUploading(false);
        onBusy(false);
      }
      input.value = "";
    }
  }
  return (
    <div className="detail-block-editor review-block-editor">
      <div className="detail-block-toolbar">
        {(Object.keys(names).filter((type) => type !== "file") as ReviewBlock["type"][]).map(
          (type) => (
            <Button
              tag="button"
              type="button"
              variant="outline"
              key={type}
              disabled={locked || blocks.length >= 20}
              onClick={() =>
                onChange([
                  ...blocks,
                  type === "image_group"
                    ? { type, images: [] }
                    : type === "title" || type === "text"
                      ? { type, text: "" }
                      : { type, title: "", url: "" },
                ])
              }
            >
              添加{names[type]}
            </Button>
          ),
        )}
      </div>
      {!blocks.length && <p className="detail-block-empty">暂无活动资料，添加内容后保存草稿。</p>}
      {blocks.map((b, i) => (
        <section
          key={i}
          className="detail-block-item"
          aria-label={`第 ${i + 1} 块${names[b.type]}`}
        >
          <div className="detail-block-head">
            <strong>
              {i + 1} · {names[b.type]}
            </strong>
            <Button
              tag="button"
              type="button"
              variant="outline"
              shape="square"
              icon={<ArrowUpIcon aria-hidden="true" />}
              disabled={locked || i === 0}
              onClick={() => move(i, -1)}
              aria-label={`上移第 ${i + 1} 块`}
            />
            <Button
              tag="button"
              type="button"
              variant="outline"
              shape="square"
              icon={<ArrowDownIcon aria-hidden="true" />}
              disabled={locked || i === blocks.length - 1}
              onClick={() => move(i, 1)}
              aria-label={`下移第 ${i + 1} 块`}
            />
            <Button
              tag="button"
              type="button"
              variant="text"
              theme="danger"
              disabled={locked}
              onClick={() => onChange(blocks.filter((_, j) => i !== j))}
              aria-label={`删除第 ${i + 1} 块`}
            >
              删除
            </Button>
          </div>
          {(b.type === "title" || b.type === "text") && (
            <label>
              {names[b.type]}内容
              {b.type === "title" ? (
                <ActivityEditorInput
                  label="标题内容"
                  value={b.text || ""}
                  maxLength={160}
                  disabled={locked}
                  onChange={(text) => update(i, { ...b, text })}
                />
              ) : (
                <Textarea
                  aria-label="文字内容"
                  value={b.text || ""}
                  maxLength={8000}
                  disabled={locked}
                  rows={5}
                  onChange={(text) => update(i, { ...b, text })}
                />
              )}
            </label>
          )}
          {(b.type === "link" || b.type === "video") && (
            <>
              <label>
                显示标题
                <ActivityEditorInput
                  label="显示标题"
                  value={b.title || ""}
                  maxLength={160}
                  disabled={locked}
                  onChange={(title) => update(i, { ...b, title })}
                />
              </label>
              {b.type === "video" && (
                <label>
                  视频方式
                  <ActivitySelect
                    label="视频方式"
                    disabled={locked}
                    value={b.video_channel ? "channel" : "url"}
                    options={[
                      { value: "url", label: "受控 HTTPS 视频" },
                      { value: "channel", label: "微信视频号" },
                    ]}
                    onChange={(method) =>
                      update(
                        i,
                        method === "channel"
                          ? {
                              type: "video",
                              title: b.title,
                              video_channel: { finder_user_name: "", feed_id: "" },
                            }
                          : { type: "video", title: b.title, url: "" },
                      )
                    }
                  />
                </label>
              )}
              {b.video_channel ? (
                <>
                  <label>
                    视频号 ID
                    <ActivityEditorInput
                      label="视频号 ID"
                      disabled={locked}
                      value={b.video_channel.finder_user_name}
                      onChange={(finder_user_name) =>
                        update(i, {
                          ...b,
                          video_channel: { ...b.video_channel!, finder_user_name },
                        })
                      }
                    />
                  </label>
                  <label>
                    视频 ID
                    <ActivityEditorInput
                      label="视频 ID"
                      disabled={locked}
                      value={b.video_channel.feed_id}
                      onChange={(feed_id) =>
                        update(i, {
                          ...b,
                          video_channel: { ...b.video_channel!, feed_id },
                        })
                      }
                    />
                  </label>
                </>
              ) : (
                <label>
                  HTTPS 地址
                  <ActivityEditorInput
                    label="HTTPS 地址"
                    inputMode="url"
                    disabled={locked}
                    value={b.url || ""}
                    onChange={(url) => update(i, { ...b, url })}
                  />
                </label>
              )}
            </>
          )}
          {b.type === "file" && b.file && (
            <>
              <label>
                显示标题
                <ActivityEditorInput
                  label="显示标题"
                  value={b.title || ""}
                  maxLength={160}
                  disabled={locked}
                  onChange={(title) => update(i, { ...b, title })}
                />
              </label>
              <p>
                已私有审核 · {b.file.kind} · 文件 {b.file.file_id}
              </p>
              <p className="hint">保存草稿后仍需发布，才会出现在小程序。</p>
            </>
          )}
          {b.type === "image_group" && (
            <>
              <div className="review-image-upload">
                <Button tag="button" type="button" variant="outline" disabled={locked}
                  icon={<ImageAddIcon aria-hidden="true" />} onClick={() => fileInputs.current.get(i)?.click()}>
                  批量上传图片
                </Button>
                <input
                  type="file"
                  hidden
                  multiple
                  accept={activityImageAccept.join(",")}
                  disabled={locked}
                  ref={(input) => {
                    if (input) fileInputs.current.set(i, input);
                    else fileInputs.current.delete(i);
                  }}
                  onChange={(event) => void upload(i, Array.from(event.currentTarget.files || []), event.currentTarget)}
                />
                <small>JPG、PNG 或 WebP。原图每张最大 20 MiB，超过 5 MiB 自动压缩。</small>
              </div>
              <div className="review-edit-images">
                {(b.images || []).map((im, j) => (
                  <div key={j} className="review-edit-image">
                    <Image
                      key={im.url}
                      alt={`图片 ${j + 1}`}
                      fit="cover"
                      className="review-image-thumb"
                      src={im.url}
                    />
                    <label>
                      图片说明
                      <ActivityEditorInput
                        label="图片说明"
                        value={im.caption || ""}
                        maxLength={240}
                        disabled={locked}
                        onChange={(caption) =>
                          update(i, {
                            ...b,
                            images: b.images!.map((v, k) =>
                              k === j ? { ...v, caption } : v,
                            ),
                          })
                        }
                      />
                    </label>
                    <div className="detail-block-toolbar review-image-actions">
                      <Button
                        tag="button"
                        type="button"
                        variant="outline"
                        shape="square"
                        icon={<ArrowUpIcon aria-hidden="true" />}
                        aria-label={`前移图片 ${j + 1}`}
                        title={`前移图片 ${j + 1}`}
                        disabled={locked || j === 0}
                        onClick={() => {
                          const images = [...b.images!];
                          [images[j], images[j - 1]] = [images[j - 1], images[j]];
                          update(i, { ...b, images });
                        }}
                      />
                      <Button
                        tag="button"
                        type="button"
                        variant="outline"
                        shape="square"
                        icon={<ArrowDownIcon aria-hidden="true" />}
                        aria-label={`后移图片 ${j + 1}`}
                        title={`后移图片 ${j + 1}`}
                        disabled={locked || j === b.images!.length - 1}
                        onClick={() => {
                          const images = [...b.images!];
                          [images[j], images[j + 1]] = [images[j + 1], images[j]];
                          update(i, { ...b, images });
                        }}
                      />
                      <Button
                        tag="button"
                        type="button"
                        variant="text"
                        theme="danger"
                        shape="square"
                        icon={<DeleteIcon aria-hidden="true" />}
                        aria-label={`删除图片 ${j + 1}`}
                        title={`删除图片 ${j + 1}`}
                        disabled={locked}
                        onClick={() =>
                          update(i, { ...b, images: b.images!.filter((_, k) => k !== j) })
                        }
                      />
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </section>
      ))}
      {uploading && <div role="status"><Loading size="small" text="正在上传图片…" /></div>}
    </div>
  );
}
export function ReviewContentPreview({
  title,
  blocks,
  instanceId,
  emptyDescription = "暂未添加回顾内容",
}: {
  title: string;
  blocks: ReviewPreviewBlock[];
  instanceId?: string;
  emptyDescription?: string;
}) {
  return (
    <div className="review-content-preview">
      <h3>{title || "回顾标题"}</h3>
      {!blocks.length && <Empty size="small" description={emptyDescription} />}
      {blocks.map((b, i) => (
        <div key={i}>
          {b.type === "title" ? (
            <h4>{b.text}</h4>
          ) : b.type === "text" ? (
            <p style={{ whiteSpace: "pre-wrap" }}>{b.text}</p>
          ) : b.type === "image_group" ? (
            <div className="review-preview-images">
              {b.images?.map((im, j) => (
                <figure key={j}>
                  <Image
                    key={im.url}
                    alt={im.caption || `回顾图片 ${j + 1}`}
                    fit="cover"
                    className="review-image-thumb"
                    src={im.url}
                  />
                  {b.is_cover && (
                    <div className="review-preview-cover">
                      <Tag theme="primary" size="small" variant="dark">封面</Tag>
                    </div>
                  )}
                  {im.caption && <figcaption>{im.caption}</figcaption>}
                </figure>
              ))}
            </div>
          ) : b.type === "file" && b.file ? (
            <p>
              {b.is_cover && <Tag theme="primary" size="small" variant="light">封面</Tag>}
              已审核原始资料：{b.title}
              <a
                className="table-link"
                href={
                  instanceId
                    ? `/api/v1/xiangwan/admin/instances/${instanceId}/review-media/${b.file.file_id}/preview`
                    : `/api/v1/xiangwan/admin/media-upload-intents/${b.file.file_id}/preview`
                }
                download
              >
                私有下载核对
              </a>
            </p>
          ) : b.type === "video" ? (
            <div className="review-preview-video">
              {b.video_channel ? (
                <p><PlayCircleIcon aria-hidden="true" /> {b.title} · 视频号回顾</p>
              ) : (
                <video controls preload="metadata" src={b.url} aria-label={b.title} />
              )}
            </div>
          ) : (
            <p>
              <LinkIcon aria-hidden="true" /> {b.title || "资料链接"}
              <small>{b.url}</small>
            </p>
          )}
        </div>
      ))}
    </div>
  );
}
