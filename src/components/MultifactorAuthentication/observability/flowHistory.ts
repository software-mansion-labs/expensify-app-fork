/**
 * Everything the outcome of an MFA flow says about how the flow got there: what it repeated, how long it took and where it ended.
 * The machine keeps only what its guards read, so the rest is worked out here from one transition at a time.
 */
import type {MfaActorId} from '@components/MultifactorAuthentication/machine/machineEvents';

import type {MultifactorAuthenticationReason} from '@libs/MultifactorAuthentication/shared/types';

import CONST from '@src/CONST';

import type {FlowPosition, FlowStep, FlowTransition, RecoveryCause} from './flowTransition';
import type {MFAFlowOutcome} from './trackMFAFlowOutcome';

import {AWAITED_ACTORS, INITIAL_POSITION} from './flowTransition';

const {MFA_STATE, REASON} = CONST.MULTIFACTOR_AUTHENTICATION;

const CANCEL_STEPS: ReadonlySet<FlowStep> = new Set([MFA_STATE.CANCELLING, MFA_STATE.CANCELLING_IN_FLIGHT]);

/** One request from the moment it goes out until its answer comes or the flow stops waiting for it. */
type PendingRequest = {
    actorId: MfaActorId;
    startedAt: number;

    /** Whether the device was online for the whole wait so far. */
    wasOnline: boolean;
};

type ResendCounter = 'resendsAfterNoResponse' | 'resendsAfterTimeout';

type FlowHistory = Record<ResendCounter, number> & {
    startedAt: number;

    /** Where the flow was after the previous event. */
    position: FlowPosition;
    isRegistrationComplete: boolean;

    /** The failure the flow's first recovery started from. */
    recoveredFrom: RecoveryCause | undefined;
    userRetries: number;

    /** The counter of a re-send that hasn't gone out yet. It is counted once its request goes out, since the user can leave while it waits for the network. */
    pendingResend: ResendCounter | undefined;

    /** Whether the user confirmed a cancel. The machine marks only a cancel it runs, and offline it ends the flow without running one. */
    isCancelConfirmed: boolean;

    /** The step the user confirmed a cancel in, when the machine ran it. */
    cancelledInStep: FlowStep | undefined;
    pendingRequest: PendingRequest | undefined;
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
        resendsAfterNoResponse: 0,
        resendsAfterTimeout: 0,
        pendingResend: undefined,
        isCancelConfirmed: false,
        cancelledInStep: undefined,
        pendingRequest: undefined,
        scenarioActionDurationMs: undefined,
        wasOnlineThroughLostWait: undefined,
        wasOnlineThroughLostAction: undefined,
    };
}

function getRecoveredFrom(history: FlowHistory, {from, result}: FlowTransition, recoveryAttempts: number): FlowHistory['recoveredFrom'] {
    // The machine counts a recovery in the same transition that brings its cause, so the first result with a reason once the count is
    // above zero is the cause. Every later one belongs to another failure.
    if (history.recoveredFrom || recoveryAttempts === 0 || !result?.reason) {
        return history.recoveredFrom;
    }
    // The scenario action reports under the name of the state around it, which existing queries filter on.
    return {reason: result.reason, step: from.step === MFA_STATE.AWAITING_RESULT ? MFA_STATE.EXECUTING_SCENARIO_ACTION : from.step};
}

/** Returns only the re-send fields this transition changes. */
function getResendChanges(history: FlowHistory, {from, to, result}: FlowTransition): Partial<Pick<FlowHistory, ResendCounter | 'pendingResend'>> {
    const {pendingResend} = history;
    if (to.step === MFA_STATE.AWAITING_RESEND && from.step === MFA_STATE.AWAITING_RESULT) {
        // Without a result the request was given up on, because it took too long.
        return {pendingResend: result ? 'resendsAfterNoResponse' : 'resendsAfterTimeout'};
    }
    if (to.step === MFA_STATE.AWAITING_RESULT && pendingResend) {
        return {pendingResend: undefined, [pendingResend]: history[pendingResend] + 1};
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
        return result.reason === REASON.LOCAL_ERRORS.NO_RESPONSE;
    }
    return isScenarioAction(request);
}

/** Returns the history after one more transition. `recoveryAttempts` comes from the machine, which limits them. */
function addToHistory(history: FlowHistory, transition: FlowTransition, recoveryAttempts: number): FlowHistory {
    const {eventName, from, to, result} = transition;
    const pendingRequest = getPendingRequest(history, transition);
    const endedRequest = history.pendingRequest?.actorId === pendingRequest?.actorId ? undefined : history.pendingRequest;
    const endedAction = isScenarioAction(endedRequest) ? endedRequest : undefined;
    const lostRequest = endedRequest && isAnswerLost(endedRequest, transition) ? endedRequest : undefined;
    const hasMoved = to.step !== from.step;

    return {
        ...history,
        ...getResendChanges(history, transition),
        position: to,
        isRegistrationComplete: history.isRegistrationComplete || (result?.actorId === 'registerCredential' && !result.hasFailed),
        recoveredFrom: getRecoveredFrom(history, transition, recoveryAttempts),
        // The machine ignores these two events when its guards refuse them, so they count only when they moved the flow.
        userRetries: history.userRetries + (eventName === 'RETRY_WITH_NEW_CHALLENGE' && hasMoved ? 1 : 0),
        isCancelConfirmed: history.isCancelConfirmed || (eventName === 'CONFIRM_CANCEL' && hasMoved),
        cancelledInStep: CANCEL_STEPS.has(to.step) && !CANCEL_STEPS.has(from.step) ? from.step : history.cancelledInStep,
        pendingRequest,
        scenarioActionDurationMs: endedAction ? Date.now() - endedAction.startedAt : history.scenarioActionDurationMs,
        wasOnlineThroughLostWait: lostRequest ? lostRequest.wasOnline : history.wasOnlineThroughLostWait,
        wasOnlineThroughLostAction: isScenarioAction(lostRequest) ? lostRequest.wasOnline : history.wasOnlineThroughLostAction,
    };
}

/** Whether the device was online while the answer behind this error was lost. Undefined for an error no lost answer explains. */
function getWasOnlineThroughWait({wasOnlineThroughLostWait, wasOnlineThroughLostAction}: FlowHistory, reason: MultifactorAuthenticationReason | undefined): boolean | undefined {
    if (reason === REASON.LOCAL_ERRORS.UNCONFIRMED) {
        return wasOnlineThroughLostAction;
    }
    return reason === REASON.LOCAL_ERRORS.NO_RESPONSE ? wasOnlineThroughLostWait : undefined;
}

/** The fields of the outcome that come from the history. */
type HistorySummary = Pick<
    MFAFlowOutcome,
    'isRegistrationComplete' | 'recoveredFrom' | 'userRetries' | ResendCounter | 'isCancelConfirmed' | 'endedInStep' | 'scenarioActionDurationMs' | 'flowDurationMs' | 'wasOnlineThroughWait'
>;

/**
 * Sums the history up for the outcome.
 * @param lastStep The step the flow was in before the event that ended it.
 * @param reason The error the flow ended with.
 */
function summarizeHistory(history: FlowHistory, lastStep: FlowStep, reason: MultifactorAuthenticationReason | undefined): HistorySummary {
    const {
        startedAt,
        isRegistrationComplete,
        recoveredFrom,
        userRetries,
        resendsAfterNoResponse,
        resendsAfterTimeout,
        isCancelConfirmed,
        cancelledInStep,
        pendingRequest,
        scenarioActionDurationMs,
    } = history;
    const now = Date.now();
    return {
        isRegistrationComplete,
        recoveredFrom,
        userRetries,
        resendsAfterNoResponse,
        resendsAfterTimeout,
        isCancelConfirmed,
        // While a cancel runs the flow only waits for it, so the step the user left says more.
        endedInStep: (CANCEL_STEPS.has(lastStep) && cancelledInStep) || lastStep,
        // An action still running when the flow is cut off counts up to that moment.
        scenarioActionDurationMs: isScenarioAction(pendingRequest) ? now - pendingRequest.startedAt : scenarioActionDurationMs,
        flowDurationMs: now - startedAt,
        wasOnlineThroughWait: getWasOnlineThroughWait(history, reason),
    };
}

export {addToHistory, createFlowHistory, summarizeHistory};
export type {FlowHistory};
