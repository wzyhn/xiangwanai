"use client";

import { useEffect, useRef, useState } from "react";
import { Button, Textarea } from "tdesign-react";
import { UploadIcon } from "tdesign-icons-react";
import { activityImageAccept, validateActivityImage } from "@/lib/images";
import { ActivityEditorCheckbox } from "./activity-editor-checkbox";
import { ActivityImage } from "./activity-image";
import { displayError } from "@/lib/api";
import type { RegistrationSettings } from "@/lib/types";

export { initialRegistrationSettings } from "@/lib/registration-settings";

export function RegistrationSettingsFields({ value, image, disabled, onChange, onImage, uploadImage, onBusyChange, onError }: {
  value: RegistrationSettings; image: string; disabled: boolean;
  onChange: (value: RegistrationSettings) => void; onImage: (image: string) => void;
  uploadImage: (file: File) => Promise<string>; onBusyChange: (busy: boolean) => void; onError: (message: string) => void;
}) {
  const [uploading, setUploading] = useState(false);
  const active = useRef(true);
  const imageInput = useRef<HTMLInputElement>(null);
  const frozen = disabled || uploading;
  const noticeLength = Array.from(value.notice_text).length;
  const noticeTooLong = noticeLength > 4000;
  const hintTooLong = Array.from(value.group_join_hint).length > 500;
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);

  // The parent owns the upload identity/lifetime fence. A completed upload
  // changes only the form; saving the activity attaches the image.
  async function selectImage(file: File) {
    const error = validateActivityImage(file);
    if (error) { onError(error); return; }
    setUploading(true);
    onBusyChange(true);
    onError("");
    try {
      const url = await uploadImage(file);
      if (active.current) onImage(url);
    } catch (reason) {
      if (active.current) onError(displayError(reason));
    } finally {
      if (active.current) {
        setUploading(false);
        onBusyChange(false);
      }
    }
  }

  return (
    <div className="registration-settings-fields">
      <section aria-label="报名须知设置">
        <h3>报名须知</h3>
        <p className="brand-hero-hint">报名人同意须知后才能提交。取消与退款按平台政策执行，请勿另设期限或承诺到账时间。</p>
        <label>
          须知内容（可选）
          <Textarea aria-label="须知内容（可选）" rows={6} value={value.notice_text} disabled={frozen}
            aria-invalid={noticeTooLong} status={noticeTooLong ? "error" : "default"}
            placeholder="例如：提前 10 分钟到场，携带电脑。留空使用通用提醒。"
            onChange={(notice_text) => onChange({ ...value, notice_text })} />
        </label>
        <small>{noticeLength}/4000 字 · 须知版本 {value.notice_version || "保存后生成"}</small>
      </section>
      <section aria-label="报名成功进群设置">
        <h3>报名成功后进群</h3>
        <ActivityEditorCheckbox checked={value.group_join_enabled} disabled={frozen}
          onChange={(group_join_enabled) => onChange({ ...value, group_join_enabled })}>
          显示扫码进群
        </ActivityEditorCheckbox>
        <p className="brand-hero-hint">只有具备有效报名资格的本人可以查看群图片。</p>
        {value.group_join_enabled && <>
          {image && <div className="registration-group-preview"><ActivityImage src={image} alt="进群图片预览" /></div>}
          <Button tag="button" type="button" variant="outline" disabled={frozen} loading={uploading}
            icon={<UploadIcon aria-hidden="true" />} onClick={() => imageInput.current?.click()}>
            {uploading ? "正在上传进群图片…" : image ? "更换进群图片" : "添加进群图片"}
          </Button>
          <input ref={imageInput} type="file" hidden accept={activityImageAccept.join(",")}
            disabled={frozen} onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (file && !frozen) void selectImage(file);
            }} />
          <label>
            进群提示（可选）
            <Textarea aria-label="进群提示（可选）" rows={2} value={value.group_join_hint} disabled={frozen}
              aria-invalid={hintTooLong} status={hintTooLong ? "error" : "default"}
              placeholder="长按识别二维码进群，获取活动通知与参与指引。"
              onChange={(group_join_hint) => onChange({ ...value, group_join_hint })} />
          </label>
          {image && <Button tag="button" type="button" variant="text" theme="danger" disabled={frozen}
            onClick={() => { onImage(""); onChange({ ...value, group_join_enabled: false }); }}>
            移除进群图片
          </Button>}
        </>}
      </section>
    </div>
  );
}
