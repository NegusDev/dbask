/**
 * Hosted databases (Neon, Supabase, PlanetScale, Railway, ...) hand out one
 * connection URL. `DATABASE_URL` is read into the separate `DB_*` settings,
 * so everything downstream keeps using one set of fields.
 *
 * The URL carries the password, so no error here may include it.
 */

type Env = NodeJS.ProcessEnv;

const DRIVERS: Record<string, 'postgres' | 'mysql'> = {
  'postgres:': 'postgres',
  'postgresql:': 'postgres',
  'mysql:': 'mysql',
  'mariadb:': 'mysql',
};

const SSL_MODES: Record<string, 'disable' | 'require' | 'verify-full'> = {
  disable: 'disable',
  disabled: 'disable',
  false: 'disable',
  require: 'require',
  required: 'require',
  true: 'require',
  'no-verify': 'require',
  // `verify-ca` does not check the host name; `verify-full` is the stricter superset.
  'verify-ca': 'verify-full',
  'verify-full': 'verify-full',
  verify_identity: 'verify-full',
  'verify-identity': 'verify-full',
};

const SSL_PARAMETERS = ['sslmode', 'ssl-mode', 'ssl'];

function isSet(value: string | undefined): value is string {
  return value !== undefined && value !== '';
}

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new Error(
      'DATABASE_URL has a bad percent-escape. Special characters in the user or password must be percent-encoded (for example @ as %40).',
    );
  }
}

/**
 * Returns a copy of `env` with `DB_*` filled in from `DATABASE_URL`.
 * A `DB_*` variable that is set explicitly always wins over the URL.
 */
export function expandDatabaseUrl(env: Env): Env {
  const raw = env.DATABASE_URL;
  if (!isSet(raw)) return env;

  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error(
      'DATABASE_URL is not a valid URL. Expected something like postgres://user:password@host:5432/dbname (special characters in the user or password must be percent-encoded).',
    );
  }

  const driver = DRIVERS[url.protocol];
  if (!driver) {
    throw new Error(
      `DATABASE_URL must start with postgres://, postgresql://, mysql:// or mariadb:// (found "${url.protocol}//").`,
    );
  }

  if (isSet(env.DB_DRIVER) && env.DB_DRIVER !== driver) {
    throw new Error(
      `DB_DRIVER=${env.DB_DRIVER} conflicts with DATABASE_URL, which is a ${driver} URL. Remove one of them.`,
    );
  }

  const fromUrl: Env = { DB_DRIVER: driver };

  if (url.hostname) fromUrl.DB_HOST = url.hostname.replace(/^\[|\]$/g, '');
  if (url.port) fromUrl.DB_PORT = url.port;
  if (url.username) fromUrl.DB_USER = decode(url.username);
  if (url.password) fromUrl.DB_PASSWORD = decode(url.password);

  const name = decode(url.pathname.replace(/^\//, ''));
  if (name) fromUrl.DB_NAME = name;

  for (const parameter of SSL_PARAMETERS) {
    const value = url.searchParams.get(parameter);
    if (value === null) continue;

    const mode = SSL_MODES[value.trim().toLowerCase()];
    if (!mode) {
      throw new Error(
        `DATABASE_URL has ${parameter}=${value}, which dbask does not support. Use disable, require or verify-full. (allow and prefer may silently fall back to an unencrypted connection, so they are not accepted.)`,
      );
    }
    fromUrl.DB_SSL = mode;
    break;
  }

  // Other parameters (channel_binding, connect_timeout, application_name, ...) are ignored.
  const merged: Env = { ...env };
  for (const [key, value] of Object.entries(fromUrl)) {
    if (!isSet(env[key])) merged[key] = value;
  }
  return merged;
}
