"use client";

import { useId } from "react";
import { Radio } from "tdesign-react";
import type { SessionBasicDraft } from "@/lib/session-basic";

type DeliveryMode = SessionBasicDraft["deliveryMode"];

export function ActivityDeliveryMode({ value, onChange, disabled }: {
  value: DeliveryMode;
  onChange: (mode: DeliveryMode) => void;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="activity-delivery-mode" role="group" aria-labelledby={id}>
      <span id={id}>参与方式</span>
      <Radio.Group
        value={value}
        name={id}
        disabled={disabled}
        variant="primary-filled"
        onChange={(mode) => {
          if (mode === "offline" || mode === "online") onChange(mode);
        }}
      >
        <Radio.Button value="offline">线下</Radio.Button>
        <Radio.Button value="online">线上</Radio.Button>
      </Radio.Group>
    </div>
  );
}
