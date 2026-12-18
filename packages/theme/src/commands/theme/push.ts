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
  LIQUID_THEMES_QUERY,
  LIQUID_THEME_FILES_QUERY,
  LIQUID_THEME_FILE_UPSERT_MUTATION,
  LIQUID_THEME_FILE_DELETE_MUTATION,
  SMARTY_ENGINE_MESSAGE,
  THEME_DIRECTORIES,
  findThemeRow,
  readLocalThemeFiles,
  type LiquidThemeContextResponse,
  type LiquidThemesResponse,
  type LiquidThemeFilesResponse,
  type LiquidThemeFileUpsertResponse,
  type LiquidThemeFileDeleteResponse,
} from '../../lib/theme.js';
import {
  resolveEnvironments,
  mergeTarget,
  type MergedTarget,
} from '../../lib/environments.js';

export default class ThemePush extends Command {
  static override description = 'Upload a local Liquid theme directory to a theme version';

  static override examples = [
    '<%= config.bin %> theme push',
    '<%= config.bin %> theme push --path ./my-theme --theme-version-id 12345',
    '<%= config.bin %> theme push --nodelete',
  ];

  static override flags = {
    store: Flags.string({
      char: 's',
      description: 'Store URL to push to',
    }),
    path: Flags.string({
      char: 'p',
      description: 'Local theme directory to push',
      default: '.',
    }),
    'theme-version-id': Flags.string({
      description: 'Theme version to push to (defaults to the live theme)',
    }),
    nodelete: Flags.boolean({
      description: 'Keep remote files that are missing locally (do not delete them)',
      default: false,
    }),
    environment: Flags.string({
      char: 'e',
      description: 'Environment(s) from cloudcart.theme.toml; repeatable, run once per env',
      multiple: true,
    }),
  };

  async run(): Promise<void> {
    const { flags } = await this.parse(ThemePush);

    printBanner();

    const names = flags.environment ?? [];
    if (names.length === 0) {
      await this.core(mergeTarget(flags), flags.nodelete);
      return;
    }
    const envs = resolveEnvironments(resolve(flags.path), names);
    for (const [index, env] of envs.entries()) {
      if (index > 0) console.log();
      logger.info(colors.bold(`── environment: ${env.name} ──`));
      await this.core(mergeTarget(flags, env.config), flags.nodelete);
    }
  }

  private async core(target: MergedTarget, nodelete: boolean): Promise<void> {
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

    const themeVersionId = target.themeVersionId ?? context.currentThemeVersionId;
    if (!themeVersionId) {
      logger.error('No theme version to push to: pass --theme-version-id (the store has no live theme).');
      this.exit(1);
    }

    // Resolve the target row for a readable header (display only — the mutations use themeVersionId).
    const themesResult = await client.query<LiquidThemesResponse>(LIQUID_THEMES_QUERY);
    const row = findThemeRow(themesResult.data?.liquidThemes ?? [], themeVersionId);

    logger.info(
      row
        ? `Pushing to ${colors.bold(row.mapping)} (v${row.version}, ${row.role}) — ${themeVersionId}\n`
        : `Pushing to theme version ${colors.bold(themeVersionId)}\n`,
    );

    const sourceDir = resolve(target.path);
    const localFiles = new Map(
      (await readLocalThemeFiles(sourceDir)).map((file) => [file.path, file.content] as const),
    );
    if (localFiles.size === 0) {
      logger.error(
        `No theme files found under ${colors.bold(target.path)} (looked in: ${THEME_DIRECTORIES.join(', ')}).`,
      );
      this.exit(1);
    }

    const summary = await withSpinner('Pushing theme files...', async () => {
      // The remote path set drives created-vs-updated and the delete pass.
      const remoteResult = await client.query<LiquidThemeFilesResponse>(LIQUID_THEME_FILES_QUERY, {
        themeVersionId,
        withContent: false,
      });
      const remoteFiles = remoteResult.data?.liquidThemeFiles;
      if (!remoteFiles) {
        const reason = remoteResult.errors?.map((error) => error.message).join('; ');
        throw new Error(reason ? `Could not read remote theme files: ${reason}` : 'No remote files returned.');
      }
      const remotePaths = new Set(remoteFiles.map((file) => file.path));

      let created = 0;
      let updated = 0;
      let deleted = 0;

      // Upsert every local file.
      for (const [path, content] of localFiles) {
        const result = await client.mutation<LiquidThemeFileUpsertResponse>(
          LIQUID_THEME_FILE_UPSERT_MUTATION,
          { themeVersionId, path, content },
        );
        if (result.errors?.length) {
          throw new Error(`Failed to upsert ${path}: ${result.errors.map((e) => e.message).join('; ')}`);
        }
        if (!result.data?.liquidThemeFileUpsert) {
          throw new Error(`Failed to upsert ${path}: the store returned no file.`);
        }
        if (remotePaths.has(path)) updated += 1;
        else created += 1;
      }

      // Delete remote files that are gone locally, unless told to keep them.
      if (!nodelete) {
        for (const path of remotePaths) {
          if (localFiles.has(path)) continue;
          const result = await client.mutation<LiquidThemeFileDeleteResponse>(
            LIQUID_THEME_FILE_DELETE_MUTATION,
            { themeVersionId, path },
          );
          if (result.errors?.length) {
            throw new Error(`Failed to delete ${path}: ${result.errors.map((e) => e.message).join('; ')}`);
          }
          if (result.data?.liquidThemeFileDelete !== true) {
            throw new Error(`Failed to delete ${path}: the store did not confirm it.`);
          }
          deleted += 1;
        }
      }

      return { created, updated, deleted };
    });

    logger.success(
      `Pushed: ${colors.bold(String(summary.created))} created, ${colors.bold(String(summary.updated))} updated, ${colors.bold(String(summary.deleted))} deleted.`,
    );
  }
}
