// 从《杀戮尖塔 2》的 Windows 可执行文件中提取游戏图标（RT_GROUP_ICON / RT_ICON）。
// 不依赖第三方库，按需只读取 PE 头、资源目录与图标数据本身，不整文件读入 800MB+ 的 exe。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const RT_ICON = 3;
const RT_GROUP_ICON = 14;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function readLocalConfig(webDir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(webDir, 'config.json'), 'utf8')) || {};
  } catch {
    return {};
  }
}

function steamRegistryValue(key, value) {
  if (process.platform !== 'win32') return '';
  try {
    const out = execFileSync('reg', ['query', key, '/v', value], {
      encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000,
    });
    const m = new RegExp(`${value}\\s+REG_\\w+\\s+(.+)`, 'i').exec(out);
    return m ? m[1].trim().replace(/\//g, '\\') : '';
  } catch {
    return '';
  }
}

function gameExeCandidates(webDir) {
  const candidates = [];
  const seen = new Set();
  const add = (p) => {
    if (!p) return;
    const key = p.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push(p);
  };
  const addGameDir = (dir) => {
    if (typeof dir !== 'string' || !dir.trim()) return;
    const cleaned = dir.trim().replace(/^"(.*)"$/, '$1');
    add(/\.exe$/i.test(cleaned) ? cleaned : path.join(cleaned, 'SlayTheSpire2.exe'));
  };

  const cfg = readLocalConfig(webDir);
  addGameDir(process.env.STS2_GAME_DIR);
  addGameDir(cfg.gameDir);

  if (process.platform === 'win32') {
    const libs = [];
    const seenLibs = new Set();
    const addLib = (lib) => {
      if (!lib) return;
      const cleaned = String(lib).trim().replace(/^"(.*)"$/, '$1');
      if (!cleaned) return;
      const key = cleaned.toLowerCase();
      if (seenLibs.has(key)) return;
      seenLibs.add(key);
      libs.push(cleaned);
    };

    const roots = [];
    const seenRoots = new Set();
    const addRoot = (root) => {
      if (!root) return;
      const cleaned = String(root).trim().replace(/\//g, '\\');
      if (!cleaned) return;
      const key = cleaned.toLowerCase();
      if (seenRoots.has(key)) return;
      seenRoots.add(key);
      roots.push(cleaned);
    };
    addRoot(steamRegistryValue('HKCU\\Software\\Valve\\Steam', 'SteamPath'));
    addRoot(steamRegistryValue('HKLM\\SOFTWARE\\WOW6432Node\\Valve\\Steam', 'InstallPath'));
    addRoot(steamRegistryValue('HKLM\\SOFTWARE\\Valve\\Steam', 'InstallPath'));
    addRoot(path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Steam'));
    addRoot(path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Steam'));

    for (const root of roots) {
      addLib(root);
      try {
        const text = fs.readFileSync(path.join(root, 'steamapps', 'libraryfolders.vdf'), 'utf8');
        for (const m of text.matchAll(/"path"\s+"([^"]+)"/g)) addLib(m[1].replace(/\\\\/g, '\\'));
      } catch { /* 没有 VDF 时继续使用默认库路径 */ }
    }
    addLib('D:\\SteamLibrary');
    for (const lib of libs) addGameDir(path.join(lib, 'steamapps', 'common', 'Slay the Spire 2'));
  }
  return candidates;
}

/**
 * 按 config.json / STS2_GAME_DIR / Steam 库顺序查找本机 SlayTheSpire2.exe。
 * @param {string} webDir 网页端根目录（含 config.json）
 * @returns {string} 找到的 exe 绝对路径，找不到返回空字符串
 */
export function resolveGameExe(webDir) {
  for (const candidate of gameExeCandidates(webDir)) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch { /* 试下一个候选 */ }
  }
  return '';
}

function readAt(fd, offset, length) {
  if (length <= 0) return Buffer.alloc(0);
  const buf = Buffer.alloc(length);
  let read = 0;
  while (read < length) {
    const n = fs.readSync(fd, buf, read, length - read, offset + read);
    if (!n) break;
    read += n;
  }
  if (read !== length) throw new Error('exe 数据不完整');
  return buf;
}

function rvaToOffset(rva, sections) {
  for (const s of sections) {
    const span = Math.max(s.virtualSize, s.sizeOfRawData);
    if (rva >= s.virtualAddress && rva < s.virtualAddress + span) {
      return s.pointerToRawData + (rva - s.virtualAddress);
    }
  }
  throw new Error('找不到资源 RVA 对应的文件区段');
}

/**
 * 从 exe 提取全部尺寸的 favicon.ico，以及内嵌的 256×256 PNG（供 apple-touch-icon 使用）。
 * @param {string} exePath
 * @returns {{ ico: Buffer, png256: Buffer | null, sizes: number[] }}
 */
export function extractExeIcons(exePath) {
  const fd = fs.openSync(exePath, 'r');
  try {
    const dos = readAt(fd, 0, 64);
    if (dos.readUInt16LE(0) !== 0x5a4d) throw new Error('不是有效的 Windows 可执行文件');
    const peOffset = dos.readUInt32LE(0x3c);
    const peHeader = readAt(fd, peOffset, 24);
    if (peHeader.readUInt32LE(0) !== 0x00004550) throw new Error('PE 头无效');
    const numberOfSections = peHeader.readUInt16LE(6);
    const sizeOfOptionalHeader = peHeader.readUInt16LE(20);

    const opt = readAt(fd, peOffset + 24, sizeOfOptionalHeader);
    const magic = opt.readUInt16LE(0);
    const dataDirBase = magic === 0x20b ? 112 : magic === 0x10b ? 96 : -1;
    if (dataDirBase < 0 || sizeOfOptionalHeader < dataDirBase + 16) throw new Error('PE 可选头无效');

    // DataDirectory[2] = Resource Table
    const rsrcRva = opt.readUInt32LE(dataDirBase + 16);
    if (!rsrcRva) throw new Error('exe 不包含资源表');

    const sectionTable = readAt(fd, peOffset + 24 + sizeOfOptionalHeader, numberOfSections * 40);
    const sections = [];
    for (let i = 0; i < numberOfSections; i++) {
      const o = i * 40;
      sections.push({
        virtualSize: sectionTable.readUInt32LE(o + 8),
        virtualAddress: sectionTable.readUInt32LE(o + 12),
        sizeOfRawData: sectionTable.readUInt32LE(o + 16),
        pointerToRawData: sectionTable.readUInt32LE(o + 20),
      });
    }

    const rsrcBase = rvaToOffset(rsrcRva, sections);
    const readResource = (relativeOffset, length) => readAt(fd, rsrcBase + relativeOffset, length);

    function parseResourceDir(relativeOffset) {
      const header = readResource(relativeOffset, 16);
      const named = header.readUInt16LE(12);
      const ids = header.readUInt16LE(14);
      const entries = readResource(relativeOffset + 16, (named + ids) * 8);
      const out = new Map();
      for (let i = 0; i < named + ids; i++) {
        const o = i * 8;
        out.set(entries.readUInt32LE(o), entries.readUInt32LE(o + 4));
      }
      return out;
    }

    function readResourceData(relativeOffset) {
      const dataEntry = readResource(relativeOffset, 16);
      const dataRva = dataEntry.readUInt32LE(0);
      const size = dataEntry.readUInt32LE(4);
      return readAt(fd, rvaToOffset(dataRva, sections), size);
    }

    const root = parseResourceDir(0);
    const groupType = root.get(RT_GROUP_ICON);
    const iconType = root.get(RT_ICON);
    if (groupType === undefined || iconType === undefined) throw new Error('exe 不包含图标资源');

    const groupDir = parseResourceDir(groupType & 0x7fffffff);
    const iconDir = parseResourceDir(iconType & 0x7fffffff);
    const groupLangEntry = groupDir.values().next().value;
    if (groupLangEntry === undefined) throw new Error('图标组为空');
    const groupLangs = parseResourceDir(groupLangEntry & 0x7fffffff);
    const groupDataEntry = groupLangs.values().next().value;
    if (groupDataEntry === undefined) throw new Error('图标组缺少语言资源');
    const groupBlob = readResourceData(groupDataEntry & 0x7fffffff);

    const count = groupBlob.readUInt16LE(4);
    if (!count) throw new Error('图标组没有条目');

    const entries = [];
    for (let i = 0; i < count; i++) {
      const o = 6 + i * 14;
      const widthByte = groupBlob.readUInt8(o);
      const heightByte = groupBlob.readUInt8(o + 1);
      const colorCount = groupBlob.readUInt8(o + 2);
      const planes = groupBlob.readUInt16LE(o + 4);
      const bitCount = groupBlob.readUInt16LE(o + 6);
      const iconId = groupBlob.readUInt16LE(o + 12);
      const iconLangEntry = iconDir.get(iconId);
      if (iconLangEntry === undefined) throw new Error('图标资源缺失');
      const iconLangs = parseResourceDir(iconLangEntry & 0x7fffffff);
      const iconDataEntry = iconLangs.values().next().value;
      if (iconDataEntry === undefined) throw new Error('图标资源缺少语言数据');
      const data = readResourceData(iconDataEntry & 0x7fffffff);
      entries.push({
        width: widthByte || 256,
        height: heightByte || 256,
        widthByte,
        heightByte,
        colorCount,
        planes: planes || 1,
        bitCount: bitCount || 32,
        data,
      });
    }

    // 按尺寸从小到大排列，浏览器/系统会按需挑选合适尺寸
    entries.sort((a, b) => a.width - b.width || a.height - b.height || a.bitCount - b.bitCount);

    const dir = Buffer.alloc(6);
    dir.writeUInt16LE(0, 0);
    dir.writeUInt16LE(1, 2);
    dir.writeUInt16LE(entries.length, 4);

    const iconDirEntries = [];
    const blobs = [];
    let dataOffset = 6 + entries.length * 16;
    for (const e of entries) {
      const de = Buffer.alloc(16);
      de.writeUInt8(e.widthByte, 0);
      de.writeUInt8(e.heightByte, 1);
      de.writeUInt8(e.colorCount, 2);
      de.writeUInt8(0, 3);
      de.writeUInt16LE(e.planes, 4);
      de.writeUInt16LE(e.bitCount, 6);
      de.writeUInt32LE(e.data.length, 8);
      de.writeUInt32LE(dataOffset, 12);
      iconDirEntries.push(de);
      blobs.push(e.data);
      dataOffset += e.data.length;
    }

    const ico = Buffer.concat([dir, ...iconDirEntries, ...blobs]);

    let png256 = null;
    for (let i = entries.length - 1; i >= 0; i--) {
      const e = entries[i];
      if (e.width >= 256 && e.height >= 256 && e.data.subarray(0, 8).equals(PNG_SIGNATURE)) {
        png256 = e.data;
        break;
      }
    }
    if (!png256) {
      for (let i = entries.length - 1; i >= 0; i--) {
        if (entries[i].data.subarray(0, 8).equals(PNG_SIGNATURE)) {
          png256 = entries[i].data;
          break;
        }
      }
    }

    return { ico, png256, sizes: entries.map((e) => e.width) };
  } finally {
    fs.closeSync(fd);
  }
}