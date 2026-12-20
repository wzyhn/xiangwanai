"use client";

import { useId, useState } from "react";
import { Button, DatePickerPanel, Popup } from "tdesign-react";
import { CalendarIcon } from "tdesign-icons-react";
import { shanghaiLocalToISOString } from "@/lib/time";
import { ActivityEditorInput } from "./activity-editor-input";

function calendarContainer(trigger?: HTMLElement): HTMLElement {
  return trigger?.closest("dialog") ?? document.body;
}

export function ActivityDateTimeField({
  label, field, value, onChange, disabled, invalid, required,
}: {
  label: string;
  field: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  invalid?: boolean;
  required?: boolean;
}) {
  const id = useId();
  const [calendarOpen, setCalendarOpen] = useState(false);
  const selectedDay = value.slice(0, 10);
  const day = shanghaiLocalToISOString(`${selectedDay}T00:00`) ? selectedDay : undefined;
  const display = value[10] === "T" ? `${selectedDay} ${value.slice(11)}` : value;
  const visible = calendarOpen && !disabled;
  return (
    <div className="activity-date-time-field" onKeyDown={(event) => {
      if (event.key !== "Escape" || !visible) return;
      event.preventDefault();
      event.stopPropagation();
      setCalendarOpen(false);
    }}>
      <label htmlFor={id}>{label}{required && <span className="required-mark" aria-hidden="true"> *</span>}</label>
      <div className="activity-date-time-controls">
        <ActivityEditorInput id={id} field={field} value={display} invalid={invalid} required={required}
          disabled={disabled} placeholder="YYYY-MM-DD HH:mm"
          onChange={(raw) => onChange(raw[10] === " " ? `${raw.slice(0, 10)}T${raw.slice(11)}` : raw)} />
        <Popup
          trigger="click"
          placement="bottom-right"
          visible={visible}
          disabled={disabled}
          destroyOnClose
          onVisibleChange={(open) => setCalendarOpen(open && !disabled)}
          attach={calendarContainer}
          content={<DatePickerPanel
            value={day}
            format="YYYY-MM-DD"
            needConfirm={false}
            onChange={(date) => {
              if (typeof date !== "string" || !shanghaiLocalToISOString(`${date}T00:00`)) return;
              onChange(`${date}T${value[10] === "T" ? value.slice(11) : ""}`);
              setCalendarOpen(false);
              requestAnimationFrame(() => {
                const input = document.getElementById(id);
                if (!(input instanceof HTMLInputElement)) return;
                input.focus();
                input.setSelectionRange(11, input.value.length);
              });
            }}
          />}
        >
          <Button tag="button" type="button" variant="outline" shape="square"
            aria-label={`选择${label}日期`} aria-expanded={visible}
            disabled={disabled} icon={<CalendarIcon aria-hidden="true" />} />
        </Popup>
      </div>
    </div>
  );
}
