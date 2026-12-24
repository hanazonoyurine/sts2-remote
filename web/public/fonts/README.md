# 网页端随仓库分发的字体

本目录包含网页端界面与卡面使用的 9 个 WOFF2 字体子集（约 4.6 MB），随仓库和网页发布包一起分发，
无需玩家本地解包游戏 PCK。全部字体均来自《Slay the Spire 2》游戏资源，原字体以
SIL Open Font License 1.1（见 [OFL.txt](OFL.txt)）授权。

## 修改说明

这些 WOFF2 并非原始完整字体：它们按网页实际用到的字符集裁剪，并为了去除 OFL
Reserved Font Name（如 `Source`、`Kreon`）将内部 name 表的 family / full name / PostScript
name 改为 `Sts*`；字体轮廓与排版特性未改动。原版权、许可证与保留字体名声明保留在下方及
字体文件的版权元数据中。

| 文件 | 内部字体名 | 原字体 / 版权 |
| --- | --- | --- |
| `bitter-medium-italic.woff2` | StsBitter | Bitter — Copyright 2011 The Bitter Project Authors (https://github.com/solmatas/BitterPro) |
| `kreon-regular.woff2` | StsKreon | Kreon — Copyright 2018 The Kreon Project Authors (https://github.com/googlefonts/kreon), with Reserved Font Name "Kreon" |
| `kreon-bold.woff2` | StsKreon | Kreon — 同上 |
| `noto-sans-mono-cjk-sc-regular.woff2` | StsCardSans | Noto Sans Mono CJK SC — Copyright © 2014, 2015 Adobe Systems Incorporated (http://www.adobe.com/) |
| `source-code-pro-medium.woff2` | StsCodeMono | Source Code Pro — © 2023 Adobe (http://www.adobe.com/), with Reserved Font Name 'Source' |
| `source-code-pro-semibold.woff2` | StsCodeMono | Source Code Pro — 同上 |
| `source-han-serif-sc-bold.woff2` | StsCardSerif | Source Han Serif SC — Copyright © 2017 Adobe Systems Incorporated (http://www.adobe.com/), with Reserved Font Name 'Source' |
| `source-han-serif-sc-medium.woff2` | StsCardSerif | Source Han Serif SC — 同上 |
| `spectral-bold.woff2` | StsSpectral | Spectral — Copyright 2017 The Spectral Project Authors (https://github.com/productiontype/Spectral) |

## 重新生成

`web/tools/build_card_fonts.py` 可以从本地游戏 PCK 重新生成其中 5 个字体子集
（Noto Sans Mono CJK SC、Kreon、Source Han Serif SC），并自动写入 `Sts*` 内部名称；
其余 4 个（Bitter、Spectral、Source Code Pro）为从游戏字体提取后按同样规则重命名。
重新生成需要安装 `fonttools` 与 `zstandard`，且需要能读取 `SlayTheSpire2.pck`；
普通构建和运行网页端不需要这些依赖。