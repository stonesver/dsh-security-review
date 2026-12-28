# DSH Security Review

DSH `0.3.0-rc.3` 的本地安全规范审查插件。输入本机仓库目录，即可核对身份认证、权限校验、输入校验、日志脱敏和审计日志五项要求的文档、回归测试和显式代码标注。适用于有本地文件访问权的单用户 Web 实例。

插件只读当前磁盘内容，包含未提交的变更。无需构建、启动项目或安装目标项目的依赖。结果表示本次收集到哪些声明，不能证明测试通过、控制生效或没有漏洞。首版未提供自动漏洞发现、攻击路径验证、外部报告导入和云端拉取。

## 安装

在 macOS 上使用 Node.js `24.22.3` 验证。需要 DSH `0.3.0-rc.3`。如果还没有安装 DSH，可用下面的命令安装。

```sh
npm install -g @deepseek-ai/dsh@0.3.0-rc.3
dsh --version
```

从本仓库 Releases 下载 `dsh-security-review-0.1.0.tgz`，在下载目录执行以下命令。发行包已编译，安装插件无需联网。

```sh
mkdir dsh-review-package
tar -xzf dsh-security-review-0.1.0.tgz -C dsh-review-package
node dsh-review-package/package/install.mjs
dsh review
```

也可以在克隆的仓库根目录从源码安装。

```sh
npm ci --ignore-scripts
npm test
npm run build
node install.mjs
dsh review
```

安装器在 `$DSH_HOME/profiles/review` 创建独立 Web 配置，默认位于 `~/.dsh/profiles/review`。它使用发行版的 Web 模板和本包的 `dsh.bundle.patch`，保留原有的 `web` 配置。发现不属于本插件的同名配置时会停止。更新时先停止 `dsh review`，重新执行安装器，再启动。卸载时停止服务，将专用的 `review` 配置目录移出 `profiles` 即可，已生成的报告单独保留。

## 第一次运行

在打开的 DSH 网页中关闭登录提示即可离线使用。输入下面的命令，把路径替换为要核对的目录。推荐绝对路径，支持空格。相对路径以 DSH 当前会话的工作目录为准，它可能与启动命令的终端目录不同。

```text
/security-review start /path/to/project
```

命令结束后右上角显示结果和报告路径。macOS 可复制默认的 `~/.dsh/...` 路径到 Finder 的「前往文件夹」中打开。如果自定义了 `DSH_HOME`，请把路径开头的 `$DSH_HOME` 替换为对应目录。

在解压后的 `package` 目录或已构建的源码根目录，也可直接运行示例。

```sh
node lib/cli.js examples/orders
```

示例读取 4 个文件。权限校验、输入校验同时有文档和测试，审计日志只有文档，另外两项未收集到材料。离线 CLI 的退出码 0 表示核对流程完成，1 表示未完全执行或失败，2 表示参数有误，130 表示取消。

## DSH 命令

| 命令 | 用途 |
| --- | --- |
| `/security-review help` | 查看用法 |
| `/security-review start <目录>` | 默认离线，直接返回核对结果 |
| `/security-review ai <目录>` | 显式启动后台模型复核，使用当前 DSH 模型 |
| `/security-review status [编号]` | 查看进度 |
| `/security-review report [编号]` | 查看各项状态和报告路径 |
| `/security-review cancel [编号]` | 中止本会话任务并保留已完成的记录 |
| `/security-review recheck <编号>` | 按当前文件重新离线核对，生成新报告 |
| `/security-review resume-ai <编号>` | 重新收集，复用模型、要求和证据版本均相同的已复核结果 |

同一会话同时运行一个任务。省略查询编号时使用本次进程中该会话最近的任务。宿主重启后，请在原会话输入编号查询或续审。模型复核完成不会自动向聊天模型发起新一轮请求。

## 识别范围

- 识别 Markdown 的井号标题、常见测试文件中的测试声明，以及实现文件单独一行的显式注释。例如 `## 订单权限校验`、`test('订单权限校验应覆盖不同角色', ...)`、`// @security-control authz`。
- 标注可用 `authn`、`authz`、`validation`、`redaction`、`audit`。同一项同时出现文档和测试才标为「已记录证据」。实现标注只提供定位。
- 使用中英文名称匹配。支持 TypeScript、JavaScript、Python、Java、Go 等文件的常见命名形式。非标准标题、自定义测试框架或使用其他术语的项目可能显示未覆盖，需人工核对。每项最多保留三条同类引用。
- 只读常规 UTF-8 文本。跳过符号链接、隐藏项、常见私密文件名、依赖和构建目录。单文件上限 512 KiB，累计上限 64 MiB，最多遍历 50,000 个条目。报告列出跳过原因。只对本机可信目录使用，避免审查时移动目录。

## 模型与数据

`start` 不调用模型。使用 `ai` 或 `resume-ai` 前，请确认当前模型服务获准接收团队的标题和测试名。当前模型可能在远端，短标题过滤无法保证移除全部业务信息。每次只发送一项固定要求、筛选后的文档标题与测试名、材料类别及证据编号。请求不附源码正文、项目路径、会话历史或工具。

弱模型每次只处理一项要求。引用必须属于本次材料，共同确认需要同时引用文档和测试。无可用标题时跳过请求。输出格式或引用不合规时最多纠正一次，单次请求设置 30 秒超时。截断、缺少正常结束事件和调用失败会保留离线记录并显示部分完成。模型意见单列，无法改变本地证据计数。

每次运行写入 `$DSH_HOME/security-review/<编号>/`，默认为 `~/.dsh/security-review/<编号>/`。HTML 可离线打开，Markdown 便于阅读，JSON 记录文件版本与引用。报告含项目名、相对路径、行号和可选模型摘要，分享前请先检查。仅本地使用的 `local.json` 保存绝对路径和会话归属以支持复查，请勿对外发送。报告目录不可与目标项目重叠。
