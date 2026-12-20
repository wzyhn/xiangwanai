"use client";

import type { ComponentProps, KeyboardEvent } from "react";
import { Input, type InputRef } from "tdesign-react";

type ActivityEditorInputProps = {
  field?: string;
  invalid?: boolean;
  autofocus?: boolean;
  label?: string;
  value: string;
  onChange?: (value: string) => void;
  onEnter?: (value: string, event: KeyboardEvent<HTMLInputElement>) => void;
} & Pick<ComponentProps<"input">, "autoComplete" | "disabled" | "id" | "inputMode" | "max" | "maxLength" | "min" | "pattern" | "placeholder" | "readOnly" | "required" | "step"> &
  Pick<ComponentProps<typeof Input>, "prefixIcon"> & {
  type?: "text" | "number" | "search" | "url";
};

export function ActivityEditorInput({
  autoComplete, field, id, invalid, inputMode, label, max, maxLength, min, pattern, required, step, onChange, onEnter, ...props
}: ActivityEditorInputProps) {
  function configureInput(control: InputRef | null) {
    const input = control?.inputElement;
    if (!input) return;
    // TDesign does not forward native validation and focus-target attributes.
    const attributes = {
      "data-activity-field": field,
      "aria-invalid": invalid,
      "aria-label": label,
      "aria-readonly": props.readOnly || undefined,
      id,
      inputmode: inputMode,
      maxlength: maxLength,
      min,
      max,
      pattern,
      step,
    };
    for (const [name, value] of Object.entries(attributes)) {
      if (value === undefined) input.removeAttribute(name);
      else input.setAttribute(name, String(value));
    }
    input.required = Boolean(required);
  }

  return <Input {...props} className="activity-editor-input" ref={configureInput} status={invalid ? "error" : "default"}
    autocomplete={autoComplete} onChange={(value) => onChange?.(String(value))}
    onEnter={onEnter ? (value, { e }) => onEnter(String(value), e) : undefined} />;
}
