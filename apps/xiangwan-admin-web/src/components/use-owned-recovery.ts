"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { api, displayError, operationHeaders, readOperatorIdentity } from "@/lib/api";
import { clearOwnedRecoveryString, readOwnedRecoveryString, writeOwnedRecoveryString } from "@/lib/owned-recovery";

function read(key: string, owner: string): string | null {
  return readOwnedRecoveryString(owner, key);
}

// Preserve unknown outcomes across logout. Legacy ownerless records are never
// assigned to whichever account happens to log in next.
export function useOwnedRecovery(key: string) {
  const [state, setState] = useState({ key: "", owner: "", raw: null as string | null, error: "", blocked: false });
  const lifetime = useRef({ key: "", active: false, blocked: false, retry: () => {} });
  useEffect(() => {
    let active = true;
    const scope = { key, active: true, blocked: false, retry: () => {} };
    lifetime.current = scope;
    let inFlight = false;
    let attempts = 0;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let needsRecovery = true;
    let retryOnReturn = true;
    const initialize = () => {
      if (!active || inFlight || scope.blocked || !needsRecovery) return;
      clearTimeout(retryTimer);
      inFlight = true;
      attempts += 1;
      let identityReadComplete = false;
      void readOperatorIdentity()
      .then(({ owner }) => {
        if (!active) return;
        identityReadComplete = true;
        const raw = read(key, owner);
        if (active) {
          needsRecovery = false;
          setState({ key, owner, raw, error: "", blocked: false });
        }
      })
      .catch((reason) => {
        if (!active || scope.blocked) return;
        setState({ key, owner: "", raw: null, error: displayError(reason), blocked: false });
        retryOnReturn = !identityReadComplete;
        // Only transient identity reads are retried. Unknown business writes
        // remain behind their original owner and operation key.
        if (!identityReadComplete && attempts < 3) retryTimer = setTimeout(initialize, attempts * 1500);
      })
      .finally(() => { inFlight = false; });
    };
    scope.retry = initialize;
    const recoverOnReturn = () => {
      if (retryOnReturn && document.visibilityState !== "hidden") initialize();
    };
    initialize();
    window.addEventListener("online", recoverOnReturn);
    window.addEventListener("focus", recoverOnReturn);
    document.addEventListener("visibilitychange", recoverOnReturn);
    return () => {
      active = false;
      scope.active = false;
      clearTimeout(retryTimer);
      window.removeEventListener("online", recoverOnReturn);
      window.removeEventListener("focus", recoverOnReturn);
      document.removeEventListener("visibilitychange", recoverOnReturn);
    };
  }, [key]);
  return useMemo(() => {
    const ready = state.key === key && !!state.owner;
    function assertReady() {
      if (!ready || !lifetime.current.active || lifetime.current.key !== key)
        throw new Error(state.error || "当前页面或账号尚未完成核对，本次尚未提交。");
    }
    async function check() {
      assertReady();
      const scope = lifetime.current;
      const identity = await readOperatorIdentity();
      if (!scope.active || lifetime.current !== scope)
        throw new Error("页面已改变，本次尚未提交，原操作记录仍保留。");
      if (identity.owner !== state.owner)
        throw new Error("登录账号已改变，请使用原账号核对操作。原请求仍保留。");
      return identity;
    }
    return {
      ready,
      owner: ready ? state.owner : "",
      check,
      storage: {
        getItem(storageKey: string) { assertReady(); return readOwnedRecoveryString(state.owner, storageKey); },
        setItem(storageKey: string, request: string) { assertReady(); writeOwnedRecoveryString(state.owner, storageKey, request); },
        removeItem(storageKey: string) { assertReady(); clearOwnedRecoveryString(state.owner, storageKey); },
      },
      async request<T>(path: string, init: RequestInit = {}): Promise<T> {
        const identity = await check();
        const headers = new Headers(init.headers);
        if (!headers.has("X-Xiangwan-CSRF-Token")) headers.set("X-Xiangwan-CSRF-Token", identity.csrf);
        if (init.signal?.aborted) throw new DOMException("Aborted", "AbortError");
        const result = await api<T>(path, { ...init, headers });
        await check();
        if (init.signal?.aborted) throw new DOMException("Aborted", "AbortError");
        return result;
      },
      raw: ready ? state.raw : null,
      error: state.key === key ? state.error : "",
      retry() { if (lifetime.current.key === key) lifetime.current.retry(); },
      canRetry: state.key === key && !!state.error && !state.blocked,
      block() {
        lifetime.current.blocked = true;
        setState({
          key,
          owner: "",
          raw: null,
          blocked: true,
          error: "原操作恢复记录无法核对，已保留且暂停写入，请先核对原操作结果。",
        });
      },
      write(request: string, previous?: string) {
        assertReady();
        const stored = read(key, state.owner);
        if (stored !== null && stored !== request && stored !== previous)
          throw new Error("发现另一条未决操作，原记录已保留，请刷新后先核对。");
        writeOwnedRecoveryString(state.owner, key, request);
      },
      clear(request: string) {
        try {
          assertReady();
          const stored = read(key, state.owner);
          if (stored !== null && stored !== request) return false;
          clearOwnedRecoveryString(state.owner, key);
          return true;
        } catch {
          // A confirmed/rejected retained receipt is safer than deleting a
          // different owner's record or throwing from an existing error path.
          return false;
        }
      },
      async headers(operation: string) {
        const identity = await check();
        const headers = new Headers(operationHeaders(operation));
        headers.set("X-Xiangwan-CSRF-Token", identity.csrf);
        return headers;
      },
    };
  }, [key, state]);
}
