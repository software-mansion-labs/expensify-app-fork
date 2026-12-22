/**
 * Everything the outcome of an MFA flow says about how the flow got there: what it repeated, how long it took and where it ended.
 * The machine keeps only what its guards read, so the rest is worked out here from one transition at a time.
 */
import type {MfaActorId} from '@components/MultifactorAuthentication/machine/machineEvents';

import type {MultifactorAuthenticationReason} from '@libs/MultifactorAuthentication/shared/types';

import CONST from '@src/CONST';

import type {FlowPosition, FlowTransition} from './flowTransition';

import {AWAITED_ACTORS, INITIAL_POSITION} from './flowTransition';

const {MFA_STATE, REASON} = CONST.MULTIFACTOR_AUTHENTICATION;

const CANCEL_STEPS: ReadonlySet<string> = new Set([MFA_STATE.CANCELLING, MFA_STATE.CANCELLING_IN_FLIGHT]);

/** One request from the moment it goes out until its answer comes or the flow stops waiting for it. */
type Wait = {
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
    recoveredFrom: {reason: MultifactorAuthenticationReason; step: string} | undefined;
    userRetries: number;

    /** The counter of a re-send that hasn't gone out yet. It counts only then, since the user can leave while it waits for the network. */
    pendingResend: ResendCounter | undefined;

    /** The step the user confirmed a cancel in. */
    cancelledAt: string | undefined;
    wait: Wait | undefined;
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
        cancelledAt: undefined,
        wait: undefined,
        scenarioActionDurationMs: undefined,
        wasOnlineThroughLostWait: undefined,
        wasOnlineThroughLostAction: undefined,
    };
}

function getRecoveredFrom(history: FlowHistory, {from, result}: FlowTransition, recoveryAttempts: number): FlowHistory['recoveredFrom'] {
    if (history.recoveredFrom || recoveryAttempts === 0 || !result?.reason) {
        return history.recoveredFrom;
    }
    // The scenario action reports under the name of the state around it, which existing queries filter on.
    return {reason: result.reason, step: from.step === MFA_STATE.AWAITING_RESULT ? MFA_STATE.EXECUTING_SCENARIO_ACTION : from.step};
}

function getResends(history: FlowHistory, {from, to, result}: FlowTransition): Pick<FlowHistory, ResendCounter | 'pendingResend'> {
    const {pendingResend, resendsAfterNoResponse, resendsAfterTimeout} = history;
    if (to.step === MFA_STATE.AWAITING_RESEND && from.step === MFA_STATE.AWAITING_RESULT) {
        // Without a result the request was given up on, because it took too long.
        return {resendsAfterNoResponse, resendsAfterTimeout, pendingResend: result ? 'resendsAfterNoResponse' : 'resendsAfterTimeout'};
    }
    if (to.step !== MFA_STATE.AWAITING_RESULT || !pendingResend) {
        return {resendsAfterNoResponse, resendsAfterTimeout, pendingResend};
    }
    return {resendsAfterNoResponse, resendsAfterTimeout, pendingResend: undefined, [pendingResend]: history[pendingResend] + 1};
}

function getWait({wait}: FlowHistory, {from, to, result}: FlowTransition): Wait | undefined {
    const actorId = AWAITED_ACTORS.get(to.step);
    if (actorId && actorId !== AWAITED_ACTORS.get(from.step)) {
        return {actorId, startedAt: Date.now(), wasOnline: !to.isOffline};
    }
    // A confirmed cancel can hold the scenario action's answer and stay in its step, although that wait is over.
    if (!wait || wait.actorId !== actorId || wait.actorId === result?.actorId) {
        return undefined;
    }
    return {...wait, wasOnline: wait.wasOnline && !to.isOffline};
}

/**
 * Whether the wait that just ended got no answer. A request that failed on the way says so in its result. The flow can also give
 * up on a scenario action that is still running, on a timeout or because the user left.
 */
function isAnswerLost({actorId}: Wait, {result}: FlowTransition): boolean {
    if (result?.actorId === actorId) {
        return result.reason === REASON.LOCAL_ERRORS.NO_RESPONSE;
    }
    return actorId === 'executeScenarioAction';
}

/** Returns the history after one more transition. `recoveryAttempts` comes from the machine, which limits them. */
function addToHistory(history: FlowHistory, transition: FlowTransition, recoveryAttempts: number): FlowHistory {
    const {eventName, from, to, result} = transition;
    const wait = getWait(history, transition);
    const endedWait = history.wait && history.wait.actorId !== wait?.actorId ? history.wait : undefined;
    const endedAction = endedWait?.actorId === 'executeScenarioAction' ? endedWait : undefined;
    const lostWait = endedWait && isAnswerLost(endedWait, transition) ? endedWait : undefined;
    const lostAction = lostWait && endedAction;

    return {
        ...history,
        ...getResends(history, transition),
        position: to,
        isRegistrationComplete: history.isRegistrationComplete || (result?.actorId === 'registerCredential' && !result.hasFailed),
        recoveredFrom: getRecoveredFrom(history, transition, recoveryAttempts),
        userRetries: history.userRetries + (eventName === 'RETRY_WITH_NEW_CHALLENGE' && to.step !== from.step ? 1 : 0),
        cancelledAt: CANCEL_STEPS.has(to.step) && !CANCEL_STEPS.has(from.step) ? from.step : history.cancelledAt,
        wait,
        scenarioActionDurationMs: endedAction ? Date.now() - endedAction.startedAt : history.scenarioActionDurationMs,
        wasOnlineThroughLostWait: lostWait ? lostWait.wasOnline : history.wasOnlineThroughLostWait,
        wasOnlineThroughLostAction: lostAction ? lostAction.wasOnline : history.wasOnlineThroughLostAction,
    };
}

/** Whether the device was online while the answer behind this error was lost. Undefined for an error no lost answer explains. */
function getWasOnlineThroughWait({wasOnlineThroughLostWait, wasOnlineThroughLostAction}: FlowHistory, reason: MultifactorAuthenticationReason | undefined): boolean | undefined {
    if (reason === REASON.LOCAL_ERRORS.UNCONFIRMED) {
        return wasOnlineThroughLostAction;
    }
    return reason === REASON.LOCAL_ERRORS.NO_RESPONSE ? wasOnlineThroughLostWait : undefined;
}

/**
 * Sums the history up for the outcome.
 * @param lastStep The step the flow was in before the event that ended it.
 * @param reason The error the flow ended with.
 */
function summarizeHistory(history: FlowHistory, lastStep: string, reason: MultifactorAuthenticationReason | undefined) {
    const {startedAt, isRegistrationComplete, recoveredFrom, userRetries, resendsAfterNoResponse, resendsAfterTimeout, cancelledAt, wait, scenarioActionDurationMs} = history;
    const now = Date.now();
    return {
        isRegistrationComplete,
        recoveredFrom,
        userRetries,
        resendsAfterNoResponse,
        resendsAfterTimeout,
        // While a cancel runs the flow only waits for it, so the step the user left says more.
        endedAt: (CANCEL_STEPS.has(lastStep) && cancelledAt) || lastStep,
        // An action still running when the flow is cut off counts up to that moment.
        scenarioActionDurationMs: wait?.actorId === 'executeScenarioAction' ? now - wait.startedAt : scenarioActionDurationMs,
        flowDurationMs: now - startedAt,
        wasOnlineThroughWait: getWasOnlineThroughWait(history, reason),
    };
}

export {addToHistory, createFlowHistory, summarizeHistory};
export type {FlowHistory};
