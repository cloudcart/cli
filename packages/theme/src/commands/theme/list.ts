import { Command, Flags } from '@oclif/core';
import { resolve } from 'node:path';
import { logger, colors, printBanner, getSession, createGraphQLClient, printTable } from '@cloudcart/cli-kit';
import { LIQUID_THEMES_QUERY, type LiquidThemesResponse } from '../../lib/theme.js';
import {
  resolveEnvironments,
  mergeTarget,
  type MergedTarget,
} from '../../lib/environments.js';

export default class ThemeList extends Command {
  static override description = 'List the store\'s Liquid themes (the live one marked)';

  static override examples = [
    '<%= config.bin %> theme list',
    '<%= config.bin %> theme list --store mystore.cloudcart.com',
  ];

  static override flags = {
    store: Flags.string({
      char: 's',
      description: 'Store URL to read themes from',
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
    const { flags } = await this.parse(ThemeList);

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
    const result = await client.query<LiquidThemesResponse>(LIQUID_THEMES_QUERY);

    const themes = result.data?.liquidThemes;
    if (!themes) {
      const reason = result.errors?.map((error) => error.message).join('; ');
      logger.error(reason ? `Could not read themes: ${reason}` : 'No themes returned.');
      this.exit(1);
    }

    logger.info(`Themes on ${colors.bold(session.storeUrl)}:\n`);
    if (themes.length === 0) {
      console.log('  None.\n');
      return;
    }

    printTable(
      [
        { key: 'marker', header: '', width: 1 },
        { key: 'mapping', header: 'Mapping' },
        { key: 'version', header: 'Version' },
        { key: 'role', header: 'Role' },
        { key: 'themeVersionId', header: 'Theme Version ID' },
      ],
      themes.map((theme) => ({
        // ★ the live theme, ● any other.
        marker: theme.current ? colors.success('★') : colors.dim('●'),
        mapping: theme.current ? colors.bold(theme.mapping) : theme.mapping,
        version: theme.version,
        role: theme.role,
        themeVersionId: theme.themeVersionId,
      })),
    );
    console.log();
  }
}
