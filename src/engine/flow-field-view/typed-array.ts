/** Проверка Uint8Array без привязки к realm (Worker/jsdom/iframe). */
export function isUint8ArrayValue(value: unknown): value is Uint8Array {
  return (
    ArrayBuffer.isView(value) &&
    Object.prototype.toString.call(value) === '[object Uint8Array]'
  )
}
