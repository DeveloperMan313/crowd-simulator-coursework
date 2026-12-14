import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { cn } from '@/lib/utils'
import { NameSchema } from '@/models/common'
import { VirtualRoomSchema } from '@/models/map'
import { visibleGridStepMeters, type MapEditorController } from '@/features/map-editor'
import type { MapDocumentsController } from './use-map-documents'
import type { useMapFlowField } from './use-map-flow-field'

interface MapEditorPanelProps {
  editor: MapEditorController
  documents: MapDocumentsController
  inactive?: boolean
  flowField: Pick<ReturnType<typeof useMapFlowField>, 'checked' | 'unavailableReason' | 'setChecked'>
}

interface PointFieldErrors {
  name?: string
  capacity?: string
  throughput?: string
}

function formatGridMeters(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(3)))
}

const inputClass =
  'h-8 w-full min-w-0 rounded-md border border-input bg-background px-2 text-xs text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-50'
const checkboxClass = 'size-3.5 accent-[var(--primary)]'

function parseNumberInput(value: string): number {
  if (value.trim() === '') return Number.NaN
  return Number(value)
}

function PanelSection({
  title,
  children,
}: {
  title: string
  children: ReactNode
}) {
  return (
    <section className="space-y-2 border-t pt-3 first:border-t-0 first:pt-0">
      <h2 className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
        {title}
      </h2>
      {children}
    </section>
  )
}

function Field({
  label,
  children,
  className,
}: {
  label: string
  children: ReactNode
  className?: string
}) {
  return (
    <label className={cn('grid min-w-0 gap-1 text-[11px] text-muted-foreground', className)}>
      <span>{label}</span>
      {children}
    </label>
  )
}

export function MapEditorPanel({
  editor,
  documents,
  inactive = false,
  flowField,
}: MapEditorPanelProps) {
  const flowFieldHintId = useId()
  const map = editor.map
  const selection = editor.selection
  const selectedPoint =
    selection?.kind === 'point'
      ? map?.points.find((point) => point.id === selection.pointId) ?? null
      : null
  const selectedObstacle =
    selection?.kind === 'obstacle'
      ? map?.obstacles.find((obstacle) => obstacle.id === selection.obstacleId) ?? null
      : null
  const selectedVertexIndex =
    selection?.kind === 'obstacle' ? selection.vertexIndex : null
  const selectedVertex =
    selectedObstacle && selectedVertexIndex !== null
      ? selectedObstacle.vertices[selectedVertexIndex] ?? null
      : null

  const [createName, setCreateName] = useState('Новая карта')
  const [createWidth, setCreateWidth] = useState('100')
  const [createHeight, setCreateHeight] = useState('100')
  const [selectedStoredId, setSelectedStoredId] = useState('')
  const [pointName, setPointName] = useState('')
  const [gridStepInput, setGridStepInput] = useState(String(editor.gridStepMeters))
  const fileInputRef = useRef<HTMLInputElement>(null)

  const [mapName, setMapName] = useState('')
  const [boundsX, setBoundsX] = useState('0')
  const [boundsY, setBoundsY] = useState('0')
  const [boundsWidth, setBoundsWidth] = useState('')
  const [boundsHeight, setBoundsHeight] = useState('')

  const [pointEditName, setPointEditName] = useState('')
  const [pointCapacity, setPointCapacity] = useState('')
  const [pointThroughput, setPointThroughput] = useState('')

  const [obstacleEditName, setObstacleEditName] = useState('')
  const [vertexX, setVertexX] = useState('')
  const [vertexY, setVertexY] = useState('')
  const [pointErrors, setPointErrors] = useState<PointFieldErrors>({})

  const mapId = map?.id ?? null
  const mapNameValue = map?.name ?? ''
  const boundsXValue = map?.bounds.x ?? 0
  const boundsYValue = map?.bounds.y ?? 0
  const boundsWidthValue = map?.bounds.width ?? 0
  const boundsHeightValue = map?.bounds.height ?? 0

  useEffect(() => {
    setMapName(mapNameValue)
    setBoundsX(String(boundsXValue))
    setBoundsY(String(boundsYValue))
    setBoundsWidth(String(boundsWidthValue))
    setBoundsHeight(String(boundsHeightValue))
  }, [mapId, mapNameValue, boundsXValue, boundsYValue, boundsWidthValue, boundsHeightValue])

  useEffect(() => {
    setGridStepInput(String(editor.gridStepMeters))
  }, [editor.gridStepMeters])

  const pointId = selectedPoint?.id ?? null
  useEffect(() => {
    setPointErrors({})
  }, [pointId])
  const pointNameValue = selectedPoint?.name ?? ''
  const pointCapacityValue = selectedPoint?.room.capacity ?? 0
  const pointThroughputValue = selectedPoint?.room.throughput ?? 0
  useEffect(() => {
    if (!selectedPoint) return
    setPointEditName(pointNameValue)
    setPointCapacity(String(pointCapacityValue))
    setPointThroughput(String(pointThroughputValue))
  }, [pointId, pointNameValue, pointCapacityValue, pointThroughputValue])

  const obstacleId = selectedObstacle?.id ?? null
  const obstacleNameValue = selectedObstacle?.name ?? ''
  useEffect(() => {
    if (!selectedObstacle) return
    setObstacleEditName(obstacleNameValue)
  }, [obstacleId, obstacleNameValue])

  const vertexKey =
    selectedObstacle && selectedVertexIndex !== null
      ? `${selectedObstacle.id}:${selectedVertexIndex}`
      : null
  const vertexXValue = selectedVertex?.x ?? 0
  const vertexYValue = selectedVertex?.y ?? 0
  useEffect(() => {
    if (!selectedVertex) return
    setVertexX(String(vertexXValue))
    setVertexY(String(vertexYValue))
  }, [vertexKey, vertexXValue, vertexYValue])

  const storedMaps = documents.storedMaps
  const effectiveStoredId = storedMaps.some((item) => item.id === selectedStoredId)
    ? selectedStoredId
    : storedMaps[0]?.id ?? ''
  const validation = editor.validation
  const diagnostics = validation?.diagnostics ?? []
  const visibleGridStep = visibleGridStepMeters(
    editor.gridStepMeters,
    editor.viewZoom,
  )
  const gridMultiplier = visibleGridStep / editor.gridStepMeters

  const handleCreate = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    documents.createMap({
      name: createName,
      width: parseNumberInput(createWidth),
      height: parseNumberInput(createHeight),
    })
  }

  const handleOpenStored = (): void => {
    const target = storedMaps.find((item) => item.id === effectiveStoredId)
    if (target) documents.openStoredMap(target)
  }

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (file) void documents.importMapFile(file)
  }

  const handleMapProperties = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    editor.updateMapProperties({
      name: mapName,
      bounds: {
        x: parseNumberInput(boundsX),
        y: parseNumberInput(boundsY),
        width: parseNumberInput(boundsWidth),
        height: parseNumberInput(boundsHeight),
      },
    })
  }

  const handlePointApply = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    if (!selectedPoint) return
    const nameResult = NameSchema.safeParse(pointEditName)
    const capacity = parseNumberInput(pointCapacity)
    const throughput = parseNumberInput(pointThroughput)
    const roomResult = VirtualRoomSchema.safeParse({ capacity, throughput })
    const errors: PointFieldErrors = {}
    if (!nameResult.success) {
      errors.name = nameResult.error.issues[0]?.message ?? 'Некорректное имя точки'
    }
    if (!roomResult.success) {
      for (const issue of roomResult.error.issues) {
        const field = issue.path[0]
        if (field === 'capacity') {
          errors.capacity ??= issue.message
        } else if (field === 'throughput') {
          errors.throughput ??= issue.message
        } else {
          errors.capacity ??= issue.message
        }
      }
    }
    setPointErrors(errors)
    if (Object.keys(errors).length > 0) {
      // Сообщаем редактору о невалидном поле, чтобы причина осталась в общей
      // диагностике, но не применяем частично валидные поля формы.
      if (errors.name) {
        editor.updatePointName(selectedPoint.id, pointEditName)
      }
      if (errors.capacity || errors.throughput) {
        editor.updatePointRoom(selectedPoint.id, { capacity, throughput })
      }
      return
    }

    const parsedName = nameResult.success ? nameResult.data : pointEditName
    if (parsedName !== selectedPoint.name) {
      editor.updatePointName(selectedPoint.id, parsedName)
    }
    const parsedRoom = roomResult.success
      ? roomResult.data
      : { capacity, throughput }
    if (
      parsedRoom.capacity !== selectedPoint.room.capacity ||
      parsedRoom.throughput !== selectedPoint.room.throughput
    ) {
      editor.updatePointRoom(selectedPoint.id, parsedRoom)
    }
  }

  const handleObstacleNameApply = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    if (!selectedObstacle) return
    editor.updateObstacleName(selectedObstacle.id, obstacleEditName)
  }

  const handleVertexApply = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    if (!selectedObstacle || selectedVertexIndex === null) return
    editor.moveVertexTo(selectedObstacle.id, selectedVertexIndex, {
      x: parseNumberInput(vertexX),
      y: parseNumberInput(vertexY),
    })
  }

  const handleAddVertex = (): void => {
    if (!selectedObstacle) return
    const insertIndex =
      selectedVertexIndex !== null
        ? selectedVertexIndex + 1
        : selectedObstacle.vertices.length
    const base =
      selectedObstacle.vertices[selectedVertexIndex ?? selectedObstacle.vertices.length - 1] ??
      { x: 0, y: 0 }
    if (
      editor.insertObstacleVertex(selectedObstacle.id, insertIndex, {
        x: base.x + editor.gridStepMeters,
        y: base.y,
      })
    ) {
      editor.selectVertex(selectedObstacle.id, insertIndex)
    }
  }

  const handleGridStepChange = (value: string): void => {
    setGridStepInput(value)
    const parsed = parseNumberInput(value)
    if (Number.isFinite(parsed) && parsed > 0) {
      editor.setGridStep(parsed)
    }
  }

  const mode = editor.mode
  const draft = editor.obstacleDraft
  const pointTool = editor.pointTool
  return (
    <aside
      aria-label="Инструменты карты"
      inert={inactive || undefined}
      aria-hidden={inactive || undefined}
      className="flex max-h-[42vh] w-full shrink-0 flex-col overflow-y-auto border-b bg-card p-3 text-xs md:max-h-none md:h-full md:w-[21rem] md:min-w-[21rem] md:border-r md:border-b-0"
    >
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h1 className="text-lg leading-tight font-semibold tracking-tight">Карты</h1>
          <p className="truncate text-[11px] text-muted-foreground">
            {map ? `${map.name} · ${map.id}` : 'Карта не открыта'}
          </p>
        </div>
        <div data-testid="map-status">
          {!map ? (
            <Badge variant="outline">Нет карты</Badge>
          ) : documents.hasUnsavedChanges ? (
            <Badge variant="destructive">Не сохранено</Badge>
          ) : (
            <Badge variant="secondary">Сохранено</Badge>
          )}
        </div>
      </div>

      <fieldset
        disabled={documents.busy}
        className="m-0 min-w-0 space-y-3 border-0 p-0"
      >
        <PanelSection title="Документ карты">
          <div className="grid grid-cols-2 gap-1.5">
            <Button
              type="button"
              size="xs"
              onClick={() => void documents.saveCurrentMap()}
              disabled={
                !map ||
                documents.busy ||
                (validation ? !validation.valid : false)
              }
              title="Сохранить карту в IndexedDB"
            >
              Сохранить
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => documents.downloadCurrentMap()}
              disabled={
                !map ||
                documents.busy ||
                (validation ? !validation.valid : false)
              }
              title={
                validation && !validation.valid
                  ? 'Карта невалидна: исправьте ошибки проверки'
                  : 'Скачать версионированный JSON карты'
              }
            >
              Скачать JSON
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-testid="map-import-button"
              onClick={() => fileInputRef.current?.click()}
              disabled={documents.busy}
            >
              Импорт JSON
            </Button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              aria-label="Файл JSON карты"
              className="sr-only"
              onChange={handleFileChange}
            />
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => void documents.refreshMaps()}
              disabled={documents.loadingMaps || documents.busy}
            >
              Обновить список
            </Button>
          </div>
          {map && validation && !validation.valid && (
            <p
              data-testid="documents-block-reason"
              role="alert"
              className="rounded-md border border-destructive/40 bg-destructive/10 p-2 text-[11px] text-destructive"
            >
              Сохранение и скачивание JSON недоступны: {diagnostics[0]?.code ?? 'ошибка проверки'}
              {diagnostics[0]?.message ? ` — ${diagnostics[0].message}` : ''}
              {diagnostics.length > 1
                ? ` (ещё ошибок: ${diagnostics.length - 1}, полный список в разделе «Диагностика»)`
                : ''}
            </p>
          )}

          <div className="flex items-end gap-1.5">
            <Field label="Сохранённые карты" className="min-w-0 flex-1">
              <select
                aria-label="Сохранённые карты"
                className={inputClass}
                value={effectiveStoredId}
                onChange={(event) => setSelectedStoredId(event.target.value)}
                disabled={storedMaps.length === 0 || documents.loadingMaps}
              >
                {storedMaps.length === 0 ? (
                  <option value="">Нет сохранённых карт</option>
                ) : (
                  storedMaps.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name} · {item.id}
                    </option>
                  ))
                )}
              </select>
            </Field>
            <Button
              type="button"
              size="xs"
              variant="secondary"
              data-testid="map-open-button"
              onClick={handleOpenStored}
              disabled={!effectiveStoredId || documents.busy}
            >
              Открыть
            </Button>
          </div>

          <form className="space-y-2 rounded-md border border-dashed p-2" onSubmit={handleCreate}>
            <div className="text-[11px] font-medium text-foreground">Новая карта</div>
            <Field label="Название">
              <input
                aria-label="Название новой карты"
                className={inputClass}
                value={createName}
                onChange={(event) => setCreateName(event.target.value)}
              />
            </Field>
            <div className="grid grid-cols-2 gap-1.5">
              <Field label="Ширина, м">
                <input
                  aria-label="Ширина новой карты"
                  className={inputClass}
                  type="number"
                  min="0"
                  step="any"
                  value={createWidth}
                  onChange={(event) => setCreateWidth(event.target.value)}
                />
              </Field>
              <Field label="Высота, м">
                <input
                  aria-label="Высота новой карты"
                  className={inputClass}
                  type="number"
                  min="0"
                  step="any"
                  value={createHeight}
                  onChange={(event) => setCreateHeight(event.target.value)}
                />
              </Field>
            </div>
            <Button
              type="submit"
              size="xs"
              variant="secondary"
              data-testid="map-create-button"
              disabled={documents.busy}
            >
              Создать карту
            </Button>
          </form>
        </PanelSection>

        <PanelSection title="Инструменты">
          <div className="grid grid-cols-2 gap-1.5">
            <Button
              type="button"
              size="xs"
              variant={mode === 'select' ? 'default' : 'outline'}
              aria-pressed={mode === 'select'}
              onClick={() => {
                if (mode === 'create-obstacle') editor.cancelObstacleDraft()
                else if (mode === 'create-point') editor.cancelPointTool()
              }}
            >
              Выбор
            </Button>
            <Button
              type="button"
              size="xs"
              variant={mode === 'create-obstacle' ? 'default' : 'outline'}
              aria-pressed={mode === 'create-obstacle'}
              onClick={() => editor.startObstacleTool()}
              disabled={!map}
            >
              Новое препятствие
            </Button>
          </div>

          <label className="flex items-center gap-2 text-[11px] text-foreground">
            <input
              type="checkbox"
              className={checkboxClass}
              aria-label="Замкнутое препятствие"
              checked={editor.obstacleClosedSetting}
              onChange={(event) => editor.setObstacleClosedSetting(event.target.checked)}
            />
            Замкнутое
            {draft && (
              <span className="ml-auto text-muted-foreground" data-testid="draft-type">
                Черновик: {draft.closed ? 'замкнутый' : 'открытая стена'}
              </span>
            )}
          </label>

          <div className="flex items-end gap-1.5">
            <Field label="Точка" className="min-w-0 flex-1">
              <input
                aria-label="Название точки"
                className={inputClass}
                placeholder="Название точки"
                value={pointName}
                onChange={(event) => setPointName(event.target.value)}
              />
            </Field>
            <Button
              type="button"
              size="xs"
              variant={mode === 'create-point' ? 'default' : 'outline'}
              aria-pressed={mode === 'create-point'}
              onClick={() => editor.startPointTool(pointName)}
              disabled={!map}
            >
              Новая точка
            </Button>
          </div>
          {mode === 'create-point' && pointTool && (
            <p className="text-[11px] text-muted-foreground">
              ЛКМ — поставить «{pointTool.name}», Esc — отмена. Точка вне препятствий.
            </p>
          )}
          {mode === 'create-obstacle' && (
            <p className="text-[11px] text-muted-foreground">
              ЛКМ — вершина, ПКМ — убрать последнюю/отменить, Enter или двойной клик —
              завершить, Esc — отмена. Shift — без привязки.
            </p>
          )}
        </PanelSection>

        <PanelSection title="Сетка и привязка">
          <div className="flex items-center gap-2">
            <label className="flex flex-1 items-center gap-2 text-[11px] text-foreground">
              <input
                type="checkbox"
                className={checkboxClass}
                aria-label="Привязка к сетке"
                checked={editor.snapToGrid}
                onChange={(event) => editor.setSnapToGrid(event.target.checked)}
              />
              Привязка к сетке
            </label>
            <Field label="Шаг, м" className="w-20">
              <input
                aria-label="Шаг сетки"
                className={inputClass}
                type="number"
                min="0.01"
                step="any"
                value={gridStepInput}
                onChange={(event) => handleGridStepChange(event.target.value)}
                onBlur={() => setGridStepInput(String(editor.gridStepMeters))}
              />
            </Field>
          </div>
          <p
            data-testid="grid-info"
            className="text-[11px] text-muted-foreground"
          >
            Сетка: линии через {formatGridMeters(visibleGridStep)} м
            {gridMultiplier > 1.000001
              ? ` (шаг ${formatGridMeters(editor.gridStepMeters)} м × ${formatGridMeters(gridMultiplier)})`
              : ''}{' '}
            от начала ({formatGridMeters(map?.bounds.x ?? 0)};{' '}
            {formatGridMeters(map?.bounds.y ?? 0)}) м. Линии совпадают с узлами привязки.
          </p>
          <p className="text-[11px] text-muted-foreground">
            Shift временно отключает привязку, не меняя флажок. Длины — в метрах.
          </p>
        </PanelSection>

        <PanelSection title="История">
          <div className="grid grid-cols-2 gap-1.5">
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => editor.undo()}
              disabled={!editor.canUndo}
            >
              Отменить
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => editor.redo()}
              disabled={!editor.canRedo}
            >
              Повторить
            </Button>
          </div>
        </PanelSection>

        {map && (
          <PanelSection title="Параметры карты">
            <div
              className="flex items-center justify-between text-[11px] text-muted-foreground"
              data-testid="map-stats"
            >
              <span>
                {map.obstacles.length} препр. · {map.points.length} точек
              </span>
              <span>
                {map.bounds.width.toFixed(2)} × {map.bounds.height.toFixed(2)} м
              </span>
            </div>
            <form className="space-y-1.5" onSubmit={handleMapProperties}>
              <Field label="Имя карты">
                <input
                  aria-label="Имя карты"
                  className={inputClass}
                  value={mapName}
                  onChange={(event) => setMapName(event.target.value)}
                />
              </Field>
              <div className="grid grid-cols-4 gap-1">
                <Field label="X">
                  <input
                    aria-label="Граница X"
                    className={inputClass}
                    type="number"
                    step="any"
                    value={boundsX}
                    onChange={(event) => setBoundsX(event.target.value)}
                  />
                </Field>
                <Field label="Y">
                  <input
                    aria-label="Граница Y"
                    className={inputClass}
                    type="number"
                    step="any"
                    value={boundsY}
                    onChange={(event) => setBoundsY(event.target.value)}
                  />
                </Field>
                <Field label="Ш">
                  <input
                    aria-label="Ширина карты"
                    className={inputClass}
                    type="number"
                    min="0"
                    step="any"
                    value={boundsWidth}
                    onChange={(event) => setBoundsWidth(event.target.value)}
                  />
                </Field>
                <Field label="В">
                  <input
                    aria-label="Высота карты"
                    className={inputClass}
                    type="number"
                    min="0"
                    step="any"
                    value={boundsHeight}
                    onChange={(event) => setBoundsHeight(event.target.value)}
                  />
                </Field>
              </div>
              <Button type="submit" size="xs" variant="outline" disabled={documents.busy}>
                Применить размеры
              </Button>
            </form>
          </PanelSection>
        )}

        <PanelSection title="Выбор и правка">
          {!selection && (
            <p className="text-[11px] text-muted-foreground">
              ЛКМ — выбрать объект или вершину; перетаскивание — перенос; Delete — удалить.
            </p>
          )}

          {selectedPoint && (
            <form className="space-y-1.5" noValidate onSubmit={handlePointApply}>
              <div className="text-[11px] text-muted-foreground" data-testid="selection-info">
                Точка «{selectedPoint.name}» · {selectedPoint.position.x.toFixed(2)};{' '}
                {selectedPoint.position.y.toFixed(2)} м
              </div>
              <Field label="Название">
                <input
                  aria-label="Название выбранной точки"
                  aria-invalid={pointErrors.name ? true : undefined}
                  className={inputClass}
                  value={pointEditName}
                  onChange={(event) => {
                    setPointEditName(event.target.value)
                    if (pointErrors.name) {
                      setPointErrors((previous) => ({ ...previous, name: undefined }))
                    }
                  }}
                />
              </Field>
              {pointErrors.name && (
                <p
                  role="alert"
                  data-testid="point-name-error"
                  className="text-[11px] text-destructive"
                >
                  {pointErrors.name}
                </p>
              )}
              <div className="grid grid-cols-2 gap-1.5">
                <Field label="Вместимость, чел.">
                  <input
                    aria-label="Вместимость помещения"
                    aria-invalid={pointErrors.capacity ? true : undefined}
                    className={inputClass}
                    type="number"
                    min="1"
                    step="1"
                    value={pointCapacity}
                    onChange={(event) => {
                      setPointCapacity(event.target.value)
                      if (pointErrors.capacity) {
                        setPointErrors((previous) => ({
                          ...previous,
                          capacity: undefined,
                        }))
                      }
                    }}
                  />
                </Field>
                <Field label="Пропускная, чел/с">
                  <input
                    aria-label="Пропускная способность помещения"
                    aria-invalid={pointErrors.throughput ? true : undefined}
                    className={inputClass}
                    type="number"
                    min="0"
                    step="any"
                    value={pointThroughput}
                    onChange={(event) => {
                      setPointThroughput(event.target.value)
                      if (pointErrors.throughput) {
                        setPointErrors((previous) => ({
                          ...previous,
                          throughput: undefined,
                        }))
                      }
                    }}
                  />
                </Field>
              </div>
              {(pointErrors.capacity || pointErrors.throughput) && (
                <div
                  role="alert"
                  data-testid="point-room-errors"
                  className="space-y-0.5 text-[11px] text-destructive"
                >
                  {pointErrors.capacity && <p>{pointErrors.capacity}</p>}
                  {pointErrors.throughput && <p>{pointErrors.throughput}</p>}
                </div>
              )}
              <label className="flex items-center gap-2 text-[11px] text-foreground">
                <input
                  type="checkbox"
                  className={cn(checkboxClass, 'disabled:cursor-not-allowed disabled:opacity-50')}
                  aria-describedby={flowField.unavailableReason ? flowFieldHintId : undefined}
                  disabled={flowField.unavailableReason !== null}
                  checked={flowField.unavailableReason === null && flowField.checked}
                  onChange={(event) => flowField.setChecked(event.target.checked)}
                />
                Поле потоков
              </label>
              {flowField.unavailableReason && (
                <p id={flowFieldHintId} className="text-[11px] text-muted-foreground">
                  {flowField.unavailableReason}
                </p>
              )}
              <div className="grid grid-cols-2 gap-1.5">
                <Button type="submit" size="xs" variant="secondary">
                  Применить
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="destructive"
                  onClick={() => editor.deletePoint(selectedPoint.id)}
                >
                  Удалить точку
                </Button>
              </div>
            </form>
          )}

          {selectedObstacle && (
            <div className="space-y-1.5" data-testid="selection-info">
              <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                <span>
                  {selectedObstacle.closed ? 'Замкнутое препятствие' : 'Открытая стена'} ·{' '}
                  {selectedObstacle.vertices.length} вершин
                </span>
                <span data-testid="selection-length">
                  {editor.selectionMeasurement
                    ? `${editor.selectionMeasurement.lengthMeters.toFixed(2)} м`
                    : ''}
                </span>
              </div>
              <form className="flex items-end gap-1.5" onSubmit={handleObstacleNameApply}>
                <Field label="Название" className="min-w-0 flex-1">
                  <input
                    aria-label="Название выбранного препятствия"
                    className={inputClass}
                    value={obstacleEditName}
                    onChange={(event) => setObstacleEditName(event.target.value)}
                  />
                </Field>
                <Button type="submit" size="xs" variant="secondary">
                  Применить
                </Button>
              </form>
              <div className="flex flex-wrap items-center gap-1">
                <span className="text-[11px] text-muted-foreground">Вершины:</span>
                {selectedObstacle.vertices.map((_, index) => (
                  <Button
                    key={index}
                    type="button"
                    size="xs"
                    variant={selectedVertexIndex === index ? 'default' : 'outline'}
                    className="h-6 min-w-6 px-1.5"
                    aria-label={`Вершина ${index + 1}`}
                    onClick={() => editor.selectVertex(selectedObstacle.id, index)}
                  >
                    {index + 1}
                  </Button>
                ))}
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={handleAddVertex}
                >
                  + вершина
                </Button>
              </div>
              {selectedVertex && selectedVertexIndex !== null && (
                <form className="space-y-1.5" onSubmit={handleVertexApply}>
                  <div className="grid grid-cols-2 gap-1.5">
                    <Field label="X вершины, м">
                      <input
                        aria-label="Координата X вершины"
                        className={inputClass}
                        type="number"
                        step="any"
                        value={vertexX}
                        onChange={(event) => setVertexX(event.target.value)}
                      />
                    </Field>
                    <Field label="Y вершины, м">
                      <input
                        aria-label="Координата Y вершины"
                        className={inputClass}
                        type="number"
                        step="any"
                        value={vertexY}
                        onChange={(event) => setVertexY(event.target.value)}
                      />
                    </Field>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <Button type="submit" size="xs" variant="secondary">
                      Переместить вершину
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="destructive"
                      onClick={() =>
                        editor.deleteObstacleVertex(
                          selectedObstacle.id,
                          selectedVertexIndex,
                        )
                      }
                    >
                      Удалить вершину
                    </Button>
                  </div>
                </form>
              )}
              <Button
                type="button"
                size="xs"
                variant="destructive"
                onClick={() => editor.deleteObstacle(selectedObstacle.id)}
              >
                Удалить препятствие
              </Button>
            </div>
          )}
        </PanelSection>

        <PanelSection title="Диагностика">
          {editor.issue && (
            <div
              role="alert"
              data-testid="editor-issue"
              className="rounded-md border border-destructive/40 bg-destructive/10 p-2 text-[11px] text-destructive"
            >
              <span className="font-medium">{editor.issue.code}:</span> {editor.issue.message}
            </div>
          )}
          {!map && (
            <p className="text-[11px] text-muted-foreground">
              Создайте карту или откройте сохранённую/JSON, чтобы начать редактирование.
            </p>
          )}
          {map && validation && (
            <div className="space-y-1" data-testid="map-validation">
              {validation.valid ? (
                <p className="text-[11px] text-muted-foreground">Ошибок проверки нет.</p>
              ) : (
                <ul className="max-h-36 space-y-1 overflow-y-auto text-[11px] text-destructive">
                  {diagnostics.map((diagnostic, index) => (
                    <li key={`${diagnostic.code}-${diagnostic.field ?? ''}-${index}`}>
                      <span className="font-medium">{diagnostic.code}</span>
                      {diagnostic.field ? ` (${diagnostic.field})` : ''}:{' '}
                      {diagnostic.message}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {documents.storageDiagnostics.length > 0 && (
            <ul className="max-h-28 space-y-1 overflow-y-auto text-[11px] text-destructive">
              {documents.storageDiagnostics.map((diagnostic, index) => (
                <li key={`${diagnostic.table}-${diagnostic.recordId ?? index}`}>
                  {diagnostic.message}
                </li>
              ))}
            </ul>
          )}
        </PanelSection>

        {documents.notice && (
          <div
            role={documents.notice.tone === 'error' ? 'alert' : 'status'}
            data-testid="map-notice"
            className={cn(
              'rounded-md border p-2 text-[11px]',
              documents.notice.tone === 'error' &&
                'border-destructive/40 bg-destructive/10 text-destructive',
              documents.notice.tone === 'warning' &&
                'border-[var(--canvas-point)]/40 bg-[var(--canvas-point)]/10 text-foreground',
              (documents.notice.tone === 'success' || documents.notice.tone === 'info') &&
                'border-border bg-muted/50 text-foreground',
            )}
          >
            <div className="flex items-start justify-between gap-2">
              <span>{documents.notice.message}</span>
              <button
                type="button"
                className="text-muted-foreground hover:text-foreground"
                aria-label="Скрыть сообщение"
                onClick={documents.dismissNotice}
              >
                ×
              </button>
            </div>
            {documents.notice.issues && documents.notice.issues.length > 0 && (
              <ul className="mt-1 list-disc space-y-0.5 pl-4">
                {documents.notice.issues.map((issue, index) => (
                  <li key={`${issue.path}-${index}`}>
                    {issue.path ? `${issue.path}: ` : ''}
                    {issue.message}
                  </li>
                ))}
              </ul>
            )}
            {documents.notice.diagnostics &&
              documents.notice.diagnostics.length > 0 && (
                <ul className="mt-1 list-disc space-y-0.5 pl-4">
                  {documents.notice.diagnostics.map((diagnostic, index) => (
                    <li key={`${diagnostic.code}-${index}`}>{diagnostic.message}</li>
                  ))}
                </ul>
              )}
            {documents.notice.details && documents.notice.details.length > 0 && (
              <ul className="mt-1 list-disc space-y-0.5 pl-4">
                {documents.notice.details.map((detail, index) => (
                  <li key={`${index}-${detail}`}>{detail}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </fieldset>

      <Separator className="my-3" />
      <p className="text-[10px] leading-relaxed text-muted-foreground">
        WASD/стрелки — камера; колесо — масштаб; Space+ЛКМ или СКМ — панорама. ПКМ в
        черновике препятствия: убрать вершину или отменить на пустом. Ctrl+Z / Ctrl+Y —
        история.
      </p>
    </aside>
  )
}
