# macOS 数据访问与系统权限

## 你什么时候会看到这些提示

TraceMemo 需要读取微信本地数据。macOS 会根据系统版本、微信状态和安全设置，要求应用完成授权；自动获取数据库密钥时，页面可能提示暂时调整系统安全设置。

## 推荐步骤

1. 先启动 TraceMemo，阅读连接页面显示的当前前置条件。
2. 确认微信数据目录指向当前账号。
3. 只在页面明确要求时处理系统授权或 SIP；关闭 SIP 的具体步骤见[关闭 SIP 教程](../mac-disable-sip.md)，按页面提示完成密钥获取后，恢复你平时使用的安全设置。
4. 返回应用重新检测账号、数据库和图片资源状态。

不要直接复制网上针对其他微信版本的命令。系统授权失败时，记录 macOS 版本、微信版本和页面错误，再按[排障文档](../user-guide/troubleshooting.md#连接微信失败)处理。

## 提示「无法读取微信数据库」时

**这是故障恢复步骤，不是安装前置条件。** 能正常连接的用户不需要做任何权限设置。

如果你在连接页看到「最近验证结果：无法读取微信数据库」（错误码 `DATABASE_PERMISSION_DENIED`），并且已经确认微信数据目录**实际存在**（例如在终端里能列出 `db_storage/session/session.db`），那说明是 **TraceMemo 这个进程**读不到，而不是文件缺失。

微信数据放在另一个应用的沙盒容器里，macOS 会对这种跨应用访问单独做校验。先看「完全磁盘访问权限」里 TraceMemo 的状态，再按情况处理：

- **不在列表里，或开关是关的**：按下面的步骤授权。
- **开关已经是开的，但仍然读不到**：这不是「没授权」，而是旧授权记录对不上当前版本的应用，需要先清掉旧记录再重新授权。完整步骤见[macOS 更新后读不到微信数据：权限恢复](../user-guide/macos27-permission-recovery.md)。

首次授权的步骤：

1. 打开 **系统设置 → 隐私与安全性 → 完全磁盘访问权限**
2. 找到 **TraceMemo**，打开开关
3. **重新启动 TraceMemo**（该授权只在进程下次启动时生效）
4. 回到连接页重试

### 为什么终端能读、TraceMemo 读不了

macOS 的隐私权限按**应用进程的身份**判定，而不是按文件系统的用户身份。同一个用户在终端里能读到文件内容，不代表 TraceMemo 进程也有权限 —— 两者走的是不同的授权判定。所以「终端能读」不能用来排除权限问题。

### 不要做的事

上面这条路径**只涉及给 TraceMemo 授权**。以下做法都不需要，而且有风险：

- 关闭 SIP
- `chmod` / `chown` 整个微信目录
- 用 `sudo` 启动 TraceMemo
- 修改微信数据库文件权限

「无法读取微信数据库」与 SIP 不是同一个问题；改动微信数据目录的权限还可能影响微信自身的正常运行。

## SIP 风险

关闭 System Integrity Protection 会降低 macOS 对系统文件和进程的保护。它不是日常使用 TraceMemo 的功能开关，也不应长期保持关闭。只有在你理解风险、确认页面要求且完成必要操作时才处理；完成后按 Apple 官方方式重新启用。

## 应用无法打开

如果 macOS 阻止未验证的应用，使用系统“隐私与安全性”中的“仍要打开”选项。不要为了绕过提示下载来历不明的补丁或替换应用文件。

## Intel 与 Apple Silicon

TraceMemo 同时支持两种 Mac 架构：

- **Apple Silicon（M 系列、`arm64`）**
- **Intel Mac（`x64`）**

从 Releases 下载与你 Mac 处理器匹配的构建：

- Apple Silicon：`tracememo-<版本号>-arm64.dmg`
- Intel：`tracememo-<版本号>-x64.dmg`

两种架构都可以通过应用内的连接流程自动获取微信数据库密钥。首次连接时，TraceMemo 会按**当前运行的这个版本**进入对应流程，按连接页面提示操作即可。

### 提示「Intel Mac 自动获取」，但电脑是 Apple 芯片

如果在 M 系列 Mac 上看到「Intel Mac 自动获取」，或页面要求准备 Intel 连接环境，多数是**正在运行 Intel（x64）版 TraceMemo**。macOS 允许 Intel 版应用在 Apple 芯片上通过 Rosetta 运行，应用本身不会报错，但会如实把自己识别成 Intel 版本，于是走了 Intel 的密钥获取方式。

判断当前跑的是哪个版本：

- 打开「活动监视器」，选中 TraceMemo，看「种类」一列 —— 显示「Apple」是 arm64 版，显示「Intel」是 x64 版；
- 或点连接页的「复制脱敏诊断摘要」，看「处理器架构」和「硬件架构」两行。

**启动方式不会改变架构。** Finder、Dock、桌面文件夹、`open` 命令打开的都是同一个 `.app`。但如果电脑上存在多个 TraceMemo 副本（例如「应用程序」里一个、下载文件夹里一个），不同入口可能打开不同副本，表现出来就像「有时是 Intel、有时不是」。列出所有副本及架构：

```bash
mdfind "kMDItemCFBundleIdentifier == 'com.tracememo.app'" | while read -r p; do
  [ -f "$p/Contents/MacOS/TraceMemo" ] && printf '%s -> ' "$p" && file -b "$p/Contents/MacOS/TraceMemo"
done
```

输出里带 `arm64` 的是 Apple 芯片版，带 `x86_64` 的是 Intel 版。

解决办法是从 [Releases](https://github.com/Wxw-Gu/TraceMemo/releases) 下载文件名带 `arm64` 的包，替换现有应用后重启。已保存的数据库密钥和连接配置不需要重新设置。

这与[提示「无法读取微信数据库」](#提示无法读取微信数据库时)不是同一个问题：那边是系统授权失效，这里是装错了版本。两种情况的处理方式不同，都不需要关闭 SIP。

Apple Silicon（M 系列）已适配微信 macOS `4.2.x` 系列（推荐 [4.2.1.99](https://github.com/zsbai/wechat-versions/releases/tag/4.2.1.99)），Intel Mac 已适配微信 macOS `4.1.13` 系列（推荐 [4.1.13.63](https://github.com/zsbai/wechat-versions/releases/tag/4.1.13.63)）。不同架构、微信版本和系统授权状态可能导致连接结果不同；文档不对所有组合做兼容性保证。
