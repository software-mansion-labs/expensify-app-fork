/**
 * Telemetry of the MFA flow. The recorder watches the machine through XState's `inspect`, so the machine itself knows nothing
 * about logs or Sentry, and every way out of a started flow reports exactly one outcome. Only a flow cut off without a new
 * snapshot has none: when the app is killed, or when an exception inside a transition stops the machine.
 */
import captureRegistrationState from '@components/MultifactorAuthentication/biometrics/captureRegistrationState';
import type {MFARegistrationStateSnapshot} from '@components/MultifactorAuthentication/biometrics/captureRegistrationState';
import type {MfaMachineEvent} from '@components/MultifactorAuthentication/machine/machineEvents';
import type {MfaSnapshot} from '@components/MultifactorAuthentication/machine/mfaMachine';
import type {MfaContext, MultifactorAuthenticationInitEvent} from '@components/MultifactorAuthentication/machine/types';

import {getCurrentUserEmail} from '@libs/CurrentUserStore';
import {getErrorNameAndCode} from '@libs/ErrorUtils';
import Log from '@libs/Log';
import {createLocalMFAError} from '@libs/MultifactorAuthentication/shared/MFAResult';
import {getIsOffline} from '@libs/NetworkState';

import CONST from '@src/CONST';

import type {InspectionEvent} from 'xstate';

import type {FlowHistory} from './flowHistory';
import type {FlowStep, FlowTransition} from './flowTransition';
import type {MFAFlowExit, MFAFlowOutcome} from './trackMFAFlowOutcome';

import addMFABreadcrumb from './breadcrumbs';
import {addToHistory, createFlowHistory, summarizeHistory} from './flowHistory';
import {getEventName, getFlowTransition} from './flowTransition';
import trackMFAFlowOutcome from './trackMFAFlowOutcome';
import trackMFAFlowSessionChange from './trackMFAFlowSessionChange';
import trackMFAFlowStart from './trackMFAFlowStart';

const {MFA_STATE, FLOW_EXIT, REASON, MAX_NETWORK_BREADCRUMBS} = CONST.MULTIFACTOR_AUTHENTICATION;

/** What the recorder knows about the flow in progress. */
type FlowRecord = {
    scenarioName: MultifactorAuthenticationInitEvent['scenarioName'];
    accountID: number;

    /** The logger stamps lines with the email current at that moment, so a different one means the outcome lands in someone else's logs. */
    sessionEmail: string | null;

    startState: MFARegistrationStateSnapshot;
    isOutcomeReported: boolean;

    history: FlowHistory;

    /** The machine's context after the last recorded event. */
    context: MfaContext;
    networkBreadcrumbCount: number;
    reportFailure: (error: unknown) => void;
};

/** Reports that the telemetry itself failed. The exception's message may hold flow data, so only its name and code are logged. */
function reportRecorderFailure(error: unknown) {
    try {
        Log.warn('[MFA] Flow telemetry failed', {mfa: getErrorNameAndCode(error)});
    } catch {
        // The logger is what failed, so there is nowhere left to report it, and an exception here would break the flow.
    }
}

/** Returns a reporter that logs only its first failure, because a broken Sentry fails on every step of the flow. */
function createFailureReporter(): FlowRecord['reportFailure'] {
    let hasReported = false;
    return (error) => {
        if (hasReported) {
            return;
        }
        hasReported = true;
        reportRecorderFailure(error);
    };
}

function createFlowRecord(event: MultifactorAuthenticationInitEvent, context: MfaContext): FlowRecord {
    return {
        scenarioName: event.scenarioName,
        accountID: event.accountID,
        sessionEmail: getCurrentUserEmail(),
        startState: event.registrationStateAtStart,
        isOutcomeReported: false,
        history: createFlowHistory(),
        context,
        networkBreadcrumbCount: 0,
        reportFailure: createFailureReporter(),
    };
}

type FlowBreadcrumb = {
    message: string;

    /** Whether only the network changed. A flaky connection can do that endlessly, so these breadcrumbs are limited. */
    isNetworkChange: boolean;
};

/**
 * Names the breadcrumb of an event that moved the flow, opened or closed the cancel dialog, finished a step, or changed the network
 * while the flow depends on it. Returns undefined for any other event. A finished step matters also without a move, when a confirmed
 * cancel holds the scenario action's result.
 *
 * Sentry replaces a breadcrumb's message containing "auth" with [Filtered], so the name is built only from the flow's position,
 * never from the event or the failure's reason.
 */
function getBreadcrumb({from, to, result, isNetworkDependent}: FlowTransition): FlowBreadcrumb | undefined {
    if (to.step !== from.step) {
        return {message: `${from.step} → ${to.step}`, isNetworkChange: false};
    }
    if (to.isCancelConfirmVisible !== from.isCancelConfirmVisible) {
        return {message: `Cancel dialog ${to.isCancelConfirmVisible ? 'opened' : 'closed'} in ${to.step}`, isNetworkChange: false};
    }
    if (result) {
        return {message: `Result received in ${to.step}`, isNetworkChange: false};
    }
    if (to.isOffline !== from.isOffline && isNetworkDependent) {
        return {message: `Network ${to.isOffline ? 'offline' : 'online'} in ${to.step}`, isNetworkChange: true};
    }
    return undefined;
}

/**
 * Leaves the breadcrumb of a transition. One that fails is reported here, because the event that left it may also end the flow, and
 * its outcome must still go out.
 */
function addTransitionBreadcrumb({scenarioName, reportFailure}: FlowRecord, message: string, {eventType, from, to, result}: FlowTransition) {
    try {
        addMFABreadcrumb(
            message,
            {
                from: from.step,
                to: to.step,
                event: getEventName(eventType),
                scenario: scenarioName,
                isOffline: to.isOffline,
                ...(result?.reason && {reason: result.reason}),
                ...(result?.httpStatusCode !== undefined && {httpStatusCode: result.httpStatusCode}),
            },
            result?.hasFailed ? 'error' : 'info',
        );
    } catch (error) {
        reportFailure(error);
    }
}

function recordTransition(flow: FlowRecord, transition: FlowTransition, context: MfaContext): FlowRecord {
    const breadcrumb = getBreadcrumb(transition);
    const isOverLimit = !!breadcrumb?.isNetworkChange && flow.networkBreadcrumbCount >= MAX_NETWORK_BREADCRUMBS;

    if (breadcrumb && !isOverLimit) {
        addTransitionBreadcrumb(flow, breadcrumb.message, transition);
    }
    return {
        ...flow,
        history: addToHistory(flow.history, transition, context.recoveryAttempts),
        context,
        networkBreadcrumbCount: flow.networkBreadcrumbCount + (breadcrumb?.isNetworkChange && !isOverLimit ? 1 : 0),
    };
}

/**
 * Tells how the flow ended if its session changed, or returns undefined while the session is the same. Signing out leaves no email
 * behind, switching accounts brings another one.
 */
function getSessionChangeExit({sessionEmail}: FlowRecord): MFAFlowExit | undefined {
    const currentEmail = getCurrentUserEmail();
    if (currentEmail === sessionEmail) {
        return undefined;
    }
    return currentEmail === null ? FLOW_EXIT.STOPPED : FLOW_EXIT.ACCOUNT_CHANGED;
}

/** Tells how the flow ended, or returns undefined while it is still running. */
function getExit(event: MfaMachineEvent, snapshot: MfaSnapshot): MFAFlowExit | undefined {
    if (snapshot.status !== 'active') {
        return FLOW_EXIT.STOPPED;
    }
    const hasReachedOutcome = snapshot.matches({[MFA_STATE.OPEN]: {[MFA_STATE.FLOW]: MFA_STATE.OUTCOME}});
    if (!hasReachedOutcome && !snapshot.matches(MFA_STATE.CLOSING)) {
        return undefined;
    }
    if (hasReachedOutcome) {
        return FLOW_EXIT.OUTCOME;
    }
    // The outcome screen's button sends CLOSE_MODAL too, but by then the outcome is already reported. Before the outcome only the
    // provider sends it, when the account changes.
    return event.type === 'CLOSE_MODAL' ? FLOW_EXIT.ACCOUNT_CHANGED : FLOW_EXIT.CANCELLED_OFFLINE;
}

/** The error the flow ended with. An offline cancel skips the outcome, so the machine stores no error for it. */
function getOutcomeError(context: MfaContext, exit: MFAFlowExit) {
    if (exit === FLOW_EXIT.OUTCOME) {
        return context.error;
    }
    return exit === FLOW_EXIT.CANCELLED_OFFLINE ? createLocalMFAError(REASON.LOCAL_ERRORS.CANCELED, 'User cancelled the MFA flow offline') : undefined;
}

/**
 * Reports the outcome of the flow. Everything it needs from the flow is read before the first await, so the next flow can't mix
 * into this one. Once another session is active the line would land in its logs, so only the interruption itself is reported.
 */
async function reportOutcome(flow: FlowRecord, exit: MFAFlowExit, lastStep: FlowStep): Promise<void> {
    if (exit === FLOW_EXIT.ACCOUNT_CHANGED || getSessionChangeExit(flow)) {
        trackMFAFlowSessionChange(exit);
        return;
    }
    const {accountID, startState, context} = flow;
    const error = getOutcomeError(context, exit);
    const outcome: MFAFlowOutcome = {
        exit,
        isSuccessful: exit === FLOW_EXIT.OUTCOME && error === undefined,
        scenario: flow.scenarioName,
        scenarioResponse: context.scenarioResponse,
        error,
        authenticationMethod: context.authenticationMethod?.name,
        isAuthorizationComplete: context.scenarioResponse !== undefined,
        softPromptApproved: context.softPromptApproved,
        recoveryAttempts: context.recoveryAttempts,
        ...summarizeHistory(flow.history, lastStep, error),
        startState,
    };

    // A failed read must not cost the outcome, so it only leaves the end state out.
    const endState = await captureRegistrationState(accountID).catch(() => undefined);
    const sessionChangeExit = getSessionChangeExit(flow);
    if (sessionChangeExit) {
        trackMFAFlowSessionChange(sessionChangeExit);
        return;
    }
    trackMFAFlowOutcome({...outcome, endState});
}

/**
 * Creates the observer to pass as the `inspect` option of the MFA actor. It only reads: it never sends an event and nothing in
 * the flow depends on it. It must not throw either, because an exception inside `inspect` leaves the actor unable to handle events.
 */
function createFlowRecorder() {
    let flow: FlowRecord | undefined;

    return (inspectionEvent: InspectionEvent) => {
        if (inspectionEvent.type !== '@xstate.snapshot' || inspectionEvent.actorRef.sessionId !== inspectionEvent.rootId) {
            return;
        }
        // `inspect` types events and snapshots of every actor alike, and the check above leaves only the MFA machine's own.
        // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
        const event = inspectionEvent.event as MfaMachineEvent;
        // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
        const snapshot = inspectionEvent.snapshot as MfaSnapshot;

        try {
            // The machine learns the network status only after INIT, so the start reads it from the source.
            const isOfflineAtStart = event.type === 'INIT' && !flow ? getIsOffline() : undefined;
            if (event.type === 'INIT' && isOfflineAtStart !== undefined) {
                flow = createFlowRecord(event, snapshot.context);
                trackMFAFlowStart({scenario: flow.scenarioName, isOffline: isOfflineAtStart, registrationState: flow.startState});
            }
            if (!flow) {
                return;
            }
            const lastStep = flow.history.position.step;
            // The app closes the flow only some time after the session changed, and until then answers meant for the previous
            // account still arrive. The flow is over for telemetry, so none of them is recorded.
            const sessionChangeExit = getSessionChangeExit(flow);
            if (!sessionChangeExit) {
                flow = recordTransition(flow, getFlowTransition(event, snapshot, flow.history.position, isOfflineAtStart), snapshot.context);
            }
            const exit = sessionChangeExit ?? getExit(event, snapshot);
            if (exit && !flow.isOutcomeReported) {
                // Set before reporting, so a failed report can't turn into a second outcome.
                flow = {...flow, isOutcomeReported: true};
                reportOutcome(flow, exit, lastStep).catch(flow.reportFailure);
            }
        } catch (error) {
            const reportFailure = flow?.reportFailure ?? reportRecorderFailure;
            reportFailure(error);
        } finally {
            if (snapshot.status !== 'active' || snapshot.value === MFA_STATE.CLOSED) {
                flow = undefined;
            }
        }
    };
}

export default createFlowRecorder;
