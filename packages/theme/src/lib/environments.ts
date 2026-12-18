// `cloudcart.theme.toml` environments — Shopify `shopify.theme.toml` parity.
// An environment block supplies defaults for `store`, `theme_version_id` and `path`
// that an explicit CLI flag always overrides.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'smol-toml';

/** One `[environments.<name>]` block. Every key is an optional default a CLI flag overrides. */
export interface EnvConfig {
  store?: string;
  theme_version_id?: string;
  path?: string;
}

/** A named environment resolved from the config file. */
export interface ResolvedEnvironment {
  name: string;
  config: EnvConfig;
}

/** The target values a command runs with once flags and an environment are merged. */
export interface MergedTarget {
  store: string | undefined;
  themeVersionId: string | null;
  path: string;
}

/** The config file read from the project root (or `--path`). */
export const CONFIG_FILENAME = 'cloudcart.theme.toml';

/**
 * Parse `<root>/cloudcart.theme.toml` and return its `environments` map. A missing file
 * (or a file with no `environments` table) yields `{}` so callers can treat it as "no envs".
 */
export function loadThemeConfig(root: string): Record<string, EnvConfig> {
  const file = join(root, CONFIG_FILENAME);
  if (!existsSync(file)) return {};
  const parsed = parse(readFileSync(file, 'utf-8')) as {
    environments?: Record<string, EnvConfig>;
  };
  return parsed.environments ?? {};
}

/**
 * Resolve each requested environment name against the config at `root`. An empty `names`
 * means "no environments" and returns `[]`. An unknown name throws with the defined names.
 */
export function resolveEnvironments(root: string, names: string[]): ResolvedEnvironment[] {
  if (names.length === 0) return [];
  const config = loadThemeConfig(root);
  const available = Object.keys(config);
  return names.map((name) => {
    const env = config[name];
    if (!env) {
      throw new Error(
        `Environment "${name}" is not defined in ${CONFIG_FILENAME}` +
          (available.length ? ` (defined: ${available.join(', ')}).` : ' (no environments defined).'),
      );
    }
    return { name, config: env };
  });
}

/**
 * The effective local path: an explicit `--path` (anything other than the default `.`) wins,
 * otherwise the environment's `path`, otherwise the flag's `.` default.
 */
export function effectivePath(flagPath: string, env?: EnvConfig): string {
  if (flagPath && flagPath !== '.') return flagPath;
  return env?.path ?? flagPath ?? '.';
}

/**
 * Merge a command's flags with an optional environment into the store/theme-version/path target.
 * An explicit flag always overrides the environment's default.
 */
export function mergeTarget(
  flags: { store?: string; 'theme-version-id'?: string; path: string },
  env?: EnvConfig,
): MergedTarget {
  return {
    store: flags.store ?? env?.store,
    themeVersionId: flags['theme-version-id'] ?? env?.theme_version_id ?? null,
    path: effectivePath(flags.path, env),
  };
}
