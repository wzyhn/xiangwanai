"use client";
import { OwnedRecoveryStatus } from "@/components/owned-recovery-status";

import { useEffect, useRef, useState } from "react";
import { Button } from "tdesign-react";
import { DownloadIcon, UploadIcon } from "tdesign-icons-react";
import { apiBinaryUpload, apiDownload, displayError, operationKey } from "@/lib/api";
import { reviewMediaChoice, reviewMediaSHA256, type ReviewMediaKind } from "@/lib/review-media";
import type { ReviewBlock } from "@/lib/managed-review";
import { requestConfirmation } from "@/lib/required-reason-dialog";
import { useOwnedRecovery } from "./use-owned-recovery";
import { ActivityEditorInput } from "./activity-editor-input";

type Upload = {
  operation: string;
  instance: string;
  kind: ReviewMediaKind;
  mime: string;
  size: number;
  sha256: string;
  phase: "upload" | "confirmed" | "approved";
  review?: { operation: string; reason: string };
};
type Receipt = { file_id: string; instance_id: string; sha256: string; confirmed_at?: string };
function valid(v: unknown): v is Upload {
  if (!v || typeof v !== "object") return false;
  const p = v as Upload;
  return (
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(p.operation) &&
    /^[0-9a-f-]{36}$/.test(p.instance) &&
    ["photo", "video", "audio", "material"].includes(p.kind) &&
    [
      "image/jpeg",
      "image/png",
      "image/webp",
      "video/mp4",
      "audio/mpeg",
      "application/pdf",
    ].includes(p.mime) &&
    Number.isSafeInteger(p.size) &&
    p.size > 0 &&
    p.size <= 200 * 1024 * 1024 &&
    /^[0-9a-f]{64}$/.test(p.sha256) &&
    ["upload", "confirmed", "approved"].includes(p.phase) &&
    (!p.review ||
      (typeof p.review.reason === "string" &&
        p.review.reason.trim().length > 0 &&
        Array.from(p.review.reason).length <= 500 &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
          p.review.operation,
        )))
  );
}

export function PrivateMediaUploader({
  instanceId,
  disabled,
  onAdd,
  onBusy,
}: {
  instanceId: string;
  disabled: boolean;
  onAdd: (block: ReviewBlock) => void;
  onBusy: (value: boolean) => void;
}) {
  const recovery = useOwnedRecovery("xiangwan-private-media-v2:" + instanceId);
  const [pending, setPending] = useState<Upload | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [opened, setOpened] = useState(false);
  const [reason, setReason] = useState("");
  const [title, setTitle] = useState("");
  const selected = useRef<File | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (!recovery.ready || !recovery.raw) return;
    try {
      const p: unknown = JSON.parse(recovery.raw);
      if (!valid(p) || p.instance !== instanceId) throw Error();
      setPending(p);
      setReason(p.review?.reason || "");
    } catch {
      recovery.block();
    }
  }, [recovery, instanceId]);
  function retain(next: Upload, old?: Upload) {
    recovery.write(JSON.stringify(next), old ? JSON.stringify(old) : undefined);
    setPending(next);
  }
  function receiptMatches(receipt: Receipt, p: Upload) {
    if (
      receipt.file_id !== p.operation ||
      receipt.instance_id !== p.instance ||
      receipt.sha256 !== p.sha256
    )
      throw Error("文件回执与原请求不一致，请保留原记录。");
  }
  async function run(p: Upload) {
    if (busy || !recovery.ready) return;
    setBusy(true);
    onBusy(true);
    setError("");
    try {
      retain(p);
      const base = "/media-upload-intents/" + p.operation;
      if (p.phase === "upload") {
        setProgress("正在核对私有上传记录…");
        const issued = await recovery.request<Receipt>("/media-upload-intents", {
          method: "POST",
          headers: await recovery.headers(p.operation),
          body: JSON.stringify({
            instance_id: p.instance,
            kind: p.kind,
            mime: p.mime,
            size: p.size,
            sha256: p.sha256,
          }),
        });
        receiptMatches(issued, p);
        if (!issued.confirmed_at) {
          const file = selected.current;
          if (!file || file.size !== p.size || (await reviewMediaSHA256(file)) !== p.sha256)
            throw Error("请选择同一份原文件后继续，系统会校验内容摘要。");
          const identity = await recovery.check();
          setProgress("正在上传原文件，请保持页面打开…");
          const staged = await apiBinaryUpload<Receipt>(base + "/bytes", file, {
            "X-Xiangwan-CSRF-Token": identity.csrf,
          });
          await recovery.check();
          receiptMatches(staged, p);
          setProgress("正在校验原文件完整性…");
          const confirmed = await recovery.request<Receipt>(base + "/confirmation", {
            method: "POST",
            body: JSON.stringify({ sha256: p.sha256 }),
          });
          receiptMatches(confirmed, p);
        }
        const next = { ...p, phase: "confirmed" as const };
        retain(next, p);
        p = next;
      }
      if (p.review && p.phase === "confirmed") {
        setProgress("正在记录人工审核结果…");
        const result = await recovery.request<{
          file_id: string;
          sha256: string;
          decision: string;
        }>(base + "/reviews", {
          method: "POST",
          headers: await recovery.headers(p.review.operation),
          body: JSON.stringify({ sha256: p.sha256, decision: "approved", reason: p.review.reason }),
        });
        if (
          result.file_id !== p.operation ||
          result.sha256 !== p.sha256 ||
          result.decision !== "approved"
        )
          throw Error("审核回执不一致");
        retain({ ...p, phase: "approved" }, p);
      }
    } catch (cause) {
      if (mounted.current) setError(displayError(cause) + "。原文件记录仍保留，重试会沿用原请求。");
    } finally {
      if (mounted.current) {
        setBusy(false);
        onBusy(false);
      }
    }
  }
  async function select(file: File) {
    if (busy || disabled) return;
    const choice = reviewMediaChoice(file.name, file.type, file.size);
    if (!choice) {
      setError(
        "支持 JPG、PNG、WebP（10MB）、MP4（200MB）、MP3（50MB）、PDF（20MB）。请检查格式与大小。",
      );
      return;
    }
    setBusy(true);
    onBusy(true);
    setError("");
    try {
      const hash = await reviewMediaSHA256(file);
      if (
        pending &&
        (hash !== pending.sha256 || file.size !== pending.size || choice.mime !== pending.mime)
      )
        throw Error("有未完成的原文件记录，请选择同一文件完成核对。");
      selected.current = file;
      const p = pending || {
        operation: operationKey(),
        instance: instanceId,
        kind: choice.kind,
        mime: choice.mime,
        size: file.size,
        sha256: hash,
        phase: "upload" as const,
      };
      retain(p);
      setTitle(file.name.replace(/\.[^.]+$/, "").slice(0, 160));
      setOpened(false);
      setBusy(false);
      onBusy(false);
      await run(p);
    } catch (cause) {
      setError(displayError(cause));
      setBusy(false);
      onBusy(false);
    }
  }
  async function download() {
    if (!pending || busy) return;
    setBusy(true);
    onBusy(true);
    setError("");
    setProgress("正在读取原文件供核对…");
    try {
      await recovery.check();
      const blob = await apiDownload(
        `/media-upload-intents/${pending.operation}/preview`,
        undefined,
        300_000,
      );
      await recovery.check();
      const object = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = object;
      a.download = `review-${pending.operation}.${pending.mime.split("/")[1] === "mpeg" ? "mp3" : pending.mime.split("/")[1]}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(object), 30_000);
      setOpened(true);
    } catch (cause) {
      setError(displayError(cause));
    } finally {
      setBusy(false);
      onBusy(false);
    }
  }
  return (
    <section className="leader-edit-card">
      <OwnedRecoveryStatus recovery={recovery} />
      {busy && <p role="status">{progress || "正在校验并处理原文件…"}</p>}
      <h3>上传原始资料</h3>
      <p>
        上传后先私有暂存。请完整核对文件内容、使用授权与安全性，填写审核说明后再添加到草稿。这里记录人工审核，不代表自动查毒结果。
      </p>
      {(error || recovery.error) && (
        <div className="inline-message error" role="alert">
          {error || recovery.error}
          {recovery.canRetry && (
            <Button type="button" variant="text" onClick={() => recovery.retry()}>
              重新核对账号
            </Button>
          )}
        </div>
      )}
      {!pending || pending.phase === "upload" ? (
        <div>
          <input
            ref={fileInput}
            type="file"
            hidden
            aria-label="原始资料文件"
            accept=".jpg,.jpeg,.png,.webp,.mp4,.mp3,.pdf"
            disabled={disabled || busy || !recovery.ready}
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void select(file);
              event.target.value = "";
            }}
          />
          <Button type="button" variant="outline" icon={<UploadIcon aria-hidden="true" />}
            disabled={disabled || busy || !recovery.ready} onClick={() => fileInput.current?.click()}>
            {pending ? "重选同一原文件继续" : "选择原文件"}
          </Button>
        </div>
      ) : (
        <p>
          文件已{pending.phase === "approved" ? "审核" : "私有暂存"} ·{" "}
          {(pending.size / 1024 / 1024).toFixed(1)} MB
        </p>
      )}
      {pending && pending.phase === "upload" && (
        <Button
          type="button"
          variant="outline"
          disabled={busy || disabled || !recovery.ready}
          onClick={() => void run(pending)}
        >
          核对并继续原上传
        </Button>
      )}
      {pending?.phase === "confirmed" && (
        <>
          <Button
            type="button"
            variant="outline"
            icon={<DownloadIcon aria-hidden="true" />}
            disabled={busy || disabled}
            onClick={() => void download()}
          >
            下载并核对原文件
          </Button>
          <label>
            人工审核说明
            <ActivityEditorInput
              label="人工审核说明"
              maxLength={500}
              value={reason}
              disabled={busy || disabled || !!pending.review}
              onChange={setReason}
              placeholder="说明已核对的内容、授权与安全性"
            />
          </label>
          <Button
            type="button"
            theme="primary"
            disabled={
              busy ||
              disabled ||
              (!opened && !pending.review) ||
              (!reason.trim() && !pending.review)
            }
            onClick={async () => {
              if (!pending.review && !(await requestConfirmation({
                title: "确认人工审核文件",
                description: "确认已核对原文件内容与授权，允许将它选入待发布资料。",
                confirmLabel: "确认审核通过", confirmTheme: "primary",
              }))) return;
              if (!mounted.current) return;
              const next = pending.review ? pending
                : { ...pending, review: { operation: operationKey(), reason: reason.trim() } };
              try {
                await recovery.check();
                retain(next, pending);
                void run(next);
              } catch (error) {
                if (mounted.current) setError(displayError(error));
              }
            }}
          >
            {pending.review ? "核对原审核请求" : "确认人工审核通过"}
          </Button>
        </>
      )}
      {pending?.phase === "approved" && (
        <>
          <label>
            资料显示标题
            <ActivityEditorInput
              label="资料显示标题"
              maxLength={160}
              value={title}
              disabled={busy || disabled}
              onChange={setTitle}
            />
          </label>
          <Button
            type="button"
            theme="primary"
            disabled={disabled || busy || !title.trim()}
            onClick={() => {
              onAdd({
                type: "file",
                title: title.trim(),
                file: {
                  file_id: pending.operation,
                  kind: pending.kind,
                  sha256: pending.sha256,
                  reviewed: true,
                },
              });
              if (recovery.clear(JSON.stringify(pending))) {
                setPending(null);
                selected.current = null;
                setTitle("");
                setReason("");
                setOpened(false);
              }
            }}
          >
            添加到当前草稿
          </Button>
        </>
      )}
      {pending && pending.phase !== "approved" && !pending.review && (
        <Button
          type="button"
          variant="outline"
          disabled={disabled || busy}
          onClick={async () => {
            if (!(await requestConfirmation({
              title: "放弃暂存文件",
              description: "私有上传记录会保留，未绑定文件按保留期清理。",
              confirmLabel: "放弃文件",
            })) || !mounted.current) return;
            try {
              await recovery.check();
              if (!recovery.clear(JSON.stringify(pending))) throw Error("暂存文件记录已变化，请刷新后核对。");
              setPending(null);
              selected.current = null;
              setTitle("");
              setReason("");
              setOpened(false);
              setError("");
            } catch (error) {
              if (mounted.current) setError(displayError(error));
            }
          }}
        >
          不再选用此暂存文件
        </Button>
      )}
    </section>
  );
}
