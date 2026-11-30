import { z } from 'zod';

const RepoConfig = z.object({
  url: z.string().min(1),
  name: z.string().optional(),
  developer: z.string().optional(),
  subtitle: z.string().optional(),
  description: z.string().optional(),
  category: z.string().optional(),
  tintColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  icon: z.url().optional(),
  asset: z.string().optional(),
  exclude: z.string().optional(),
  /** 手填 Bundle ID：probe 关闭时必填；开启时作为校验值 */
  bundleIdentifier: z.string().optional(),
  /** 是否读取 IPA 内部 Info.plist（默认 true，质量最好） */
  probe: z.boolean().optional(),
  maxVersions: z.number().int().positive().max(50).optional(),
  prereleases: z.boolean().optional(),
  enabled: z.boolean().default(true),
});

export type RepoConfig = z.infer<typeof RepoConfig>;

export const SourceConfig = z.object({
  source: z.object({
    name: z.string().min(1),
    identifier: z.string().min(1),
    subtitle: z.string().default(''),
    description: z.string().default(''),
    iconURL: z.url().optional(),
    headerURL: z.url().optional(),
    website: z.url().optional(),
    tintColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#0A84FF'),
    featured: z.array(z.string()).default([]),
  }),
  defaults: z
    .object({
      maxVersions: z.number().int().positive().max(50).default(5),
      prereleases: z.boolean().default(false),
      probe: z.boolean().default(true),
    })
    .default({ maxVersions: 5, prereleases: false, probe: true }),
  repos: z.array(RepoConfig).min(1),
});

export type SourceConfig = z.infer<typeof SourceConfig>;
