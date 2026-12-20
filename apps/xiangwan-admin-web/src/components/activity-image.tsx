"use client";
import { useState } from "react";
import { Button, Image } from "tdesign-react";
import { resolveActivityImageUrl } from "@/lib/images";

export function ActivityImage({ src, alt }: { src: string; alt: string }) {
  const [attempt, setAttempt] = useState(0);
  // Image owns the failure state for each mount, including its async URL probe.
  return (
    <Image key={`${src}:${attempt}`} className="activity-image" fit="contain"
      src={resolveActivityImageUrl(src)} alt={alt} loading={<span aria-hidden="true" />}
      error={
        <div className="preview-image-fallback" role="status">
          <p>图片暂时加载失败，图片地址仍保留。</p>
          <Button tag="button" type="button" variant="text" onClick={() => setAttempt((value) => value + 1)}>
            重新加载图片
          </Button>
        </div>
      } />
  );
}
