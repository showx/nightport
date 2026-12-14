# ShellX 的 App Store 提审材料

产品页主语言为简体中文，建议主要类别选「开发者工具」。iOS 工程使用 Bundle ID `com.shengsheng.shellx`。首次建档时，在自己的开发者团队中注册该标识，选择相同的 Bundle ID，确认名称可用并填写内部 SKU。版本号与构建号以实际上传的归档为准。[Apple 的 App 信息字段](https://developer.apple.com/help/app-store-connect/reference/app-information/app-and-compliance-information/)

## 商店文案

| 字段 | 可复制的简体中文内容 |
| --- | --- |
| 名称 | ShellX |
| 副标题 | SSH 终端与主机管理 |
| 关键词 | 远程登录,命令行,服务器管理,密钥认证,移动运维 |

**描述**

在 iPhone 或 iPad 上连接自己的 SSH 服务器。把常用主机按项目分组、加入收藏，下次从主机库一点即可连接。

首次连接时，ShellX 会显示服务器指纹，供你与管理员核对。你可以按服务器要求使用密码、交互式认证或导入的私钥登录。

在多个终端标签间切换，使用屏幕上的 Esc、Tab、Ctrl+C 和方向键操作远程程序。用放大镜查找会话输出，或调整终端字号、光标和可回看的行数。粘贴多行命令时，可以先核对内容和目标主机，再确认发送。

使用 ShellX 需要一台可通过 SSH 访问的服务器及其登录凭据。主机库和终端偏好保存在当前设备。

## 截图

以下 PNG 截自 iOS 26.5 模拟器上运行的发布构建。终端画面来自一次实际 SSH 连接，内容由本机演示服务返回。两个设备家族分别上传。[Apple 截图规格](https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications/)

| 设备和竖图尺寸 | 主机库 | SSH 终端 | 终端设置 |
| --- | --- | --- | --- |
| iPhone 17 Pro Max，1320 × 2868 | [主机库](screenshots/iphone/01-hosts.png) | [终端](screenshots/iphone/02-terminal.png) | [设置](screenshots/iphone/03-settings.png) |
| 13 英寸 iPad Pro，2064 × 2752 | [主机库](screenshots/ipad/01-hosts.png) | [终端](screenshots/ipad/02-terminal.png) | [设置](screenshots/ipad/03-settings.png) |

## 隐私、支持和加密

- **隐私政策 URL**。将和 App 内一致的政策发布到无需登录的公开 HTTPS 页面。保留正文中关于用户指定的 SSH 服务器、私钥和删除数据的说明，网站上提供发行主体与真实联系渠道。[政策正文](privacy.txt) · [审核指南 5.1.1](https://developer.apple.com/app-store/review/guidelines/#privacy)
- **支持 URL**。用支持页模板补上有人接收的联系方式并发布。用未登录的浏览器验证两个公开页面均能打开。[支持页模板](support.md) · [Apple 的支持网址要求](https://developer.apple.com/help/app-store-connect/reference/app-information/platform-version-information/)
- **App 隐私问卷**。本仓库的产品路径中，主机资料、导入的密钥和设置由设备保存，网络通信直接发往用户指定的 SSH 主机。代码中没有广告、分析上报或 ShellX 账户服务。如果最终发布版本及所用第三方服务均未向开发者或其合作方收集 Apple 定义的数据，可填写「未收集数据」。如运营方新增日志服务、遥测或自营连接服务，按实际留存和用途重新回答。[Apple 的数据收集与第三方合作方定义](https://developer.apple.com/app-store/app-privacy-details/)
- **加密出口合规问卷**。iOS 包含 Rust 的 `russh` 客户端，使用随应用编译的密码库提供 SSH 加密。填报时说明应用本身实现行业标准加密协议，按最终依赖、分发地区和问卷结果办理文件。Apple 列明在法国分发此类加密时涉及法国加密声明。获批后按 Apple 提供的代码配置后续构建。申报完成前请保留逐次回答问卷的流程。[加密文件对照表](https://developer.apple.com/help/app-store-connect/reference/app-information/export-compliance-documentation-for-encryption/) · [办理步骤](https://developer.apple.com/help/app-store-connect/manage-app-information/determine-and-upload-app-encryption-documentation/)

## 审核账号与备注

ShellX 没有应用账号。为方便审核员验证终端，需要提供从公网可访问的临时 SSH 演示环境，限用演示数据，并在整个审核期间保持服务和凭据有效。发行方可把登录名、密码填入 App Review 的专用登录信息字段，将地址、端口、预先核对的 SHA256 主机指纹和操作步骤填入备注。测试凭据仅在 App Store Connect 内填写。[Apple 审核完整性要求](https://developer.apple.com/app-store/review/guidelines/#app-completeness)

以下英文可复制到审核备注。请用真实演示环境替换方括号中的三个值，并确认所提供账号允许执行示例命令。

> ShellX is an SSH client with a Simplified Chinese interface. You can open the app without a ShellX account. The credentials in the review sign-in fields are for our review SSH server.
>
> 1. In 主机库 (Hosts), tap 添加主机 (Add Host). Enter “Review” as the name, enter [review server hostname] as the address and [port] as the port, and enter the username from the review sign-in fields. Leave the key file empty. Tap 保存主机 (Save Host).
> 2. Tap 连接 (Connect). On the first connection, compare the displayed fingerprint with [SHA256 fingerprint]. If it matches, tap the terminal, type `yes`, and press Return. Enter the review password when prompted and press Return. With the Pinyin keyboard, confirm the current composition first, then press Return to send the line.
> 3. At the remote prompt, enter `echo ShellX` and press Return. Tap the magnifying glass in the terminal to find “ShellX” in the output.

## 送审

1. 在 App Store Connect 填写版权主体、审核联系人及电话、年龄分级、价格和分发地区。选择中国大陆地区时，核对「App 信息」中的备案要求及简体中文资料。选择法国时，一并核对加密申报。[Apple 的地区与合规信息](https://developer.apple.com/help/app-store-connect/reference/app-information/app-and-compliance-information/)
2. 在真机上使用审核用服务器走完上述连接流程。上传已分发签名的构建，等 Apple 处理结束后，在 iOS 版本页选中该构建，填好文案、截图、隐私与审核资料。
3. 点击「添加以供审核」，再进入提交草稿，确认构建和资料后点击「提交以供审核」。[Apple 的提交流程](https://developer.apple.com/help/app-store-connect/manage-submissions-to-app-review/submit-an-app/)
