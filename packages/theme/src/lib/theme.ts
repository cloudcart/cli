// GraphQL contract for the Liquid theme commands.
// These query strings, field names and shapes are built + verified live on the
// CloudCart Admin API (a store's /api/gql) — keep them verbatim.

import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';

/** A store's engine context. `engine` is "liquid" | "smarty"; `isLiquid` mirrors it. */
export interface LiquidThemeContext {
  storeName: string;
  storefrontUrl: string;
  engine: string;
  isLiquid: boolean;
  currentThemeVersionId: string | null;
}

/** One theme (version) known to the store. `current: true` is the live theme. */
export interface LiquidTheme {
  id: string;
  themeVersionId: string;
  mapping: string;
  version: string;
  role: string;
  label: string | null;
  current: boolean;
  addedAt: string | null;
}

/** A theme file. `content` is populated only when the query asks for it (withContent: true). */
export interface LiquidThemeFile {
  path: string;
  checksum: string | null;
  size: number | null;
  content: string | null;
  updatedAt: string | null;
}

/** The slimmed file shape returned by liquidThemeFileUpsert. */
export interface LiquidThemeFileContent {
  path: string;
  content: string;
}

/** The result of liquidEvaluate: `output` is the rendered source, `error` the engine message on failure. */
export interface LiquidEvalResult {
  output: string | null;
  error: string | null;
}

/** A minted preview session for a theme version. `previewUrl` already carries the token + version query. */
export interface LiquidThemePreview {
  token: string;
  previewUrl: string;
  expiresInSeconds: number;
}

/** One validation issue, as returned by liquidThemeValidate (one per FAILING file). */
export interface LiquidThemeValidationIssue {
  path: string;
  message: string;
  line: number | null;
  column: number | null;
}

/** The input shape for liquidThemeValidate's `files` argument (LiquidThemeFileInput). */
export interface LiquidThemeFileInput {
  path: string;
  content: string;
}

export interface LiquidThemeContextResponse {
  liquidThemeContext: LiquidThemeContext | null;
}

export interface LiquidThemesResponse {
  liquidThemes: LiquidTheme[] | null;
}

export interface LiquidThemeFilesResponse {
  liquidThemeFiles: LiquidThemeFile[] | null;
}

export interface LiquidThemeFileUpsertResponse {
  liquidThemeFileUpsert: LiquidThemeFileContent | null;
}

export interface LiquidThemeFileDeleteResponse {
  liquidThemeFileDelete: boolean | null;
}

export interface LiquidThemePublishResponse {
  liquidThemePublish: boolean | null;
}

export interface LiquidThemeDeleteResponse {
  liquidThemeDelete: boolean | null;
}

export interface LiquidThemeRenameResponse {
  liquidThemeRename: LiquidTheme | null;
}

export interface LiquidThemeDuplicateResponse {
  liquidThemeDuplicate: LiquidTheme | null;
}

export interface LiquidThemePreviewResponse {
  liquidThemePreview: LiquidThemePreview | null;
}

export interface LiquidThemeValidateResponse {
  liquidThemeValidate: LiquidThemeValidationIssue[] | null;
}

export interface LiquidEvaluateResponse {
  liquidEvaluate: LiquidEvalResult | null;
}

export const LIQUID_THEME_CONTEXT_QUERY = `
  query LiquidThemeContext {
    liquidThemeContext {
      storeName
      storefrontUrl
      engine
      isLiquid
      currentThemeVersionId
    }
  }
`;

export const LIQUID_THEMES_QUERY = `
  query LiquidThemes {
    liquidThemes {
      id
      themeVersionId
      mapping
      version
      role
      label
      current
      addedAt
    }
  }
`;

export const LIQUID_THEME_FILES_QUERY = `
  query LiquidThemeFiles($themeVersionId: ID, $withContent: Boolean = false) {
    liquidThemeFiles(themeVersionId: $themeVersionId, withContent: $withContent) {
      path
      checksum
      size
      content
      updatedAt
    }
  }
`;

// ── P3 read queries (built + verified live on the Admin API — keep verbatim) ──
// liquidThemePreview mints a short-lived preview session (token + previewUrl + ttl).
// liquidThemeValidate checks a batch of files and returns one issue per FAILING file
// (an empty list means every file is valid). Both are QUERIES, not mutations.

export const LIQUID_THEME_PREVIEW_QUERY = `
  query LiquidThemePreview($themeVersionId: ID, $ttlSeconds: Int) {
    liquidThemePreview(themeVersionId: $themeVersionId, ttlSeconds: $ttlSeconds) {
      token
      previewUrl
      expiresInSeconds
    }
  }
`;

export const LIQUID_THEME_VALIDATE_QUERY = `
  query LiquidThemeValidate($files: [LiquidThemeFileInput!]!) {
    liquidThemeValidate(files: $files) {
      path
      message
      line
      column
    }
  }
`;

// ── P4 console query (built + verified live on the Admin API — keep verbatim) ──
// liquidEvaluate renders a Liquid `source` snippet in the store's engine (optionally scoped to a
// theme version for its drops/snippets) and returns the rendered `output` or an `error` message.
// It is a QUERY, not a mutation.

export const LIQUID_EVALUATE_QUERY = `
  query LiquidEvaluate($source: String!, $themeVersionId: ID) {
    liquidEvaluate(source: $source, themeVersionId: $themeVersionId) {
      output
      error
    }
  }
`;

// ── P2 write mutations (built + verified live on the Admin API — keep verbatim) ──
// publish / delete / rename / duplicate take the LIBRARY ROW id (the `id` from
// liquidThemes), NOT the themeVersionId. The file mutations take the themeVersionId
// (omitting it = the live theme).

export const LIQUID_THEME_FILE_UPSERT_MUTATION = `
  mutation LiquidThemeFileUpsert($themeVersionId: ID, $path: String!, $content: String!) {
    liquidThemeFileUpsert(themeVersionId: $themeVersionId, path: $path, content: $content) {
      path
      content
    }
  }
`;

export const LIQUID_THEME_FILE_DELETE_MUTATION = `
  mutation LiquidThemeFileDelete($themeVersionId: ID, $path: String!) {
    liquidThemeFileDelete(themeVersionId: $themeVersionId, path: $path)
  }
`;

export const LIQUID_THEME_PUBLISH_MUTATION = `
  mutation LiquidThemePublish($id: ID!) {
    liquidThemePublish(id: $id)
  }
`;

export const LIQUID_THEME_DELETE_MUTATION = `
  mutation LiquidThemeDelete($id: ID!) {
    liquidThemeDelete(id: $id)
  }
`;

export const LIQUID_THEME_RENAME_MUTATION = `
  mutation LiquidThemeRename($id: ID!, $label: String) {
    liquidThemeRename(id: $id, label: $label) {
      id
      themeVersionId
      mapping
      version
      role
      label
      current
      addedAt
    }
  }
`;

export const LIQUID_THEME_DUPLICATE_MUTATION = `
  mutation LiquidThemeDuplicate($id: ID!) {
    liquidThemeDuplicate(id: $id) {
      id
      themeVersionId
      mapping
      version
      role
      label
      current
      addedAt
    }
  }
`;

/** The message shown when a theme command runs against a non-Liquid (Smarty) store. */
export const SMARTY_ENGINE_MESSAGE =
  'Theme commands require a Liquid-engine store; this store runs Smarty.';

/**
 * Find the library row for a write command's target. Users pass a themeVersionId
 * (what `theme list`/`pull` show), but publish/delete/rename/duplicate need the
 * library ROW id. When no themeVersionId is given, the live theme (`current: true`)
 * is the target. Returns the matching row, or undefined when none matches.
 */
export function findThemeRow(
  themes: LiquidTheme[],
  themeVersionId: string | null,
): LiquidTheme | undefined {
  if (themeVersionId) {
    return themes.find((theme) => theme.themeVersionId === themeVersionId);
  }
  return themes.find((theme) => theme.current);
}

/** The standard theme directories a package includes, when present. */
export const THEME_DIRECTORIES = [
  'assets',
  'blocks',
  'config',
  'layout',
  'locales',
  'sections',
  'snippets',
  'templates',
] as const;

/**
 * Read every file under the standard theme directories of `sourceDir`, keyed by its
 * theme-relative path with forward slashes (e.g. `sections/header.liquid`). Directories
 * that are absent are skipped. Shared by `push`, `check` and `dev`.
 */
export async function readLocalThemeFiles(sourceDir: string): Promise<LiquidThemeFileInput[]> {
  const files: LiquidThemeFileInput[] = [];
  for (const dir of THEME_DIRECTORIES) {
    const base = join(sourceDir, dir);
    try {
      const info = await stat(base);
      if (!info.isDirectory()) continue;
    } catch {
      continue; // Directory absent — skip it.
    }
    await walkThemeDir(base, sourceDir, files);
  }
  return files;
}

/**
 * Write each theme file to `<targetDir>/<file.path>`, creating parent directories as needed.
 * Returns the number of files written. Shared by `pull` and `init`.
 */
export async function writeThemeFiles(targetDir: string, files: LiquidThemeFile[]): Promise<number> {
  let written = 0;
  for (const file of files) {
    const destination = join(targetDir, file.path);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, file.content ?? '', 'utf-8');
    written += 1;
  }
  return written;
}

async function walkThemeDir(
  dir: string,
  rootDir: string,
  out: LiquidThemeFileInput[],
): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      await walkThemeDir(abs, rootDir, out);
    } else if (entry.isFile()) {
      const path = relative(rootDir, abs).split(sep).join('/');
      out.push({ path, content: await readFile(abs, 'utf-8') });
    }
  }
}
