"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Button } from "tdesign-react";
import { api, displayError, readOperatorIdentity } from "@/lib/api";

type Contact = { registration_id: string; name: string; phone: string };

export function RecordContact({
  path,
  registrationId,
  name,
  phone,
}: {
  path: string;
  registrationId: string;
  name?: string;
  phone?: string;
}) {
  const [contact, setContact] = useState<Contact | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const expiry = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clear = useCallback(() => {
    request.current?.abort();
    request.current = null;
    if (expiry.current) clearTimeout(expiry.current);
    expiry.current = null;
    setContact(null);
    setLoading(false);
    setError("");
  }, []);

  useEffect(() => {
    const visibility = () => {
      if (document.visibilityState !== "visible") clear();
    };
    const pagehide = () => flushSync(clear);
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("blur", clear);
    window.addEventListener("pagehide", pagehide);
    return () => {
      request.current?.abort();
      request.current = null;
      if (expiry.current) clearTimeout(expiry.current);
      expiry.current = null;
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("blur", clear);
      window.removeEventListener("pagehide", pagehide);
    };
  }, [clear, path, registrationId]);

  async function reveal() {
    if (request.current || document.visibilityState !== "visible") return;
    if (expiry.current) clearTimeout(expiry.current);
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError("");
    try {
      const before = await readOperatorIdentity();
      if (controller.signal.aborted) return;
      const value = await api<Contact>(`${path}?purpose=activity_coordination`, {
        signal: controller.signal,
      });
      const after = await readOperatorIdentity();
      if (controller.signal.aborted || document.visibilityState !== "visible") return;
      if (before.owner !== after.owner || before.csrf !== after.csrf)
        throw new Error("登录账号已改变，请重新查看");
      if (!value || value.registration_id !== registrationId) throw new Error("报名信息与当前记录不匹配");
      setContact(value);
      expiry.current = setTimeout(clear, 60000);
    } catch (reason) {
      if (!controller.signal.aborted) setError(displayError(reason));
    } finally {
      if (request.current === controller) {
        request.current = null;
        setLoading(false);
      }
    }
  }

  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <h3>报名人信息</h3>
          <p>用于活动联系与订单核对；完整信息临时显示一分钟，查看会记录审计。</p>
        </div>
      </div>
      <p>
        姓名：<b>{contact ? contact.name || "未留姓名" : name || "未留姓名"}</b>
      </p>
      <p>
        电话：
        {contact ? (
          contact.phone ? (
            <a href={`tel:${contact.phone}`}>{contact.phone}</a>
          ) : (
            "未留号码"
          )
        ) : (
          phone || "未留号码"
        )}
      </p>
      <Button type="button" variant="outline" aria-expanded={Boolean(contact)} disabled={loading}
        onClick={contact ? clear : () => void reveal()}>
        {contact ? "收起完整信息" : loading ? "正在读取…" : "查看姓名和联系方式"}
      </Button>
      {error && (
        <p role="alert" className="inline-message error">
          {error}
        </p>
      )}
    </section>
  );
}
