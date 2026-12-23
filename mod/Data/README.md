# 内嵌静态数据说明

本目录的两个 JSON 文件会被编译进 `STS2Remote.dll`，分别由 `/data/hover-tips`
和 `/data/assets` 返回。它们只包含模型 ID、枚举引用与清单元数据，不包含游戏源码、
文案正文或图片二进制。游戏版本变化后可以按下面的方式重新生成。

## `hover-tips.json`

对应游戏里各模型 `ExtraHoverTips` / 动态悬停提示的预声明列表，顶层字段为：

- `model_hover_tips`：按 `relic` / `card` / `potion` / `power` / `enchantment` /
  `affliction` 分组的提示条目，每个条目是 `{kind, id, ...}`。
- `model_hover_tips_dynamic`：无法静态解析、留给前端扫描描述兜底的模型 ID。
- `model_dynamic_rules`：少数由运行时字段决定额外提示的模型规则。

生成脚本：`tools/gen_hover_tips.py`。它读取本地反编译得到的游戏源码目录
（例如 `MegaCrit.Sts2.Core.Models.Cards` 等），按源码中的 `HoverTipFactory`
调用生成上述表：

```powershell
python tools/gen_hover_tips.py <反编译源码目录> mod/Data/hover-tips.json <本地化目录>
# 示例：本地化目录可指向配套网页端的 public/locales/zhs；
# 省略第三个参数时不做标题 key 校验，会收录全部模型类。
```

## `assets.json`

图标清单，顶层字段为 `format`、`version`、`generated_at`、`count`、
`source_bytes`、`output_bytes` 和 `files`。`files` 的 key 是逻辑图标名，value 是
配套网页端静态目录下的带内容哈希路径（如 `assets/icons/<name>.<hash>.webp`）。
图片文件本身不在本仓库中。

生成脚本：`tools/sync_icons.py`（需要 Pillow），它同时把源 PNG 转码写入网页端的
`public/assets/icons/`，并生成该清单：

```powershell
python tools/sync_icons.py --source <sts2-web/public/icons> --public <sts2-web/public>
# 默认写入 mod/Data/assets.json，可用 --mod-data 指定其他输出
```

## 注意

- 两个文件均随仓库提供以保证离线可构建；只有游戏版本升级或图标集变化时才需要重新生成。
- 重新生成后请检查 `git diff`，不要提交临时目录、反编译源码或任何游戏资源文件。