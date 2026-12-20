"use client";

import { useEffect, useRef, useState } from "react";
import { ActivityEditorInput } from "@/components/activity-editor-input";
import { activityListState } from "@/lib/activity-list-navigation";

// Keep the user's raw text while the URL stores a normalized search. In
// particular, a trailing space and an in-progress IME composition are input,
// not a request to replace the field with the normalized URL value.
export function ActivityNameFilter({
  query,
  onChange,
}: {
  query: string;
  onChange: (value: string) => void;
}) {
  const [text, setText] = useState(query);
  const submitted = useRef(query);
  useEffect(() => {
    // App Router can deliver an older history update after the next keystroke.
    // Only the query that still matches the actual URL may replace local input.
    const current = activityListState(new URLSearchParams(window.location.search)).query || "";
    if (query !== current) return;
    if (query !== submitted.current) {
      submitted.current = query;
      setText(query);
    }
  }, [query]);
  function submit(value: string) {
    submitted.current = value.trim();
    onChange(value);
  }
  return (
    <label>
      活动名称
      <ActivityEditorInput
        label="活动名称"
        value={text}
        maxLength={60}
        placeholder="搜索活动或系列名称"
        onChange={(value) => {
          setText(value);
          submit(value);
        }}
      />
    </label>
  );
}
