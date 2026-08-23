# 发布指南（Publishing Guide)

本仓库的发布流水线：**改代码 → 升版本 → 打 tag → 自动出 Release**。
其他设备通过 GitHub Releases 下载绿色版 exe，或 `dsh plugin --profile web add` 安装 DSH 数据源插件。

---

## 一、版本号在哪里改

| 位置 | 用途 |
| --- | --- |
| `package.json` → `version` | 悬浮窗壳版本（决定 exe 文件名） |
| `dsh-plugin-source/package.json` → `version` | DSH 数据源插件版本（独立迭代） |

按语义化版本：
- 修 bug / 小调整 → `1.0.1`
- 新功能（兼容）→ `1.1.0`
- 破坏性变更 → `2.0.0`

每个版本在本仓库 `CHANGELOG.md` 追加一条。

## 二、自动发布（推荐，一条命令）

```sh
git add -A && git commit -m "feat: ..."
git tag v1.1.0
git push origin main --tags
```

GitHub Actions（`.github/workflows/release.yml`）收到 `v*` tag 后自动：

1. 在 windows-latest 云端装依赖（`npm ci`）
2. `npm run dist` 打包绿色版 exe
3. 生成 Release（自动汇总提交记录）并上传 `release/TaskWidget-*.exe`

装包在云端完成——**不依赖你本机环境**（本机 Smart App Control 会拦未签名 exe，云端产物可直接分发给其他设备）。

## 三、手动打包（不经过 GitHub 时）

```powershell
# 本机生成
npm install --cache ..\.npm-cache
$env:electron_config_cache = "..\.npm-cache\electron"
npm run dist
# 产物在 release/：TaskWidget-<version>-portable.exe（绿色版，双击即用）
```

把 exe 单独发给其他设备即可；config.json 在 exe 解压后的 `resources/` 目录（可改数据源，默认指向 DSH 插件端口 9010）。

## 四、DSH 数据源插件的更新

`dsh-plugin-source` 是独立 npm 包：

- 本机/内网更新：改代码后重新 `dsh plugin --profile web add <包路径>`（本地目录或 git 源）
- 发布 npm（可选）：在 `dsh-plugin-source/` 下 `npm publish`，其他设备即可
  `dsh plugin --profile web add dsh-task-widget-source@新版本`
  > 需要 npm 账号与 `NPM_TOKEN`（若要做成 tag 自动发布 npm，可在 workflow 中追加一步，需要仓库 secret `NPM_TOKEN`）

## 五、发布前验证清单

- [ ] 本机 `npm run widget` 启动正常，核心交互可用（通过/切换/锁定/右键）
- [ ] 版本号已更新（壳 + 插件各自）
- [ ] `CHANGELOG.md` 已追加
- [ ] 数据源契约没动 / 或同步更新 `API.md`
- [ ] `git status` 干净（`node_modules`、`release`、`*.json` 运行时数据均被忽略）
- [ ] tag 与 `package.json` 版本一致

## 六、常见问题

| 现象 | 处理 |
| --- | --- |
| 双击绿色版 exe 被系统拦截 | Smart App Control / SmartScreen 对未签名 exe 的提示；选择「仍要运行」，或后续做代码签名 |
| Actions 构建失败在 electron 下载 | 检查网络；workflow 已配 npmmirror 镜像兜底 |
| Release 里没有 exe | 确认 tag 前缀为 `v`（如 `v1.1.0`）且 `npm run dist` 成功产出 `release/*.exe` |
| 多设备要共享同一份进度 | 数据源中央部署 + 其他设备 `config.json` 的 `baseUrl` 指向中央机 IP（见 README） |