"use client";

import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { requestConfirmation } from "@/lib/required-reason-dialog";

export const discardEditingPrompt = "还有未保存的修改，确定放弃这些修改并离开吗？";
export const pendingEditingPrompt =
  "操作结果尚未确认，原请求已保留。离开不会撤销已提交的操作，重新进入本页可继续核对并重试。确定离开吗？";
export function requestDiscardChanges(description = "尚未保存的修改会丢失。") {
  return requestConfirmation({ title: "放弃未保存的修改", description, confirmLabel: "放弃修改" });
}
type State = { dirty: boolean; pending: boolean; busy: boolean };
type Guard = { state: State; allowed: boolean };
const guards = new Set<Guard>();
let cleanup: (() => void) | undefined;
let unloadAllowedUntil = 0;
const historyIndex = "__xiangwan_history_index";

function activeStates() {
  return [...guards].filter((g) => !g.allowed).map((g) => g.state);
}
export function editorLeaveReason() {
  const states = activeStates();
  if (states.some((s) => s.busy)) return "busy";
  if (states.some((s) => s.pending)) return "pending";
  if (states.some((s) => s.dirty)) return "dirty";
  return null;
}

function confirmLeave() {
  const reason = editorLeaveReason();
  if (reason === "busy") {
    window.alert("正在保存或上传，请等待当前操作完成后再离开。");
    return false;
  }
  if (!reason) return true;
  return window.confirm(reason === "pending" ? pendingEditingPrompt : discardEditingPrompt);
}
function install() {
  const nativePush = history.pushState,
    nativeReplace = history.replaceState;
  const record = (value: unknown): Record<string, unknown> =>
    value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const position = (value: unknown) => {
    const index = record(value)[historyIndex];
    return typeof index === "number" && Number.isSafeInteger(index) ? index : null;
  };
  let index = position(history.state) ?? 0,
    restoring = false;
  let route = location.pathname + location.search;
  nativeReplace.call(
    history,
    { ...record(history.state), [historyIndex]: index },
    "",
    location.href,
  );
  const push: History["pushState"] = (data: unknown, unused: string, url?: string | URL | null) => {
    const next = index + 1;
    nativePush.call(history, { ...record(data), [historyIndex]: next }, unused, url);
    index = next;
    route = location.pathname + location.search;
  };
  const replace: History["replaceState"] = (
    data: unknown,
    unused: string,
    url?: string | URL | null,
  ) => {
    nativeReplace.call(history, { ...record(data), [historyIndex]: index }, unused, url);
    route = location.pathname + location.search;
  };
  history.pushState = push;
  history.replaceState = replace;
  const beforeUnload = (event: BeforeUnloadEvent) => {
    if (
      Date.now() < unloadAllowedUntil ||
      !activeStates().some((s) => s.dirty || s.pending || s.busy)
    )
      return;
    event.preventDefault();
    event.returnValue = "";
  };
  const navigate = (event: MouseEvent) => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
    if (
      !(anchor instanceof HTMLAnchorElement) ||
      anchor.hasAttribute("download") ||
      (anchor.target && anchor.target !== "_self")
    )
      return;
    const target = new URL(anchor.href, location.href);
    if (
      target.origin === location.origin &&
      target.pathname === location.pathname &&
      target.search === location.search
    )
      return;
    if (!confirmLeave()) {
      event.preventDefault();
      event.stopImmediatePropagation();
    } else unloadAllowedUntil = Date.now() + 1000;
  };
  const pop = (event: PopStateEvent) => {
    if (restoring) {
      restoring = false;
      event.stopImmediatePropagation();
      return;
    }
    const nextRoute = location.pathname + location.search;
    if (nextRoute === route) {
      nativeReplace.call(
        history,
        { ...record(history.state), [historyIndex]: index },
        "",
        location.href,
      );
      return;
    }
    const next = position(event.state) ?? index - 1;
    if (next === index) return;
    if (!confirmLeave()) {
      event.stopImmediatePropagation();
      restoring = true;
      history.go(index - next);
      return;
    }
    index = next;
    route = nextRoute;
    unloadAllowedUntil = Date.now() + 1000;
  };
  window.addEventListener("beforeunload", beforeUnload);
  document.addEventListener("click", navigate, true);
  window.addEventListener("popstate", pop, true);
  return () => {
    window.removeEventListener("beforeunload", beforeUnload);
    document.removeEventListener("click", navigate, true);
    window.removeEventListener("popstate", pop, true);
    if (history.pushState === push) history.pushState = nativePush;
    if (history.replaceState === replace) history.replaceState = nativeReplace;
  };
}

export function useEditorLeaveGuard(state: State) {
  const guard = useRef<Guard>({ state, allowed: false });
  useLayoutEffect(() => {
    if (
      (state.dirty && !guard.current.state.dirty) ||
      (state.pending && !guard.current.state.pending)
    ) {
      unloadAllowedUntil = 0;
      guard.current.allowed = false;
    }
    guard.current.state = state;
  });
  useEffect(() => {
    const entry = guard.current;
    guards.add(entry);
    if (!cleanup) cleanup = install();
    return () => {
      guards.delete(entry);
      if (!guards.size) {
        cleanup?.();
        cleanup = undefined;
      }
    };
  }, []);
  return useCallback(() => {
    guard.current.allowed = true;
  }, []);
}
