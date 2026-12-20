"use client";

import { useState } from "react";
import { Button, Textarea } from "tdesign-react";
import { AdminDialog } from "@/components/admin-dialog";

export function PeopleReasonDialog({ title, description, originalReason, onClose, onConfirm }: {
  title: string;
  description: string;
  originalReason?: string;
  onClose: () => void;
  onConfirm: (reason: string) => void;
}) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  return (
    <AdminDialog title={title} placement="compact" onClose={onClose}>
      <form onSubmit={(event) => {
        event.preventDefault();
        const value = originalReason ?? reason.trim();
        if (!value || [...value].length > 500) {
          setError("请填写 500 字以内的原因");
          return;
        }
        onConfirm(value);
      }}>
        <p>{description}</p>
        {originalReason ? (
          <p className="people-operation-reason"><strong>原操作原因</strong> {originalReason}</p>
        ) : (
          <label>
            原因 <span className="required-mark" aria-hidden="true">*</span>
            <Textarea aria-label="原因" autofocus required rows={4} maxLength={500} value={reason}
              onChange={(value) => { setReason(value); setError(""); }} />
          </label>
        )}
        {error && <p role="alert" className="inline-message error">{error}</p>}
        <div className="admin-dialog-actions">
          <Button tag="button" type="button" variant="outline" onClick={onClose}>取消</Button>
          <Button tag="button" type="submit" theme="primary">{originalReason ? "按原请求重试" : "继续"}</Button>
        </div>
      </form>
    </AdminDialog>
  );
}
