# SignPath Foundation 开源免费代码签名申请材料

> 用途：申请 SignPath Foundation 为开源项目提供的免费 Windows 代码签名。
> 申请必须由仓库所有者本人提交（需要登录 GitHub 验证所有权），本文把每一项答案都准备好了，照着复制粘贴即可。

## 一、申请表逐项答案（直接复制粘贴）

| 字段 | 填写内容 |
| --- | --- |
| Project name | `ImageFilter` |
| Project description | `ImageFilter is a free, open-source photo culling and import tool for photographers on Windows. Insert an SD card, preview and rate RAW/JPEG photos in seconds, filter out blurry and duplicate shots, then import only the keepers to your computer or Lightroom. Built with Tauri 2, Rust and TypeScript.` |
| Repository URL | `https://github.com/XUTENGXIANG/ImageFilter` |
| Project homepage | `https://tensyn.online` |
| Download page | `https://github.com/XUTENGXIANG/ImageFilter/releases` |
| License | `AGPL-3.0-or-later` |
| Programming languages / stack | `Rust, TypeScript (Tauri 2, React)` |
| CI system | `GitHub Actions` |
| Artifacts to sign | `Windows NSIS installer (.exe) built by GitHub Actions from this repository` |
| Code signing policy URL | `https://github.com/XUTENGXIANG/ImageFilter#code-signing-policy` |

补充说明（如表格有自由文本框，可粘贴）：

```
ImageFilter is actively maintained and already released (latest v1.3.1) via GitHub Releases.
Only artifacts built by GitHub Actions from this repository will be submitted for signing,
and every signing request will be manually approved by the repository owner.
The project homepage and README contain a "Code signing policy" section stating:
"Free code signing provided by SignPath.io, certificate by SignPath Foundation".
Team members use GitHub two-factor authentication (MFA).
```

## 二、提交步骤（用户本人操作，约 5 分钟）

1. 打开 SignPath 开源申请入口：<https://signpath.org>（页面上的 "Apply" / 开源项目申请链接；或 <https://signpath.io> 的 open source 页面跳转）。
2. 用 GitHub 账号登录/授权（证明你是仓库 XUTENGXIANG/ImageFilter 的所有者）。
3. 按上表逐项粘贴填写，提交。
4. 留意注册邮箱的审核回复，可能需要补充信息或验证域名/仓库。

## 三、提交前自查（SignPath 的硬性要求）

- [x] OSI 开源许可证：AGPL-3.0-or-later，仓库根目录有 LICENSE
- [x] 已发布：GitHub Releases 已有 v1.3.1 等版本
- [x] 持续维护：仓库有近期提交与 CI
- [x] 下载页有功能说明：README 与官网 tensyn.online 有功能介绍
- [x] README 含 "Code signing policy" 章节及原句
  "Free code signing provided by SignPath.io, certificate by SignPath Foundation"
  （中英文 README 均已添加，位于许可证章节之前）
- [ ] **官网下载页（tensyn.online/#download）也要加同样的 Code signing policy 章节和原句**——需要用户在官网后台添加，文案可直接复制 README 里的英文版
- [ ] **GitHub 账号开启双因素认证（MFA）**：Settings → Password and authentication → Two-factor authentication，没开先开
- [ ] 只签 CI 构建产物：已在政策中声明，后续 CI 接入时遵守
- [ ] 每次发布人工审批：SignPath 后台把签名请求设为需要手动批准（默认即如此，接入时确认）

## 四、审核通过后要做的事

1. **安装 SignPath GitHub App**：按审核邮件指引，把 SignPath 的 GitHub App 装到 XUTENGXIANG/ImageFilter 仓库（只授权这一个仓库）。
2. **在 SignPath 后台建项目**：创建 project（slug 如 `imagefilter`）和 signing policy（如 `release-signing`），关联 GitHub 仓库与构建来源（trusted build system 选 GitHub Actions）。
3. **配置 artifact configuration**：声明要签的文件是 NSIS 安装包 `*.exe`（构建产物路径在
   `src-tauri/target/release/bundle/nsis/`），签名方式 Authenticode。
4. **CI 接入**：在 `.github/workflows/build.yml` 的 Windows 构建后增加 SignPath 官方 action
   （`signpath/github-action-submit-signing-request`），要点：
   - 用 `actions/upload-artifact` 先上传未签名安装包，再提交签名请求，签名产物下载回来后
     替换 Release 资产；
   - API token 存 GitHub Secrets（如 `SIGNPATH_API_TOKEN`），不要写进仓库；
   - 注意：本仓库 workflow 文件因 GitHub App 权限问题需用户手动同步（老问题），接入时一并处理；
   - 自动更新的 updater 签名（minisign）与代码签名是两套，互不影响：先代码签名安装包，
     updater 的 `.sig` 仍由 tauri-action 生成——接入顺序需实测，必要时调整构建步骤。
5. **发一个测试版验证**：打 tag 构建 → SignPath 后台人工批准签名请求 → 下载安装包，
   在 Windows 上看属性 → 数字签名页签，确认签名者为 SignPath Foundation，
   且 SmartScreen 提示明显减弱/消失。

## 五、注意事项

- **人工审批是硬要求**：每次发布都要去 SignPath 后台点批准，不能全自动，这是免费方案的规则。
- **证书名义**：签名显示的是 SignPath Foundation，不是个人名字，这是开源免费方案的正常形式，
  README 政策章节已如实声明。
- **只签 CI 产物**：本地构建的包不能拿去签，审核和后续抽查都以 GitHub Actions 构建记录为准。
- **MFA 不能关**：团队成员 GitHub 账号保持双因素认证开启。
- **审核周期**：人工审核，通常数天到数周；期间保持仓库活跃、Releases 正常，回复邮件及时。
- **SmartScreen 信誉**：签名后警告会随下载量积累信誉逐渐消失，不一定第一天就完全不弹，
  README 里现有说明可保留到信誉建立后再更新。
