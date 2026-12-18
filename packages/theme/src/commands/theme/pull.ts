import { Command, Flags } from '@oclif/core';
import { resolve } from 'node:path';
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
  LIQUID_THEME_FILES_QUERY,
  SMARTY_ENGINE_MESSAGE,
  writeThemeFiles,
  type LiquidThemeContextResponse,
  type LiquidThemeFilesResponse,
} from '../../lib/theme.js';
import {
  resolveEnvironments,
  mergeTarget,
  type MergedTarget,
} from '../../lib/environments.js';

export default class ThemePull extends Command {
  static override description = 'Download a Liquid theme\'s files to a local directory';

  static override examples = [
    '<%= config.bin %> theme pull',
    '<%= config.bin %> theme pull --path ./my-theme',
    '<%= config.bin %> theme pull --theme-version-id 12345',
  ];

  static override flags = {
    store: Flags.string({
      char: 's',
      description: 'Store URL to pull from',
    }),
    path: Flags.string({
      char: 'p',
      description: 'Directory to write the theme into',
      default: '.',
    }),
    'theme-version-id': Flags.string({
      description: 'Theme version to pull (defaults to the live theme)',
    }),
    environment: Flags.string({
      char: 'e',
      description: 'Environment(s) from cloudcart.theme.toml; repeatable, run once per env',
      multiple: true,
    }),
  };

  async run(): Promise<void> {
    const { flags } = await this.parse(ThemePull);

    printBanner();

    const names = flags.environment ?? [];
    if (names.length === 0) {
      await this.core(mergeTarget(flags));
      return;
    }
    const envs = resolveEnvironments(resolve(flags.path), names);
    for (const [index, env] of envs.entries()) {
      if (index > 0) console.log();
      logger.info(colors.bold(`── environment: ${env.name} ──`));
      await this.core(mergeTarget(flags, env.config));
    }
  }

  private async core(target: MergedTarget): Promise<void> {
    const session = await getSession({ storeUrl: target.store });
    const client = createGraphQLClient(session);

    const contextResult = await client.query<LiquidThemeContextResponse>(LIQUID_THEME_CONTEXT_QUERY);
    const context = contextResult.data?.liquidThemeContext;
    if (!context) {
      const reason = contextResult.errors?.map((error) => error.message).join('; ');
      logger.error(reason ? `Could not read the store context: ${reason}` : 'Store context not found.');
      this.exit(1);
    }

    // Engine guard: same as `theme info`.
    if (!context.isLiquid || context.engine !== 'liquid') {
      logger.error(SMARTY_ENGINE_MESSAGE);
      this.exit(1);
    }

    const themeVersionId = target.themeVersionId;
    const targetDir = resolve(target.path);

    const files = await withSpinner('Fetching theme files...', async () => {
      const result = await client.query<LiquidThemeFilesResponse>(LIQUID_THEME_FILES_QUERY, {
        themeVersionId,
        withContent: true,
      });
      const returned = result.data?.liquidThemeFiles;
      if (!returned) {
        const reason = result.errors?.map((error) => error.message).join('; ');
        throw new Error(reason ? `Could not read theme files: ${reason}` : 'No theme files returned.');
      }
      return returned;
    });

    const written = await writeThemeFiles(targetDir, files);

    logger.success(`Pulled ${colors.bold(String(written))} files into ${colors.bold(target.path)}`);
  }
}
