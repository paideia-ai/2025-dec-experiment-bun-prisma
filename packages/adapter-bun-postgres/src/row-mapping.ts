import type { ArgType, ColumnType, ResultValue } from '@prisma/driver-adapter-utils'
import { ColumnTypeEnum } from '@prisma/driver-adapter-utils'

export type RowObject = Record<string, unknown>

export function mapSqlArgs(args: unknown[], argTypes: ArgType[]): unknown[] {
  return args.map((arg, i) => mapArg(arg, argTypes[i]))
}

function mapArg(arg: unknown, argType: ArgType): unknown {
  if (arg === null) return null

  if (Array.isArray(arg) && argType.arity === 'list') {
    return arg.map((v) => mapArg(v, argType))
  }

  if (typeof arg === 'string' && argType.scalarType === 'datetime') {
    arg = new Date(arg)
  }

  if (arg instanceof Date) {
    switch (argType.dbType) {
      case 'TIME':
      case 'TIMETZ':
        return formatTime(arg)
      case 'DATE':
        return formatDate(arg)
      default:
        return formatDateTimeParam(arg)
    }
  }

  if (typeof arg === 'string' && argType.scalarType === 'bytes') {
    return Buffer.from(arg, 'base64')
  }

  if (ArrayBuffer.isView(arg)) {
    return new Uint8Array(arg.buffer, arg.byteOffset, arg.byteLength)
  }

  return arg
}

function formatDateTimeParam(date: Date): string {
  const pad = (n: number, z = 2) => String(n).padStart(z, '0')
  const ms = date.getUTCMilliseconds()
  return (
    pad(date.getUTCFullYear(), 4) +
    '-' +
    pad(date.getUTCMonth() + 1) +
    '-' +
    pad(date.getUTCDate()) +
    ' ' +
    pad(date.getUTCHours()) +
    ':' +
    pad(date.getUTCMinutes()) +
    ':' +
    pad(date.getUTCSeconds()) +
    (ms ? '.' + String(ms).padStart(3, '0') : '')
  )
}

function formatDate(date: Date): string {
  const pad = (n: number, z = 2) => String(n).padStart(z, '0')
  return pad(date.getUTCFullYear(), 4) + '-' + pad(date.getUTCMonth() + 1) + '-' + pad(date.getUTCDate())
}

function formatTime(date: Date): string {
  const pad = (n: number, z = 2) => String(n).padStart(z, '0')
  const ms = date.getUTCMilliseconds()
  return (
    pad(date.getUTCHours()) +
    ':' +
    pad(date.getUTCMinutes()) +
    ':' +
    pad(date.getUTCSeconds()) +
    (ms ? '.' + String(ms).padStart(3, '0') : '')
  )
}

export function inferColumnTypes(columnNames: string[], rows: unknown[][]): ColumnType[] {
  const columnTypes: (ColumnType | null)[] = []

  columnLoop: for (let columnIndex = 0; columnIndex < columnNames.length; columnIndex++) {
    for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
      const candidate = rows[rowIndex][columnIndex]
      if (candidate !== null) {
        columnTypes[columnIndex] = inferColumnType(candidate)
        continue columnLoop
      }
    }

    columnTypes[columnIndex] ??= ColumnTypeEnum.Int32
  }

  return columnTypes as ColumnType[]
}

function inferColumnType(value: unknown): ColumnType {
  if (value === null) return ColumnTypeEnum.Int32

  if (Array.isArray(value)) {
    return inferArrayType(value)
  }

  if (value instanceof Date) {
    return isDateOnly(value) ? ColumnTypeEnum.Date : ColumnTypeEnum.DateTime
  }

  if (ArrayBuffer.isView(value)) {
    return ColumnTypeEnum.Bytes
  }

  switch (typeof value) {
    case 'boolean':
      return ColumnTypeEnum.Boolean
    case 'number':
      if (Number.isInteger(value) && value >= -2147483648 && value <= 2147483647) return ColumnTypeEnum.Int32
      return ColumnTypeEnum.Double
    case 'bigint':
      return ColumnTypeEnum.Int64
    case 'string':
      return inferStringType(value)
    case 'object':
      return ColumnTypeEnum.Json
    default:
      return ColumnTypeEnum.Text
  }
}

function inferStringType(value: string): ColumnType {
  if (looksLikeUuid(value)) return ColumnTypeEnum.Uuid
  if (looksLikeTime(value)) return ColumnTypeEnum.Time
  if (looksLikeInteger(value)) return ColumnTypeEnum.Int64
  if (looksLikeNumeric(value)) return ColumnTypeEnum.Numeric
  return ColumnTypeEnum.Text
}

function inferArrayType(value: unknown[]): ColumnType {
  for (const element of value) {
    if (element === null) continue
    const elementType = inferColumnType(element)
    switch (elementType) {
      case ColumnTypeEnum.Int32:
        return ColumnTypeEnum.Int32Array
      case ColumnTypeEnum.Int64:
        return ColumnTypeEnum.Int64Array
      case ColumnTypeEnum.Double:
        return ColumnTypeEnum.DoubleArray
      case ColumnTypeEnum.Boolean:
        return ColumnTypeEnum.BooleanArray
      case ColumnTypeEnum.Text:
        return ColumnTypeEnum.TextArray
      case ColumnTypeEnum.Date:
        return ColumnTypeEnum.DateArray
      case ColumnTypeEnum.DateTime:
        return ColumnTypeEnum.DateTimeArray
      case ColumnTypeEnum.Time:
        return ColumnTypeEnum.TimeArray
      case ColumnTypeEnum.Json:
        return ColumnTypeEnum.JsonArray
      case ColumnTypeEnum.Bytes:
        return ColumnTypeEnum.BytesArray
      case ColumnTypeEnum.Uuid:
        return ColumnTypeEnum.UuidArray
      case ColumnTypeEnum.Numeric:
        return ColumnTypeEnum.NumericArray
      default:
        return ColumnTypeEnum.TextArray
    }
  }
  return ColumnTypeEnum.TextArray
}

export function mapRowValues(row: unknown[], columnTypes: ColumnType[]): ResultValue[] {
  return row.map((v, i) => mapValue(v, columnTypes[i])) as ResultValue[]
}

function mapValue(value: unknown, columnType: ColumnType): ResultValue | ResultValue[] | null {
  if (value === null) return null

  if (Array.isArray(value)) {
    const elementType = arrayElementType(columnType)
    return value.map((v) => mapValue(v, elementType)) as ResultValue[]
  }

  if (value instanceof Date) {
    if (columnType === ColumnTypeEnum.Date) return formatDate(value)
    if (columnType === ColumnTypeEnum.DateTime) return value.toISOString().replace('Z', '+00:00')
  }

  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  }

  if (typeof value === 'bigint') {
    return value.toString()
  }

  if (columnType === ColumnTypeEnum.Json && typeof value === 'object') {
    return JSON.stringify(value)
  }

  return value as any
}

function arrayElementType(columnType: ColumnType): ColumnType {
  switch (columnType) {
    case ColumnTypeEnum.Int32Array:
      return ColumnTypeEnum.Int32
    case ColumnTypeEnum.Int64Array:
      return ColumnTypeEnum.Int64
    case ColumnTypeEnum.FloatArray:
      return ColumnTypeEnum.Float
    case ColumnTypeEnum.DoubleArray:
      return ColumnTypeEnum.Double
    case ColumnTypeEnum.NumericArray:
      return ColumnTypeEnum.Numeric
    case ColumnTypeEnum.BooleanArray:
      return ColumnTypeEnum.Boolean
    case ColumnTypeEnum.CharacterArray:
      return ColumnTypeEnum.Character
    case ColumnTypeEnum.TextArray:
      return ColumnTypeEnum.Text
    case ColumnTypeEnum.DateArray:
      return ColumnTypeEnum.Date
    case ColumnTypeEnum.TimeArray:
      return ColumnTypeEnum.Time
    case ColumnTypeEnum.DateTimeArray:
      return ColumnTypeEnum.DateTime
    case ColumnTypeEnum.JsonArray:
      return ColumnTypeEnum.Json
    case ColumnTypeEnum.EnumArray:
      return ColumnTypeEnum.Enum
    case ColumnTypeEnum.BytesArray:
      return ColumnTypeEnum.Bytes
    case ColumnTypeEnum.UuidArray:
      return ColumnTypeEnum.Uuid
    default:
      return ColumnTypeEnum.Text
  }
}

function isDateOnly(date: Date): boolean {
  return (
    date.getUTCHours() === 0 &&
    date.getUTCMinutes() === 0 &&
    date.getUTCSeconds() === 0 &&
    date.getUTCMilliseconds() === 0
  )
}

const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
function looksLikeUuid(value: string): boolean {
  return uuidRegex.test(value)
}

const timeRegex = /^\d{2}:\d{2}:\d{2}(\.\d+)?([+-]\d{2}(:?\d{2})?)?$/
function looksLikeTime(value: string): boolean {
  return timeRegex.test(value)
}

const intRegex = /^-?\d+$/
function looksLikeInteger(value: string): boolean {
  return intRegex.test(value)
}

const numericRegex = /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/
function looksLikeNumeric(value: string): boolean {
  return numericRegex.test(value)
}

