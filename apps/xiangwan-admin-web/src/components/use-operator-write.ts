"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  api,
  displayError,
  ownedDefinitiveFailure,
  ownedOperationHeaders,
  operationKey,
  readOperatorIdentity,
} from "@/lib/api";
import { parseOperatorWrite, type OperatorWrite } from "@/lib/operator-write-recovery";

export function useOperatorWrite(scope: "people" | "templates" | "inline-series") {
  const storageKey = `xiangwan:operator-write:${scope}:v1`;
  const [pending, setPending] = useState<OperatorWrite | null>(null);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const owner = useRef("");
  const inFlight = useRef(false);
  const pendingRef = useRef<OperatorWrite | null>(null);
  const invalidRecord = useRef(false);
  const lifetime = useRef({ active: false });
  useEffect(() => {
    const scope = { active: true };
    lifetime.current = scope;
    owner.current = "";
    invalidRecord.current = false;
    void readOperatorIdentity()
      .then((identity) => {
        if (!scope.active) return;
        owner.current = identity.owner;
        const raw = sessionStorage.getItem(storageKey);
        if (raw) {
          const recovered = parseOperatorWrite(raw, owner.current);
          pendingRef.current = recovered;
          setPending(recovered);
        }
        setReady(true);
      })
      .catch((reason) => {
        if (scope.active) {
          invalidRecord.current = true;
          setError(displayError(reason) + " 无法核对恢复记录，本页暂不提交写操作。");
        }
      });
    return () => {
      scope.active = false;
    };
  }, [storageKey]);

  const execute = useCallback(
    async <T>(
      spec?: Omit<OperatorWrite, "version" | "operation" | "owner">,
    ): Promise<T | undefined> => {
      const scope = lifetime.current;
      if (!scope.active || inFlight.current || !owner.current || invalidRecord.current) return;
      if (pendingRef.current && spec) {
        setError("请先核对上次操作，当前内容暂时冻结。");
        return;
      }
      inFlight.current = true;
      setBusy(true);
      setError("");
      let request = pendingRef.current;
      function clearRequest() {
        if (!request) return false;
        try {
          // Never delete a replacement request or lose the frozen state when
          // storage cleanup fails after an otherwise confirmed operation.
          const raw = sessionStorage.getItem(storageKey);
          if (raw !== null && raw !== JSON.stringify(request)) return false;
          sessionStorage.removeItem(storageKey);
          if (sessionStorage.getItem(storageKey) !== null) return false;
          pendingRef.current = null;
          setPending(null);
          return true;
        } catch {
          return false;
        }
      }
      try {
        if (!request) {
          if (!spec) return;
          request = parseOperatorWrite(
            JSON.stringify({
              ...spec,
              version: 1,
              owner: owner.current,
              operation: operationKey(),
            }),
            owner.current,
          );
        }
        // Keep the CSRF token from the checked owner. Reading the cookie again
        // inside api() could otherwise submit as an account changed in another tab.
        const headers = await ownedOperationHeaders(owner.current, request.operation);
        if (!scope.active || lifetime.current !== scope) return;
        // Persist the exact bytes before the first effect, including on retry.
        try {
          const raw = sessionStorage.getItem(storageKey);
          if (raw !== null && raw !== JSON.stringify(request))
            throw new Error("发现另一条未决操作，请刷新后先核对原操作。");
          sessionStorage.setItem(storageKey, JSON.stringify(request));
          if (sessionStorage.getItem(storageKey) !== JSON.stringify(request))
            throw new Error("恢复记录未能保存，本次尚未提交。");
        } catch {
          throw new Error("无法保存原请求恢复记录，本次尚未提交。请允许会话存储后重试。");
        }
        pendingRef.current = request;
        setPending(request);
        const result = await api<T>(request.path, {
          method: request.method,
          headers,
          body: request.body,
        });
        await ownedOperationHeaders(owner.current, request.operation);
        if (!scope.active || lifetime.current !== scope) return;
        if (!clearRequest()) {
          setError("操作已确认，但原请求记录尚未清理；请继续核对同一操作，暂不提交新操作。");
          return;
        }
        return result;
      } catch (reason) {
        if (!scope.active || lifetime.current !== scope) return;
        if (request && pendingRef.current && ownedDefinitiveFailure(reason) && clearRequest()) {
          setError(`${displayError(reason)} 本次未确认成功，输入已保留，请刷新核对最新版本。`);
        } else
          setError(
            pendingRef.current
              ? "操作结果未知，原请求已保留；请核对后使用原操作重试。"
              : displayError(reason),
          );
        return undefined;
      } finally {
        inFlight.current = false;
        if (scope.active && lifetime.current === scope) setBusy(false);
      }
    },
    [storageKey],
  );
  return { pending, busy, ready, error, execute, blocked: busy || !!pending || !ready };
}
