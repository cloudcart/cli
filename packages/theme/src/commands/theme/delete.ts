import { Command, Flags } from '@oclif/core';
import {
  logger,
  colors,
  printBanner,
  getSession,
  createGraphQLClient,
  withSpinner,
  promptConfirm,
} from '@cloudcart/cli-kit';
import {
  LIQUID_THEME_CONTEXT_QUERY,
  LIQUID_THEMES_QUERY,
  LIQUID_THEME_DELETE_MUTATION,
  SMARTY_ENGINE_MESSAGE,
  findThemeRow,
  type LiquidThemeContextResponse,
  type LiquidThemesResponse,
  type LiquidThemeDeleteResponse,
} from '../../lib/theme.js';
import {
  resolveEnvironments,
  mergeTarget,
  type MergedTarget,
} from '../../lib/environments.js';
import { resolve } from 'node:path';

export default class ThemeDelete extends Command {
  static override description = 'Delete a Liquid theme from the library (the live theme is refused)';

  static override examples = [
    '<%= config.bin %> theme delete --theme-version-id 12345',
    '<%= config.bin %> theme delete --theme-version-id 12345 --force',
  ];

  static override flags = {
    store: Flags.string({
      char: 's',
      description: 'Store URL to delete from',
    }),
    // Not required at the flag level so an environment can supply theme_version_id; a theme is
    // still never deleted by accident — core() refuses to run without a resolved theme version.
    'theme-version-id': Flags.string({
      description: 'Theme version to delete (or set theme_version_id in the environment)',
    }),
    force: Flags.boolean({
      char: 'f',
      description: 'Skip the confirmation prompt',
      default: false,
    }),
    path: Flags.string({
      char: 'p',
      description: 'Project root to read cloudcart.theme.toml from',
      default: '.',
    }),
    environment: Flags.string({
      char: 'e',
      description: 'Environment(s) from cloudcart.theme.toml; repeatable, run once per env',
      multiple: true,
    }),
  };

  async run(): Promise<void> {
    const { flags } = await this.parse(ThemeDelete);

    printBanner();

    const names = flags.environment ?? [];
    if (names.length === 0) {
      await this.core(mergeTarget(flags), flags.force);
      return;
    }
    const envs = resolveEnvironments(resolve(flags.path), names);
    for (const [index, env] of envs.entries()) {
      if (index > 0) console.log();
      logger.info(colors.bold(`── environment: ${env.name} ──`));
      await this.core(mergeTarget(flags, env.config), flags.force);
    }
  }

  private async core(target: MergedTarget, force: boolean): Promise<void> {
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
    if (!themeVersionId) {
      logger.error('No theme version to delete: pass --theme-version-id (or set theme_version_id in the environment).');
      this.exit(1);
    }

    const themesResult = await client.query<LiquidThemesResponse>(LIQUID_THEMES_QUERY);
    const themes = themesResult.data?.liquidThemes;
    if (!themes) {
      const reason = themesResult.errors?.map((error) => error.message).join('; ');
      logger.error(reason ? `Could not read themes: ${reason}` : 'No themes returned.');
      this.exit(1);
    }

    const row = findThemeRow(themes, themeVersionId);
    if (!row) {
      logger.error(`No theme in the library matches theme version ${colors.bold(themeVersionId)}.`);
      this.exit(1);
    }

    const name = `${row.mapping} (v${row.version})${row.label ? ` — ${row.label}` : ''}`;

    if (!force) {
      const confirmed = await promptConfirm(
        `Delete ${colors.bold(name)}? This cannot be undone.`,
        false,
      );
      if (!confirmed) {
        logger.info('Aborted.');
        return;
      }
    }

    await withSpinner(`Deleting ${row.mapping} (v${row.version})...`, async () => {
      const result = await client.mutation<LiquidThemeDeleteResponse>(LIQUID_THEME_DELETE_MUTATION, {
        id: row.id,
      });
      if (result.errors?.length) {
        throw new Error(result.errors.map((error) => error.message).join('; '));
      }
      if (result.data?.liquidThemeDelete !== true) {
        throw new Error('The store did not confirm the delete.');
      }
    });

    logger.success(`Deleted ${colors.bold(name)}.`);
  }
}
