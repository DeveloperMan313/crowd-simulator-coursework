import { SimulationWorkerRuntime } from './simulation-worker'

interface DedicatedWorkerGlobalScopeLike {
  onmessage: ((event: { readonly data: unknown }) => void) | null
  postMessage(message: unknown, transfer?: Transferable[]): void
}

const scope = globalThis as unknown as DedicatedWorkerGlobalScopeLike

const runtime = new SimulationWorkerRuntime({
  postMessage: (message, transferables) => {
    if (transferables && transferables.length > 0) {
      scope.postMessage(message, transferables)
    } else {
      scope.postMessage(message)
    }
  },
})

scope.onmessage = (event) => {
  runtime.handleMessage(event.data)
}
