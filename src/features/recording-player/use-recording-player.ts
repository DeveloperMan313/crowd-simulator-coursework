import { useEffect, useMemo, useRef, useState } from 'react'
import { isSimulationSpeed, type SimulationSpeed } from '@/engine/core'
import {
  getRecordingSelectedAgent,
  readCrowdrec,
  type CrowdrecRecording,
  type RecordingSelectedAgent,
  type RecordingSnapshot,
} from '@/engine/recording'
import { formatRecordingError } from './recording-presentation'
import { experimentStart, fetchExperiment, type Experiment } from './experiments'

export type RecordingPlayerStatus = 'empty' | 'loading' | 'ready' | 'error'

export interface RecordingPlayerController {
  readonly status: RecordingPlayerStatus
  readonly error: string | null
  readonly fileName: string | null
  readonly experimentId: string | null
  readonly recording: CrowdrecRecording | null
  readonly snapshot: RecordingSnapshot | null
  readonly modelTimeMs: number
  readonly elapsedMs: number
  readonly durationMs: number
  readonly playing: boolean
  readonly speed: SimulationSpeed
  readonly selectedAgentId: string | null
  readonly selectedAgent: RecordingSelectedAgent | null
  openFile(file: File): Promise<void>
  openExperiment(experiment: Experiment): Promise<void>
  close(): void
  play(): void
  pause(): void
  togglePlay(): void
  setSpeed(speed: SimulationSpeed): void
  seek(timeMs: number): void
  stepSnapshot(direction: -1 | 1): void
  selectAgent(agentId: string | null): void
}

function currentTimeMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now()
}

function clampTime(recording: CrowdrecRecording, timeMs: number): number {
  return Math.min(
    recording.lastModelTimeMs,
    Math.max(recording.firstModelTimeMs, timeMs),
  )
}

/**
 * Контроллер просмотра записи: асинхронное открытие файла, перемотка с
 * правилом «последний запрос побеждает», воспроизведение по requestAnimationFrame
 * и полная очистка при смене файла/размонтировании. Физика не перезапускается:
 * состояния берутся только из снимков .crowdrec.
 */
export function useRecordingPlayer(): RecordingPlayerController {
  const [status, setStatus] = useState<RecordingPlayerStatus>('empty')
  const [error, setError] = useState<string | null>(null)
  const [fileName, setFileName] = useState<string | null>(null)
  const [experimentId, setExperimentId] = useState<string | null>(null)
  const downloadRef = useRef<AbortController | null>(null)
  const [recording, setRecording] = useState<CrowdrecRecording | null>(null)
  const [snapshot, setSnapshot] = useState<RecordingSnapshot | null>(null)
  const [modelTimeMs, setModelTimeMs] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeedState] = useState<SimulationSpeed>(1)
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null)

  const disposedRef = useRef(false)
  const loadTokenRef = useRef(0)
  const stepTokenRef = useRef(0)
  const recordingRef = useRef<CrowdrecRecording | null>(null)
  const snapshotRef = useRef<RecordingSnapshot | null>(null)
  const modelTimeRef = useRef(0)
  const playingRef = useRef(false)
  const speedRef = useRef<SimulationSpeed>(1)
  const frameRef = useRef<number | null>(null)
  const frameModeRef = useRef<'raf' | 'timeout' | null>(null)
  const lastFrameRef = useRef<number | null>(null)
  const latestTargetRef = useRef<number | null>(null)
  const workerBusyRef = useRef(false)

  function stopFrame(): void {
    const handle = frameRef.current
    if (handle !== null) {
      if (frameModeRef.current === 'raf' && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(handle)
      } else if (frameModeRef.current === 'timeout') {
        clearTimeout(handle as unknown as ReturnType<typeof setTimeout>)
      }
    }
    frameRef.current = null
    frameModeRef.current = null
    lastFrameRef.current = null
  }

  function startFrame(callback: (now: number) => void): void {
    if (disposedRef.current || frameRef.current !== null) return
    if (typeof requestAnimationFrame === 'function') {
      frameModeRef.current = 'raf'
      frameRef.current = requestAnimationFrame(callback)
    } else {
      frameModeRef.current = 'timeout'
      frameRef.current = setTimeout(
        () => callback(currentTimeMs()),
        16,
      ) as unknown as number
    }
  }

  function isCurrentLoad(token: number): boolean {
    return (
      !disposedRef.current &&
      token === loadTokenRef.current &&
      recordingRef.current !== null
    )
  }

  function handleRuntimeError(caught: unknown): void {
    if (disposedRef.current) return
    playingRef.current = false
    setPlaying(false)
    stopFrame()
    setError(formatRecordingError(caught))
  }

  function pauseInternal(): void {
    playingRef.current = false
    setPlaying(false)
    stopFrame()
    if (recordingRef.current) {
      latestTargetRef.current = modelTimeRef.current
      void processTargets()
    }
  }

  async function processTargets(): Promise<void> {
    if (disposedRef.current || workerBusyRef.current) return
    workerBusyRef.current = true
    try {
      while (!disposedRef.current) {
        const activeRecording = recordingRef.current
        const target = latestTargetRef.current
        if (!activeRecording || target === null) break
        latestTargetRef.current = null
        const token = loadTokenRef.current
        const timeMs = clampTime(activeRecording, target)
        let index: number
        try {
          index = await activeRecording.findSnapshotIndexAtTime(timeMs)
        } catch (caught) {
          if (isCurrentLoad(token)) handleRuntimeError(caught)
          break
        }
        if (!isCurrentLoad(token)) break
        // Пока читали каталог, пришёл более новый запрос — не тратим время на
        // декодирование устаревшего снимка.
        if (latestTargetRef.current !== null) continue
        const currentSnapshot = snapshotRef.current
        if (!currentSnapshot || currentSnapshot.index !== index) {
          let nextSnapshot: RecordingSnapshot
          try {
            nextSnapshot = await activeRecording.getSnapshot(index)
          } catch (caught) {
            if (isCurrentLoad(token)) handleRuntimeError(caught)
            break
          }
          if (!isCurrentLoad(token)) break
          if (latestTargetRef.current !== null) continue
          snapshotRef.current = nextSnapshot
          if (!disposedRef.current) setSnapshot(nextSnapshot)
        }
      }
    } finally {
      workerBusyRef.current = false
      if (
        !disposedRef.current &&
        latestTargetRef.current !== null &&
        recordingRef.current !== null
      ) {
        void processTargets()
      }
    }
  }

  function scheduleTarget(timeMs: number): void {
    latestTargetRef.current = timeMs
    void processTargets()
  }

  function tick(now: number): void {
    frameRef.current = null
    frameModeRef.current = null
    if (disposedRef.current || !playingRef.current) return
    const activeRecording = recordingRef.current
    if (!activeRecording) return
    const previous = lastFrameRef.current
    lastFrameRef.current = now
    if (previous !== null) {
      // Ограничение защищает от большого скачка после сна вкладки/кадра.
      const deltaMs = Math.min(250, Math.max(0, now - previous))
      if (deltaMs > 0) {
        const nextTime = Math.min(
          activeRecording.lastModelTimeMs,
          modelTimeRef.current + deltaMs * speedRef.current,
        )
        if (nextTime > modelTimeRef.current) {
          modelTimeRef.current = nextTime
          setModelTimeMs(nextTime)
          scheduleTarget(nextTime)
        }
        if (nextTime >= activeRecording.lastModelTimeMs) {
          playingRef.current = false
          setPlaying(false)
          stopFrame()
          return
        }
      }
    }
    startFrame(tick)
  }

  function startPlayback(): void {
    const activeRecording = recordingRef.current
    if (!activeRecording || snapshotRef.current === null) return
    if (modelTimeRef.current >= activeRecording.lastModelTimeMs) {
      modelTimeRef.current = activeRecording.firstModelTimeMs
      setModelTimeMs(activeRecording.firstModelTimeMs)
      lastFrameRef.current = null
      scheduleTarget(activeRecording.firstModelTimeMs)
    }
    playingRef.current = true
    setPlaying(true)
    lastFrameRef.current = null
    startFrame(tick)
  }

  function seekTo(timeMs: number): void {
    const activeRecording = recordingRef.current
    if (!activeRecording || !Number.isFinite(timeMs)) return
    stepTokenRef.current += 1
    const clamped = clampTime(activeRecording, timeMs)
    modelTimeRef.current = clamped
    setModelTimeMs(clamped)
    lastFrameRef.current = null
    scheduleTarget(clamped)
    if (playingRef.current && clamped >= activeRecording.lastModelTimeMs) {
      playingRef.current = false
      setPlaying(false)
      stopFrame()
    }
  }

  function stepSnapshot(direction: -1 | 1): void {
    const activeRecording = recordingRef.current
    const currentSnapshot = snapshotRef.current
    if (!activeRecording || !currentSnapshot) return
    const nextIndex = Math.min(
      activeRecording.snapshotCount - 1,
      Math.max(0, currentSnapshot.index + direction),
    )
    if (nextIndex === currentSnapshot.index) return
    const token = ++stepTokenRef.current
    const loadToken = loadTokenRef.current
    void (async () => {
      try {
        const nextSnapshot = await activeRecording.getSnapshot(nextIndex)
        if (
          disposedRef.current ||
          loadToken !== loadTokenRef.current ||
          token !== stepTokenRef.current
        ) {
          return
        }
        modelTimeRef.current = nextSnapshot.modelTimeMs
        setModelTimeMs(nextSnapshot.modelTimeMs)
        snapshotRef.current = nextSnapshot
        setSnapshot(nextSnapshot)
        lastFrameRef.current = null
        scheduleTarget(nextSnapshot.modelTimeMs)
      } catch (caught) {
        if (
          !disposedRef.current &&
          loadToken === loadTokenRef.current &&
          token === stepTokenRef.current
        ) {
          handleRuntimeError(caught)
        }
      }
    })()
  }

  async function open(source: { file: File } | { experiment: Experiment }): Promise<void> {
    const token = ++loadTokenRef.current
    downloadRef.current?.abort()
    const name = 'file' in source ? source.file.name : `${source.experiment.id}.crowdrec`
    stepTokenRef.current += 1
    playingRef.current = false
    setPlaying(false)
    stopFrame()
    latestTargetRef.current = null
    recordingRef.current = null
    snapshotRef.current = null
    modelTimeRef.current = 0
    speedRef.current = 1
    if (!disposedRef.current) {
      setStatus('loading')
      setError(null)
      setFileName(name || 'запись.crowdrec')
      setExperimentId('file' in source ? null : source.experiment.id)
      setRecording(null)
      setSnapshot(null)
      setModelTimeMs(0)
      setSelectedAgentId(null)
      setSpeedState(1)
    }
    try {
      let input: File | ArrayBuffer
      if ('experiment' in source) {
        downloadRef.current = new AbortController()
        input = await fetchExperiment(name, downloadRef.current.signal)
        if (disposedRef.current || token !== loadTokenRef.current) return
      } else {
        input = source.file
      }
      const nextRecording = await readCrowdrec(input)
      if (disposedRef.current || token !== loadTokenRef.current) return
      const initial = await nextRecording.getSnapshotAtTime(
        'experiment' in source
          ? experimentStart(nextRecording, source.experiment)
          : nextRecording.firstModelTimeMs,
      )
      if (disposedRef.current || token !== loadTokenRef.current) return
      recordingRef.current = nextRecording
      snapshotRef.current = initial
      modelTimeRef.current = initial.modelTimeMs
      setRecording(nextRecording)
      setSnapshot(initial)
      setModelTimeMs(initial.modelTimeMs)
      setStatus('ready')
    } catch (caught) {
      if (disposedRef.current || token !== loadTokenRef.current) return
      recordingRef.current = null
      snapshotRef.current = null
      setRecording(null)
      setSnapshot(null)
      setStatus('error')
      setExperimentId(null)
      setError(formatRecordingError(caught))
    }
  }

  function close(): void {
    loadTokenRef.current += 1
    downloadRef.current?.abort()
    stepTokenRef.current += 1
    playingRef.current = false
    stopFrame()
    latestTargetRef.current = null
    recordingRef.current = null
    snapshotRef.current = null
    modelTimeRef.current = 0
    speedRef.current = 1
    if (!disposedRef.current) {
      setStatus('empty')
      setError(null)
      setFileName(null)
      setExperimentId(null)
      setRecording(null)
      setSnapshot(null)
      setModelTimeMs(0)
      setPlaying(false)
      setSpeedState(1)
      setSelectedAgentId(null)
    }
  }

  function setSpeed(nextSpeed: number): void {
    if (!isSimulationSpeed(nextSpeed)) return
    speedRef.current = nextSpeed
    setSpeedState(nextSpeed)
  }

  function selectAgent(agentId: string | null): void {
    const activeRecording = recordingRef.current
    if (!activeRecording) {
      setSelectedAgentId(null)
      return
    }
    if (
      agentId !== null &&
      !activeRecording.agents.some((agent) => agent.agentId === agentId)
    ) {
      return
    }
    setSelectedAgentId(agentId)
  }

  useEffect(() => {
    disposedRef.current = false
    return () => {
      disposedRef.current = true
      downloadRef.current?.abort()
      loadTokenRef.current += 1
      stepTokenRef.current += 1
      playingRef.current = false
      stopFrame()
      latestTargetRef.current = null
      recordingRef.current = null
      snapshotRef.current = null
    }
  }, [])

  const selectedAgent = useMemo(() => {
    if (!recording || !snapshot || selectedAgentId === null) return null
    try {
      return getRecordingSelectedAgent(snapshot, recording.agents, selectedAgentId)
    } catch {
      return null
    }
  }, [recording, snapshot, selectedAgentId])

  const elapsedMs =
    recording && snapshot
      ? Math.max(0, modelTimeMs - recording.firstModelTimeMs)
      : 0
  const durationMs =
    recording && snapshot
      ? Math.max(0, recording.lastModelTimeMs - recording.firstModelTimeMs)
      : 0

  return {
    status,
    error,
    fileName,
    experimentId,
    recording,
    snapshot,
    modelTimeMs,
    elapsedMs,
    durationMs,
    playing,
    speed,
    selectedAgentId,
    selectedAgent,
    openFile: file => open({ file }),
    openExperiment: experiment => open({ experiment }),
    close,
    play: startPlayback,
    pause: pauseInternal,
    togglePlay: () => {
      if (playingRef.current) pauseInternal()
      else startPlayback()
    },
    setSpeed,
    seek: seekTo,
    stepSnapshot,
    selectAgent,
  }
}
