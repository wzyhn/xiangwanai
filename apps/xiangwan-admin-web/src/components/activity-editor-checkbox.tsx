"use client";

import type { ReactNode } from "react";
import { Checkbox } from "tdesign-react";

export function ActivityEditorCheckbox({
  checked, children, disabled, field, required, full, onChange,
}: {
  checked: boolean;
  children: ReactNode;
  disabled?: boolean;
  field?: string;
  required?: boolean;
  full?: boolean;
  onChange: (checked: boolean) => void;
}) {
  function configureInput(label: HTMLLabelElement | null) {
    const input = label?.querySelector<HTMLInputElement>('input[type="checkbox"]');
    if (!input || !label) return;
    // TDesign places the tab stop on the label. Use the native input for
    // Space activation, required validation, and the editor's focus jumps.
    label.removeAttribute("tabindex");
    input.tabIndex = 0;
    input.required = Boolean(required);
    if (required) input.setAttribute("aria-required", "true");
    else input.removeAttribute("aria-required");
    if (field) input.dataset.activityField = field;
    else delete input.dataset.activityField;
  }

  return (
    <Checkbox
      ref={configureInput}
      className={full ? "activity-editor-checkbox full" : "activity-editor-checkbox"}
      checked={checked}
      disabled={disabled}
      onChange={onChange}
    >
      {children}{required && <span className="required-mark" aria-hidden="true"> *</span>}
    </Checkbox>
  );
}
