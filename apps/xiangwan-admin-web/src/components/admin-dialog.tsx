"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { CloseIcon } from "tdesign-icons-react";
import { Button, DialogCard } from "tdesign-react";

// The native modal supplies focus containment and background inertness for the TDesign card.
export function AdminDialog({
  title,
  children,
  onClose,
  busy = false,
  placement = "center",
  closeLabel,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  busy?: boolean;
  placement?: "center" | "compact" | "drawer";
  closeLabel?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const focused = document.activeElement;
    const overflow = document.body.style.overflow;
    const modal = ref.current;
    modal?.showModal();
    document.body.style.overflow = "hidden";
    return () => {
      modal?.close();
      document.body.style.overflow = overflow;
      if (focused instanceof HTMLElement) focused.focus();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={placement === "center" ? "admin-dialog" : `admin-dialog admin-${placement}`}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <DialogCard className="admin-dialog-card" closeBtn={false} footer={false}
        header={<div className="admin-dialog-head">
          <h2>{title}</h2>
          <Button
            tag="button"
            type="button"
            variant="text"
            shape="square"
            icon={<CloseIcon aria-hidden="true" />}
            aria-label={closeLabel ?? `关闭${title}`}
            disabled={busy}
            onClick={onClose}
          />
        </div>}
      >
        <div className="admin-dialog-body">{children}</div>
      </DialogCard>
    </dialog>
  );
}
