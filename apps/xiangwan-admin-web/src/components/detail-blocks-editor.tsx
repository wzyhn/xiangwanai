"use client";

import {
  ArrowDownIcon,
  ArrowUpIcon,
  TextformatBoldIcon,
  ImageAddIcon,
  LinkIcon,
  DeleteIcon,
  TypographyIcon,
} from "tdesign-icons-react";
import { useEffect, useId, useRef, useState } from "react";
import { Button, Image, Textarea } from "tdesign-react";
import { ActivityEditorInput } from "./activity-editor-input";
import { displayError } from "@/lib/api";
import {
  activityImageAccept,
  resolveActivityImageUrl,
  uploadActivityImage,
  validateActivityImage,
} from "@/lib/images";
import {
  detailBlockImages,
  detailBlockImageMaxCount,
  detailBlockMaxCount,
} from "@/lib/detail-blocks";
import type { InstanceDetailBlock } from "@/lib/types";
export {
  canonicalDetailBlocks,
  detailBlockBodyMaxRunes,
  isDetailBlockList,
  serializeDetailBlocks,
  validateDetailBlocks,
} from "@/lib/detail-blocks";

export function DetailBlocksEditor({
  blocks,
  onChange,
  disabled,
  onError,
  onBusyChange,
  coverImageUrl = "",
  maxBlocks = detailBlockMaxCount,
  uploadImage = uploadActivityImage,
}: {
  blocks: InstanceDetailBlock[];
  onChange: (blocks: InstanceDetailBlock[]) => void;
  disabled: boolean;
  onError: (message: string) => void;
  onBusyChange?: (busy: boolean) => void;
  coverImageUrl?: string;
  maxBlocks?: number;
  uploadImage?: (file: File) => Promise<string>;
}) {
  const editorId = useId();
  const [uploading, setUploading] = useState<number | null>(null);
  const [progress, setProgress] = useState("");
  const blocksRef = useRef(blocks);
  const active = useRef(true);
  useEffect(() => {
    blocksRef.current = blocks;
  }, [blocks]);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const locked = disabled || uploading !== null;
  function change(next: InstanceDetailBlock[]) {
    blocksRef.current = next;
    onChange(next);
  }
  function update(index: number, block: InstanceDetailBlock) {
    change(blocksRef.current.map((item, position) => (position === index ? block : item)));
  }
  function move(index: number, offset: number) {
    const next = [...blocksRef.current];
    [next[index], next[index + offset]] = [next[index + offset], next[index]];
    change(next);
  }
  async function upload(index: number, files: File[], input: HTMLInputElement) {
    const block = blocksRef.current[index];
    if (locked || block?.type !== "image" || !files.length) return;
    const existing = detailBlockImages(block);
    const error = files.map(validateActivityImage).find(Boolean);
    if (error || files.length + existing.length > detailBlockImageMaxCount) {
      onError(error || `每组最多 ${detailBlockImageMaxCount} 张图片，请减少选择的文件`);
      input.value = "";
      return;
    }
    setUploading(index);
    onBusyChange?.(true);
    onError("");
    let added = 0;
    try {
      for (const file of files) {
        if (!active.current) return;
        setProgress(`正在上传 ${added + 1}/${files.length}`);
        const url = await uploadImage(file);
        if (!active.current) return;
        const current = blocksRef.current[index];
        if (current?.type !== "image") return;
        update(index, { type: "image", images: [...detailBlockImages(current), { url }] });
        added += 1;
      }
    } catch (reason) {
      if (active.current)
        onError(
          `已上传 ${added}/${files.length} 张。${displayError(reason)} 已成功图片保留，请重新选择剩余文件。`,
        );
    } finally {
      input.value = "";
      if (active.current) {
        setUploading(null);
        setProgress("");
        onBusyChange?.(false);
      }
    }
  }
  const labels = { title: "标题", text: "文本", image: "图片组", link: "链接" };
  function containsCover(items: InstanceDetailBlock[]) {
    return items.some(
      (block) =>
        block.type === "image" &&
        detailBlockImages(block).some((image) => image.url === coverImageUrl),
    );
  }
  const coverIncluded = containsCover(blocks);

  function addBlock(block: InstanceDetailBlock) {
    if (locked || blocksRef.current.length >= maxBlocks) return;
    change([...blocksRef.current, block]);
  }

  return (
    <div className="detail-block-editor">
      <div className="detail-block-toolbar" role="group" aria-label="添加活动详情块">
        <Button
          tag="button"
          type="button"
          variant="outline"
          icon={<TextformatBoldIcon aria-hidden="true" />}
          disabled={locked || blocks.length >= maxBlocks}
          onClick={() => addBlock({ type: "title", title: "" })}
        >
          添加标题
        </Button>
        <Button
          tag="button"
          type="button"
          variant="outline"
          icon={<TypographyIcon aria-hidden="true" />}
          disabled={locked || blocks.length >= maxBlocks}
          onClick={() => addBlock({ type: "text", body: "" })}
        >
          添加文本
        </Button>
        <Button
          tag="button"
          type="button"
          variant="outline"
          icon={<ImageAddIcon aria-hidden="true" />}
          disabled={locked || blocks.length >= maxBlocks}
          onClick={() => addBlock({ type: "image", images: [] })}
        >
          添加图片组
        </Button>
        <Button
          tag="button"
          type="button"
          variant="outline"
          icon={<LinkIcon aria-hidden="true" />}
          disabled={locked || blocks.length >= maxBlocks}
          onClick={() => addBlock({ type: "link", title: "", url: "" })}
        >
          添加链接
        </Button>
        {coverImageUrl && (
          <Button
            tag="button"
            type="button"
            variant="outline"
            icon={<ImageAddIcon aria-hidden="true" />}
            disabled={locked || blocks.length >= maxBlocks || coverIncluded}
            onClick={() => {
              if (
                locked ||
                blocksRef.current.length >= maxBlocks ||
                containsCover(blocksRef.current)
              )
                return;
              change([{ type: "image", images: [{ url: coverImageUrl }] }, ...blocksRef.current]);
            }}
          >
            {coverIncluded ? "封面已加入详情" : "将封面加入详情"}
          </Button>
        )}
        <span className="brand-hero-hint">
          {blocks.length}/{maxBlocks} 块
        </span>
      </div>
      {!blocks.length && (
        <p className="detail-block-empty">暂未添加活动详情，点击上方按钮开始编辑。</p>
      )}
      {blocks.map((block, index) => {
        const imageInputId = editorId + "-images-" + index;
        const titleLabel = block.type === "link" ? "链接标题" : "标题";
        return (
          <section
            className="detail-block-item"
            key={index}
            aria-label={`第 ${index + 1} 块${labels[block.type]}`}
          >
            <div className="detail-block-head">
              <strong>
                {index + 1} · {labels[block.type]}
              </strong>
              <div className="detail-block-order">
                <Button
                  tag="button"
                  type="button"
                  variant="outline"
                  shape="square"
                  aria-label="上移"
                  title="上移"
                  icon={<ArrowUpIcon aria-hidden="true" />}
                  disabled={locked || index === 0}
                  onClick={() => move(index, -1)}
                />
                <Button
                  tag="button"
                  type="button"
                  variant="outline"
                  shape="square"
                  aria-label="下移"
                  title="下移"
                  icon={<ArrowDownIcon aria-hidden="true" />}
                  disabled={locked || index === blocks.length - 1}
                  onClick={() => move(index, 1)}
                />
                <Button
                  tag="button"
                  type="button"
                  theme="danger"
                  variant="text"
                  shape="square"
                  aria-label="删除块"
                  title="删除块"
                  icon={<DeleteIcon aria-hidden="true" />}
                  disabled={locked}
                  onClick={() =>
                    change(blocksRef.current.filter((_, position) => position !== index))
                  }
                />
              </div>
            </div>
            {(block.type === "title" || block.type === "link") && (
              <label>
                <span className="detail-field-heading">
                  {titleLabel}{" "}
                  <span className="required-mark" aria-hidden="true">
                    *
                  </span>
                </span>
                <ActivityEditorInput
                  label={titleLabel}
                  required
                  value={block.title}
                  disabled={locked}
                  onChange={(title) => update(index, { ...block, title })}
                  placeholder={block.type === "title" ? "例如：活动安排" : "例如：活动资料"}
                />
                <span className="field-count">{[...block.title].length}/120</span>
              </label>
            )}
            {block.type === "text" && (
              <label>
                <span className="detail-field-heading">
                  文本{" "}
                  <span className="required-mark" aria-hidden="true">
                    *
                  </span>
                </span>
                <Textarea
                  aria-label="文本"
                  required
                  rows={5}
                  value={block.body}
                  disabled={locked}
                  onChange={(body) => update(index, { ...block, body: String(body) })}
                  placeholder="填写正文，支持换行"
                />
                <span className="field-count">{[...block.body].length}/4000</span>
              </label>
            )}
            {block.type === "link" && (
              <label>
                <span className="detail-field-heading">
                  HTTPS 链接{" "}
                  <span className="required-mark" aria-hidden="true">
                    *
                  </span>
                </span>
                <ActivityEditorInput
                  label="HTTPS 链接"
                  required
                  type="url"
                  value={block.url}
                  disabled={locked}
                  placeholder="https://…"
                  onChange={(url) => update(index, { ...block, url })}
                />
              </label>
            )}
            {block.type === "image" && (
              <>
                <div className="detail-upload-picker">
                  <input
                    id={imageInputId}
                    type="file"
                    hidden
                    multiple
                    aria-label="选择本组图片文件"
                    accept={activityImageAccept.join(",")}
                    disabled={locked || detailBlockImages(block).length >= detailBlockImageMaxCount}
                    onChange={(event) =>
                      void upload(
                        index,
                        Array.from(event.currentTarget.files || []),
                        event.currentTarget,
                      )
                    }
                  />
                  <Button
                    tag="button"
                    type="button"
                    variant="outline"
                    icon={<ImageAddIcon aria-hidden="true" />}
                    disabled={locked || detailBlockImages(block).length >= detailBlockImageMaxCount}
                    onClick={() => document.getElementById(imageInputId)?.click()}
                  >
                    批量添加图片
                  </Button>
                  <p className="brand-hero-hint">
                    支持 JPG、PNG、WebP。每张原图最多 20 MiB，超过 5 MiB 会自动压缩。
                  </p>
                </div>
                {uploading === index && <p role="status">{progress}，上传完成后可保存。</p>}
                <div className="detail-image-list">
                  {detailBlockImages(block).map((image, imageIndex, images) => (
                    <div className="detail-image-item" key={`${imageIndex}-${image.url}`}>
                      <Image
                        className="detail-image-thumb"
                        fit="cover"
                        alt={`图片 ${imageIndex + 1}`}
                        src={resolveActivityImageUrl(image.url)}
                      />
                      <label>
                        图片 {imageIndex + 1} 说明（可选）
                        <ActivityEditorInput
                          label={`图片 ${imageIndex + 1} 说明（可选）`}
                          value={image.caption || ""}
                          disabled={locked}
                          onChange={(caption) =>
                            update(index, {
                              type: "image",
                              images: images.map((item, position) =>
                                position === imageIndex ? { ...item, caption } : item,
                              ),
                            })
                          }
                        />
                        <span className="field-count">{[...(image.caption || "")].length}/200</span>
                      </label>
                      <div className="detail-block-toolbar">
                        {([-1, 1] as const).map((offset) => {
                          const label = `图片 ${imageIndex + 1}${offset === -1 ? "上移" : "下移"}`;
                          return (
                            <Button
                              tag="button"
                              type="button"
                              variant="outline"
                              shape="square"
                              key={offset}
                              aria-label={label}
                              title={label}
                              icon={
                                offset === -1 ? (
                                  <ArrowUpIcon aria-hidden="true" />
                                ) : (
                                  <ArrowDownIcon aria-hidden="true" />
                                )
                              }
                              disabled={
                                locked ||
                                imageIndex + offset < 0 ||
                                imageIndex + offset >= images.length
                              }
                              onClick={() => {
                                const next = [...images];
                                [next[imageIndex], next[imageIndex + offset]] = [
                                  next[imageIndex + offset],
                                  next[imageIndex],
                                ];
                                update(index, { type: "image", images: next });
                              }}
                            />
                          );
                        })}
                        <Button
                          tag="button"
                          type="button"
                          theme="danger"
                          variant="text"
                          icon={<DeleteIcon aria-hidden="true" />}
                          disabled={locked}
                          aria-label={`删除图片 ${imageIndex + 1}`}
                          onClick={() =>
                            update(index, {
                              type: "image",
                              images: images.filter((_, position) => position !== imageIndex),
                            })
                          }
                        >
                          删除图片
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
                <p className="brand-hero-hint">
                  本组 {detailBlockImages(block).length}/{detailBlockImageMaxCount} 张
                </p>
              </>
            )}
          </section>
        );
      })}
    </div>
  );
}
