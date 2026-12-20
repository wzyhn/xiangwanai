"use client";
import type { OperatorWrite } from "@/lib/operator-write-recovery";
import { Button } from "tdesign-react";

export function OperatorWriteStatus({
  pending,
  busy,
  error,
  onRetry,
}: {
  pending: OperatorWrite | null;
  busy: boolean;
  error: string;
  onRetry: () => void;
}) {
  return (
    <>
      {error && (
        <p className="inline-message error" role="alert">
          {error}
        </p>
      )}
      {pending && (
        <section className="inline-message warning" role="status">
          <p>待核对：{pending.label}。原内容、版本和操作已保留，请先确认这次操作。</p>
          <Button type="button" variant="outline" disabled={busy} onClick={onRetry}>
            {busy ? "正在核对…" : "核对原操作并重试"}
          </Button>
        </section>
      )}
    </>
  );
}
