# TDesign 离线图标资产

Community、Chaiquan、Study、Xiangwan、Schedule、ClassOps 使用本目录已提交的 `offline.wxss`，保留官方字形和编码。Compass 继续使用自己的系统字形策略。日常 `pnpm install` / `pnpm sync:miniprogram-packages` 仅运行 Node，不联网下载字体，不需要 Python/fontTools。

## 固定来源与许可

- TDesign MiniProgram 1.15.3，commit `d251faa210945c3e944ff9d2293b8002ccb98c6f`；[icon.less](https://github.com/Tencent/tdesign-miniprogram/blob/d251faa210945c3e944ff9d2293b8002ccb98c6f/packages/components/icon/icon.less) 引用 icon 0.4.2。
- `upstream.woff` 来自 [官方 WOFF](https://tdesign.gtimg.com/icon/0.4.2/fonts/t.woff)，278856 bytes，SHA256 `0a7a50846bbfd1f7da499651af82c66d0ecf17d7fc6cab5be6cfcb7d9671eb57`。
- `upstream.wxss` 来自对应 npm 包的 `miniprogram_dist/icon/icon.wxss`，SHA256 `73d786361cdd24089950d52a5cfa3112272b553bf5cef37a38d3fb294673ac18`。
- `LICENSE` 保存 [该 commit 的 MIT 许可](https://github.com/Tencent/tdesign-miniprogram/blob/d251faa210945c3e944ff9d2293b8002ccb98c6f/LICENSE)，完整许可同样内嵌生成 WXSS。
- [官方本地字体说明](https://github.com/Tencent/tdesign-miniprogram/blob/d251faa210945c3e944ff9d2293b8002ccb98c6f/packages/components/icon/README.md) 采用 Base64 WXSS；产物只有内嵌 WOFF，不保留远程字体回退。

`policy.json` 记录版本、输入摘要、app 范围、动态图标、固定 TDesign 依赖字面量、出货字形基线与显式 alias。`baselineNames` 保留已出货字形，使仅含享玩的独立发行也能重建相同资产；新增消费者仍扩大实际集合，缩减基线必须单独评审和重新验证包体。当前原字体不存在的名称映射为 `pound → hashtag`、`inbox → folder-open`、`fire → trending-up`（热搜用途）；它们不是原字体中的同名字形。

## 生成和验证

只在改变图标消费或策略时重建。在仓库根使用隔离目录：

仅安装享玩的独立发行在下方 Node `--check` 命令后追加 `--app xiangwan`；字体重建和 fixture 回归命令相同，其他应用不需要存在。

```powershell
python -m pip install --target .tmp-fonttools fonttools==4.60.1 --no-deps
$env:PYTHONPATH = Join-Path (Get-Location).Path '.tmp-fonttools'
python scripts/build-tdesign-offline-font.py --write
python scripts/build-tdesign-offline-font.py --check
pnpm sync:miniprogram-packages
node scripts/enforce-miniprogram-offline-icons.mjs --check
node --test scripts/enforce-miniprogram-offline-icons.test.mjs
```

生成器扫描策略登记的六个 app、共享 packages 的 JS/JSON/WXML/WXS 字面量，补充 `dynamicNames` 中的组合状态及 `dependencyNames` 固定依赖清单；是否安装 node_modules 不改变结果。依赖清单来自 1.15.3 的 `miniprogram_dist`（排除其嵌套 npm 依赖），由模型的 `collectDependencyNames(packageDir)` 重算，回归测试对已安装固定版本进行逐项比对；版本升级须同时重审该清单。静态 `t-icon` 未知名称先报错；图片名称、自有 prefix 不作为 TDesign 字形。新名称已存在于上游但未被当前子集包含时，安装/同步失败并要求重新生成。扫描不是完整 JS 数据流分析；拼接/服务端决定的新增名称必须同时登记动态集合，审查者须核对调用方。

生成器保留 hinting、原始 glyph bounds 和时间戳；序列化后对每个 codepoint 比较原字体的轮廓与 advance/bearing。`manifest.json` 保存实际字形集合、工具版本、政策/输入/输出摘要和字节数。`policy.json` 必须保持 `.gitattributes` 指定的 LF 换行；生成器拒绝 CRLF，并解析、摘要同一份原始字节，避免工作区生成的清单在干净检出后失配。`--check` 在内存重建并逐字节比较，不写文件。官方字体 post 表中的额外字节会触发 fontTools 提示，不影响 cmap/轮廓/排版验证。

升级已提交资产时，将上版 `manifest.json` 的 `stylesheetSHA256` 加入 `policy.json` 的 `acceptedPreviousStylesheetSHA256` 后再生成，便于安全更新已安装副本；不接受未知摘要或不同 TDesign 版本。改变官方来源必须同步版本、固定摘要、许可和回归。不要手改 `miniprogram_npm`。

## 交付边界

共享 enforcer 在写入前隔离 pnpm junction，替换文件避免改动硬链接 store；对嵌套链接、未知源摘要和越界 NpmRoot 拒绝写入。Community prune 在最终 NpmRoot 上执行并检查策略，实际发布 build 继续强制主包 2 MiB 预算。Xiangwan 在 DevTools 构建 npm 后仍须运行 workspace / registry 恢复入口，后者也重施图标策略。

Node 检查与字形比较不证明微信客户端渲染；iOS/Android 断网冷启动和状态切换视觉仍须真机验收。
