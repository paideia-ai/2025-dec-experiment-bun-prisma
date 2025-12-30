/* eslint-disable @typescript-eslint/require-await */

import type {
  ColumnType,
  ConnectionInfo,
  IsolationLevel,
  SqlDriverAdapter,
  SqlMigrationAwareDriverAdapterFactory,
  SqlQuery,
  SqlQueryable,
  SqlResultSet,
  Transaction,
  TransactionOptions,
} from '@prisma/driver-adapter-utils'
import { Debug, DriverAdapterError } from '@prisma/driver-adapter-utils'

import { name as adapterName } from '../package.json'
import { inferColumnTypes, mapRowValues, mapSqlArgs, type RowObject } from './row-mapping'
import { convertDriverError } from './errors'

const debug = Debug('prisma:driver-adapter:bun-postgres')

type BunSqlClient = Awaited<ReturnType<typeof Bun.sql.connect>>
type BunSqlReservedClient = Awaited<ReturnType<BunSqlClient['reserve']>>

export type PrismaBunPostgresOptions = {
  schema?: string
  disposeExternalClient?: boolean
}

type ConnectConfig = string | { url: string }

class BunPgQueryable<ClientT extends BunSqlClient | BunSqlReservedClient> implements SqlQueryable {
  readonly provider = 'postgres'
  readonly adapterName = adapterName

  constructor(
    protected readonly client: ClientT,
    protected readonly options?: PrismaBunPostgresOptions,
  ) {}

  async queryRaw(query: SqlQuery): Promise<SqlResultSet> {
    const tag = '[js::query_raw]'
    debug(`${tag} %O`, query)

    const { sql, args } = query
    const values = mapSqlArgs(args, query.argTypes)

    let result: RowObject[]
    try {
      // Bun implements postgres.js-like `unsafe(sql, params?)`.
      result = (await (this.client as any).unsafe(sql, values)) as RowObject[]
    } catch (error) {
      this.onError(error)
    }

    if (result.length === 0) {
      return { columnNames: [], columnTypes: [], rows: [] }
    }

    const columnNames = Object.keys(result[0])
    const rawRows = result.map((row) => columnNames.map((name) => row[name]))

    const columnTypes: ColumnType[] = inferColumnTypes(columnNames, rawRows)
    const rows = rawRows.map((row) => mapRowValues(row, columnTypes))

    return { columnNames, columnTypes, rows }
  }

  async executeRaw(query: SqlQuery): Promise<number> {
    const tag = '[js::execute_raw]'
    debug(`${tag} %O`, query)

    const { sql, args } = query
    const values = mapSqlArgs(args, query.argTypes)

    try {
      const result = (await (this.client as any).unsafe(sql, values)) as { count?: number | null }
      return result.count ?? 0
    } catch (error) {
      this.onError(error)
    }
  }

  protected onError(error: unknown): never {
    debug('Error in performIO: %O', error)
    throw new DriverAdapterError(convertDriverError(error))
  }
}

class BunPgTransaction extends BunPgQueryable<BunSqlReservedClient> implements Transaction {
  constructor(
    client: BunSqlReservedClient,
    readonly options: TransactionOptions,
    private readonly cleanup?: () => Promise<void>,
  ) {
    super(client)
  }

  async commit(): Promise<void> {
    debug('[js::commit]')
    await (this.client as any).unsafe('COMMIT')
    await this.cleanup?.()
  }

  async rollback(): Promise<void> {
    debug('[js::rollback]')
    await (this.client as any).unsafe('ROLLBACK')
    await this.cleanup?.()
  }
}

export class PrismaBunPostgresAdapter extends BunPgQueryable<BunSqlClient> implements SqlDriverAdapter {
  constructor(
    client: BunSqlClient,
    options?: PrismaBunPostgresOptions,
    private readonly release?: () => Promise<void>,
  ) {
    super(client, options)
  }

  async startTransaction(isolationLevel?: IsolationLevel): Promise<Transaction> {
    const options: TransactionOptions = {
      usePhantomQuery: false,
    }

    const tag = '[js::startTransaction]'
    debug('%s options: %O', tag, options)

    let reserved: BunSqlReservedClient
    try {
      reserved = await this.client.reserve()
    } catch (error) {
      this.onError(error)
    }

    const cleanup = async () => {
      try {
        await reserved.release()
      } catch (error) {
        this.onError(error)
      }
    }

    try {
      const tx = new BunPgTransaction(reserved, options, cleanup)
      await (reserved as any).unsafe('BEGIN')
      if (isolationLevel) {
        await (reserved as any).unsafe(`SET TRANSACTION ISOLATION LEVEL ${isolationLevel}`)
      }
      return tx
    } catch (error) {
      try {
        await (reserved as any).unsafe('ROLLBACK')
      } finally {
        await cleanup()
      }
      this.onError(error)
    }
  }

  async executeScript(script: string): Promise<void> {
    // FIXME: there's no guarantee that the semicolon is between statements and not inside one.
    const statements = script
      .split(';')
      .map((stmt) => stmt.trim())
      .filter((stmt) => stmt.length > 0)

    for (const stmt of statements) {
      try {
        await (this.client as any).unsafe(stmt)
      } catch (error) {
        this.onError(error)
      }
    }
  }

  getConnectionInfo(): ConnectionInfo {
    return {
      schemaName: this.options?.schema,
      supportsRelationJoins: true,
    }
  }

  async dispose(): Promise<void> {
    await this.release?.()
  }

  underlyingDriver(): unknown {
    return this.client
  }
}

export class PrismaBunPostgresAdapterFactory implements SqlMigrationAwareDriverAdapterFactory {
  readonly provider = 'postgres'
  readonly adapterName = adapterName

  private externalClient: BunSqlClient | null
  private readonly config: ConnectConfig

  constructor(
    clientOrConfig: BunSqlClient | ConnectConfig,
    private readonly options?: PrismaBunPostgresOptions,
  ) {
    if (typeof clientOrConfig === 'function') {
      this.externalClient = clientOrConfig
      this.config = { url: bunClientToUrl(clientOrConfig) ?? process.env.DATABASE_URL ?? '' }
    } else {
      this.externalClient = null
      this.config = clientOrConfig
    }
  }

  async connect(): Promise<PrismaBunPostgresAdapter> {
    const client = this.externalClient ?? (await Bun.sql.connect(this.config as any))

    return new PrismaBunPostgresAdapter(client, this.options, async () => {
      if (this.externalClient) {
        if (this.options?.disposeExternalClient) {
          await (this.externalClient as any).end()
          this.externalClient = null
        }
      } else {
        await (client as any).end()
      }
    })
  }

  async connectToShadowDb(): Promise<PrismaBunPostgresAdapter> {
    const base = await this.connect()
    const database = `prisma_migrate_shadow_db_${globalThis.crypto.randomUUID()}`

    await base.executeScript(`CREATE DATABASE "${database}"`)

    const url = typeof this.config === 'string' ? this.config : this.config.url
    const shadowUrl = replaceDatabaseInUrl(url, database)
    const client = await Bun.sql.connect(shadowUrl as any)

    return new PrismaBunPostgresAdapter(client, undefined, async () => {
      try {
        await base.executeScript(`DROP DATABASE "${database}"`)
      } finally {
        await (client as any).end()
        await base.dispose()
      }
    })
  }
}

function replaceDatabaseInUrl(urlString: string, database: string): string {
  const url = new URL(urlString)
  url.pathname = `/${database}`
  return url.toString()
}

function bunClientToUrl(client: any): string | null {
  const options = client?.options
  if (!options) return null

  const hostname = options.hostname ?? 'localhost'
  const port = options.port ? `:${options.port}` : ''
  const username = options.username ? encodeURIComponent(options.username) : ''
  const password = options.password ? `:${encodeURIComponent(options.password)}` : ''
  const auth = username ? `${username}${password}@` : ''
  const database = options.database ? `/${encodeURIComponent(options.database)}` : '/'

  return `postgresql://${auth}${hostname}${port}${database}`
}
