import { useEffect, useState } from 'react'
import {
  ZoneConfirmDialog,
  ZoneRectLayer,
  ZonesPanel,
} from '@/features/simulation-zones'
import { SimulationCanvasHost } from './simulation-canvas-host'
import {
  SimulationImportConflictDialog,
  SimulationResetDialog,
} from './simulation-dialogs'
import { SimulationPanel } from './simulation-panel'
import {
  formatPercent,
  RUN_STATUS_LABELS,
} from './simulation-presentation'
import { SimulationRouteGuard } from './simulation-route-guard'
import {
  useSimulationWorkspace,
  type UseSimulationWorkspaceOptions,
} from './use-simulation-workspace'

export interface SimulationWorkspaceProps extends UseSimulationWorkspaceOptions {
  readonly withRouteGuard?: boolean
}

export function SimulationWorkspace({
  repository,
  createController,
  withRouteGuard = false,
}: SimulationWorkspaceProps) {
  const workspace = useSimulationWorkspace({
    ...(repository !== undefined ? { repository } : {}),
    ...(createController !== undefined ? { createController } : {}),
  })
  const [routeBlocked, setRouteBlocked] = useState(false)
  const [showPausedSnapshot, setShowPausedSnapshot] = useState(false)
  const hasDialog = Boolean(
    routeBlocked ||
      workspace.resetDialogOpen ||
      workspace.pendingConflict ||
      workspace.pendingZoneAction,
  )
  const statusLabel = RUN_STATUS_LABELS[workspace.status]
  const pausedSnapshotVisible =
    showPausedSnapshot &&
    workspace.status === 'paused' &&
    workspace.activeSession !== null &&
    !workspace.activeSession.renderEnabled
  const zonesEditable =
    workspace.zonesPhase === 'setup' || workspace.zonesPhase === 'paused'
  const recordingExportAvailable =
    workspace.activeSession !== null &&
    (workspace.status === 'paused' || workspace.status === 'completed')

  useEffect(() => {
    if (workspace.status !== 'paused') setShowPausedSnapshot(false)
  }, [workspace.status])

  useEffect(() => {
    if (!workspace.activeSession) setShowPausedSnapshot(false)
  }, [workspace.activeSession])

  return (
    <div className="flex h-[calc(100dvh-3.5625rem)] min-h-[32rem] w-full">
      <div
        data-testid="simulation-background"
        aria-hidden={hasDialog ? true : undefined}
        inert={hasDialog ? true : undefined}
        className="flex min-h-0 min-w-0 flex-1 flex-col md:flex-row"
      >
        <SimulationPanel
          workspace={workspace}
          pausedSnapshotVisible={pausedSnapshotVisible}
          onTogglePausedSnapshot={() =>
            setShowPausedSnapshot((visible) => !visible)
          }
        />
        <ZonesPanel
          phase={workspace.zonesPhase}
          zones={workspace.zones}
          summaries={workspace.zoneSummaries}
          selectedZoneId={workspace.selectedZoneId}
          mode={workspace.zoneMode}
          currentModelTimeMs={workspace.analyticsModelTimeMs}
          busy={workspace.zoneBusy}
          onSelectZone={workspace.selectZone}
          onModeChange={workspace.changeZoneMode}
          onCreateZone={workspace.upsertZone}
          onUpdateZone={workspace.upsertZone}
          onDeleteZone={workspace.deleteZone}
          onExport={workspace.exportAnalytics}
        />

        <main className="relative min-h-0 min-w-0 flex-1 overflow-hidden bg-[var(--canvas-background)]">
          {workspace.visualizationDisabled && !pausedSnapshotVisible ? (
            <div
              data-testid="simulation-no-render"
              className="absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-muted-foreground"
            >
              {workspace.status === 'paused'
                ? 'Режим максимально быстрого headless-расчёта без ограничения скорости: толпа не отрисовывается. Снимок на паузе доступен кнопкой в панели управления.'
                : 'Режим максимально быстрого headless-расчёта без ограничения скорости: толпа не отрисовывается, периодические кадры не запрашиваются. Пауза и доступ к снимку на паузе сохранены.'}
            </div>
          ) : (
            <>
              <SimulationCanvasHost
                map={workspace.canvasMap}
                snapshot={workspace.snapshotView}
                agents={workspace.canvasAgents}
                schedule={
                  workspace.activeSession?.schedule ??
                  workspace.selectedSchedule
                }
                onSelectAgent={workspace.selectAgent}
                selectedPointId={workspace.selectedPointId}
                onSelectPoint={workspace.selectPoint}
                flowField={workspace.flowFieldView}
                flowFieldUnavailableReason={
                  workspace.flowFieldUnavailableReason
                }
                onViewChange={workspace.updateCanvasView}
                wrapToolHandlers={workspace.wrapCanvasToolHandlers}
              />
              <ZoneRectLayer
                view={workspace.canvasView}
                zones={workspace.zones}
                selectedZoneId={workspace.selectedZoneId}
                draftRect={workspace.zoneDraftRect}
                resizePreview={workspace.zoneResizePreview}
                editable={zonesEditable}
                className="absolute inset-0 z-[1] h-full w-full"
              />
            </>
          )}

          <div
            data-testid="simulation-hud"
            data-render-enabled={
              workspace.activeSession
                ? String(workspace.activeSession.renderEnabled)
                : String(workspace.renderEnabled)
            }
            data-speed={workspace.speed}
            className="pointer-events-none absolute top-2 right-2 z-10 max-w-[min(27rem,calc(100%-1rem))] space-y-0.5 rounded-md border bg-card/90 px-2 py-1 text-[11px] text-muted-foreground shadow-sm backdrop-blur-sm"
          >
            <p
              data-testid="simulation-status"
              data-status={workspace.status}
              className="font-mono font-medium text-foreground"
            >
              Состояние: {statusLabel}
            </p>
            {workspace.activeSession &&
              !workspace.activeSession.renderEnabled && (
                <p
                  data-testid="simulation-mode"
                  className="font-mono text-[10px]"
                >
                  Режим: максимально быстро без отрисовки и без ограничения
                  скорости (кадры не запрашиваются)
                </p>
              )}
            <p
              data-testid="simulation-time"
              data-model-time-ms={
                workspace.modelTimeMs !== null ? workspace.modelTimeMs : undefined
              }
              data-elapsed-seconds={workspace.elapsedSeconds}
              data-step={workspace.modelStep}
              className="font-mono"
            >
              Время: {workspace.modelTimeLabel} · прошло{' '}
              {workspace.elapsedSeconds.toFixed(2)} с
            </p>
            <p
              data-testid="simulation-unreachable"
              data-unreachable-agents={workspace.unreachableAgentCount}
              data-unreachable-goals={workspace.unreachableGoalCount}
            >
              Недоступных агентов: {workspace.unreachableAgentCount} ·
              недостижимых целей: {workspace.unreachableGoalCount}
            </p>
            {workspace.unreachableGoalIds.length > 0 && (
              <p
                data-testid="simulation-unreachable-goals"
                className="truncate font-mono text-[10px]"
              >
                Цели: {workspace.unreachableGoalIds.join(', ')}
              </p>
            )}
            {workspace.activeSession && (
              <p
                data-testid="simulation-progress"
                data-step={workspace.modelStep}
                data-total={workspace.totalSteps}
                data-fraction={workspace.modelProgressFraction}
                className="font-mono"
              >
                Шаги: {workspace.modelStep} / {workspace.totalSteps} (
                {formatPercent(workspace.modelProgressFraction)})
              </p>
            )}
          </div>
        </main>
      </div>

      <SimulationImportConflictDialog
        conflict={workspace.pendingConflict}
        busy={workspace.busy}
        onConfirm={() => void workspace.confirmImportConflict()}
        onCancel={workspace.cancelImportConflict}
      />
      <SimulationResetDialog
        open={workspace.resetDialogOpen}
        busy={workspace.actionPending === 'reset' || workspace.busy}
        savingRecording={workspace.actionPending === 'recording-reset'}
        canSaveRecording={recordingExportAvailable}
        statusLabel={statusLabel}
        modelTimeLabel={workspace.modelTimeLabel}
        saveError={workspace.resetSaveError}
        savedMessage={workspace.resetSavedMessage}
        onSave={workspace.saveBeforeReset}
        onConfirm={() => void workspace.confirmReset()}
        onCancel={workspace.cancelReset}
      />
      <ZoneConfirmDialog
        pending={workspace.pendingZoneAction}
        busy={workspace.zoneBusy}
        onConfirm={workspace.confirmZoneAction}
        onCancel={workspace.cancelZoneAction}
      />
      {withRouteGuard && (
        <SimulationRouteGuard
          active={workspace.isExperimentActive}
          onBlockedChange={setRouteBlocked}
        />
      )}
    </div>
  )
}
