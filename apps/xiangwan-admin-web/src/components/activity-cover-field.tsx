"use client";

import { useId, useRef, useState, type RefObject } from "react";
import { DeleteIcon, ImageAddIcon } from "tdesign-icons-react";
import { Button, Image, Loading } from "tdesign-react";
import { activityImageAccept, resolveActivityImageUrl } from "@/lib/images";

export function ActivityCoverField({ value, uploading, disabled, error, onFile, onRemove, inputRef }: {
  value: string;
  uploading: boolean;
  disabled?: boolean;
  error?: string;
  onFile: (file: File) => void;
  onRemove: () => void;
  inputRef?: RefObject<HTMLInputElement | null>;
}) {
  const localInput = useRef<HTMLInputElement>(null);
  const fileInput = inputRef || localInput;
  const hintId = useId();
  const [failedImage, setFailedImage] = useState("");
  const [previewAttempt, setPreviewAttempt] = useState(0);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  return <div className="activity-cover-field full">
    <div className="activity-cover-label"><b>活动封面</b><span>选填</span></div>
    <div className="activity-cover-control">
      <Button tag="button" type="button" variant="outline"
        className={`activity-cover-target${value ? " has-cover" : ""}`} data-activity-field="coverImageUrl"
        disabled={disabled || uploading} aria-describedby={hintId}
        aria-label={uploading ? "正在上传…" : value ? "更换活动封面" : "添加活动封面"}
        onClick={() => fileInput.current?.click()}>
        <span className="activity-cover-preview">
          {value && failedImage !== value
            ? <Image className="activity-cover-image" fit="cover" key={`${value}:${previewAttempt}`}
                src={resolveActivityImageUrl(value)} alt="当前活动封面" onError={() => setFailedImage(value)} />
            : <ImageAddIcon aria-hidden="true" />}
          <span className="activity-cover-caption">{uploading ? <Loading size="small" text="正在上传…" /> : value ? "更换活动封面" : "添加活动封面"}</span>
        </span>
      </Button>
      <input ref={fileInput} type="file" className="activity-cover-file" aria-label="选择活动封面文件"
        accept={activityImageAccept.join(",")} disabled={disabled || uploading}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) { setSelectedFile(file); onFile(file); }
        }} />
      <div className="activity-cover-help">
        <p id={hintId}>建议使用 3:4 竖版海报，首页按此比例居中裁切，请将标题和日期放在中间区域。支持 JPG、PNG、WebP，原图最大 20 MiB，超过 5 MiB 会自动压缩。</p>
        <small>封面用于首页、确认报名和分享；详情正文的图片单独添加。上传后需保存活动。</small>
        {value && failedImage === value && <div role="status"><p>封面预览暂时加载失败，已保存的图片地址仍保留。</p><Button type="button" variant="outline" onClick={() => { setFailedImage(""); setPreviewAttempt(n => n + 1); }}>重新加载预览</Button></div>}
        {value && <Button tag="button" type="button" variant="text" icon={<DeleteIcon aria-hidden="true" />} disabled={disabled || uploading} onClick={onRemove}>移除封面</Button>}
      </div>
    </div>
    {uploading && <p className="activity-field-feedback" role="status">正在上传封面，请稍候。</p>}
    {error && <p className="activity-field-feedback error" role="alert">{error}</p>}
    {error && selectedFile && <Button tag="button" type="button" variant="outline" disabled={disabled || uploading}
      onClick={() => onFile(selectedFile)}>重试上传已选封面</Button>}
  </div>;
}
