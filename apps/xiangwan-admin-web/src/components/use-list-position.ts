"use client";
import { useEffect, useRef, useState } from "react";

// Only callers' bounded operational filters are persisted; never contact searches or credentials.
export function useListPosition<T>(key: string, snapshot: T, restore: (value: unknown) => void) {
  const [ready, setReady] = useState(false);
  const callback = useRef(restore);
  useEffect(() => {
    callback.current = restore;
  }, [restore]);
  const serialized = JSON.stringify(snapshot);
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(`xiangwan:list-position:${key}:v1`);
      if (raw) callback.current(JSON.parse(raw));
    } catch {
      /* Read-only browsing still works when storage is unavailable. */
    }
    setReady(true);
  }, [key]);
  useEffect(() => {
    if (!ready) return;
    try {
      sessionStorage.setItem(`xiangwan:list-position:${key}:v1`, serialized);
    } catch {
      /* Storage is an optional navigation convenience. */
    }
  }, [key, ready, serialized]);
  return ready;
}

export function cursorPosition(value: unknown, statuses: readonly string[]) {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (
    typeof v.status !== "string" ||
    !statuses.includes(v.status) ||
    !Array.isArray(v.cursorHistory) ||
    v.cursorHistory.length < 1 ||
    v.cursorHistory.length > 1000 ||
    v.cursorHistory[0] !== "" ||
    !v.cursorHistory.every((c) => typeof c === "string" && c.length <= 4096) ||
    !Number.isInteger(v.pageIndex) ||
    Number(v.pageIndex) < 0 ||
    Number(v.pageIndex) >= v.cursorHistory.length
  )
    return null;
  return {
    status: v.status,
    cursorHistory: v.cursorHistory as string[],
    pageIndex: Number(v.pageIndex),
  };
}
