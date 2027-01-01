/**
 * Everything the outcome of an MFA flow says about how the flow got there: what it repeated, how long it took and where it ended.
 * What the outcome needs beyond the machine's context is worked out here, from one transition at a time.
 */
import type {MfaActorId} from '@components/MultifactorAuthentication/machine/machineEvents';

import type {MFAError} from '@libs/MultifactorAuthentication/shared/MFAResult';

import CONST from '@src/CONST';

import type {FlowPosition, FlowStep, FlowTransition, RecoveryCause} from './flowTransition';

import {AWAITED_ACTORS, INITIAL_POSITION, isLostAnswerError, isNoResponse} from './flowTransition';

const {MFA_STATE, REASON} = CONST.MULTIFACTOR_AUTHENTICATION;

/** One request from the moment it goes out until its answer comes or the flow stops waiting for it. */
type PendingRequest = {
    actorId: MfaActorId;
    startedAt: number;

    /** Whether the device was online for the whole wait so far. */
    wasOnline: boolean;
};

/** Requests the flow sends again by itself, counted by what is sent and why. */
type AutomaticRetryCounter =
    /** Requests for a new authorization challenge after its answer was lost. */
    | 'challengeRetries'
    /** Re-sends of the scenario action after its answer was lost. */
    | 'resendsAfterNoResponse'
    /** Re-sends of the scenario action after it took too long. */
    | 'resendsAfterTimeout';

/** The step each retried request goes out in. */
const RETRY_STEPS: Record<AutomaticRetryCounter, FlowStep> = {
    challengeRetries: MFA_STATE.SIGNING_CHALLENGE,
    resendsAfterNoResponse: MFA_STATE.AWAITING_RESULT,
    resendsAfterTimeout: MFA_STATE.AWAITING_RESULT,
};

type FlowHistory = Record<AutomaticRetryCounter, number> & {
    startedAt: number;

    /** Where the flow was after the previous event. */
    position: FlowPosition;
    isRegistrationComplete: boolean;

    /** The failure the flow's first recovery started from. */
    recoveredFrom: RecoveryCause | undefined;

    /** Retries the user started with a fresh challenge after the app couldn't confirm the result. */
    userRetries: number;

    /** The counter of a retry that hasn't gone out yet. It is counted once its request goes out, since the user can leave while it waits for the network. */
    pendingRetry: AutomaticRetryCounter | undefined;

    /** The step the cancel dialog was last opened in. Opening it stops the biometric or passkey prompt, so the flow waits in another step behind it. */
    cancelDialogStep: FlowStep | undefined;

    /**
     * The step the user gave up in, set once they confirm the cancel dialog. The machine marks only a cancel it runs, and offline it ends
     * the flow without running one.
     */
    cancelledInStep: FlowStep | undefined;
    pendingRequest: PendingRequest | undefined;

    /** How long the last scenario action took. For the wallet it includes the time the user spent in the native sheet. */
    scenarioActionDurationMs: number | undefined;

    /** Whether the device was online for the whole of the last wait whose answer was lost. Undefined when no answer was. */
    wasOnlineThroughLostWait: boolean | undefined;

    /** The same for the last lost scenario action. It is kept apart, because a challenge lost later says nothing about that action. */
    wasOnlineThroughLostAction: boolean | undefined;
};

function createFlowHistory(): FlowHistory {
    return {
        startedAt: Date.now(),
        position: INITIAL_POSITION,
        isRegistrationComplete: false,
        recoveredFrom: undefined,
        userRetries: 0,
        challengeRetries: 0,
        resendsAfterNoResponse: 0,
        resendsAfterTimeout: 0,
        pendingRetry: undefined,
        cancelDialogStep: undefined,
        cancelledInStep: undefined,
        pendingRequest: undefined,
        scenarioActionDurationMs: undefined,
        wasOnlineThroughLostWait: undefined,
        wasOnlineThroughLostAction: undefined,
    };
}

/**
 * Names a step for the outcome, so all its fields call the scenario action the same. `awaitingResult` doesn't say whose result it is, so the
 * name of the state around it is used. The other step in that state, a cancel in flight, is never reported: the step the cancel was asked in is.
 */
function getReportedStep(step: FlowStep): FlowStep {
    return step === MFA_STATE.AWAITING_RESULT ? MFA_STATE.EXECUTING_SCENARIO_ACTION : step;
}

function getRecoveredFrom(history: FlowHistory, {from, result}: FlowTransition, recoveryAttempts: number): FlowHistory['recoveredFrom'] {
    // The machine counts a recovery in the same transition that brings its cause, so the first result with a reason once the count is
    // above zero is the cause. Every later one belongs to another failure.
    if (history.recoveredFrom || recoveryAttempts === 0 || !result?.reason) {
        return history.recoveredFrom;
    }
    return {reason: result.reason, step: getReportedStep(from.step)};
}

/** Returns only the fields of automatic retries this transition changes. */
function getRetryChanges(history: FlowHistory, {from, to, result}: FlowTransition): Partial<Pick<FlowHistory, AutomaticRetryCounter | 'pendingRetry'>> {
    const {pendingRetry} = history;
    if (to.step === MFA_STATE.AWAITING_CHALLENGE_RETRY && from.step === MFA_STATE.SIGNING_CHALLENGE) {
        return {pendingRetry: 'challengeRetries'};
    }
    if (to.step === MFA_STATE.AWAITING_RESEND && from.step === MFA_STATE.AWAITING_RESULT) {
        // Without a result the request was given up on, because it took too long.
        return {pendingRetry: result ? 'resendsAfterNoResponse' : 'resendsAfterTimeout'};
    }
    if (pendingRetry && to.step === RETRY_STEPS[pendingRetry]) {
        return {pendingRetry: undefined, [pendingRetry]: history[pendingRetry] + 1};
    }
    return {};
}

function getPendingRequest({pendingRequest}: FlowHistory, {from, to, result}: FlowTransition): PendingRequest | undefined {
    const actorId = AWAITED_ACTORS.get(to.step);
    if (actorId && actorId !== AWAITED_ACTORS.get(from.step)) {
        return {actorId, startedAt: Date.now(), wasOnline: !to.isOffline};
    }
    // A confirmed cancel can hold the scenario action's answer and stay in its step, although that wait is over.
    if (!pendingRequest || pendingRequest.actorId !== actorId || pendingRequest.actorId === result?.actorId) {
        return undefined;
    }
    return {...pendingRequest, wasOnline: pendingRequest.wasOnline && !to.isOffline};
}

function isScenarioAction(request: PendingRequest | undefined): request is PendingRequest {
    return request?.actorId === 'executeScenarioAction';
}

/**
 * Whether the request the flow just stopped waiting for got no answer. A request that failed on the way says so in its result. The flow can also give
 * up on a scenario action that is still running, on a timeout or because the user left.
 */
function isAnswerLost(request: PendingRequest, {result}: FlowTransition): boolean {
    if (result?.actorId === request.actorId) {
        return isNoResponse(result);
    }
    return isScenarioAction(request);
}

/** Returns the history after one more transition. `recoveryAttempts` comes from the machine, which limits them. */
function addToHistory(history: FlowHistory, transition: FlowTransition, recoveryAttempts: number): FlowHistory {
    const {eventType, from, to, result} = transition;
    const pendingRequest = getPendingRequest(history, transition);
    const endedRequest = history.pendingRequest?.actorId === pendingRequest?.actorId ? undefined : history.pendingRequest;
    const endedAction = isScenarioAction(endedRequest) ? endedRequest : undefined;
    const lostRequest = endedRequest && isAnswerLost(endedRequest, transition) ? endedRequest : undefined;
    const isStepChanged = to.step !== from.step;
    const isCancelDialogOpened = to.isCancelConfirmVisible && !from.isCancelConfirmVisible;

    return {
        ...history,
        ...getRetryChanges(history, transition),
        position: to,
        isRegistrationComplete: history.isRegistrationComplete || (result?.actorId === 'registerCredential' && !result.hasFailed),
        recoveredFrom: getRecoveredFrom(history, transition, recoveryAttempts),
        // The machine ignores these two events when its guards refuse them, so they count only when they moved the flow.
        userRetries: history.userRetries + (eventType === 'RETRY_WITH_NEW_CHALLENGE' && isStepChanged ? 1 : 0),
        cancelledInStep: eventType === 'CONFIRM_CANCEL' && isStepChanged ? (history.cancelDialogStep ?? from.step) : history.cancelledInStep,
        cancelDialogStep: isCancelDialogOpened ? from.step : history.cancelDialogStep,
        pendingRequest,
        scenarioActionDurationMs: endedAction ? Date.now() - endedAction.startedAt : history.scenarioActionDurationMs,
        wasOnlineThroughLostWait: lostRequest ? lostRequest.wasOnline : history.wasOnlineThroughLostWait,
        wasOnlineThroughLostAction: isScenarioAction(lostRequest) ? lostRequest.wasOnline : history.wasOnlineThroughLostAction,
    };
}

/** Whether the device was online while the answer behind this error was lost. Undefined for an error no lost answer explains. */
function getWasOnlineThroughWait({wasOnlineThroughLostWait, wasOnlineThroughLostAction}: FlowHistory, error: MFAError | undefined): boolean | undefined {
    if (!error || !isLostAnswerError(error)) {
        return undefined;
    }
    return error.reason === REASON.LOCAL_ERRORS.UNCONFIRMED ? wasOnlineThroughLostAction : wasOnlineThroughLostWait;
}

/** The fields of the outcome that come from the history. */
type HistorySummary = Record<AutomaticRetryCounter, number> &
    Pick<FlowHistory, 'isRegistrationComplete' | 'recoveredFrom' | 'userRetries' | 'scenarioActionDurationMs'> & {
        /** Whether the user confirmed the cancel dialog, also offline, where the flow ends without running the cancel. */
        isCancelConfirmed: boolean;

        /** The last step before the flow ended. For a confirmed cancel it is the step the user opened its dialog in. */
        endedInStep: FlowStep;

        /** From the start of the flow to its outcome, including the time it waited on the user. */
        flowDurationMs: number;

        /** Whether the device was online for the whole wait whose lost answer ended the flow. Undefined when another reason did. */
        wasOnlineThroughWait: boolean | undefined;
    };

/**
 * Sums the history up for the outcome.
 * @param lastStep The step the flow was in before the event that ended it.
 * @param error The error the flow ended with.
 */
function summarizeHistory(history: FlowHistory, lastStep: FlowStep, error: MFAError | undefined): HistorySummary {
    const {
        startedAt,
        isRegistrationComplete,
        recoveredFrom,
        userRetries,
        challengeRetries,
        resendsAfterNoResponse,
        resendsAfterTimeout,
        cancelledInStep,
        pendingRequest,
        scenarioActionDurationMs,
    } = history;
    const now = Date.now();
    return {
        isRegistrationComplete,
        recoveredFrom,
        userRetries,
        challengeRetries,
        resendsAfterNoResponse,
        resendsAfterTimeout,
        isCancelConfirmed: cancelledInStep !== undefined,
        // After a confirmed cancel the flow only finds out how it ended, so the step the user left says more.
        endedInStep: getReportedStep(cancelledInStep ?? lastStep),
        // An action still running when the flow is cut off counts up to that moment.
        scenarioActionDurationMs: isScenarioAction(pendingRequest) ? now - pendingRequest.startedAt : scenarioActionDurationMs,
        flowDurationMs: now - startedAt,
        wasOnlineThroughWait: getWasOnlineThroughWait(history, error),
    };
}

export {addToHistory, createFlowHistory, summarizeHistory};
export type {FlowHistory, HistorySummary};
