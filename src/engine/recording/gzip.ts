/**
 * Сжатие gzip штатными средствами браузера (CompressionStream/DecompressionStream).
 * Распаковка ограничена сверху, чтобы повреждённый или вредоносный поток не
 * смог выделить неограниченную память.
 */
function bytesStream(data: Uint8Array): ReadableStream<Uint8Array<ArrayBuffer>> {
  const copy = data.slice() as Uint8Array<ArrayBuffer>
  return new ReadableStream<Uint8Array<ArrayBuffer>>({
    start(controller) {
      controller.enqueue(copy)
      controller.close()
    },
  })
}

function gzipTransform(): ReadableWritablePair<
  Uint8Array<ArrayBuffer>,
  Uint8Array<ArrayBuffer>
> {
  // В lib.dom у CompressionStream/DecompressionStream запись описана как
  // BufferSource, а pipeThrough ожидает тот же тип блоков, что и ReadableStream.
  return new CompressionStream('gzip') as unknown as ReadableWritablePair<
    Uint8Array<ArrayBuffer>,
    Uint8Array<ArrayBuffer>
  >
}

function gunzipTransform(): ReadableWritablePair<
  Uint8Array<ArrayBuffer>,
  Uint8Array<ArrayBuffer>
> {
  return new DecompressionStream('gzip') as unknown as ReadableWritablePair<
    Uint8Array<ArrayBuffer>,
    Uint8Array<ArrayBuffer>
  >
}

async function collectStream(
  stream: ReadableStream<Uint8Array<ArrayBuffer>>,
): Promise<Uint8Array> {
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.length === 0) continue
      chunks.push(value)
      total += value.length
    }
  } finally {
    reader.releaseLock()
  }
  const result = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    result.set(chunk, offset)
    offset += chunk.length
  }
  return result
}

export async function gzipBytes(data: Uint8Array): Promise<Uint8Array> {
  return collectStream(bytesStream(data).pipeThrough(gzipTransform()))
}

export interface GunzipLimits {
  readonly expectedBytes?: number
  readonly maxBytes: number
}

export async function gunzipBytesBounded(
  compressed: Uint8Array,
  limits: GunzipLimits,
): Promise<Uint8Array> {
  if (
    compressed.length < 10 ||
    compressed[0] !== 0x1f ||
    compressed[1] !== 0x8b
  ) {
    throw new Error('Данные не являются gzip-потоком')
  }
  const source = bytesStream(compressed).pipeThrough(gunzipTransform())
  const reader = source.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.length === 0) continue
      total += value.length
      if (total > limits.maxBytes) {
        await reader.cancel().catch(() => undefined)
        throw new RangeError('Распакованный блок превышает допустимый размер')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  if (limits.expectedBytes !== undefined && total !== limits.expectedBytes) {
    throw new Error(
      `Размер распакованного блока ${total} не совпадает с ожидаемым ${limits.expectedBytes}`,
    )
  }
  const result = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    result.set(chunk, offset)
    offset += chunk.length
  }
  return result
}
