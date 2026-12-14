import { useEffect, useLayoutEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import type { FormatIssue } from '@/models/documents'
import type { Agent } from '@/models/group'
import { GroupModal } from './group-modal'
import { useEditorStore } from '@/state/editorStore'
import {
  GENERATED_ACCELERATION_MPS2,
  GENERATED_MAX_SPEED_RANGE_MPS,
  GENERATED_RADIUS_RANGE_M,
  createUniqueAgentId,
  generateAgents,
} from './group-generator'
import {
  appendMembers,
  collectUsedAgentIds,
  filterMembers,
  moveMember,
  removeMember,
  replaceMember,
  setGroupName,
} from './group-operations'
import {
  memberToFormValues,
  validateGroupNameInput,
  validateMemberForm,
  type MemberField,
  type MemberFormValues,
} from './group-validation'
import type {
  GroupDocumentsController,
  GroupInputBinding,
  GroupInputCommitResult,
} from './use-group-documents'

const PAGE_SIZE = 25
const MAX_GENERATED_BATCH = 100_000
const DEFAULT_ADD_VALUES: MemberFormValues = {
  fullName: '',
  radiusM: '0.25',
  maxSpeedMps: '1.4',
  accelerationMps2: '1.5',
}

const inputClass =
  'h-8 w-full min-w-0 rounded-md border border-input bg-background px-2 text-xs text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-50'

function Field({
  label,
  children,
  error,
  className,
}: {
  label: string
  children: ReactNode
  error?: string
  className?: string
}) {
  return (
    <label
      className={
        className
          ? `grid min-w-0 gap-1 text-[11px] text-muted-foreground ${className}`
          : 'grid min-w-0 gap-1 text-[11px] text-muted-foreground'
      }
    >
      <span>{label}</span>
      {children}
      {error && <span className="text-[10px] text-destructive">{error}</span>}
    </label>
  )
}

function memberFormValuesEqual(
  left: MemberFormValues,
  right: MemberFormValues,
): boolean {
  return (
    left.fullName === right.fullName &&
    left.radiusM === right.radiusM &&
    left.maxSpeedMps === right.maxSpeedMps &&
    left.accelerationMps2 === right.accelerationMps2
  )
}

function memberFieldIssues(
  memberId: string,
  errors: Partial<Record<MemberField, string>>,
): FormatIssue[] {
  return (Object.keys(errors) as MemberField[]).flatMap((field) => {
    const message = errors[field]
    return message ? [{ path: `members.${memberId}.${field}`, message }] : []
  })
}

function firstError(errors: Partial<Record<MemberField, string>>): string {
  return (
    errors.fullName ??
    errors.radiusM ??
    errors.maxSpeedMps ??
    errors.accelerationMps2 ??
    'Проверьте поля участника'
  )
}

function MemberEditForm({
  member,
  values,
  errors,
  onChange,
  onSubmit,
  onCancel,
}: {
  member: Agent
  values: MemberFormValues
  errors: Partial<Record<MemberField, string>>
  onChange: (field: MemberField, value: string) => void
  onSubmit: () => void
  onCancel: () => void
}) {
  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    onSubmit()
  }

  return (
    <form
      noValidate
      className="space-y-2 rounded-md border border-dashed bg-muted/20 p-2"
      data-testid="member-edit-form"
      onSubmit={handleSubmit}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <span className="font-medium text-foreground">Редактирование участника</span>
        <span className="text-muted-foreground">
          ID: <span data-testid="member-edit-id" className="font-mono text-foreground">{member.id}</span>{' '}
          (не изменяется)
        </span>
      </div>
      <Field label="ФИО" error={errors.fullName}>
        <input
          aria-label="ФИО участника"
          aria-invalid={Boolean(errors.fullName)}
          className={inputClass}
          value={values.fullName}
          onChange={(event) => onChange('fullName', event.target.value)}
        />
      </Field>
      <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3">
        <Field label="Радиус, м" error={errors.radiusM}>
          <input
            aria-label="Радиус участника, м"
            aria-invalid={Boolean(errors.radiusM)}
            className={inputClass}
            type="number"
            min="0"
            step="any"
            value={values.radiusM}
            onChange={(event) => onChange('radiusM', event.target.value)}
          />
        </Field>
        <Field label="Макс. скорость, м/с" error={errors.maxSpeedMps}>
          <input
            aria-label="Скорость участника, м/с"
            aria-invalid={Boolean(errors.maxSpeedMps)}
            className={inputClass}
            type="number"
            min="0"
            step="any"
            value={values.maxSpeedMps}
            onChange={(event) => onChange('maxSpeedMps', event.target.value)}
          />
        </Field>
        <Field label="Ускорение, м/с²" error={errors.accelerationMps2}>
          <input
            aria-label="Ускорение участника, м/с²"
            aria-invalid={Boolean(errors.accelerationMps2)}
            className={inputClass}
            type="number"
            min="0"
            step="any"
            value={values.accelerationMps2}
            onChange={(event) => onChange('accelerationMps2', event.target.value)}
          />
        </Field>
      </div>
      <div className="flex flex-wrap gap-1.5">
        <Button type="submit" size="xs" variant="secondary">
          Применить изменения
        </Button>
        <Button type="button" size="xs" variant="outline" onClick={onCancel}>
          Отмена
        </Button>
      </div>
    </form>
  )
}

export function GroupWorkspace({
  documents,
}: {
  documents: GroupDocumentsController
}) {
  const draft = documents.draft
  const groupId = draft?.id ?? ''
  const draftName = draft?.name ?? ''
  const inputResetToken = documents.inputResetToken
  const registerInputBinding = documents.registerInputBinding

  const [groupNameInput, setGroupNameInput] = useState(draftName)
  const [groupNameError, setGroupNameError] = useState<string | null>(null)

  const [addFullName, setAddFullName] = useState(DEFAULT_ADD_VALUES.fullName)
  const [addRadius, setAddRadius] = useState(DEFAULT_ADD_VALUES.radiusM)
  const [addSpeed, setAddSpeed] = useState(DEFAULT_ADD_VALUES.maxSpeedMps)
  const [addAcceleration, setAddAcceleration] = useState(DEFAULT_ADD_VALUES.accelerationMps2)
  const [addErrors, setAddErrors] = useState<Partial<Record<MemberField, string>>>({})

  const [generateCount, setGenerateCount] = useState('10')
  const [generateSeed, setGenerateSeed] = useState('1')
  const [generationError, setGenerationError] = useState<string | null>(null)

  const [memberSearch, setMemberSearch] = useState('')
  const [page, setPage] = useState(0)
  const [editingMemberId, setEditingMemberId] = useState<string | null>(null)
  const [pendingMemberSwitchId, setPendingMemberSwitchId] = useState<string | null>(null)
  const [memberEditValues, setMemberEditValues] = useState<MemberFormValues | null>(null)
  const [memberEditErrors, setMemberEditErrors] = useState<
    Partial<Record<MemberField, string>>
  >({})
  const [memberFeedback, setMemberFeedback] = useState<string | null>(null)

  const editingMember =
    draft && editingMemberId
      ? draft.members.find((member) => member.id === editingMemberId) ?? null
      : null
  const pendingMemberSwitchTarget =
    draft && pendingMemberSwitchId
      ? draft.members.find((member) => member.id === pendingMemberSwitchId) ?? null
      : null
  const editingMemberKey = editingMember
    ? [
        editingMember.id,
        editingMember.fullName,
        editingMember.radiusM,
        editingMember.maxSpeedMps,
        editingMember.accelerationMps2,
      ].join('\u0000')
    : ''

  const filteredMembers = useMemo(
    () => (draft ? filterMembers(draft, memberSearch) : []),
    [draft, memberSearch],
  )
  const pageCount = Math.max(1, Math.ceil(filteredMembers.length / PAGE_SIZE))
  const safePage = Math.min(page, pageCount - 1)
  const startIndex = safePage * PAGE_SIZE
  const pageEntries = filteredMembers.slice(startIndex, startIndex + PAGE_SIZE)

  useEffect(() => {
    setGroupNameInput(draftName)
    setGroupNameError(null)
  }, [draftName])

  useEffect(() => {
    setMemberSearch('')
    setPage(0)
    setEditingMemberId(null)
    setPendingMemberSwitchId(null)
    setMemberEditValues(null)
    setMemberEditErrors({})
    setAddFullName(DEFAULT_ADD_VALUES.fullName)
    setAddRadius(DEFAULT_ADD_VALUES.radiusM)
    setAddSpeed(DEFAULT_ADD_VALUES.maxSpeedMps)
    setAddAcceleration(DEFAULT_ADD_VALUES.accelerationMps2)
    setAddErrors({})
    setGenerationError(null)
    setMemberFeedback(null)
  }, [groupId])

  // Сброс локальных форм после явного открытия/замены документа или отбрасывания
  // правок. Форма редактирования участника остаётся открытой, если участник с тем
  // же ID ещё существует, и получает актуальные поля из нового черновика.
  useEffect(() => {
    const current = useEditorStore.getState().groups.draft
    setGroupNameInput(current?.name ?? '')
    setGroupNameError(null)
    setAddFullName(DEFAULT_ADD_VALUES.fullName)
    setAddRadius(DEFAULT_ADD_VALUES.radiusM)
    setAddSpeed(DEFAULT_ADD_VALUES.maxSpeedMps)
    setAddAcceleration(DEFAULT_ADD_VALUES.accelerationMps2)
    setAddErrors({})
    setGenerationError(null)
    setMemberFeedback(null)
    setPendingMemberSwitchId(null)
    if (editingMemberId) {
      const currentMember =
        current?.members.find((member) => member.id === editingMemberId) ?? null
      if (currentMember) {
        setMemberEditValues(memberToFormValues(currentMember))
        setMemberEditErrors({})
      } else {
        setEditingMemberId(null)
        setMemberEditValues(null)
        setMemberEditErrors({})
      }
    } else {
      setMemberEditValues(null)
      setMemberEditErrors({})
    }
  }, [inputResetToken])

  // Внешняя замена документа с теми же ID обновляет открытую форму участника,
  // чтобы «Применить» не записало поверх импортированных данных старые поля.
  useEffect(() => {
    if (!editingMember) {
      setMemberEditValues(null)
      setMemberEditErrors({})
      return
    }
    setMemberEditValues(memberToFormValues(editingMember))
    setMemberEditErrors({})
  }, [editingMemberKey])

  const hasGroupNameChanges = draft ? groupNameInput !== draft.name : false
  const hasAddChanges =
    addFullName !== DEFAULT_ADD_VALUES.fullName ||
    addRadius !== DEFAULT_ADD_VALUES.radiusM ||
    addSpeed !== DEFAULT_ADD_VALUES.maxSpeedMps ||
    addAcceleration !== DEFAULT_ADD_VALUES.accelerationMps2
  const hasMemberEditChanges =
    editingMember && memberEditValues
      ? !memberFormValuesEqual(memberEditValues, memberToFormValues(editingMember))
      : false
  const hasUnappliedChanges =
    draft !== null && (hasGroupNameChanges || hasAddChanges || hasMemberEditChanges)

  const openMemberEditor = (member: Agent): void => {
    setPendingMemberSwitchId(null)
    setEditingMemberId(member.id)
    setMemberEditValues(memberToFormValues(member))
    setMemberEditErrors({})
  }

  const handleStartEdit = (member: Agent): void => {
    if (editingMember && member.id === editingMember.id) return
    if (editingMember && hasMemberEditChanges) {
      setPendingMemberSwitchId(member.id)
      return
    }
    openMemberEditor(member)
  }

  const handleConfirmMemberSwitch = (): void => {
    const target = pendingMemberSwitchTarget
    setPendingMemberSwitchId(null)
    if (target) openMemberEditor(target)
  }

  const handleMemberFieldChange = (field: MemberField, value: string): void => {
    setMemberEditValues((current) =>
      current ? { ...current, [field]: value } : current,
    )
    if (memberEditErrors[field]) {
      setMemberEditErrors((current) => ({ ...current, [field]: undefined }))
    }
  }

  const commitMemberEdit = (): GroupInputCommitResult => {
    if (!editingMember || !memberEditValues) return { ok: true }
    const validation = validateMemberForm(memberEditValues)
    if (!validation.ok) {
      setMemberEditErrors(validation.errors)
      return {
        ok: false,
        message: firstError(validation.errors),
        issues: memberFieldIssues(editingMember.id, validation.errors),
      }
    }
    const changed = !memberFormValuesEqual(
      memberEditValues,
      memberToFormValues(editingMember),
    )
    if (changed) {
      useEditorStore
        .getState()
        .updateGroupDraft((group) =>
          replaceMember(group, editingMember.id, validation.member),
        )
      setMemberFeedback(`Параметры участника ${editingMember.id} обновлены`)
    }
    setMemberEditErrors({})
    setEditingMemberId(null)
    setMemberEditValues(null)
    return { ok: true }
  }

  const handleGroupNameSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    if (!draft) return
    const result = validateGroupNameInput(groupNameInput)
    if (!result.ok) {
      setGroupNameError(result.message)
      return
    }
    setGroupNameError(null)
    setGroupNameInput(result.name)
    useEditorStore.getState().updateGroupDraft((current) => setGroupName(current, result.name))
  }

  const handleAddMember = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    const result = validateMemberForm({
      fullName: addFullName,
      radiusM: addRadius,
      maxSpeedMps: addSpeed,
      accelerationMps2: addAcceleration,
    })
    if (!result.ok) {
      setAddErrors(result.errors)
      return
    }
    const current = useEditorStore.getState().groups.draft
    if (!current) return
    const usedIds = collectUsedAgentIds(documents.storedGroups, current)
    const id = createUniqueAgentId(usedIds)
    useEditorStore.getState().updateGroupDraft((group) =>
      appendMembers(group, [{ id, ...result.member }]),
    )
    setAddErrors({})
    setAddFullName(DEFAULT_ADD_VALUES.fullName)
    setAddRadius(DEFAULT_ADD_VALUES.radiusM)
    setAddSpeed(DEFAULT_ADD_VALUES.maxSpeedMps)
    setAddAcceleration(DEFAULT_ADD_VALUES.accelerationMps2)
    setMemberFeedback(`Участник добавлен в конец состава (ID: ${id})`)
  }

  const handleClearAddForm = (): void => {
    setAddErrors({})
    setAddFullName(DEFAULT_ADD_VALUES.fullName)
    setAddRadius(DEFAULT_ADD_VALUES.radiusM)
    setAddSpeed(DEFAULT_ADD_VALUES.maxSpeedMps)
    setAddAcceleration(DEFAULT_ADD_VALUES.accelerationMps2)
  }

  const handleGenerate = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    const count = Number(generateCount)
    if (!Number.isInteger(count) || count < 1) {
      setGenerationError('Количество участников должно быть целым числом не меньше 1')
      return
    }
    if (count > MAX_GENERATED_BATCH) {
      setGenerationError(`За один раз можно сгенерировать не более ${MAX_GENERATED_BATCH} участников`)
      return
    }
    if (generateSeed.trim().length === 0) {
      setGenerationError('Укажите seed для воспроизводимой генерации')
      return
    }
    const current = useEditorStore.getState().groups.draft
    if (!current) return
    const usedIds = collectUsedAgentIds(documents.storedGroups, current)
    const agents = generateAgents({
      count,
      seed: generateSeed,
      startIndex: current.members.length,
      createId: () => createUniqueAgentId(usedIds),
    })
    useEditorStore.getState().updateGroupDraft((group) => appendMembers(group, agents))
    setGenerationError(null)
    setMemberFeedback(`Сгенерировано участников: ${count} (seed: ${generateSeed})`)
    setPage(0)
  }

  const handleRemoveMember = (memberId: string): void => {
    useEditorStore.getState().updateGroupDraft((group) => removeMember(group, memberId))
    if (editingMemberId === memberId) {
      setEditingMemberId(null)
      setMemberEditValues(null)
      setMemberEditErrors({})
    }
    setMemberFeedback(`Участник ${memberId} удалён`)
  }

  const handleMoveMember = (memberId: string, direction: 'up' | 'down'): void => {
    useEditorStore.getState().updateGroupDraft((group) =>
      moveMember(group, memberId, direction),
    )
  }

  const handlePageInput = (raw: string): void => {
    if (raw.trim() === '') return
    const parsed = Number(raw)
    if (!Number.isFinite(parsed)) return
    const next = Math.min(pageCount, Math.max(1, Math.trunc(parsed))) - 1
    setPage(next)
  }

  const commitUnappliedInputs = (): GroupInputCommitResult => {
    const current = useEditorStore.getState().groups.draft
    if (!current) return { ok: true }
    const messages: string[] = []
    const issues: FormatIssue[] = []
    let nextGroupName: string | null = null

    if (groupNameInput !== current.name) {
      const result = validateGroupNameInput(groupNameInput)
      if (!result.ok) {
        setGroupNameError(result.message)
        messages.push(result.message)
        issues.push({ path: 'name', message: result.message })
      } else {
        setGroupNameError(null)
        nextGroupName = result.name
      }
    }

    const currentEditingMember = editingMemberId
      ? current.members.find((member) => member.id === editingMemberId) ?? null
      : null
    let memberUpdate: { id: string; next: Omit<Agent, 'id'> } | null = null
    if (currentEditingMember && memberEditValues) {
      const baseline = memberToFormValues(currentEditingMember)
      if (!memberFormValuesEqual(memberEditValues, baseline)) {
        const result = validateMemberForm(memberEditValues)
        if (!result.ok) {
          setMemberEditErrors(result.errors)
          messages.push(firstError(result.errors))
          issues.push(...memberFieldIssues(currentEditingMember.id, result.errors))
        } else {
          memberUpdate = { id: currentEditingMember.id, next: result.member }
        }
      } else {
        setMemberEditErrors({})
      }
    }

    if (hasAddChanges) {
      const result = validateMemberForm({
        fullName: addFullName,
        radiusM: addRadius,
        maxSpeedMps: addSpeed,
        accelerationMps2: addAcceleration,
      })
      if (!result.ok) {
        setAddErrors(result.errors)
        messages.push(firstError(result.errors))
      } else {
        setAddErrors({})
        messages.push(
          'Форма нового участника не применена: нажмите «Добавить участника» или очистите поля',
        )
      }
    }

    if (messages.length > 0) {
      return {
        ok: false,
        message: messages.join('. '),
        ...(issues.length > 0 ? { issues } : {}),
      }
    }

    if (groupNameInput !== current.name && nextGroupName !== null) {
      const normalizedName = nextGroupName
      useEditorStore
        .getState()
        .updateGroupDraft((group) => setGroupName(group, normalizedName))
      setGroupNameInput(normalizedName)
    }
    if (memberUpdate) {
      const update = memberUpdate
      useEditorStore
        .getState()
        .updateGroupDraft((group) => replaceMember(group, update.id, update.next))
      setMemberEditErrors({})
      setEditingMemberId(null)
      setMemberEditValues(null)
      setMemberFeedback(`Параметры участника ${update.id} обновлены`)
    }
    return { ok: true }
  }

  useLayoutEffect(() => {
    const binding: GroupInputBinding = {
      hasUnappliedChanges,
      getSnapshot: () =>
        JSON.stringify({
          groupId: useEditorStore.getState().groups.draft?.id ?? '',
          groupNameInput,
          addFullName,
          addRadius,
          addSpeed,
          addAcceleration,
          editingMemberId,
          memberEditValues,
        }),
      commit: commitUnappliedInputs,
    }
    registerInputBinding(binding)
  }, [
    registerInputBinding,
    hasUnappliedChanges,
    groupNameInput,
    addFullName,
    addRadius,
    addSpeed,
    addAcceleration,
    editingMemberId,
    memberEditValues,
  ])

  if (!draft) {
    return (
      <div
        data-testid="group-workspace"
        data-group-id=""
        data-members="0"
        className="mx-auto flex w-full max-w-5xl flex-col gap-3"
      >
        <div className="rounded-lg border border-dashed bg-card p-6 text-sm text-muted-foreground">
          Группа не открыта: создайте новую, откройте сохранённую или импортируйте JSON.
          Карта для работы с группой не нужна.
        </div>
      </div>
    )
  }

  return (
    <>
      <div
        data-testid="group-workspace"
        data-group-id={draft.id}
        data-members={draft.members.length}
        data-unapplied={hasUnappliedChanges ? 'true' : 'false'}
        className="mx-auto flex w-full max-w-5xl flex-col gap-3"
      >
      <section className="space-y-2 rounded-lg border bg-card p-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold tracking-tight">{draft.name}</h2>
            <p className="font-mono text-[11px] text-muted-foreground" data-testid="group-id">
              ID: {draft.id}
            </p>
          </div>
          <div className="text-right">
            <div
              className="text-sm font-semibold tabular-nums"
              data-testid="group-stats"
            >
              {draft.members.length} участников
            </div>
            <p className="text-[10px] text-muted-foreground">
              В эксперименте участвуют первые N участников по порядку.
            </p>
          </div>
        </div>
        <form noValidate className="flex flex-wrap items-end gap-1.5" onSubmit={handleGroupNameSubmit}>
          <Field label="Имя группы" error={groupNameError ?? undefined} className="min-w-[12rem] flex-1">
            <input
              aria-label="Имя группы"
              aria-invalid={Boolean(groupNameError)}
              className={inputClass}
              value={groupNameInput}
              onChange={(event) => {
                setGroupNameInput(event.target.value)
                if (groupNameError) setGroupNameError(null)
              }}
            />
          </Field>
          <Button type="submit" size="xs" variant="secondary">
            Применить имя
          </Button>
        </form>
      </section>

      <div className="grid gap-3 lg:grid-cols-2">
        <section className="space-y-2 rounded-lg border bg-card p-3">
          <div>
            <h3 className="text-sm font-semibold">Добавить участника вручную</h3>
            <p className="text-[11px] text-muted-foreground">
              Допустимы любые строго положительные конечные параметры; ID создаётся
              автоматически и не меняется.
            </p>
          </div>
          <form noValidate className="space-y-2" onSubmit={handleAddMember}>
            <Field label="ФИО" error={addErrors.fullName}>
              <input
                aria-label="ФИО нового участника"
                aria-invalid={Boolean(addErrors.fullName)}
                className={inputClass}
                placeholder="Иванов Иван Иванович"
                value={addFullName}
                onChange={(event) => {
                  setAddFullName(event.target.value)
                  if (addErrors.fullName) setAddErrors((current) => ({ ...current, fullName: undefined }))
                }}
              />
            </Field>
            <div className="grid grid-cols-3 gap-1.5">
              <Field label="Радиус, м" error={addErrors.radiusM}>
                <input
                  aria-label="Радиус нового участника"
                  aria-invalid={Boolean(addErrors.radiusM)}
                  className={inputClass}
                  type="number"
                  min="0"
                  step="any"
                  value={addRadius}
                  onChange={(event) => {
                    setAddRadius(event.target.value)
                    if (addErrors.radiusM) setAddErrors((current) => ({ ...current, radiusM: undefined }))
                  }}
                />
              </Field>
              <Field label="Макс. скорость, м/с" error={addErrors.maxSpeedMps}>
                <input
                  aria-label="Скорость нового участника"
                  aria-invalid={Boolean(addErrors.maxSpeedMps)}
                  className={inputClass}
                  type="number"
                  min="0"
                  step="any"
                  value={addSpeed}
                  onChange={(event) => {
                    setAddSpeed(event.target.value)
                    if (addErrors.maxSpeedMps) setAddErrors((current) => ({ ...current, maxSpeedMps: undefined }))
                  }}
                />
              </Field>
              <Field label="Ускорение, м/с²" error={addErrors.accelerationMps2}>
                <input
                  aria-label="Ускорение нового участника"
                  aria-invalid={Boolean(addErrors.accelerationMps2)}
                  className={inputClass}
                  type="number"
                  min="0"
                  step="any"
                  value={addAcceleration}
                  onChange={(event) => {
                    setAddAcceleration(event.target.value)
                    if (addErrors.accelerationMps2) {
                      setAddErrors((current) => ({ ...current, accelerationMps2: undefined }))
                    }
                  }}
                />
              </Field>
            </div>
            <div className="flex flex-wrap gap-1.5">
              <Button type="submit" size="xs" variant="secondary">
                Добавить участника
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={handleClearAddForm}
                disabled={!hasAddChanges && Object.keys(addErrors).length === 0}
              >
                Очистить
              </Button>
            </div>
          </form>
        </section>

        <section className="space-y-2 rounded-lg border bg-card p-3">
          <div>
            <h3 className="text-sm font-semibold">Пакетная генерация</h3>
            <p className="text-[11px] text-muted-foreground">
              Три набора русских ФИО; радиус {GENERATED_RADIUS_RANGE_M[0].toFixed(2)}–
              {GENERATED_RADIUS_RANGE_M[1].toFixed(2)} м, скорость{' '}
              {GENERATED_MAX_SPEED_RANGE_MPS[0].toFixed(1)}–
              {GENERATED_MAX_SPEED_RANGE_MPS[1].toFixed(1)} м/с, ускорение{' '}
              {GENERATED_ACCELERATION_MPS2.toFixed(1)} м/с². Одинаковый seed и индекс
              воспроизводят одинаковые данные.
            </p>
          </div>
          <form noValidate className="space-y-2" onSubmit={handleGenerate}>
            <div className="grid grid-cols-2 gap-1.5">
              <Field label="Количество">
                <input
                  aria-label="Количество для генерации"
                  className={inputClass}
                  type="number"
                  min="1"
                  step="1"
                  value={generateCount}
                  onChange={(event) => setGenerateCount(event.target.value)}
                />
              </Field>
              <Field label="Seed">
                <input
                  aria-label="Seed генерации"
                  className={inputClass}
                  value={generateSeed}
                  onChange={(event) => setGenerateSeed(event.target.value)}
                />
              </Field>
            </div>
            {generationError && (
              <p role="alert" className="text-[11px] text-destructive">
                {generationError}
              </p>
            )}
            <Button type="submit" size="xs" variant="secondary">
              Сгенерировать
            </Button>
          </form>
        </section>
      </div>

      {memberFeedback && (
        <div
          role="status"
          data-testid="member-feedback"
          className="rounded-md border bg-muted/50 px-2 py-1 text-[11px] text-foreground"
        >
          {memberFeedback}
        </div>
      )}

      <section className="space-y-2 rounded-lg border bg-card p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">Состав группы</h3>
          <span className="text-[11px] text-muted-foreground" data-testid="members-count">
            Всего: {draft.members.length}
            {memberSearch.trim() !== '' ? ` · найдено: ${filteredMembers.length}` : ''}
          </span>
        </div>

        <div className="flex flex-wrap items-end gap-1.5">
          <Field label="Поиск по ФИО или ID" className="min-w-[12rem] flex-1">
            <input
              aria-label="Поиск участников"
              className={inputClass}
              placeholder="Найти участника"
              value={memberSearch}
              onChange={(event) => {
                setMemberSearch(event.target.value)
                setPage(0)
              }}
            />
          </Field>
        </div>

        {editingMember && memberEditValues && (
          <MemberEditForm
            key={editingMember.id}
            member={editingMember}
            values={memberEditValues}
            errors={memberEditErrors}
            onChange={handleMemberFieldChange}
            onSubmit={() => {
              commitMemberEdit()
            }}
            onCancel={() => {
              setEditingMemberId(null)
              setMemberEditValues(null)
              setMemberEditErrors({})
            }}
          />
        )}

        {filteredMembers.length === 0 ? (
          <p className="rounded-md border border-dashed p-4 text-center text-[11px] text-muted-foreground">
            {draft.members.length === 0
              ? 'В группе пока нет участников. Добавьте вручную или сгенерируйте состав.'
              : 'Участники по запросу не найдены.'}
          </p>
        ) : (
          <div className="overflow-x-auto rounded-md border">
            <table className="w-full min-w-[46rem] border-collapse text-left text-[11px]" data-testid="members-table">
              <thead className="bg-muted/50 text-muted-foreground">
                <tr>
                  <th className="w-14 px-2 py-1.5 font-medium">№</th>
                  <th className="px-2 py-1.5 font-medium">ФИО и ID</th>
                  <th className="w-20 px-2 py-1.5 font-medium">Радиус, м</th>
                  <th className="w-24 px-2 py-1.5 font-medium">Скорость, м/с</th>
                  <th className="w-24 px-2 py-1.5 font-medium">Ускор., м/с²</th>
                  <th className="w-36 px-2 py-1.5 font-medium">Действия</th>
                </tr>
              </thead>
              <tbody>
                {pageEntries.map(({ member, index }) => (
                  <tr
                    key={member.id}
                    data-testid="member-row"
                    data-member-id={member.id}
                    className="border-t align-middle"
                  >
                    <td className="px-2 py-1.5 tabular-nums text-muted-foreground">
                      {index + 1}
                    </td>
                    <td className="max-w-[18rem] px-2 py-1.5">
                      <div className="truncate font-medium text-foreground">{member.fullName}</div>
                      <div className="truncate font-mono text-[10px] text-muted-foreground">
                        {member.id}
                      </div>
                    </td>
                    <td className="px-2 py-1.5 tabular-nums">{member.radiusM.toFixed(2)}</td>
                    <td className="px-2 py-1.5 tabular-nums">{member.maxSpeedMps.toFixed(2)}</td>
                    <td className="px-2 py-1.5 tabular-nums">{member.accelerationMps2.toFixed(2)}</td>
                    <td className="px-2 py-1.5">
                      <div className="flex flex-wrap gap-1">
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          aria-label={`Изменить участника ${member.id}`}
                          onClick={() => handleStartEdit(member)}
                        >
                          Изменить
                        </Button>
                        <Button
                          type="button"
                          size="icon-xs"
                          variant="outline"
                          aria-label={`Переместить вверх ${member.id}`}
                          title="Переместить вверх"
                          disabled={index === 0}
                          onClick={() => handleMoveMember(member.id, 'up')}
                        >
                          ↑
                        </Button>
                        <Button
                          type="button"
                          size="icon-xs"
                          variant="outline"
                          aria-label={`Переместить вниз ${member.id}`}
                          title="Переместить вниз"
                          disabled={index === draft.members.length - 1}
                          onClick={() => handleMoveMember(member.id, 'down')}
                        >
                          ↓
                        </Button>
                        <Button
                          type="button"
                          size="xs"
                          variant="destructive"
                          aria-label={`Удалить участника ${member.id}`}
                          onClick={() => handleRemoveMember(member.id)}
                        >
                          Удалить
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {filteredMembers.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
            <span data-testid="members-range">
              Показаны {startIndex + 1}–{Math.min(startIndex + PAGE_SIZE, filteredMembers.length)} из{' '}
              {filteredMembers.length}
            </span>
            <div className="flex items-center gap-1">
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={safePage === 0}
                onClick={() => setPage(Math.max(0, safePage - 1))}
              >
                Назад
              </Button>
              <label className="flex items-center gap-1">
                <span>Стр.</span>
                <input
                  aria-label="Номер страницы"
                  className="h-6 w-14 rounded-md border border-input bg-background px-1 text-center text-xs text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
                  type="number"
                  min="1"
                  max={pageCount}
                  value={safePage + 1}
                  onChange={(event) => handlePageInput(event.target.value)}
                />
                <span data-testid="member-page">из {pageCount}</span>
              </label>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={safePage >= pageCount - 1}
                onClick={() => setPage(Math.min(pageCount - 1, safePage + 1))}
              >
                Вперёд
              </Button>
            </div>
          </div>
        )}
      </section>
      </div>

      {pendingMemberSwitchTarget && editingMember && (
        <GroupModal
          open
          onClose={() => setPendingMemberSwitchId(null)}
          testId="member-switch-dialog"
          title="Не применены изменения участника"
          description={
            <>
              В форме участника {editingMember.id} есть неприменённые изменения.
              Перейти к участнику {pendingMemberSwitchTarget.id} без сохранения этих полей?
            </>
          }
        >
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setPendingMemberSwitchId(null)}
            >
              Остаться
            </Button>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              onClick={handleConfirmMemberSwitch}
            >
              Перейти без сохранения
            </Button>
          </div>
        </GroupModal>
      )}
    </>
  )
}
