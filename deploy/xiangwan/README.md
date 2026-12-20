# 享玩独立部署

本仓库独立构建，不依赖 weconq checkout。这里的基础 schema 与迁移器面向**新的独立 PostgreSQL 16 数据库**；不能直接替换原平台迁移器或对现有平台库执行。

## 服务组成

| 服务 | Compose 入口 |
| --- | --- |
| API | `compose.yml` 的 `api`，使用 `xiangwan` 镜像 |
| 数据库 | `postgres`，使用独立 PostgreSQL 16 实例 |
| 迁移和初始化 | `migrate`、`bootstrap`，按顺序执行并退出 |
| 运营后台 | `admin.compose.yml` 的 `admin`，独立构建 Next.js 镜像 |
| 后台任务 | 在 `compose.yml` 中按 profile 启用，每项任务独立运行并配置运行身份 |

消费者小程序通过 HTTPS 访问自己的 API，使用微信开发者工具独立构建。

## 配置与启动

复制 `.env.example` 为本目录的 `.env`，填写数据库口令、各运行身份的 DSN、tenant/generation UUID、JWT 与签到凭据密钥、微信 AppID/AppSecret、运营后台 OIDC 配置。所有秘密均在私有环境设置。

`DATABASE_DSN` 用于租户初始化和管理员身份初始化。`XIANGWAN_MIGRATION_DATABASE_DSN` 为独立发行迁移器的 DSN，使用对独立目标库拥有直接 DDL 权限的迁移身份。沿用已有独立库时，先核对该身份拥有迁移器台账和既有对象的必要权限。共用 Compose 文件还要求填写 `XIANGWAN_MIGRATION_DATABASE_ROLE_GENERATION`，填 8–16 位小写字母或数字作为部署记录。独立发行迁移器使用自己的校验和台账，不执行平台版的 `SET ROLE wq_owner`。API 与各 worker 使用各自的受限 DSN，并用真实业务操作验证授权闭包。编号迁移不会自动创建或授权这些运行角色。不要把已有生产库管理员口令发给协作者。

本地源码镜像名称可设置为 `XIANGWAN_IMAGE=xiangwan:local`、`XIANGWAN_MIGRATE_IMAGE=xiangwan-migrate:local`、`XIANGWAN_ADMIN_IMAGE=xiangwan-admin:local`。

首次安装先启动 `postgres`，用受控连接创建独立迁移身份并授权目标库的 CONNECT、CREATE 和 `public` schema 的 USAGE、CREATE。运行 `migrate` 后检查退出状态与迁移台账，再应用 [API 运行身份授权](api-runtime-role.sql) 并准备初始化身份。最后启动完整应用。

```sh
docker compose --env-file deploy/xiangwan/.env \
  -f deploy/xiangwan/compose.yml -f deploy/xiangwan/admin.compose.yml up -d --build
```

Compose 自动按 PostgreSQL → 登记迁移 → bootstrap → API → Admin 顺序启动。API 默认绑定本机 8082，后台默认 3002；自行配置 HTTPS 反向代理和相应域名。`deploy/sql/manifest.json` 登记每份 SQL 的 SHA256；已有迁移的内容与名称不可修改，新增迁移前滚并更新清单。

本地直接运行二进制前，先创建 `STORAGE_LOCAL_DIR` 对应的空目录；容器镜像已经创建 `/data/xiangwan`。新的数据库没有已发布的首页配置，首页接口会暂时报配置不可用；首次管理员登录后保存并发布首页配置，再验收小程序首页。健康检查或往期活动空列表正常不代表首页已配置完成。

首次后台使用 OIDC，独立身份提供方需要正确 issuer、client 与回调 URL。后台 `/api/v1/xiangwan/admin/auth/callback` 必须通过同源反向代理转发至 API；Next 的 rewrite 已包含该路径。将登录账号的 issuer/subject 填入 seed 变量后执行：

```sh
docker compose --env-file deploy/xiangwan/.env -f deploy/xiangwan/compose.yml \
  --profile admin-seed run --rm admin-identity-seed
```

可选 worker 按需要启用 `profile-moderation`、`media-cleanup`、`coupon-reconciliation`、`payment-close`、`scheduled-publication` profile，并配置各身份。头像审核涉及微信接口，正式环境应启用相应 worker。使用定时发布时必须配置 `XIANGWAN_SCHEDULED_PUBLICATION_DATABASE_DSN` 并启动对应 worker；`scheduled-publication-worker-health` 只读检查 generation 与队列表，不领取任务。还须确认真实到期任务产生唯一发布、operation 与审计回执；health 通过不能代替写权限验证。

## 微信与支付

定时发布角色的受控授权文件为 [scheduled-publication-role.sql](scheduled-publication-role.sql)：用管理连接执行 `psql -v ON_ERROR_STOP=1 -v worker_role=<新受限角色名> -f deploy/xiangwan/scheduled-publication-role.sql`。先创建无成员关系/既有授权的受限 login 并赋 CONNECT；文件仅追加权限，不负责生成口令或撤销旧权限。PG 行锁所需的 `principals.updated_at` UPDATE 是真实元数据写权；此授权没有 tenant 行隔离，只用于独立单客户库。须验真实发布/重放和权限拒绝，不能只验 health。

小程序按自己的 AppID 配置合法 API/upload/download 域名及隐私指引。支付默认关闭；要开启需准备 AppID 与商户绑定、证书序列号、商户私钥、微信支付公钥 ID/公钥、APIv3 密钥、HTTPS 通知 URL，并给 API/worker 只读挂载自己的密钥文件。当前 compose 的示例注释说明额外证书挂载方式，支付凭据挂载也需要在自己的 override 中配置。

已付金额、支付确认、退款结果以对应服务端和微信回执为准。构建或仓库同步不会授权或执行生产付款、退款、数据导入。

## 验收与恢复

先运行源码检查和空库迁移/重复执行，再检查 `/ready`、公开首页、OIDC 登录、资料、报名和自己的测试环境支付。备份数据库与媒体卷，固定 Git commit 和镜像 digest；升级失败回到上一制品，schema 通过新增前滚修复。不要通过改写已应用 SQL 或删除迁移 ledger 回退。

`go test ./cmd/sqlmigrate` 的实库用例通过 `XIANGWAN_TEST_DATABASE_DSN` 连接隔离 PostgreSQL 16。使用有 `CREATEDB` 的测试账号。用例创建和回收一个独立数据库，在真实的 `public` schema 中验证迁移、重放和失败回滚。

外部依赖未配置时，仅能说明源码与数据库闭包通过，不能声称微信、OIDC、支付或生产部署已经可用。
