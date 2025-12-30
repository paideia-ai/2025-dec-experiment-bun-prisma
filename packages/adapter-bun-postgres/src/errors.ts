import { Error as DriverAdapterErrorObject, MappedError } from '@prisma/driver-adapter-utils'

const SOCKET_ERRORS = new Set(['ENOTFOUND', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT'])

export function convertDriverError(error: unknown): DriverAdapterErrorObject {
  if (isSocketError(error)) {
    return mapSocketError(error)
  }

  if (isBunPostgresError(error)) {
    return {
      originalCode: error.errno,
      originalMessage: error.message,
      ...mapPostgresError(error),
    }
  }

  throw error
}

type BunPostgresError = Error & {
  errno?: string
  severity?: string
  detail?: string
  column?: string
  hint?: string
  address?: string
  port?: number
  hostname?: string
}

function isBunPostgresError(error: any): error is BunPostgresError {
  return typeof error?.message === 'string' && typeof error?.errno === 'string'
}

function mapPostgresError(error: BunPostgresError): MappedError {
  switch (error.errno) {
    case '22001':
      return { kind: 'LengthMismatch', column: error.column }
    case '22003':
      return { kind: 'ValueOutOfRange', cause: error.message }
    case '22P02':
      return { kind: 'InvalidInputValue', message: error.message }
    case '3D000':
      return { kind: 'DatabaseDoesNotExist' }
    case '28000':
      return { kind: 'DatabaseAccessDenied' }
    case '28P01':
      return { kind: 'AuthenticationFailed' }
    case '40001':
      return { kind: 'TransactionWriteConflict' }
    case '42P01':
      return { kind: 'TableDoesNotExist' }
    case '42703':
      return { kind: 'ColumnNotFound' }
    case '42P04':
      return { kind: 'DatabaseAlreadyExists' }
    case '53300':
      return { kind: 'TooManyConnections', cause: error.message }
    default:
      return {
        kind: 'postgres',
        code: error.errno ?? 'N/A',
        severity: error.severity ?? 'N/A',
        message: error.message,
        detail: error.detail,
        column: error.column,
        hint: error.hint,
      }
  }
}

type SocketError = Error & {
  code: 'ENOTFOUND' | 'ECONNREFUSED' | 'ECONNRESET' | 'ETIMEDOUT'
  syscall: string
  errno: number
  address?: string | undefined
  port?: number | undefined
  hostname?: string | undefined
}

function mapSocketError(error: SocketError): MappedError {
  switch (error.code) {
    case 'ENOTFOUND':
    case 'ECONNREFUSED':
      return { kind: 'DatabaseNotReachable', host: error.address ?? error.hostname, port: error.port }
    case 'ECONNRESET':
      return { kind: 'ConnectionClosed' }
    case 'ETIMEDOUT':
      return { kind: 'SocketTimeout' }
  }
}

function isSocketError(error: any): error is SocketError {
  return (
    typeof error?.code === 'string' &&
    typeof error?.syscall === 'string' &&
    typeof error?.errno === 'number' &&
    SOCKET_ERRORS.has(error.code as string)
  )
}

