import type { TypeOrmModuleOptions } from '@nestjs/typeorm';
import * as fs from 'fs';
import { EntitySubscriberInterface, EventSubscriber, getMetadataArgsStorage, InsertEvent } from 'typeorm';
import { config } from './config';
import { ALL_ENTITIES } from './entities';

/**
 * The database connection: PostgreSQL (default) or MySQL 8, chosen by DB_TYPE or the scheme of DATABASE_URL.
 *
 * entities/index.ts is written with PostgreSQL column types. For MySQL, adaptEntitiesToMysql() translates them when
 * the module loads, so entities are declared once and need nothing special. Raw SQL must work on both: see isMysql.
 */
export const isMysql = config.db.type === 'mysql';

/** Compares like PostgreSQL does: case- and accent-sensitive. MySQL's default collation is neither. */
const MYSQL_COLLATION = 'utf8mb4_0900_as_cs';
const MYSQL_NOW = 'CURRENT_TIMESTAMP(6)';

/** MySQL allows no plain default on TEXT and JSON columns; FillDefaults sets these on insert (entity → property → value) */
const insertDefaults = new Map<unknown, Map<string, unknown>>();

@EventSubscriber()
class FillDefaults implements EntitySubscriberInterface {
  beforeInsert({ entity, metadata }: InsertEvent<any>) {
    for (const [property, value] of insertDefaults.get(metadata.target) ?? []) {
      if (entity[property] === undefined) entity[property] = structuredClone(value);
    }
  }
}

function adaptEntitiesToMysql() {
  for (const { target, propertyName, options } of getMetadataArgsStorage().columns) {
    const isText = options.type === 'text' && !options.array;
    const isJson = options.type === 'jsonb' || !!options.array;

    if (options.type === 'timestamptz') {
      // DATETIME holds UTC (see mysqlDriver); TIMESTAMP would end in 2038
      options.type = 'datetime';
      options.precision = 6;

      if (typeof options.default === 'function') options.default = () => MYSQL_NOW;
    }

    if (isText || isJson) {
      if (options.default !== undefined) {
        const defaults = insertDefaults.get(target) ?? new Map<string, unknown>();

        // '{}' is how PostgreSQL writes an empty array
        defaults.set(propertyName, options.array ? [] : options.default);
        insertDefaults.set(target, defaults);
        delete options.default;
      }

      // TEXT ends at 64 KB, MEDIUMTEXT at 16 MB
      options.type = isJson ? 'json' : 'mediumtext';
      delete options.array;
    }

    if (isText || options.type === 'varchar' || (options.type as unknown) === String) {
      options.charset = 'utf8mb4';
      options.collation = MYSQL_COLLATION;
    }
  }
}

/** mysql2 with every session in UTC, so that times set by the database match those set by the API */
function mysqlDriver() {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mysql2 = require('mysql2');

  return {
    ...mysql2,
    createPool(options: unknown) {
      const pool = mysql2.createPool(options);

      pool.on('connection', (connection: any) => connection.query(`SET time_zone = '+00:00'`));

      return pool;
    },
  };
}

const isLoopback = (host: string) => ['localhost', '127.0.0.1', '::1', '[::1]'].includes(host);

export function databaseOptions(): TypeOrmModuleOptions {
  const connection = config.db.url
    ? { url: config.db.url }
    : {
        host: config.db.host,
        port: config.db.port,
        username: config.db.user,
        password: config.db.password,
        database: config.db.name,
      };
  const common = { ...connection, entities: ALL_ENTITIES, synchronize: config.db.sync, logging: ['error' as const] };

  if (!isMysql) return { type: 'postgres', ...common };

  adaptEntitiesToMysql();

  const host = config.db.url ? new URL(config.db.url).hostname : config.db.host;

  return {
    type: 'mysql',
    ...common,
    driver: mysqlDriver(),
    charset: 'utf8mb4_0900_ai_ci',
    timezone: 'Z',
    subscribers: [FillDefaults],
    ssl: config.db.sslCa ? { ca: fs.readFileSync(config.db.sslCa) } : undefined,
    extra: {
      // TypeORM parses JSON columns itself; parsed twice, a JSON string such as "en" fails
      jsonStrings: true,
      // MySQL's default login needs the server's public key. Without TLS, fetching it is only safe on this machine
      allowPublicKeyRetrieval: isLoopback(host),
    },
  };
}
