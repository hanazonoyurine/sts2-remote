#!/usr/bin/env node
// 从本机《杀戮尖塔 2》的 SlayTheSpire2.exe 生成网页端图标：
//   public/favicon.ico          多尺寸（16/32/48/64/128/256）浏览器标签页图标
//   public/apple-touch-icon.png 256×256 iOS 主屏幕图标
// 生成的图标属于游戏衍生素材，已被 web/.gitignore 排除，不随源码仓库分发。
// 用法：node tools/make_favicon.mjs [游戏目录或 exe 路径]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractExeIcons, resolveGameExe } from '../exe-icon.mjs';

const webDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const publicDir = path.join(webDir, 'public');

let exePath = '';
const arg = process.argv[2];
if (arg) {
  exePath = /\.exe$/i.test(arg) ? path.resolve(arg) : path.join(path.resolve(arg), 'SlayTheSpire2.exe');
} else {
  exePath = resolveGameExe(webDir);
}
if (!exePath) {
  console.error('找不到 SlayTheSpire2.exe：请设置环境变量 STS2_GAME_DIR、config.json 的 gameDir，或在命令行传入游戏目录。');
  process.exit(1);
}
try {
  if (!fs.statSync(exePath).isFile()) throw new Error('不是文件');
} catch {
  console.error(`找不到游戏程序：${exePath}`);
  process.exit(1);
}

const { ico, png256, sizes } = extractExeIcons(exePath);
fs.mkdirSync(publicDir, { recursive: true });
fs.writeFileSync(path.join(publicDir, 'favicon.ico'), ico);
if (png256) {
  fs.writeFileSync(path.join(publicDir, 'apple-touch-icon.png'), png256);
}
console.log(`来源：${exePath}`);
console.log(`已生成 public/favicon.ico（${sizes.join('/')}px，${ico.length} 字节）`);
if (png256) console.log(`已生成 public/apple-touch-icon.png（${png256.length} 字节）`);
else console.warn('警告：exe 中没有内嵌 PNG 尺寸图标，已跳过 apple-touch-icon.png');