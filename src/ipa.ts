/**
 * 免下载读取远程 .ipa 的元数据。
 *
 * 原理：zip 的中央目录在文件末尾，zip.js 的 HttpReader 用 HTTP Range
 * 只请求尾部若干字节 + 目标条目（Payload/*.app/Info.plist，2KB 左右），
 * 所以 200MB 的包也只会传输几十 KB。
 */
import { HttpReader, Uint8ArrayWriter, ZipReader, type FileEntry } from '@zip.js/zip.js';
import bplist from 'bplist-parser';

export interface IpaInfo {
  bundleIdentifier: string;
  version: string;
  buildVersion?: string;
  minOSVersion?: string;
  name?: string;
  /** 图标文件名（.app 内相对路径），用于 CDN 抠图 */
  iconFileName?: string;
}

/** XML plist 的极简提取器，避免为了一个 Info.plist 再引一个完整解析库。 */
function parseXmlPlist(xml: string): Record<string, unknown> {
  const pick = (key: string): string | undefined => {
    const re = new RegExp(
      `<key>${key}</key>\\s*<(string|integer|real)>([\\s\\S]*?)</\\1>`,
    );
    const m = xml.match(re);
    return m?.[2]?.trim();
  };

  const iconFiles: string[] = [];
  const iconBlock = xml.match(
    /<key>CFBundleIconFiles<\/key>\s*<array>([\s\S]*?)<\/array>/,
  );
  if (iconBlock?.[1]) {
    for (const m of iconBlock[1].matchAll(/<string>([\s\S]*?)<\/string>/g)) {
      if (m[1]) iconFiles.push(m[1].trim());
    }
  }

  const out: Record<string, unknown> = {
    CFBundleIdentifier: pick('CFBundleIdentifier'),
    CFBundleShortVersionString: pick('CFBundleShortVersionString'),
    CFBundleVersion: pick('CFBundleVersion'),
    MinimumOSVersion: pick('MinimumOSVersion'),
    CFBundleDisplayName: pick('CFBundleDisplayName') ?? pick('CFBundleName'),
    CFBundleIconFiles: iconFiles,
  };
  return out;
}

function toIpaInfo(plist: Record<string, any>): IpaInfo {
  const bundleId = plist.CFBundleIdentifier;
  if (typeof bundleId !== 'string' || !bundleId) {
    throw new Error('Info.plist 里没有 CFBundleIdentifier');
  }
  const primary = plist.CFBundleIcons?.CFBundlePrimaryIcon?.CFBundleIconFiles;
  const icons: string[] =
    (Array.isArray(primary) && primary.length ? primary : null) ??
    (Array.isArray(plist.CFBundleIconFiles) ? plist.CFBundleIconFiles : []) ??
    [];

  // CFBundleVersion 常常是 "1.0.0 (3)" 这种脏数据，非数字的 build 直接丢弃
  const rawBuild = plist.CFBundleVersion;
  const buildVersion =
    (typeof rawBuild === 'string' && /^\d+$/.test(rawBuild.trim()) ? rawBuild.trim() : null) ??
    (typeof rawBuild === 'number' ? String(rawBuild) : undefined);

  const plain = icons.filter((n) => /\.png$/i.test(n));
  const iconFileName = plain.at(-1) ?? icons.at(-1);

  return {
    bundleIdentifier: bundleId,
    version: plist.CFBundleShortVersionString ?? plist.CFBundleVersion ?? '1.0',
    buildVersion,
    minOSVersion: plist.MinimumOSVersion,
    name: plist.CFBundleDisplayName ?? plist.CFBundleName,
    iconFileName,
  };
}

const INFO_PLIST_RE = /^Payload\/[^/]+\.app\/Info\.plist$/;

export async function readIpaInfo(url: string): Promise<IpaInfo> {
  const zip = new ZipReader(
    new HttpReader(url, { useRangeHeader: true, forceRangeRequests: true }),
  );
  try {
    const entries = await zip.getEntries();
    const entry = entries.find(
      (e): e is FileEntry => !e.directory && INFO_PLIST_RE.test(e.filename),
    );
    if (!entry) throw new Error('不是有效的 IPA：找不到 Payload/*.app/Info.plist');

    const bytes = await entry.getData(new Uint8ArrayWriter());
    const buf = Buffer.from(bytes);

    let plist: Record<string, unknown>;
    if (buf.subarray(0, 8).toString('latin1').startsWith('bplist')) {
      plist = bplist.parseBuffer(buf)[0] as Record<string, unknown>;
    } else {
      plist = parseXmlPlist(buf.toString('utf8'));
    }
    return toIpaInfo(plist as Record<string, any>);
  } finally {
    await zip.close();
  }
}

/**
 * 从远程 IPA 中抽出 .app 内最大的 png 当作图标，转成 data URI。
 * 源文件本身仍是静态 JSON，图标内联可以避免 404 与被墙的图床。
 */
export async function readIpaIcon(
  url: string,
  iconFileName?: string,
  maxBytes = 256 * 1024,
): Promise<{ bytes: Uint8Array; fileName: string } | undefined> {
  const zip = new ZipReader(
    new HttpReader(url, { useRangeHeader: true, forceRangeRequests: true }),
  );
  try {
    const entries = await zip.getEntries();
    const prefix = entries.find((e) => INFO_PLIST_RE.test(e.filename))?.filename
      .replace(/Info\.plist$/, '');
    if (!prefix) return undefined;

    const candidates = entries.filter(
      (e): e is FileEntry =>
        !e.directory &&
        e.filename.startsWith(prefix) &&
        /\.png$/i.test(e.filename) &&
        (e.uncompressedSize ?? 0) <= maxBytes,
    );
    if (!candidates.length) return undefined;

    const prefer = iconFileName
      ? candidates.find((e) => e.filename === prefix + iconFileName)
      : undefined;
    const chosen =
      prefer ??
      candidates.sort(
        (a, b) => (b.uncompressedSize ?? 0) - (a.uncompressedSize ?? 0),
      )[0]!;

    const bytes = await chosen.getData(new Uint8ArrayWriter());
    return { bytes, fileName: chosen.filename.split('/').pop() ?? 'icon.png' };
  } catch {
    return undefined;
  } finally {
    await zip.close();
  }
}
