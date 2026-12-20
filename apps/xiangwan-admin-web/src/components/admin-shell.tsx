"use client";

import {
  CalendarIcon,
  CloseIcon,
  CreditcardIcon,
  FileIcon,
  ImageIcon,
  LogoutIcon,
  QrcodeIcon,
  TimeIcon,
  UsergroupIcon,
  ViewListIcon,
} from "tdesign-icons-react";
import { Avatar, Button, Loading } from "tdesign-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { api, displayError } from "@/lib/api";
import { canOpenAdminPath, canOperateActivities, canReadFinance, defaultAdminPath } from "@/lib/admin-permissions";
import { useEditorLeaveGuard } from "@/components/use-editor-leave-guard";
import type { AuthStatus } from "@/lib/types";

const navigation = [
  {
    label: "活动运营",
    items: [
      { href: "/activities", label: "活动管理", icon: CalendarIcon },
      { href: "/series", label: "系列管理", icon: CalendarIcon },
      { href: "/questionnaire-templates", label: "问卷库", icon: FileIcon },
      { href: "/presentation-roles", label: "本场身份", icon: UsergroupIcon },
    ],
  },
  {
    label: "报名与签到",
    items: [
      { href: "/registrations", label: "报名管理", icon: FileIcon },
      { href: "/checkin-live", label: "签到核销", icon: QrcodeIcon },
    ],
  },
  {
    label: "订单与退款",
    items: [
      { href: "/orders", label: "订单查询", icon: CreditcardIcon },
      { href: "/refunds", label: "退款管理", icon: CreditcardIcon },
      { href: "/coupon-corrections", label: "优惠券异常", icon: FileIcon },
    ],
  },
  {
    label: "内容与用户",
    items: [
      { href: "/past-activities", label: "往期活动", icon: TimeIcon },
      { href: "/works", label: "优秀作品", icon: ImageIcon },
      { href: "/people", label: "用户管理", icon: UsergroupIcon },
      { href: "/host-applications", label: "主理人申请", icon: UsergroupIcon },
    ],
  },
  {
    label: "配置与审计",
    items: [
      { href: "/brand", label: "首页配置", icon: ImageIcon },
      { href: "/policies", label: "政策维护", icon: FileIcon },
      { href: "/audit-events", label: "审计日志", icon: FileIcon },
    ],
  },
];

const pageCopy = [
  { prefix: "/works", title: "优秀作品", subtitle: "按活动整理作品、审核发布和排序" },
  { prefix: "/policies", title: "政策维护", subtitle: "保存草稿、预览并发布政策版本" },
  { prefix: "/presentation-roles", title: "本场身份", subtitle: "维护活动人物的展示身份" },
  { prefix: "/host-applications", title: "主理人申请", subtitle: "发布规则并审核申请" },
  { prefix: "/brand", title: "首页配置", subtitle: "发布小程序品牌区与热门主题" },
  { prefix: "/activities/new", title: "新建活动", subtitle: "保存草稿、预览并确认发布" },
  { prefix: "/activities/", title: "活动工作区", subtitle: "编辑内容、预览和管理发布" },
  { prefix: "/activities", title: "活动管理", subtitle: "管理草稿、场次和小程序展示" },
  { prefix: "/series", title: "系列管理", subtitle: "维护长期栏目与首页曝光" },
  { prefix: "/past-activities", title: "往期活动", subtitle: "查看系列全部期次与公开回顾入口" },
  {
    prefix: "/questionnaire-templates",
    title: "问卷库",
    subtitle: "复用问卷字段并生成独立期次快照",
  },
  { prefix: "/people", title: "用户管理", subtitle: "查看用户档案、报名与本场身份记录" },
  { prefix: "/audit-events", title: "审计日志", subtitle: "核查后台操作与敏感读取记录" },
  { prefix: "/coupon-corrections", title: "优惠券异常", subtitle: "查看签到撤销后的权益复核线索" },
  { prefix: "/orders/", title: "订单详情", subtitle: "核对价格快照与支付事实" },
  { prefix: "/orders", title: "订单查询", subtitle: "核对订单支付与退款状态" },
  { prefix: "/refunds/", title: "退款详情", subtitle: "核对退款状态和处理时间线" },
  { prefix: "/refunds", title: "退款管理", subtitle: "核对退款待办、处理结果和历史记录" },
  { prefix: "/registrations/", title: "报名详情", subtitle: "查看报名进度与参与情况" },
  { prefix: "/registrations", title: "报名管理", subtitle: "按场次查看和筛选报名" },
  { prefix: "/checkin-live", title: "签到核销", subtitle: "扫码或输入备份码完成签到" },
  { prefix: "/checkin", title: "签到核销", subtitle: "扫码或输入备份码完成签到" },
];

const capabilityLabels: Record<string, string> = {
  super_admin: "系统管理员",
  activity_operator: "活动运营",
  onsite_checkin: "现场签到",
  finance: "财务核对",
};

export function AdminShell({ children }: { children: React.ReactNode }) {
  useEditorLeaveGuard({ dirty: false, pending: false, busy: false });
  const pathname = usePathname();
  const router = useRouter();
  const [auth, setAuth] = useState<AuthStatus | null>(null);
  const [verifiedPath, setVerifiedPath] = useState("");
  const [error, setError] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const [mobile, setMobile] = useState(false);
  const menuButton = useRef<HTMLElement>(null);
  const sidebar = useRef<HTMLElement>(null);

  useEffect(() => {
    const media = window.matchMedia("(max-width: 760px)");
    const changed = () => {
      setMobile(media.matches);
      if (!media.matches) setMenuOpen(false);
    };
    changed();
    media.addEventListener("change", changed);
    return () => media.removeEventListener("change", changed);
  }, []);
  useEffect(() => {
    setMenuOpen(false);
  }, [pathname]);
  useEffect(() => {
    if (!menuOpen || !mobile) return;
    const opener = menuButton.current;
    const scrollY = window.scrollY;
    const body = document.body;
    const before = {
      overflow: body.style.overflow,
      position: body.style.position,
      top: body.style.top,
      width: body.style.width,
    };
    body.style.overflow = "hidden";
    body.style.position = "fixed";
    body.style.top = `-${scrollY}px`;
    body.style.width = "100%";
    sidebar.current?.querySelector<HTMLButtonElement>(".mobile-close")?.focus();
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setMenuOpen(false);
      }
      if (event.key !== "Tab") return;
      const controls = [
        ...(sidebar.current?.querySelectorAll<HTMLElement>("a[href],button:not(:disabled)") || []),
      ].filter((el) => el.getClientRects().length);
      const first = controls[0],
        last = controls.at(-1);
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    };
    document.addEventListener("keydown", keydown);
    return () => {
      Object.assign(body.style, before);
      window.scrollTo(0, scrollY);
      document.removeEventListener("keydown", keydown);
      opener?.focus({ preventScroll: true });
    };
  }, [menuOpen, mobile]);

  useEffect(() => {
    let active = true;
    setError("");
    void api<AuthStatus>("/auth/status")
      .then((status) => {
        if (!active) return;
        if (!status.enabled || !status.authenticated) {
          const { pathname: currentPath, search, hash } = window.location;
          const destination = currentPath + search + hash;
          const target = encodeURIComponent(destination.length <= 512 ? destination : currentPath);
          router.replace(`/login?return_to=${target}`);
          return;
        }
        setAuth(status);
        setVerifiedPath(pathname);
      })
      .catch((reason: unknown) => active && setError(displayError(reason)));
    return () => {
      active = false;
    };
  }, [pathname, router]);

  const copy = useMemo(
    () => pageCopy.find((item) => pathname.startsWith(item.prefix)) || pageCopy[3],
    [pathname],
  );
  const activityAccess = auth ? canOperateActivities(auth) : false;
  const financeAccess = auth ? canReadFinance(auth) : false;

  async function logout() {
    setMenuOpen(false);
    setError("");
    try {
      await api<{ logged_out: boolean }>("/auth/logout", {
        method: "POST",
        body: "{}",
      });
      router.replace("/login");
    } catch (reason) {
      setError(displayError(reason));
    }
  }

  if (error) {
    return (
      <main className="center-state">
        <div className="state-card">
          <span className="brand-mark">享</span>
          <h1>后台暂时无法连接</h1>
          <p>{error}</p>
          <Button theme="primary" onClick={() => location.reload()}>
            重新加载
          </Button>
        </div>
      </main>
    );
  }
  if (!auth || verifiedPath !== pathname) {
    return (
      <main className="center-state">
        <Loading text="正在验证登录" />
      </main>
    );
  }

  return (
    <main className="admin-layout">
      <aside
        ref={sidebar}
        id="admin-sidebar"
        className={`sidebar ${menuOpen ? "open" : ""}`}
        role={mobile && menuOpen ? "dialog" : undefined}
        aria-label="后台导航菜单"
        aria-modal={mobile && menuOpen ? true : undefined}
        aria-hidden={mobile && !menuOpen ? true : undefined}
        inert={mobile && !menuOpen}
      >
        <div className="admin-logo">
          <span className="brand-mark">享</span>
          <span>
            <b>享玩 AI</b>
            <small>运营管理后台</small>
          </span>
          <Button className="mobile-close" variant="text" shape="square" icon={<CloseIcon />} onClick={() => setMenuOpen(false)} aria-label="关闭菜单" />
        </div>
        <nav aria-label="后台导航">
          {navigation.map(({ label, items }) => {
            const allowed = items.filter(({ href }) => canOpenAdminPath(auth, href));
            if (!allowed.length) return null;
            return (
              <div key={label} className="admin-nav-group">
                <p>{label}</p>
                {allowed.map(({ href, label: title, icon: Icon }) => {
                  const current = pathname === href || pathname.startsWith(`${href}/`) ||
                    (pathname === "/checkin" && href === "/checkin-live");
                  return (
                    <Link
                      key={href}
                      href={href}
                      className={current ? "active" : ""}
                      aria-current={current ? "page" : undefined}
                      onClick={() => setMenuOpen(false)}
                    >
                      <Icon aria-hidden="true" />
                      {title}
                    </Link>
                  );
                })}
              </div>
            );
          })}
        </nav>
        <div className="admin-user">
          <Avatar className="avatar" icon={<UsergroupIcon />} aria-hidden="true" />
          <span>
            <b>{activityAccess ? "社区运营" : financeAccess ? "财务人员" : "现场人员"}</b>
            <small>
              {auth.grants
                .map((grant) => capabilityLabels[grant.capability] || "已授权")
                .join(" · ")}
            </small>
          </span>
          <Button variant="text" shape="square" icon={<LogoutIcon />} onClick={logout} aria-label="退出登录" />
        </div>
      </aside>
      {menuOpen && (
        <Button tag="button" type="button" variant="text"
          className="sidebar-scrim"
          tabIndex={-1}
          onClick={() => setMenuOpen(false)}
          aria-label="关闭菜单"
        />
      )}
      <section className="admin-main" inert={mobile && menuOpen}>
        <header className="admin-top">
          <Button
            ref={menuButton}
            className="mobile-menu"
            variant="text"
            shape="square"
            icon={<ViewListIcon />}
            onClick={() => setMenuOpen(true)}
            aria-label="打开菜单"
            aria-expanded={menuOpen}
            aria-controls="admin-sidebar"
          />
          <div>
            <h1>{copy.title}</h1>
            <p>{copy.subtitle}</p>
          </div>
          <span className="secure-indicator">安全登录</span>
        </header>
        {canOpenAdminPath(auth, pathname) ? (
          children
        ) : (
          <div className="page-content">
            <section className="panel no-top-margin admin-access-explanation" role="alert">
              <h2>当前账号没有此页面权限</h2>
              <p>
                {pathname.startsWith("/audit-events") || pathname.startsWith("/coupon-corrections")
                  ? "此页面需要系统管理员权限。"
                  : pathname.startsWith("/refunds")
                    ? "退款页面需要财务权限。"
                    : pathname.startsWith("/orders")
                      ? "订单页面需要活动运营或财务权限。"
                      : pathname.startsWith("/checkin") || pathname.startsWith("/registrations")
                        ? "此页面需要活动运营或现场签到权限；现场权限仅限已授权场次。"
                        : "此页面需要活动运营权限。"}
              </p>
              <p>
                当前权限：
                {auth.grants.length
                  ? auth.grants
                      .map((grant) => capabilityLabels[grant.capability] || "已授权")
                      .join(" · ")
                  : "尚未分配"}
                。可使用左侧已授权入口；需要调整权限时请联系系统管理员。
              </p>
              <Link className="primary-button" href={defaultAdminPath(auth)}>
                前往可用入口
              </Link>
            </section>
          </div>
        )}
      </section>
    </main>
  );
}
