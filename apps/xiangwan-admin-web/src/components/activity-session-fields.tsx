"use client";

import { activityTimingIssue, suggestRegistrationTimes, type ActivityTimingField } from "@/lib/activity-timing";
import { useState } from "react";
import { Button } from "tdesign-react";
import { ActivityDateTimeField } from "./activity-date-time-field";
import { ActivityDeliveryMode } from "./activity-delivery-mode";
import { ActivityEditorCheckbox } from "./activity-editor-checkbox";
import { ActivityEditorInput } from "./activity-editor-input";
import { ActivityVenueFields } from "./activity-venue-fields";
import type { Session } from "@/lib/types";
import { type SessionBasicDraft } from "@/lib/session-basic";

export function ActivitySessionFields({
  draft,
  onChange,
  disabled = false,
  seriesId,
  sessions,
}: {
  draft: SessionBasicDraft;
  onChange: (patch: Partial<SessionBasicDraft>) => void;
  disabled?: boolean;
  seriesId?: string;
  sessions?: Session[];
}) {
  const timingIssue = activityTimingIssue(draft);
  const [timingMessage, setTimingMessage] = useState("");
  const dateTime = (label: string, field: ActivityTimingField) => (
    <ActivityDateTimeField label={label} field={field} value={draft[field]} disabled={disabled}
      invalid={!disabled && timingIssue?.field === field} onChange={(value) => onChange({ [field]: value })} required />
  );
  const number = (label: string, key: "capacity" | "groupMinimum" | "lowStockThreshold") => (
    <label>
      {label} <span className="required-mark">*</span>
      <ActivityEditorInput type="number" field={key} disabled={disabled} value={draft[key]}
        onChange={(value) => onChange({ [key]: value })} required />
    </label>
  );
  return (
    <fieldset className="editor-fieldset" disabled={disabled}>
      <div className="field-grid">
        {dateTime("报名开始", "registrationStartAt")}
        {dateTime("报名截止", "registrationEndAt")}
        {dateTime("活动开始", "sessionStartAt")}
        {dateTime("活动结束", "sessionEndAt")}
        {!disabled && (
          <div className="full activity-timing-actions">
            <Button tag="button" type="button" variant="outline" onClick={() => {
              const suggested = suggestRegistrationTimes(draft);
              setTimingMessage(suggested.error || "仅补齐了空白报名时间，已有内容保持原值。");
              if (suggested.patch) onChange(suggested.patch);
            }}>补齐报名时间</Button>
            <small>仅补齐空白项。</small>
          </div>
        )}
        {!disabled && (timingIssue || timingMessage) && <p className={`inline-message full${timingIssue ? " error" : ""}`} role="status">{timingIssue?.message || timingMessage}</p>}
        {number("容量", "capacity")}
        {number("成团人数", "groupMinimum")}
        {number("余量提醒", "lowStockThreshold")}
        <label>
          价格（元） <span className="required-mark">*</span>
          <ActivityEditorInput
            inputMode="decimal"
            field="priceYuan"
            disabled={disabled}
            value={draft.priceYuan}
            onChange={(value) => onChange({ priceYuan: value })}
            placeholder="9.90"
            required
          />
        </label>
        <ActivityDeliveryMode value={draft.deliveryMode} disabled={disabled}
          onChange={(deliveryMode) => onChange({ deliveryMode, area: deliveryMode === "online" ? "online" : "heping" })} />
        {draft.deliveryMode === "offline" ? (
          <ActivityVenueFields draft={draft} onChange={onChange} disabled={disabled} seriesId={seriesId} sessions={sessions} />
        ) : (
          <>
            <label className="full">
              线上参与方式 <span className="required-mark">*</span>
              <ActivityEditorInput
                disabled={disabled}
                value={draft.onlineMode}
                onChange={(value) => onChange({ onlineMode: value })}
                required
              />
            </label>
            <ActivityEditorCheckbox full checked={draft.onlineCompliant} disabled={disabled}
              onChange={(onlineCompliant) => onChange({ onlineCompliant })}>
              已确认线上参与方式符合发布要求
            </ActivityEditorCheckbox>
          </>
        )}
      </div>
    </fieldset>
  );
}
