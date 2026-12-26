# NightPort · App Store 提交清单

这套资料按简体中文首发准备，适用于 iPhone 和 iPad。当前素材基于 0.1.0（构建 2），最低 iOS / iPadOS 17.0。版本和构建号以最终签名上传的归档为准。

**使用资料包**　完整解压 ZIP，双击同目录的 `index.html`，可以逐项复制、选图、导出公开网页和填写英文审核备注。所有填写均在本机完成。只有定稿的 `privacy.html` 和 `support.html` 用于公开托管。资料包不含安装包或账号凭据。

## 1　建档

| App Store Connect 字段 | 填写建议 |
| --- | --- |
| 平台和主要语言 | iOS，简体中文（zh-Hans） |
| 名称 | NightPort · SSH 终端，待确认可用性。设备上显示 NightPort |
| 副标题 | 随时连接，掌控远程主机 |
| Bundle ID | `com.shengsheng.nightport`，须与团队注册的标识和归档一致 |
| SKU | 新建时可用 `NIGHTPORT-IOS-001`，先确认团队内唯一。已有记录沿用原值 |
| 主类别 / 可选次类别 | 开发者工具 / 工具 |
| 版权 | 取得权利的年份、空格、真实权利人名称，无需加 © |
| 定价、地区和发布方式 | 由发行方确定。首次发布建议选手动发布，审核通过后自行控制上线时间 |

请在自己团队的 App Store Connect 验证应用名称和标识是否可用，核对名称权利。如涉及备案，确认本地化名称符合备案信息。SKU 在建档后无法修改。[Apple 建档说明](https://developer.apple.com/help/app-store-connect/create-an-app-record/add-a-new-app/) · [App 信息字段](https://developer.apple.com/help/app-store-connect/reference/app-information/app-and-compliance-information/)

## 2　文案与图片

- [名称、副标题、推广文本与关键词](materials/listing.json)和[描述](materials/description.txt)可逐项使用。资料包根目录另有 `listing-zh-Hans.txt`。首版无需填写「此版本的新功能」。[Apple 版本字段和字数限制](https://developer.apple.com/help/app-store-connect/reference/app-information/platform-version-information/)
- 在简体中文版本页，按尺寸分别上传对应文件夹内的 7 张 PNG。按编号排序，前两张依次展示终端和主机库。文件夹名以打包结果为准。总览图仅用于看排版。
- 截图来自 iOS / iPadOS 26.5 模拟器的 Release 应用。终端通过本机 SSH 演示服务连接。主机、地址和输出均为示例，首次安装时主机库为空。正式界面有变动时请重拍。[Apple 截图规格](https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications/) · [审核指南 2.3](https://developer.apple.com/app-store/review/guidelines/#accurate-metadata)

| 设备 | 上传竖图 | 资料包内目录 | 原始界面示例 |
| --- | --- | --- | --- |
| iPhone 17 Pro | 1206 × 2622 | `upload/iphone-medium/` | [终端](screenshots/iphone-medium/02-terminal.png) · [粘贴命令](screenshots/iphone-medium/09-command.png) |
| iPhone 17 Pro Max | 1320 × 2868 | `upload/iphone-large/` | [主机库](screenshots/iphone/01-hosts.png) · [查找](screenshots/iphone/08-search.png) |
| 13 英寸 iPad Pro | 2064 × 2752 | `upload/ipad-13/` | [编辑](screenshots/ipad/06-editor.png) · [外观](screenshots/ipad/07-appearance.png) |

应用图标从构建的资源目录提供。包内的 `app-icon-1024.png` 用于核对。请勿作为截图上传。

## 3　公开网址与合规

- [ ] 在资料包的填写页输入可公开的发行主体名称、真实支持邮箱，分别导出两页。核实发行地要求的联系方式后，将两份 HTML 按原文件名放在同一个公开 HTTPS 目录。若已有网站，可直接采用[政策正文](privacy.txt)和[支持文案](support.md)。原始[隐私](site-template/privacy.html)和[支持](site-template/support.html)模板带占位符，不能直接发布。
- [ ] 用未登录的手机浏览器打开两个网址，测试相互跳转及联系方式。「App 隐私」填写隐私政策网址，版本页填写支持 URL。核对政策和应用内「设置 → 隐私政策」一致。[审核指南 5.1.1](https://developer.apple.com/app-store/review/guidelines/#privacy)
- [ ] 依照[问卷填写参考](compliance.md)逐项复核 App 隐私、年龄分级、第三方内容版权及地区要求。iOS 版内置 SSH 加密库。根据最终分发范围办理加密出口申报，确认是否需要附加文稿。核对账户协议和交易商身份。

## 4　审核人员信息

- [ ] 在审核联系人栏填写真实姓名、可联系的国际格式电话号码及邮箱。
- [ ] NightPort 无需注册。准备一个公网可访问的独立 SSH 演示环境，使用最小权限、无生产数据的专用账号，审核期间保持有效。请按[英文审核备注](materials/review-notes.en.txt)从外网完整走一次密码登录、执行 `echo NightPort` 和搜索流程。模拟器里的回环地址和示例域名不能用于审核。
- [ ] 在本地填写页补齐服务器域名或公网 IPv4、端口及管理员确认的 SHA256 主机指纹，复制生成的英文备注。检查没有未替换的字段。页面仅检查格式，无法验证网络连通性或指纹真实性。登录名和密码只填在 App Store Connect 的审核登录信息栏。请勿在文档中写入凭据、私钥或私人服务器资料。[审核完整性要求](https://developer.apple.com/app-store/review/guidelines/#app-completeness)
- [ ] 可先使用 [TestFlight 测试说明](materials/testflight.zh-Hans.txt)做真机验收。验证密码、私钥和交互式认证，确认指纹不匹配时拒绝连接。另测网络中断、前后台切换、横竖屏、文件选择以及应用切换器中的隐私遮挡。

## 5　签名与送审

1. 在 Xcode 选择正确的开发团队，确认分发签名和描述文件可用。用符合 Apple 要求的 Xcode 和 iOS SDK 归档。当前本地检查过的未签名归档仅用于验证包内容。[Apple 构建要求](https://developer.apple.com/support/upcoming-requirements/)
2. 在 Organizer 中验证归档，通过「Distribute App → App Store Connect」上传。若相同版本与构建号已经上传，先递增构建号重新归档。等 Apple 处理完成，在 iOS 版本页选中正确的构建。
3. 补齐上述字段，确认定价、可售地区与发布方式。点「添加以供审核」，进入提交草稿复核，再点「提交以供审核」。[Apple 送审流程](https://developer.apple.com/help/app-store-connect/manage-submissions-to-app-review/submit-an-app/)

## 从项目重新生成

在已安装项目依赖和 Xcode 的 Mac 上运行。排版使用本机 Chrome 和系统中文字体，也可用环境变量 `NIGHTPORT_TEST_CHROMIUM` 指定 Chromium 可执行文件。生成资料无需登录 Apple 账号。

```sh
npm run ios:check
npm run ios:materials
```

资料会生成在 `target/packages/NightPort-AppStore-版本号-构建号/` 和同名 ZIP 中。脚本使用现存模拟器截图，检查图标、尺寸、文案长度和政策正文一致性，不会自动重新截图或上传。

运行 `npm run ios:preflight -- src-tauri/gen/apple/build/nightport_iOS.xcarchive` 可核对归档。导出 IPA 后，可用 `npm run ios:preflight -- --distribution <IPA 路径>` 检查分发签名、描述文件及调试权限。最终以 App Store Connect 验证为准。
