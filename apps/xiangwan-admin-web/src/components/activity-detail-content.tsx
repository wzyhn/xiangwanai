"use client";
import { useState } from "react";
import { Button } from "tdesign-react";
import { canonicalDetailBlocks, detailBlockImages } from "@/lib/detail-blocks";
import { ActivityImage } from "./activity-image";
import type { InstanceDetailBlock } from "@/lib/types";

export function ActivityDetailContent({ blocks, headingLevel = 3 }: { blocks: InstanceDetailBlock[]; headingLevel?: 3 | 4 | 5 }) {
  const [notice, setNotice] = useState("");
  const Heading = headingLevel === 5 ? "h5" : headingLevel === 4 ? "h4" : "h3";
  return (
    <div className="activity-block-render">
      {canonicalDetailBlocks(blocks).map((block, index) => {
        if (block.type === "title") return <Heading key={index}>{block.title || "标题待填写"}</Heading>;
        if (block.type === "text") return <p key={index}>{block.body || "文本待填写"}</p>;
        if (block.type === "link")
          return (
            <Button
              tag="button"
              type="button"
              variant="outline"
              className="activity-content-link"
              key={index}
              disabled={!block.url}
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(block.url);
                  setNotice("链接已复制");
                } catch {
                  setNotice("复制失败，请稍后重试");
                }
              }}
            >
              {block.title || "链接待填写"}
              <small>点击复制链接 ↗</small>
            </Button>
          );
        return (
          <div className="activity-content-images" key={index}>
            {detailBlockImages(block).map((image, position) => (
              <div key={`${position}-${image.url}`}>
                <ActivityImage src={image.url} alt={image.caption || `活动图片 ${position + 1}`} />
                {image.caption && <small>{image.caption}</small>}
              </div>
            ))}
          </div>
        );
      })}
      {notice && <p role="status">{notice}</p>}
    </div>
  );
}
