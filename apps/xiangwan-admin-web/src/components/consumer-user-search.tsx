"use client";

import { AdminTDesignTable } from "@/components/admin-tdesign-table";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Button, Loading, Tag, type BaseTableCol } from "tdesign-react";
import { SearchIcon } from "tdesign-icons-react";
import { api, displayError, readAsOperator } from "@/lib/api";
import type { ConsumerUser, ConsumerUserPage } from "@/lib/types";
import { ActivityEditorInput } from "./activity-editor-input";
import { UserAvatar } from "./leader-preview";

type SearchRequest = { query: string; page: number };
type SearchResult =
  | { status: "loading" }
  | { status: "loaded"; request: SearchRequest; page: ConsumerUserPage }
  | { status: "error"; request: SearchRequest; message: string };
const initialSearch: SearchRequest = { query: "", page: 1 };

const activityColumns: Array<BaseTableCol<ConsumerUser> & { title: string }> = [
  {
    colKey: "registrationCount",
    title: "报名次数",
    cell: ({ row }) => row.activity_summary?.confirmed_registrations ?? "—",
  },
  {
    colKey: "latestParticipation",
    title: "最近参与",
    className: "user-overview-activity",
    cell: ({ row }) => row.activity_summary?.latest_attended_activity || "—",
  },
  {
    colKey: "activityRoles",
    title: "当前/历史身份",
    className: "user-overview-role-cell",
    cell: ({ row }) => {
      const summary = row.activity_summary;
      if (!summary?.roles.length) return "—";
      return (
        <div className="user-overview-roles">
          {summary.roles.map((role, index) => (
            <Tag key={`${role.label}-${index}`} size="small" variant={role.current ? "light" : "light-outline"}
              theme={role.current ? "primary" : "default"}>
              {role.current ? role.label : `曾任 ${role.label}`}
            </Tag>
          ))}
          {summary.additional_role_count > 0 && (
            <Tag size="small" variant="light" aria-label={`另有 ${summary.additional_role_count} 个活动身份`}>
              +{summary.additional_role_count}
            </Tag>
          )}
        </div>
      );
    },
  },
];

export function ConsumerUserSearch({
  onSelect,
  excluded = [],
  actionLabel = "选择",
  includeActivitySummary = false,
}: {
  onSelect: (user: ConsumerUser) => void;
  excluded?: string[];
  actionLabel?: string;
  includeActivitySummary?: boolean;
}) {
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<SearchResult>({ status: "loading" });
  const request = useRef<AbortController | null>(null);
  const search = useCallback(async (attempt: SearchRequest) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setResult({ status: "loading" });
    try {
      const value = await readAsOperator(controller.signal, ({ csrf }) => api<ConsumerUserPage>("/users/search", {
        method: "POST",
        headers: {
          "X-Xiangwan-CSRF-Token": csrf,
          ...(includeActivitySummary ? { "X-Xiangwan-User-Overview": "1" } : {}),
        },
        body: JSON.stringify({ ...attempt, page_size: 20 }),
        signal: controller.signal,
      }));
      if (request.current !== controller) return;
      if (value?.page !== attempt.page || !Array.isArray(value.items) ||
        !Number.isSafeInteger(value.page_size) || value.page_size < 1 ||
        !Number.isSafeInteger(value.total) || value.total < 0)
        throw new Error("用户列表与当前页不匹配，请重新读取。");
      setResult({ status: "loaded", request: attempt, page: value });
    } catch (reason) {
      if (!controller.signal.aborted)
        setResult({ status: "error", request: attempt, message: displayError(reason) });
    } finally {
      if (request.current === controller) request.current = null;
    }
  }, [includeActivitySummary]);

  useEffect(() => {
    void search(initialSearch);
    return () => request.current?.abort();
  }, [search]);

  const page = result.status === "loaded" ? result.page : null;
  return (
    <div className="consumer-user-search">
      <div className="user-search-controls">
        <label>
          搜索用户
          <ActivityEditorInput
            label="搜索用户"
            type="search"
            value={query}
            maxLength={120}
            autoComplete="off"
            placeholder="昵称 / 姓名 / 完整手机号 / 标签"
            onChange={setQuery}
            onEnter={(value, event) => {
              if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
                event.stopPropagation();
                return;
              }
              event.preventDefault();
              void search({ query: value.trim(), page: 1 });
            }}
          />
        </label>
        <Button
          tag="button"
          type="button"
          variant="outline"
          icon={<SearchIcon aria-hidden="true" />}
          disabled={result.status === "loading"}
          onClick={() => void search({ query: query.trim(), page: 1 })}
        >
          搜索
        </Button>
      </div>
      {result.status === "error" && (
        <div className="user-search-error">
          <div role="alert"><Alert theme="error" message={result.message} /></div>
          <Button tag="button" type="button" variant="outline" onClick={() => void search(result.request)}>
            重试读取用户
          </Button>
        </div>
      )}
      {result.status !== "error" && (
        <AdminTDesignTable<ConsumerUser>
          rowKey="id"
          data={page?.items ?? []}
          empty={result.status === "loading" ? <div role="status"><Loading text="正在检索…" /></div>
            : "暂无匹配用户；用户完善资料或报名后自动进入用户管理。"}
          columns={[
            { colKey: "nickname", title: "用户", cell: ({ row: user }) => (
                <div className="user-name-cell">
                  <UserAvatar nickname={user.nickname} url={user.avatar_url} />
                  <div>
                    <b>{user.nickname}</b>
                    <small>{user.occupation || "暂无职业信息"}</small>
                  </div>
                </div>
              ) },
            { colKey: "phone_masked", title: "手机号", cell: ({ row: user }) => user.phone_masked || "未填写" },
            { colKey: "tags", title: "长期标签", cell: ({ row: user }) => user.tags.join(" · ") || "—" },
            ...(includeActivitySummary ? activityColumns : []),
            { colKey: "actions", title: "操作", cell: ({ row: user }) => (
                <Button
                  tag="button"
                  type="button"
                  theme="primary"
                  variant="text"
                  disabled={excluded.includes(user.id)}
                  onClick={() => onSelect(user)}
                >
                  {excluded.includes(user.id) ? "已添加" : actionLabel}
                </Button>
              ) },
          ]}
        />
      )}
      {page && result.status === "loaded" && (
        <div className="user-pagination">
          <span>
            共 {page.total} 位用户 · 第 {page.page} 页
          </span>
          <Button
            tag="button"
            type="button"
            variant="outline"
            disabled={page.page <= 1}
            onClick={() => void search({ ...result.request, page: page.page - 1 })}
          >
            上一页
          </Button>
          <Button
            tag="button"
            type="button"
            variant="outline"
            disabled={page.page * page.page_size >= page.total}
            onClick={() => void search({ ...result.request, page: page.page + 1 })}
          >
            下一页
          </Button>
        </div>
      )}
    </div>
  );
}
