# NightPort · App Store Connect 问卷填写参考

适用范围为 iPhone 和 iPad 版 0.1.0（构建 2）。下列建议依据当前代码和本地未签名归档。提交人需用最终分发包、实际服务及上架地区核对后再确认。

## App 隐私

**建议选择「否，我们不会从此 App 中收集数据」的前提**是发行方及合作伙伴均未将 App 传出设备的数据以可读形式保留超过处理请求所需的时间。仅在本机处理的数据不计入收集。同一 App 记录下的所有平台和第三方 SDK 都要一并核查。[Apple 对收集的定义](https://developer.apple.com/cn/app-store/app-privacy-details/) · [管理 App 隐私](https://developer.apple.com/cn/help/app-store-connect/manage-app-information/manage-app-privacy/)

| 核对项 | 当前行为 |
| --- | --- |
| 本机数据 | 主机资料、导入的私钥副本、信任记录和偏好保存在本机。登录密码和私钥口令不写入主机配置。 |
| 服务器通信 | 用户选择目标后，应用直接发起 SSH 连接。远端能看到来源 IP、登录用户名和终端输入，也可能自行记日志。私钥签名在设备上完成。 |
| 跟踪与分析 | 未发现广告、跨应用跟踪或统计上报。归档中的隐私清单声明不跟踪，收集类型为空。 |

- [ ] 复核发行方是否运营中转、演示或日志服务。若留存用户数据，按实际类型、用途、关联和跟踪情况重新作答，同步调整政策与隐私清单。
- [ ] 在「App 隐私」填入已上线的隐私政策网址，用未登录浏览器验证能访问，并与应用内「设置 → 隐私政策」逐项核对。用户隐私选择网址可选。[Apple 隐私字段](https://developer.apple.com/cn/help/app-store-connect/reference/app-information/app-privacy/)

## 年龄分级

| 问卷项 | 按当前功能建议 |
| --- | --- |
| 不受限的网页访问 | 倾向选「否」。内嵌网页视图仅加载本机界面，终端不打开远端输出中的链接。若产品提供在应用内自由浏览网页的入口，重新评估。 |
| 用户生成内容、社交媒体、信息和聊天 | 倾向选「否」。主机库仅供本机使用，终端与指定服务器交互，没有公开分发、社交动态或用户间聊天功能。 |
| 家长控制、年龄保证、共享位置、广告 | 当前未提供这些功能。 |
| 敏感内容、医疗、暴力、赌博及竞赛等 | 应用自身及示例内容未涉及，按题型选「无」或「否」。同时检查审核服务器的登录提示和演示输出。 |

发行方应结合实际开放的远端功能逐题确认。由 Apple 计算各地分级。如许可协议规定的最低年龄更高，需相应调高。[分级定义](https://developer.apple.com/cn/help/app-store-connect/reference/app-information/age-ratings-values-and-definitions/) · [设置年龄分级](https://developer.apple.com/cn/help/app-store-connect/manage-app-information/set-an-app-age-rating/)

## 加密与出口合规

**使用加密，且包含随应用编译的行业标准加密实现。** iOS 版使用 Rust 的 `russh 0.66.1`，启用 `ring`、AES-CTR 和 AES-GCM 等。加密覆盖 SSH 会话数据及登录过程。当前构建未预先声明出口豁免。

可在要求说明用途时使用以下英文。

> NightPort is an SSH client for connecting to servers selected by the user. It bundles the Rust russh library to authenticate the server and user and to encrypt interactive terminal traffic. Imported private keys are used for signing on the device.

- [ ] 在「App 信息 → App 加密文稿」根据最终依赖和销售范围答题，核实美国出口分类、豁免与申报义务。[出口合规概述](https://developer.apple.com/cn/help/app-store-connect/manage-app-information/overview-of-export-compliance/)
- [ ] **若选择法国**，依据 Apple 对此类行业标准加密的要求准备法国加密声明。先填描述并确定销售范围，按提示上传文稿，获批后关联构建。[加密文稿对照表](https://developer.apple.com/cn/help/app-store-connect/reference/app-information/export-compliance-documentation-for-encryption/) · [上传流程](https://developer.apple.com/cn/help/app-store-connect/manage-app-information/determine-and-upload-app-encryption-documentation/)

## 发行方确认

- [ ] 若在**中国大陆**上架，核实备案适用性。若需 ICP 备案，在「App 信息」填入有效编号，确保简体中文名称等元数据与备案一致。按实际功能核查是否涉及另需安全评估的服务。[中国大陆供应要求](https://developer.apple.com/cn/help/app-store-connect/reference/app-information/app-and-compliance-information/)
- [ ] 无论是否选择欧盟，都要按实际情况声明**交易商身份**。在欧盟分发的交易商须验证可公开的地址、电话和邮箱，这些信息会展示在欧盟产品页上。[Apple 的 DSA 说明](https://developer.apple.com/cn/help/app-store-connect/manage-compliance-information/manage-european-union-digital-services-act-trader-requirements/)
- [ ] 回答**内容版权**问题前，核实名称、图标、配图、截图、演示内容和依赖许可。NightPort 可显示用户指定服务器的输出。对包含、展示或访问的第三方内容，核实各上架地区的必要授权或合法使用依据。[Apple 内容版权要求](https://developer.apple.com/cn/help/app-store-connect/reference/app-information/app-and-compliance-information/)
