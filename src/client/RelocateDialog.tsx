/**
 * Single-window workspace relocation flow (design A · stepper):
 * target path → blocking-session warning → staged migration progress →
 * done / error. One Modal stays mounted through every state, so the path
 * draft, warning list, and progress bar never stack separate dialogs.
 *
 * The Host `relocate` verb is one RPC and reports no per-phase progress; the
 * bar is therefore staged around the real operations: stopping blocking
 * sessions is a real kill RPC, while moving the directory and migrating
 * session records share the relocation call. A short finish beat keeps the
 * 100% state visible before the done panel replaces it.
 * @module dsh-enhanced-workspace/client/RelocateDialog
 */

import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Button,
  IconCheckOutlineRegular,
  IconFolderCloseRegular,
  IconInfoOutlineRegular,
  IconWarningOutlineRegular,
  Modal,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import {
  relocationActiveSessions,
  workspaceNameFromPath,
  type RelocationActiveSession,
} from './workspace-relocate.ts'
import { SessionKillError, SessionKillUnavailableError } from './session-kill.ts'
import type { EnhancedWorkspaceBrowserProps } from './contract.ts'
import css from './Browser.module.css'

/** Flow states of the single relocation window. */
type RelocateStep = 'input' | 'warning' | 'progress' | 'done' | 'error'

/** Which operation produced the error panel. */
type RelocateErrorKind = 'relocate' | 'kill'

/** Props of the single-window relocation dialog. */
export interface RelocateDialogProps {
  /** Target workspace identity. */
  workspaceId: WorkspaceId
  /** Current display title of the workspace. */
  workspaceTitle: string
  /** Current canonical workspace directory. */
  currentPath: string
  /** Live validation of the draft target path (returns localized copy or undefined). */
  validatePath: (draft: string) => string | undefined
  /** Display title lookup for a session id in the warning/error list. */
  sessionTitleOf: (sessionId: SessionId) => string
  /** Host relocation action (rejects with stable rpc codes). */
  relocateWorkspace: (workspaceId: WorkspaceId, path: string, title?: string) => Promise<void>
  /** Host forced-termination action for blocking sessions. */
  killSessions: (sessionIds: readonly SessionId[]) => Promise<void>
  /** Localize a relocation failure (stable Host codes → copy). */
  localizeRelocateError: (error: unknown) => string
  /** Optional reveal action for the done state's "Open workspace" button. */
  onRevealWorkspace?: (workspaceId: WorkspaceId) => void
  /** Close the window (ignored while an operation is in flight). */
  onClose: () => void
  /** Browser locale seat. */
  t: EnhancedWorkspaceBrowserProps['t']
}

/** Minimum time the 100% progress state stays visible before the done panel. */
const FINISH_BEAT_MS = 350
/** Poll interval of the eased progress bar. */
const PROGRESS_TICK_MS = 80
/** Delay before the in-flight relocation advances to its later visual stage. */
const PROGRESS_ADVANCE_MS = 300

/** Localize the running-work/open state of one blocking session. */
function relocationActivityLabel(
  session: RelocationActiveSession,
  t: EnhancedWorkspaceBrowserProps['t'],
): string {
  const labels: string[] = []
  const add = (label: string): void => {
    if (!labels.includes(label)) labels.push(label)
  }
  if (session.live) add(t('relocateActivityLive'))
  for (const activity of session.activity) {
    switch (activity.kind) {
      case 'turn': add(t('relocateActivityTurn')); break
      case 'subagent': add(t('relocateActivitySubagent')); break
      case 'job': add(t('relocateActivityJob')); break
      case 'schedule': add(t('relocateActivitySchedule')); break
      default: add(t('relocateActivityUnknown')); break
    }
  }
  if (labels.length === 0) add(t('relocateActivityUnknown'))
  return labels.join(' · ')
}

/** Short pill copy and tone for one blocking session. */
function relocationSessionPill(
  session: RelocationActiveSession,
  t: EnhancedWorkspaceBrowserProps['t'],
): { readonly tone: 'red' | 'amber' | 'gray'; readonly label: string } {
  const kinds = new Set(session.activity.map(activity => activity.kind))
  if (kinds.has('turn')) return { tone: 'red', label: t('relocatePillRunning') }
  if (kinds.has('subagent')) return { tone: 'red', label: t('relocatePillSubagent') }
  if (kinds.has('job')) return { tone: 'red', label: t('relocatePillJob') }
  if (kinds.has('schedule')) return { tone: 'red', label: t('relocatePillSchedule') }
  if (session.live) return { tone: 'amber', label: t('relocatePillOpen') }
  return { tone: 'gray', label: t('relocatePillActive') }
}

/**
 * The single-window relocation dialog: path entry, strong terminate
 * confirmation, staged progress bar, and done/error panels in one Modal.
 * @param props - workspace context, injected Host actions, and locale seat.
 * @returns the modal element.
 */
export function RelocateDialog({
  workspaceId,
  workspaceTitle,
  currentPath,
  validatePath,
  sessionTitleOf,
  relocateWorkspace,
  killSessions,
  localizeRelocateError,
  onRevealWorkspace,
  onClose,
  t,
}: RelocateDialogProps): ReactNode {
  const [step, setStep] = useState<RelocateStep>('input')
  const [draft, setDraft] = useState(currentPath)
  const [dirty, setDirty] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [errorKind, setErrorKind] = useState<RelocateErrorKind>('relocate')
  const [blockingSessions, setBlockingSessions] = useState<readonly RelocationActiveSession[]>([])
  const [hadBlockingSessions, setHadBlockingSessions] = useState(false)
  const [terminatedCount, setTerminatedCount] = useState(0)
  const [terminatedBlocking, setTerminatedBlocking] = useState(false)
  const [progress, setProgress] = useState(0)
  const [targetPath, setTargetPath] = useState('')
  const [targetTitle, setTargetTitle] = useState('')

  const composingRef = useRef(false)
  const aliveRef = useRef(true)
  const inFlightRef = useRef(false)
  const progressTargetRef = useRef(0)
  const advanceTimerRef = useRef<number | null>(null)
  const finishTimerRef = useRef<number | null>(null)

  const busy = step === 'progress'
  const validation = draft.trim() === '' ? undefined : validatePath(draft)
  const derivedName = workspaceNameFromPath(draft.trim())
  const hint = derivedName === undefined ? undefined : t('relocateNameHint', { name: derivedName })
  const sourceName = workspaceNameFromPath(currentPath) ?? currentPath
  const targetName = workspaceNameFromPath(targetPath) ?? targetPath

  const clearAdvanceTimer = (): void => {
    if (advanceTimerRef.current !== null) {
      window.clearTimeout(advanceTimerRef.current)
      advanceTimerRef.current = null
    }
  }
  const clearFinishTimer = (): void => {
    if (finishTimerRef.current !== null) {
      window.clearTimeout(finishTimerRef.current)
      finishTimerRef.current = null
    }
  }
  const clearTimers = (): void => {
    clearAdvanceTimer()
    clearFinishTimer()
  }

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      if (advanceTimerRef.current !== null) window.clearTimeout(advanceTimerRef.current)
      if (finishTimerRef.current !== null) window.clearTimeout(finishTimerRef.current)
    }
  }, [])

  useEffect(() => {
    if (step !== 'progress') return
    const timer = window.setInterval(() => {
      setProgress(current => {
        const target = progressTargetRef.current
        if (current >= target) return current
        return Math.min(target, current + Math.max(0.8, (target - current) * 0.14))
      })
    }, PROGRESS_TICK_MS)
    return () => window.clearInterval(timer)
  }, [step])

  const scheduleAdvance = (target: number, delayMs: number): void => {
    clearAdvanceTimer()
    advanceTimerRef.current = window.setTimeout(() => {
      advanceTimerRef.current = null
      if (aliveRef.current) progressTargetRef.current = target
    }, delayMs)
  }

  const beginProgress = (target: number): void => {
    clearTimers()
    setErrorMessage(null)
    setTerminatedBlocking(false)
    setProgress(0)
    progressTargetRef.current = target
    setStep('progress')
  }

  const finishSuccess = (): void => {
    clearTimers()
    progressTargetRef.current = 100
    setProgress(100)
    finishTimerRef.current = window.setTimeout(() => {
      finishTimerRef.current = null
      if (aliveRef.current) setStep('done')
    }, FINISH_BEAT_MS)
  }

  const killErrorMessage = (error: unknown): string => {
    if (error instanceof SessionKillUnavailableError) return t('relocateKillUnsupported')
    if (error instanceof SessionKillError) {
      const names = error.remaining
        .map(item => sessionTitleOf(item.sessionId as SessionId))
        .join(t('relocateKillListSeparator'))
      return t('relocateKillFailed', { names })
    }
    return error instanceof Error ? error.message : String(error)
  }

  const startRelocate = (): void => {
    const path = draft.trim()
    const name = workspaceNameFromPath(path)
    if (name === undefined || validation !== undefined || inFlightRef.current) return
    inFlightRef.current = true
    setTargetPath(path)
    setTargetTitle(name)
    setBlockingSessions([])
    setHadBlockingSessions(false)
    setTerminatedCount(0)
    beginProgress(20)
    scheduleAdvance(88, PROGRESS_ADVANCE_MS)
    void relocateWorkspace(workspaceId, path, name)
      .then(() => {
        if (!aliveRef.current) return
        inFlightRef.current = false
        finishSuccess()
      })
      .catch((error: unknown) => {
        if (!aliveRef.current) return
        inFlightRef.current = false
        clearTimers()
        const active = relocationActiveSessions(error)
        if (active.length > 0) {
          setBlockingSessions(active)
          setHadBlockingSessions(true)
          setProgress(0)
          progressTargetRef.current = 0
          setErrorMessage(null)
          setStep('warning')
          return
        }
        setErrorMessage(localizeRelocateError(error))
        setErrorKind('relocate')
        setTerminatedBlocking(false)
        setStep('error')
      })
  }

  const runKillAndRelocate = (sessionIds: readonly SessionId[]): void => {
    if (inFlightRef.current) return
    inFlightRef.current = true
    beginProgress(20)
    void (async () => {
      let stage: RelocateErrorKind = 'kill'
      try {
        await killSessions(sessionIds)
        if (!aliveRef.current) return
        setTerminatedCount(current => current + new Set(sessionIds).size)
        setTerminatedBlocking(true)
        stage = 'relocate'
        progressTargetRef.current = 55
        scheduleAdvance(88, PROGRESS_ADVANCE_MS)
        await relocateWorkspace(workspaceId, targetPath, targetTitle)
        if (!aliveRef.current) return
        inFlightRef.current = false
        finishSuccess()
      } catch (error: unknown) {
        if (!aliveRef.current) return
        inFlightRef.current = false
        clearTimers()
        if (stage === 'kill') {
          setErrorMessage(killErrorMessage(error))
          setErrorKind('kill')
          setStep('error')
          return
        }
        const active = relocationActiveSessions(error)
        if (active.length > 0) {
          setBlockingSessions(active)
          setHadBlockingSessions(true)
          setProgress(0)
          progressTargetRef.current = 0
          setErrorMessage(t('relocateKillStillActive'))
          setStep('warning')
          return
        }
        setErrorMessage(localizeRelocateError(error))
        setErrorKind('relocate')
        setTerminatedBlocking(true)
        setStep('error')
      }
    })()
  }

  const confirmKill = (): void => {
    if (blockingSessions.length === 0) return
    runKillAndRelocate(blockingSessions.map(session => session.sessionId))
  }

  const retryKill = (): void => {
    if (blockingSessions.length === 0) return
    runKillAndRelocate(blockingSessions.map(session => session.sessionId))
  }

  const backToInput = (): void => {
    clearTimers()
    inFlightRef.current = false
    setErrorMessage(null)
    setErrorKind('relocate')
    setBlockingSessions([])
    setHadBlockingSessions(false)
    setTerminatedBlocking(false)
    setProgress(0)
    progressTargetRef.current = 0
    setStep('input')
  }

  const close = (): void => {
    if (step !== 'progress') onClose()
  }

  const stepStatus = (index: number): 'active' | 'done' | 'pending' | 'error' => {
    if (step === 'input') return index === 1 ? 'active' : 'pending'
    if (step === 'warning') return index === 1 ? 'done' : index === 2 ? 'active' : 'pending'
    if (step === 'progress') return index < 3 ? 'done' : 'active'
    if (step === 'done') return 'done'
    return index < 3 ? 'done' : 'error'
  }
  const lineStatus = (index: number): 'done' | 'pending' =>
    stepStatus(index + 1) === 'pending' ? 'pending' : 'done'

  const progressTitle = progress < 25
    ? (hadBlockingSessions ? t('relocateProgressStopping') : t('relocateProgressChecking'))
    : progress < 60
      ? t('relocateProgressMoving')
      : progress < 90
        ? t('relocateProgressMigrating')
        : t('relocateProgressFinishing')
  const progressSub = progress < 25
    ? (hadBlockingSessions
      ? t('relocateProgressStoppingSub', { n: blockingSessions.length })
      : t('relocateProgressCheckingSub'))
    : progress < 60
      ? t('relocateProgressMovingSub', { name: targetTitle })
      : progress < 90
        ? t('relocateProgressMigratingSub')
        : t('relocateProgressFinishingSub')

  const phaseStatus = (done: boolean, active: boolean): 'done' | 'active' | 'pending' =>
    done ? 'done' : active ? 'active' : 'pending'
  const phases = [
    {
      key: 'sessions',
      title: hadBlockingSessions ? t('relocatePhaseStop') : t('relocatePhaseCheck'),
      sub: hadBlockingSessions
        ? t('relocatePhaseStopSub', { n: blockingSessions.length })
        : t('relocatePhaseCheckSub'),
      status: phaseStatus(progress >= 25, progress < 25),
    },
    {
      key: 'move',
      title: t('relocatePhaseMove'),
      sub: t('relocatePhaseMoveSub', { from: sourceName, to: targetName }),
      status: phaseStatus(progress >= 60, progress >= 25 && progress < 60),
    },
    {
      key: 'records',
      title: t('relocatePhaseSessions'),
      sub: t('relocatePhaseSessionsSub'),
      status: phaseStatus(progress >= 90, progress >= 60 && progress < 90),
    },
    {
      key: 'finish',
      title: t('relocatePhaseFinish'),
      sub: t('relocatePhaseFinishSub'),
      status: phaseStatus(progress >= 100, progress >= 90 && progress < 100),
    },
  ]

  const footer: ReactNode = (() => {
    if (step === 'input') {
      return (
        <>
          <Button variant="outline" onClick={onClose}>{t('cancel')}</Button>
          <Button
            variant="primary"
            disabled={draft.trim() === '' || validation !== undefined}
            onClick={startRelocate}
          >
            {t('relocateStart')}
          </Button>
        </>
      )
    }
    if (step === 'warning') {
      return (
        <>
          <Button variant="outline" onClick={onClose}>{t('cancel')}</Button>
          <Button
            variant="primary"
            className={css.relocateDangerButton}
            onClick={confirmKill}
          >
            {t('relocateKillConfirm')}
          </Button>
        </>
      )
    }
    if (step === 'progress') {
      return (
        <div className={css.relocateFooter}>
          <div className={css.relocateFooterStatus}>
            <span className={css.relocateSpinner} />
            {t('relocateProgressFooter')}
          </div>
          <Button variant="primary" disabled>{t('relocateProgressButton')}</Button>
        </div>
      )
    }
    if (step === 'done') {
      return (
        <>
          {onRevealWorkspace !== undefined && (
            <Button
              variant="outline"
              onClick={() => {
                onRevealWorkspace(workspaceId)
                onClose()
              }}
            >
              {t('relocateDoneOpen')}
            </Button>
          )}
          <Button variant="primary" onClick={onClose}>{t('relocateDoneClose')}</Button>
        </>
      )
    }
    return (
      <>
        <Button variant="outline" onClick={onClose}>{t('relocateClose')}</Button>
        {errorKind === 'kill'
          ? (
            <Button
              variant="primary"
              disabled={blockingSessions.length === 0}
              onClick={retryKill}
            >
              {t('relocateRetry')}
            </Button>
          )
          : (
            <Button variant="primary" onClick={backToInput}>{t('relocateBackToPath')}</Button>
          )}
      </>
    )
  })()

  const steps = [
    { index: 1, label: t('relocatePathLabel') },
    { index: 2, label: t('relocateStepSessions') },
    { index: 3, label: t('relocateStepMigrate') },
  ]

  return (
    <Modal
      open
      onClose={close}
      closeLabel={t('cancel')}
      title={t('relocateWorkspaceTitle')}
      description={t('relocateDialogDescription', { name: workspaceTitle })}
      className={css.relocateDialog}
      contentClassName={css.relocateDialogContent}
      footer={footer}
    >
      <div className={css.relocateCurrentPathLine}>
        <span>{t('relocateCurrentPath')}</span>
        <code>{currentPath}</code>
      </div>

      <div className={css.relocateStepper}>
        {steps.map((stepInfo, position) => (
          <Fragment key={stepInfo.index}>
            {position > 0 && (
              <span className={css.relocateStepLine} data-status={lineStatus(position)} />
            )}
            <div className={css.relocateStep} data-status={stepStatus(stepInfo.index)}>
              <span className={css.relocateStepDot}>
                {stepStatus(stepInfo.index) === 'done'
                  ? <IconCheckOutlineRegular size={12} />
                  : stepStatus(stepInfo.index) === 'error'
                    ? '!'
                    : stepInfo.index}
              </span>
              <span className={css.relocateStepLabel}>{stepInfo.label}</span>
            </div>
          </Fragment>
        ))}
      </div>

      {step === 'input' && (
        <div className={css.relocateStateBody}>
          <div className={css.relocateFieldLabel}>{t('relocatePathLabel')}</div>
          <div className={css.relocatePathInput}>
            <IconFolderCloseRegular size={16} />
            <input
              value={draft}
              aria-label={t('relocatePathLabel')}
              placeholder={t('relocatePathPlaceholder')}
              autoFocus
              onFocus={event => { event.target.select() }}
              onChange={event => {
                setDraft(event.target.value)
                setDirty(true)
              }}
              onCompositionStart={() => { composingRef.current = true }}
              onCompositionEnd={() => { composingRef.current = false }}
              onKeyDown={event => {
                if (event.key === 'Enter' && !composingRef.current) {
                  event.preventDefault()
                  startRelocate()
                }
              }}
            />
            <span className={css.relocateInputBadge}>{t('relocateNewNameBadge')}</span>
          </div>
          {hint !== undefined && <div className={css.relocateHint}>{hint}</div>}
          {dirty && validation !== undefined && (
            <div className={css.dialogError} role="alert">{validation}</div>
          )}
          <div className={css.relocatePathPreview}>
            <div className={css.relocatePathPreviewCol}>
              <span className={css.relocateMiniLabel}>{t('relocateCurrentShort')}</span>
              <code>{currentPath}</code>
            </div>
            <span className={css.relocatePreviewArrow} aria-hidden="true">→</span>
            <div className={css.relocatePathPreviewCol}>
              <span className={css.relocateMiniLabel}>{t('relocateTargetShort')}</span>
              <code>{draft.trim() === '' ? '—' : draft.trim()}</code>
            </div>
          </div>
          <div className={css.relocateNote}>
            <IconInfoOutlineRegular size={14} />
            <span>{t('relocateInputNote')}</span>
          </div>
        </div>
      )}

      {step === 'warning' && (
        <div className={css.relocateStateBody}>
          <div className={css.relocateWarningBanner}>
            <span className={css.relocateWarningIcon}>
              <IconWarningOutlineRegular size={15} />
            </span>
            <div>
              <div className={css.relocateWarningTitle}>
                {t('relocateWarningTitle', { n: blockingSessions.length })}
              </div>
              <div className={css.relocateWarningDesc}>{t('relocateWarningDesc')}</div>
            </div>
          </div>
          <ul className={css.relocateSessionList}>
            {blockingSessions.map((session) => {
              const pill = relocationSessionPill(session, t)
              return (
                <li key={session.sessionId} className={css.relocateSessionRow}>
                  <span className={css.relocateSessionDot} data-tone={pill.tone} />
                  <div className={css.relocateSessionMain}>
                    <span className={css.relocateSessionTitle}>
                      {sessionTitleOf(session.sessionId)}
                    </span>
                    <span className={css.relocateSessionSub}>
                      {relocationActivityLabel(session, t)}
                    </span>
                  </div>
                  <span className={css.relocatePill} data-tone={pill.tone}>{pill.label}</span>
                </li>
              )
            })}
          </ul>
          {errorMessage !== null && (
            <div className={css.dialogError} role="alert">{errorMessage}</div>
          )}
          <div className={css.relocateNote}>
            <IconInfoOutlineRegular size={14} />
            <span>{t('relocateWarningNote')}</span>
          </div>
        </div>
      )}

      {step === 'progress' && (
        <div className={css.relocateStateBody}>
          <div className={css.relocateProgressHead}>
            <div>
              <div className={css.relocateProgressTitle}>{progressTitle}</div>
              <div className={css.relocateProgressSub}>{progressSub}</div>
            </div>
            <div className={css.relocateProgressPercent}>{Math.round(progress)}%</div>
          </div>
          <div
            className={css.relocateProgressTrack}
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(progress)}
            aria-label={progressTitle}
          >
            <div className={css.relocateProgressFill} style={{ width: `${progress}%` }} />
          </div>
          <div className={css.relocatePhaseList}>
            {phases.map(phase => (
              <div key={phase.key} className={css.relocatePhase} data-status={phase.status}>
                <span className={css.relocatePhaseIcon}>
                  {phase.status === 'done'
                    ? <IconCheckOutlineRegular size={11} />
                    : phase.status === 'active'
                      ? <span className={css.relocateSpinner} />
                      : null}
                </span>
                <div>
                  <div className={css.relocatePhaseTitle}>{phase.title}</div>
                  <div className={css.relocatePhaseSub}>{phase.sub}</div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {step === 'done' && (
        <div className={css.relocateResult}>
          <div className={css.relocateResultIcon} data-tone="success">
            <IconCheckOutlineRegular size={24} />
          </div>
          <div className={css.relocateResultTitle}>{t('relocateDoneTitle')}</div>
          <div className={css.relocateResultDesc}>{t('relocateDoneDescription')}</div>
          <div className={css.relocateResultPath}>
            <span className={css.relocateMiniLabel}>{t('relocateDonePath')}</span>
            <code>{targetPath}</code>
          </div>
          <div className={css.relocateResultStats}>
            <span>{t('relocateDoneDir')}</span>
            <span aria-hidden="true">·</span>
            <span>{t('relocateDoneSessions')}</span>
            <span aria-hidden="true">·</span>
            <span>
              {terminatedCount > 0
                ? t('relocateDoneTerminated', { n: terminatedCount })
                : t('relocateDoneNoBlocking')}
            </span>
          </div>
        </div>
      )}

      {step === 'error' && (
        <div className={css.relocateResult}>
          <div className={css.relocateResultIcon} data-tone="error">
            <IconWarningOutlineRegular size={24} />
          </div>
          <div className={css.relocateResultTitle}>{t('relocateErrorTitle')}</div>
          <div className={css.relocateResultDesc}>{errorMessage ?? t('relocateErrorTitle')}</div>
          <div className={css.relocateResultPath}>
            <span className={css.relocateMiniLabel}>{t('relocatePathLabel')}</span>
            <code>{targetPath}</code>
          </div>
          <div className={css.relocateResultNote}>
            <IconInfoOutlineRegular size={14} />
            <span>
              {errorKind === 'kill'
                ? t('relocateErrorNoteKill')
                : terminatedBlocking
                  ? t('relocateErrorNoteTerminated')
                  : t('relocateErrorNoteOriginal')}
            </span>
          </div>
        </div>
      )}
    </Modal>
  )
}
