import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react'
import {
  SimulationController,
  type SimulationControllerState,
} from '@/engine/worker'

export interface UseSimulationControllerOptions {
  readonly createController?: () => SimulationController
}

function createDefaultController(): SimulationController {
  return new SimulationController()
}

export interface SimulationControllerHandle {
  readonly controller: SimulationController | null
  readonly controllerRef: MutableRefObject<SimulationController | null>
  readonly state: SimulationControllerState | null
  readonly creationError: string | null
  refreshState(): void
}

/**
 * Создаёт контроллер ровно на время жизни эффекта. В StrictMode эффект
 * последовательно создаёт, останавливает и снова создаёт Worker, поэтому
 * подписки и ресурс не переживают очистку и не дублируются.
 */
export function useSimulationController(
  options: UseSimulationControllerOptions = {},
): SimulationControllerHandle {
  const factoryRef = useRef(options.createController ?? createDefaultController)
  factoryRef.current = options.createController ?? createDefaultController
  const [controller, setController] = useState<SimulationController | null>(null)
  const [state, setState] = useState<SimulationControllerState | null>(null)
  const [creationError, setCreationError] = useState<string | null>(null)
  const controllerRef = useRef<SimulationController | null>(null)

  useEffect(() => {
    let instance: SimulationController
    try {
      instance = factoryRef.current()
    } catch (error) {
      if (controllerRef.current === null) {
        setCreationError(
          error instanceof Error
            ? error.message
            : 'Не удалось создать Dedicated Web Worker',
        )
        setController(null)
        setState(null)
      }
      return
    }

    controllerRef.current = instance
    setCreationError(null)
    setController(instance)
    setState(instance.getState())

    const unsubscribe = instance.subscribe(() => {
      if (controllerRef.current === instance) {
        setState(instance.getState())
      }
    })

    return () => {
      unsubscribe()
      if (controllerRef.current === instance) {
        controllerRef.current = null
      }
      instance.dispose()
    }
  }, [])

  const refreshState = useCallback(() => {
    const instance = controllerRef.current
    if (instance) setState(instance.getState())
  }, [])

  return {
    controller,
    controllerRef,
    state,
    creationError,
    refreshState,
  }
}
