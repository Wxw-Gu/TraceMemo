# Intel Mac 第一次使用 TraceMemo

这份说明给第一次使用 TraceMemo 的 Intel Mac 用户。跟着页面提示做即可。

## 开始前准备

请先下载并打开 TraceMemo。进入“开始连接微信”页面后，页面会显示三项准备状态：

- Python / Frida：需要安装时，按下面的步骤安装。
- 微信签名：需要处理时，按下面的步骤重新签名微信。
- SIP：页面显示“请先关闭”时，按下面的步骤关闭。

如果三项都显示“已准备好”，可以直接跳到[获取密钥](#获取密钥)。

## 安装 Python 和 Frida

这一步只需要做一次。

1. 打开“终端”（可以在 Spotlight 中搜索“终端”）。
2. 依次复制执行下面四行命令：

   ```bash
   python3 -m venv ~/.venv
   ~/.venv/bin/python -m pip install --upgrade pip
   ~/.venv/bin/python -m pip install frida-tools
   ~/.venv/bin/frida --version
   ```

3. 回到 TraceMemo，点击“重新检查环境”。

如果第一行提示没有 `python3`，请先从 [Python 官方网站](https://www.python.org/downloads/macos/) 安装 Python 3，然后重新执行上面的命令。

## 重新签名微信

Frida 需要对正在运行的微信进行连接。请先完全退出微信，再执行下面的命令：

```bash
sudo codesign --force --deep --sign - /Applications/WeChat.app
```

终端会要求输入 Mac 登录密码。输入时不会显示字符，输入完成后按回车即可。

执行完成后，再检查是否成功：

```bash
codesign -dv --verbose=4 /Applications/WeChat.app 2>&1 | grep -E 'Signature|flags'
```

看到 `Signature=adhoc` 就表示完成。回到 TraceMemo，点击“重新检查环境”。

这一步只改变微信应用的签名，不会删除聊天记录或账号数据。

## 获取密钥

按照TraceMemo提示走下去

## 保存密钥并恢复官方微信

连接验证成功后，TraceMemo 会把密钥安全保存在本机。

获取完成后，建议恢复官方微信：

1. 退出微信。
3. 重新下载并替换当前微信。不要卸载，启动TraceMemo，确认聊天记录仍然可以读取。

替换微信只替换应用，不删除微信数据目录。

## 获取失败怎么办

- 页面提示 Python / Frida 未准备好：重新执行[安装 Python 和 Frida](#安装-python-和-frida)，然后点击“重新检查环境”。
- 页面提示微信签名未准备好：完全退出微信后重新执行[重新签名微信](#重新签名微信)。
- 页面提示 SIP 未关闭：按[关闭 SIP](#关闭-sip)操作，再点击“重新检查环境”。
- 页面提示没有捕获到密钥：确认微信已经登录，并打开了聊天窗口或聊天记录，然后只重试一次。
- 页面提示数据库连接失败：确认选择的是当前登录微信账号对应的数据目录；不要把其他版本或其他账号的密钥粘贴进来。

仍无法完成时，可以把 TraceMemo 的错误提示和“复制脱敏诊断摘要”发给项目维护者。不要发送密钥、数据库文件、Frida 完整日志或聊天内容。
