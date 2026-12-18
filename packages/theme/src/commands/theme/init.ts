import { Command, Flags } from '@oclif/core';
import { execFile, spawn } from 'node:child_process';
import { readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  logger,
  colors,
  printBanner,
  getSession,
  createGraphQLClient,
  withSpinner,
} from '@cloudcart/cli-kit';
import {
  LIQUID_THEME_CONTEXT_QUERY,
  LIQUID_THEMES_QUERY,
  LIQUID_THEME_FILES_QUERY,
  SMARTY_ENGINE_MESSAGE,
  writeThemeFiles,
  type LiquidThemeContextResponse,
  type LiquidThemesResponse,
  type LiquidThemeFilesResponse,
} from '../../lib/theme.js';
import { CONFIG_FILENAME } from '../../lib/environments.js';

export default class ThemeInit extends Command {
  static override description =
    'Scaffold a new local Liquid theme directory (from the aero starter or a git repo)';

  static override examples = [
    '<%= config.bin %> theme init --path ./my-theme',
    '<%= config.bin %> theme init --path ./my-theme --from aero',
    '<%= config.bin %> theme init --path ./my-theme --from https://github.com/owner/repo.git',
    '<%= config.bin %> theme init --path ./my-theme --from owner/repo',
  ];

  static override flags = {
    store: Flags.string({
      char: 's',
      description: 'Store URL to read the starter theme from (aero source)',
    }),
    path: Flags.string({
      char: 'p',
      description: 'New directory to scaffold the theme into',
      required: true,
    }),
    from: Flags.string({
      description: 'Starter source: "aero" (default) or a git URL / owner/repo',
      default: 'aero',
    }),
    'theme-version-id': Flags.string({
      description: 'Theme version to read the aero starter from (defaults to the aero theme)',
    }),
    force: Flags.boolean({
      char: 'f',
      description: 'Scaffold even when the target directory already has files',
      default: false,
    }),
  };

  async run(): Promise<void> {
    const { flags } = await this.parse(ThemeInit);

    printBanner();

    const targetDir = resolve(flags.path);

    if (!flags.force && (await isNonEmptyDir(targetDir))) {
      logger.error(
        `${colors.bold(flags.path)} already exists and is not empty; pass --force to scaffold anyway.`,
      );
      this.exit(1);
    }

    // A git source contains a scheme (https://, git@…) or looks like owner/repo.
    const from = flags.from;
    const isGit = from.includes('://') || from.includes('@') || /^[\w.-]+\/[\w.-]+$/.test(from);

    if (isGit) {
      await this.initFromGit(from, targetDir, flags.path);
      return;
    }

    await this.initFromAero(flags, targetDir);
  }

  /** Download the store's aero starter theme into the target directory. */
  private async initFromAero(
    flags: { store?: string; from: string; 'theme-version-id'?: string; path: string },
    targetDir: string,
  ): Promise<void> {
    const session = await getSession({ storeUrl: flags.store });
    const client = createGraphQLClient(session);

    const contextResult = await client.query<LiquidThemeContextResponse>(LIQUID_THEME_CONTEXT_QUERY);
    const context = contextResult.data?.liquidThemeContext;
    if (!context) {
      const reason = contextResult.errors?.map((error) => error.message).join('; ');
      logger.error(reason ? `Could not read the store context: ${reason}` : 'Store context not found.');
      this.exit(1);
    }

    // Engine guard: same as `theme info` — the aero starter is read from a Liquid store.
    if (!context.isLiquid || context.engine !== 'liquid') {
      logger.error(SMARTY_ENGINE_MESSAGE);
      this.exit(1);
    }

    let themeVersionId = flags['theme-version-id'] ?? null;
    if (!themeVersionId) {
      const themesResult = await client.query<LiquidThemesResponse>(LIQUID_THEMES_QUERY);
      const themes = themesResult.data?.liquidThemes;
      if (!themes) {
        const reason = themesResult.errors?.map((error) => error.message).join('; ');
        logger.error(reason ? `Could not read themes: ${reason}` : 'No themes returned.');
        this.exit(1);
      }
      // Prefer the live aero theme, else any aero in the library.
      const candidates = themes.filter((theme) => theme.mapping === flags.from);
      const row = candidates.find((theme) => theme.current || theme.role === 'current') ?? candidates[0];
      if (!row) {
        logger.error(`No "${colors.bold(flags.from)}" theme found on ${colors.bold(session.storeUrl)} to start from.`);
        this.exit(1);
      }
      themeVersionId = row.themeVersionId;
    }

    const written = await withSpinner('Downloading starter theme…', async () => {
      const result = await client.query<LiquidThemeFilesResponse>(LIQUID_THEME_FILES_QUERY, {
        themeVersionId,
        withContent: true,
      });
      const files = result.data?.liquidThemeFiles;
      if (!files) {
        const reason = result.errors?.map((error) => error.message).join('; ');
        throw new Error(reason ? `Could not read theme files: ${reason}` : 'No theme files returned.');
      }
      return writeThemeFiles(targetDir, files);
    });

    await writeStarterConfig(targetDir, session.storeUrl);

    logger.success(`Initialized theme in ${colors.bold(flags.path)} (${written} files)`);
  }

  /** Clone a git repository into the target directory. */
  private async initFromGit(from: string, targetDir: string, displayPath: string): Promise<void> {
    if (!(await isGitAvailable())) {
      logger.error('git is not available on PATH; install git or use --from aero.');
      this.exit(1);
    }

    // Expand an owner/repo shorthand to a full GitHub URL; use a scheme/SSH URL as-is.
    const url = /^[\w.-]+\/[\w.-]+$/.test(from) ? `https://github.com/${from}.git` : from;

    try {
      await withSpinner(`Cloning ${url}…`, () => cloneRepo(url, targetDir));
    } catch (error) {
      logger.error(`git clone failed: ${error instanceof Error ? error.message : String(error)}`);
      this.exit(1);
    }

    const count = await countFiles(targetDir);
    logger.success(`Initialized theme in ${colors.bold(displayPath)} (${count} files)`);
  }
}

/** True when `dir` exists and contains at least one entry. */
async function isNonEmptyDir(dir: string): Promise<boolean> {
  try {
    const entries = await readdir(dir);
    return entries.length > 0;
  } catch {
    return false; // Missing directory — fine to scaffold into.
  }
}

/** Write a starter cloudcart.theme.toml with a commented production environment for the store. */
async function writeStarterConfig(targetDir: string, storeUrl: string): Promise<void> {
  const store = storeUrl.replace(/^https?:\/\//, '');
  const toml = [
    '# cloudcart.theme.toml — theme environments (Shopify shopify.theme.toml parity).',
    '# Uncomment and fill a block to run commands with `-e <name>`, e.g. `theme push -e production`.',
    '',
    '# [environments.production]',
    `# store = "${store}"`,
    '# theme_version_id = ""',
    '# path = "."',
    '',
  ].join('\n');
  await writeFile(join(targetDir, CONFIG_FILENAME), toml, 'utf-8');
}

/** True when a `git --version` invocation succeeds. */
function isGitAvailable(): Promise<boolean> {
  return new Promise((resolveCheck) => {
    execFile('git', ['--version'], (error) => resolveCheck(!error));
  });
}

/** Run `git clone <url> <dir>`, resolving on a 0 exit code. */
function cloneRepo(url: string, dir: string): Promise<void> {
  return new Promise((resolveClone, rejectClone) => {
    const child = spawn('git', ['clone', '--depth', '1', url, dir], { stdio: 'ignore' });
    child.on('error', rejectClone);
    child.on('close', (code) => {
      if (code === 0) resolveClone();
      else rejectClone(new Error(`git exited with code ${code}`));
    });
  });
}

/** Count files under `dir` recursively, skipping the `.git` directory. */
async function countFiles(dir: string): Promise<number> {
  let count = 0;
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === '.git') continue;
    if (entry.isDirectory()) count += await countFiles(join(dir, entry.name));
    else if (entry.isFile()) count += 1;
  }
  return count;
}
