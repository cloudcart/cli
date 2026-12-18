import { Command, Flags } from '@oclif/core';
import { resolve } from 'node:path';
import { logger, colors, printBanner, getSession, createGraphQLClient } from '@cloudcart/cli-kit';
import {
  LIQUID_THEME_CONTEXT_QUERY,
  LIQUID_THEMES_QUERY,
  SMARTY_ENGINE_MESSAGE,
  type LiquidThemeContextResponse,
  type LiquidThemesResponse,
} from '../../lib/theme.js';
import {
  resolveEnvironments,
  mergeTarget,
  type MergedTarget,
} from '../../lib/environments.js';

export default class ThemeInfo extends Command {
  static override description = 'Show the store\'s engine and live Liquid theme';

  static override examples = [
    '<%= config.bin %> theme info',
    '<%= config.bin %> theme info --store mystore.cloudcart.com',
  ];

  static override flags = {
    store: Flags.string({
      char: 's',
      description: 'Store URL to inspect',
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
    const { flags } = await this.parse(ThemeInfo);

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

    // Engine guard: theme commands only make sense on a Liquid-engine store.
    if (!context.isLiquid || context.engine !== 'liquid') {
      logger.error(SMARTY_ENGINE_MESSAGE);
      this.exit(1);
    }

    const themesResult = await client.query<LiquidThemesResponse>(LIQUID_THEMES_QUERY);
    const live = (themesResult.data?.liquidThemes ?? []).find((theme) => theme.current);

    logger.info(`Store ${colors.bold(context.storeName)}\n`);
    console.log(`  Storefront URL  ${context.storefrontUrl}`);
    console.log(`  Engine          ${colors.success(context.engine)}`);
    if (live) {
      console.log(`  Live theme      ${colors.bold(live.mapping)} (v${live.version})`);
      console.log(`  Theme Version   ${live.themeVersionId}`);
    } else {
      console.log(`  Live theme      ${colors.dim('none')}`);
      if (context.currentThemeVersionId) {
        console.log(`  Theme Version   ${context.currentThemeVersionId}`);
      }
    }
    console.log();
  }
}
