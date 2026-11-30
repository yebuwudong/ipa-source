import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

/** 简易磁盘缓存：避免每次构建都重新读几百 MB 之外的 Info.plist。 */
export interface CachedIpa {
  bundleIdentifier: string;
  version: string;
  buildVersion?: string;
  minOSVersion?: string;
  name?: string;
  iconFileName?: string;
  icon?: string;
}

export type Cache = Record<string, CachedIpa>;

export async function loadCache(path: string): Promise<Cache> {
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(await readFile(path, 'utf8')) as Cache;
  } catch {
    return {};
  }
}

export async function saveCache(path: string, cache: Cache): Promise<void> {
  const sorted = Object.fromEntries(
    Object.entries(cache).sort(([a], [b]) => a.localeCompare(b)),
  );
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(sorted, null, 2)}\n`);
}
