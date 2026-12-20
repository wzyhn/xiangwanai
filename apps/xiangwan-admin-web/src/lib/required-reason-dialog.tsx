"use client";

import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { Button, DialogCard, Textarea } from "tdesign-react";

type ReasonDialogOptions = { title: string; description?: string; initialValue?: string };
type ConfirmationOptions = { title: string; description: string; confirmLabel?: string; confirmTheme?: "primary" | "danger" };

let openDialog: HTMLDialogElement | null = null;

function showDecision<T>(
  { title, description }: { title: string; description?: string },
  cancelled: T,
  initialFocus: string,
  content: (finish: (decision: T) => void, id: string) => ReactNode,
): Promise<T> {
  if (openDialog) return Promise.resolve(cancelled);

  return new Promise((resolve) => {
    const previousFocus = document.activeElement;
    const dialog = document.createElement("dialog");
    const id = `operator-decision-${crypto.randomUUID()}`;
    dialog.className = "required-reason-dialog";
    dialog.setAttribute("aria-labelledby", `${id}-title`);
    if (description) dialog.setAttribute("aria-describedby", `${id}-description`);
    document.body.append(dialog);
    const root = createRoot(dialog);
    openDialog = dialog;

    function finish(decision: T) {
      if (openDialog !== dialog) return;
      openDialog = null;
      try {
        dialog.close();
        root.unmount();
      } finally {
        dialog.remove();
        if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
        resolve(decision);
      }
    }

    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      finish(cancelled);
    });
    dialog.addEventListener("close", () => finish(cancelled));

    try {
      flushSync(() => root.render(
        <DialogCard closeBtn={false} footer={false} header={<h2 id={`${id}-title`}>{title}</h2>}>
          {description && <p id={`${id}-description`} className="confirmation-description">{description}</p>}
          {content(finish, id)}
        </DialogCard>,
      ));
      // Open synchronously to contain focus before returning the decision promise.
      dialog.showModal();
      dialog.querySelector<HTMLElement>(initialFocus)?.focus();
    } catch {
      finish(cancelled);
    }
  });
}

export function requestRequiredReason(options: ReasonDialogOptions): Promise<string | null> {
  return showDecision<string | null>(options, null, 'textarea[name="reason"]', (finish, id) => (
    <form onInputCapture={(event) => {
      if (event.target instanceof HTMLTextAreaElement) event.target.setCustomValidity("");
    }} onSubmit={(event) => {
      event.preventDefault();
      const input = event.currentTarget.elements.namedItem("reason");
      if (!(input instanceof HTMLTextAreaElement)) return;
      const reason = input.value.trim();
      if (!reason) {
        input.setCustomValidity("请填写原因");
        input.reportValidity();
        return;
      }
      finish(reason);
    }}>
      <label htmlFor={id}>
        <span>原因 <span className="required-mark" aria-hidden="true">*</span></span>
        <Textarea id={id} name="reason" required aria-required="true" rows={4} maxLength={500}
          defaultValue={options.initialValue || ""} />
      </label>
      <div className="required-dialog-actions">
        <Button type="button" variant="outline" onClick={() => finish(null)}>取消</Button>
        <Button type="submit" theme="primary">继续</Button>
      </div>
    </form>
  ));
}

export function requestConfirmation(options: ConfirmationOptions): Promise<boolean> {
  return showDecision<boolean>(options, false, "[data-dialog-cancel]", (finish) => (
    <div className="required-dialog-actions">
      <Button type="button" variant="outline" data-dialog-cancel onClick={() => finish(false)}>暂不操作</Button>
      <Button type="button" theme={options.confirmTheme ?? "danger"} onClick={() => finish(true)}>{options.confirmLabel || "确认"}</Button>
    </div>
  ));
}
