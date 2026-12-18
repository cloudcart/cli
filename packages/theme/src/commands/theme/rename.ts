import { Command, Flags } from '@oclif/core';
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
  LIQUID_THEME_RENAME_MUTATION,
  SMARTY_ENGINE_MESSAGE,
  findThemeRow,
  type LiquidThemeContextResponse,
  type LiquidThemesResponse,
  type LiquidThemeRenameResponse,
} from '../../lib/theme.js';
import {
  resolveEnvironments,
  mergeTarget,
  type MergedTarget,
} from '../../lib/environments.js';
import { resolve } from 'node:path';

export default class ThemeRename extends Command {
  static override description = 'Rename a Liquid theme (set its library label)';

  static override examples = [
    '<%= config.bin %> theme rename --label "My theme"',
    '<%= config.bin %> theme rename --theme-version-id 12345 --label "My theme"',
    '<%= config.bin %> theme rename --theme-version-id 12345            # omit --label to clear it',
  ];

  static override flags = {
    store: Flags.string({
      char: 's',
      description: 'Store URL to rename on',
    }),
    'theme-version-id': Flags.string({
      description: 'Theme version to rename (defaults to the live theme)',
    }),
    label: Flags.string({
      char: 'l',
      description: 'New label; omit it (or pass an empty string) to clear the label',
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
    const { flags } = await this.parse(ThemeRename);

    printBanner();

    const names = flags.environment ?? [];
    if (names.length === 0) {
      await this.core(mergeTarget(flags), flags.label);
      return;
    }
    const envs = resolveEnvironments(resolve(flags.path), names);
    for (const [index, env] of envs.entries()) {
      if (index > 0) console.log();
      logger.info(colors.bold(`── environment: ${env.name} ──`));
      await this.core(mergeTarget(flags, env.config), flags.label);
    }
  }

  private async core(target: MergedTarget, label: string | undefined): Promise<void> {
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

    const themesResult = await client.query<LiquidThemesResponse>(LIQUID_THEMES_QUERY);
    const themes = themesResult.data?.liquidThemes;
    if (!themes) {
      const reason = themesResult.errors?.map((error) => error.message).join('; ');
      logger.error(reason ? `Could not read themes: ${reason}` : 'No themes returned.');
      this.exit(1);
    }

    const row = findThemeRow(themes, themeVersionId);
    if (!row) {
      logger.error(
        themeVersionId
          ? `No theme in the library matches theme version ${colors.bold(themeVersionId)}.`
          : 'No live theme found to rename.',
      );
      this.exit(1);
    }

    // Omitting --label (or passing an empty string) clears the label: we always SEND the argument, and the
    // store's text handling trims it and persists an empty value as null — matching `updateCategory`.
    const clearing = !label || label.trim() === '';

    const renamed = await withSpinner(
      clearing ? `Clearing the label of ${row.mapping} (v${row.version})...` : `Renaming ${row.mapping} (v${row.version})...`,
      async () => {
        const result = await client.mutation<LiquidThemeRenameResponse>(LIQUID_THEME_RENAME_MUTATION, {
          id: row.id,
          label: label ?? null,
        });
        if (result.errors?.length) {
          throw new Error(result.errors.map((error) => error.message).join('; '));
        }
        const theme = result.data?.liquidThemeRename;
        if (!theme) {
          throw new Error('The store did not return the renamed theme.');
        }
        return theme;
      },
    );

    logger.success(
      renamed.label
        ? `Renamed ${colors.bold(renamed.mapping)} (v${renamed.version}) to ${colors.bold(renamed.label)}.`
        : `Cleared the label of ${colors.bold(renamed.mapping)} (v${renamed.version}).`,
    );
  }
}
