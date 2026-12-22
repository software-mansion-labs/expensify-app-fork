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
import {getFlowTransition} from './flowTransition';
import trackMFAFlowOutcome from './trackMFAFlowOutcome';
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
    networkBreadcrumbCount: number;
};

function createFlowRecord(event: MultifactorAuthenticationInitEvent): FlowRecord {
    return {
        scenarioName: event.scenarioName,
        accountID: event.accountID,
        sessionEmail: getCurrentUserEmail(),
        startState: event.registrationStateAtStart,
        isOutcomeReported: false,
        history: createFlowHistory(),
        networkBreadcrumbCount: 0,
    };
}

/** Reports that the telemetry itself failed. The exception's message may hold flow data, so only its name and code are logged. */
function reportRecorderFailure(error: unknown) {
    try {
        Log.warn('[MFA] Flow telemetry failed', {mfa: getErrorNameAndCode(error)});
    } catch {
        // The logger is what failed, so there is nowhere left to report it, and an exception here would break the flow.
    }
}

/**
 * Leaves a breadcrumb for every event that moved the flow, opened or closed the cancel dialog, or finished a step. The last one
 * matters when a confirmed cancel holds the scenario action's result without moving. A breadcrumb that fails is reported here,
 * because the event that left it may also end the flow, and its outcome must still go out.
 */
function addTransitionBreadcrumb({eventName, from, to, result}: FlowTransition, scenario: FlowRecord['scenarioName']) {
    try {
        addMFABreadcrumb(
            'Transition',
            {
                from: from.step,
                to: to.step,
                event: eventName,
                scenario,
                isOffline: to.isOffline,
                ...(result?.reason && {reason: result.reason}),
                ...(result?.httpStatusCode !== undefined && {httpStatusCode: result.httpStatusCode}),
            },
            result?.hasFailed ? 'error' : 'info',
        );
    } catch (error) {
        reportRecorderFailure(error);
    }
}

/** Adds the transition to the breadcrumbs and to the flow's history. */
function recordTransition(flow: FlowRecord, transition: FlowTransition, recoveryAttempts: number): FlowRecord {
    const {from, to, result, isNetworkDependent} = transition;
    const hasMoved = to.step !== from.step || to.isCancelConfirmVisible !== from.isCancelConfirmVisible || result !== undefined;
    // A network change alone says something only while the flow depends on the network.
    const isNetworkBreadcrumb = !hasMoved && to.isOffline !== from.isOffline && isNetworkDependent && flow.networkBreadcrumbCount < MAX_NETWORK_BREADCRUMBS;

    if (hasMoved || isNetworkBreadcrumb) {
        addTransitionBreadcrumb(transition, flow.scenarioName);
    }
    return {
        ...flow,
        history: addToHistory(flow.history, transition, recoveryAttempts),
        networkBreadcrumbCount: flow.networkBreadcrumbCount + (isNetworkBreadcrumb ? 1 : 0),
    };
}

/** Tells how the flow ended, or returns undefined while it is still running. */
function getExit(event: MfaMachineEvent, snapshot: MfaSnapshot): MFAFlowExit | undefined {
    if (snapshot.status !== 'active') {
        return FLOW_EXIT.STOPPED;
    }
    if (snapshot.matches({[MFA_STATE.OPEN]: {[MFA_STATE.FLOW]: MFA_STATE.OUTCOME}})) {
        return FLOW_EXIT.OUTCOME;
    }
    if (!snapshot.matches(MFA_STATE.CLOSING)) {
        return undefined;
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
 * into this one. The registration state describes the flow's account, so it is left out once another session is active.
 */
async function reportOutcome(flow: FlowRecord, context: MfaContext, exit: MFAFlowExit, lastStep: FlowStep): Promise<void> {
    const {accountID, sessionEmail, startState} = flow;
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
        challengeRetries: context.challengeRetries,
        ...summarizeHistory(flow.history, lastStep, error?.reason),
    };
    const hasSessionChanged = () => exit === FLOW_EXIT.ACCOUNT_CHANGED || getCurrentUserEmail() !== sessionEmail;

    if (hasSessionChanged()) {
        trackMFAFlowOutcome(outcome);
        return;
    }
    // A failed read must not cost the outcome, so it only leaves the end state out.
    const endState = await captureRegistrationState(accountID).catch(() => undefined);
    trackMFAFlowOutcome(hasSessionChanged() ? outcome : {...outcome, startState, endState});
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
            if (event.type === 'INIT' && !flow) {
                flow = createFlowRecord(event);
                trackMFAFlowStart({scenario: flow.scenarioName, isOffline: getIsOffline(), registrationState: flow.startState});
            }
            if (!flow) {
                return;
            }
            const transition = getFlowTransition(event, snapshot, flow.history.position);
            flow = recordTransition(flow, transition, snapshot.context.recoveryAttempts);

            const exit = getExit(event, snapshot);
            if (exit && !flow.isOutcomeReported) {
                // Set before reporting, so a failed report can't turn into a second outcome.
                flow = {...flow, isOutcomeReported: true};
                reportOutcome(flow, snapshot.context, exit, transition.from.step).catch(reportRecorderFailure);
            }
        } catch (error) {
            reportRecorderFailure(error);
        } finally {
            if (snapshot.status !== 'active' || snapshot.value === MFA_STATE.CLOSED) {
                flow = undefined;
            }
        }
    };
}

export default createFlowRecorder;
