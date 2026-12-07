import { describe, expect, it } from 'vitest';
import { loadConfig, loadDatabaseConfig } from '../src/config/config.js';
import { expandDatabaseUrl } from '../src/config/database-url.js';

describe('expandDatabaseUrl', () => {
  it('returns the environment untouched without a URL', () => {
    const env = { DB_HOST: 'x' };
    expect(expandDatabaseUrl(env)).toBe(env);
    expect(expandDatabaseUrl({ DATABASE_URL: '' })).toEqual({ DATABASE_URL: '' });
  });

  it('reads a Neon-style URL, ignoring parameters it does not use', () => {
    const env = expandDatabaseUrl({
      DATABASE_URL:
        'postgresql://app_user:s3cret@ep-cool-123.us-east-2.aws.neon.tech/neondb?sslmode=require&channel_binding=require&application_name=x',
    });

    expect(env).toMatchObject({
      DB_DRIVER: 'postgres',
      DB_HOST: 'ep-cool-123.us-east-2.aws.neon.tech',
      DB_USER: 'app_user',
      DB_PASSWORD: 's3cret',
      DB_NAME: 'neondb',
      DB_SSL: 'require',
    });
    expect(env.DB_PORT).toBeUndefined();
  });

  it('reads the port and decodes percent-encoded credentials', () => {
    const env = expandDatabaseUrl({
      DATABASE_URL: 'mysql://rep%40orts:p%40ss%2Fword%23@db.internal:3307/shop%20db',
    });

    expect(env).toMatchObject({
      DB_DRIVER: 'mysql',
      DB_HOST: 'db.internal',
      DB_PORT: '3307',
      DB_USER: 'rep@orts',
      DB_PASSWORD: 'p@ss/word#',
      DB_NAME: 'shop db',
    });
  });

  it('accepts postgres://, mariadb:// and IPv6 hosts', () => {
    expect(expandDatabaseUrl({ DATABASE_URL: 'postgres://u:p@h/d' }).DB_DRIVER).toBe('postgres');
    expect(expandDatabaseUrl({ DATABASE_URL: 'mariadb://u:p@h/d' }).DB_DRIVER).toBe('mysql');
    expect(expandDatabaseUrl({ DATABASE_URL: 'postgres://u:p@[::1]:5433/d' })).toMatchObject({
      DB_HOST: '::1',
      DB_PORT: '5433',
    });
  });

  it('lets explicit DB_* variables win over the URL', () => {
    const env = expandDatabaseUrl({
      DATABASE_URL: 'postgres://url_user:url_pw@url-host:5555/url_db?sslmode=require',
      DB_HOST: 'override-host',
      DB_PASSWORD: 'override-pw',
      DB_SSL: 'verify-full',
    });

    expect(env).toMatchObject({
      DB_HOST: 'override-host',
      DB_PASSWORD: 'override-pw',
      DB_SSL: 'verify-full',
      DB_USER: 'url_user',
      DB_NAME: 'url_db',
      DB_PORT: '5555',
    });
  });

  it('treats an empty DB_* variable as unset', () => {
    expect(expandDatabaseUrl({ DATABASE_URL: 'postgres://u:p@h/d', DB_HOST: '' }).DB_HOST).toBe('h');
  });

  it('maps ssl parameters, and never downgrades silently', () => {
    const ssl = (query: string) => expandDatabaseUrl({ DATABASE_URL: `postgres://u:p@h/d?${query}` }).DB_SSL;

    expect(ssl('sslmode=disable')).toBe('disable');
    expect(ssl('sslmode=REQUIRE')).toBe('require');
    expect(ssl('sslmode=verify-ca')).toBe('verify-full');
    expect(ssl('sslmode=verify-full')).toBe('verify-full');
    expect(ssl('ssl-mode=VERIFY_IDENTITY')).toBe('verify-full');
    expect(ssl('ssl=true')).toBe('require');
    expect(ssl('')).toBeUndefined();

    expect(() => ssl('sslmode=prefer')).toThrow(/does not support|not accepted/);
    expect(() => ssl('sslmode=allow')).toThrow(/sslmode=allow/);
  });

  it('refuses a driver that conflicts with the URL', () => {
    expect(() => expandDatabaseUrl({ DATABASE_URL: 'postgres://u:p@h/d', DB_DRIVER: 'mysql' })).toThrow(
      /DB_DRIVER=mysql conflicts/,
    );
    expect(expandDatabaseUrl({ DATABASE_URL: 'postgres://u:p@h/d', DB_DRIVER: 'postgres' }).DB_DRIVER).toBe('postgres');
  });

  it('rejects unsupported schemes and malformed URLs without echoing the password', () => {
    expect(() => expandDatabaseUrl({ DATABASE_URL: 'sqlite://u:topsecret@h/d' })).toThrow(/must start with postgres/);

    for (const bad of ['not a url topsecret', 'postgres://u:topsecret@/d%ZZ', 'postgres://u:topsecret@h:99999999/d']) {
      let message = '';
      try {
        expandDatabaseUrl({ DATABASE_URL: bad });
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message, bad).not.toBe('');
      expect(message, bad).not.toContain('topsecret');
    }
  });
});

describe('DATABASE_URL in the config loaders', () => {
  const env = {
    DATABASE_URL: 'postgres://app:pw@db.example.com/shop?sslmode=require',
    AI_PROVIDER: 'ollama',
    AI_MODEL: 'm',
  };

  it('loadDatabaseConfig builds the database settings from the URL', () => {
    expect(loadDatabaseConfig(env).database).toEqual({
      driver: 'postgres',
      host: 'db.example.com',
      port: 5432,
      name: 'shop',
      user: 'app',
      password: 'pw',
      ssl: 'require',
    });
  });

  it('loadConfig does too', () => {
    expect(loadConfig(env).database).toMatchObject({ driver: 'postgres', host: 'db.example.com', ssl: 'require' });
  });
});
