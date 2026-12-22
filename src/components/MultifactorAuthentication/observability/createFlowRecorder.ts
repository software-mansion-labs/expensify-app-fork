/**
 * Telemetry of the MFA flow. The recorder watches the machine through XState's `inspect`, so the machine itself knows nothing
 * about logs or Sentry, and every flow that starts reports exactly one outcome no matter how it ends.
 */
import captureRegistrationState from '@components/MultifactorAuthentication/biometrics/captureRegistrationState';
import type {MFARegistrationStateSnapshot} from '@components/MultifactorAuthentication/biometrics/captureRegistrationState';
import type {MfaMachineEvent} from '@components/MultifactorAuthentication/machine/machineEvents';
import type mfaMachine from '@components/MultifactorAuthentication/machine/mfaMachine';
import type {MfaContext, MultifactorAuthenticationInitEvent} from '@components/MultifactorAuthentication/machine/types';

import {getCurrentUserEmail} from '@libs/CurrentUserStore';
import {getErrorNameAndCode} from '@libs/ErrorUtils';
import Log from '@libs/Log';
import {createLocalMFAError} from '@libs/MultifactorAuthentication/shared/MFAResult';
import {getIsOffline} from '@libs/NetworkState';

import CONST from '@src/CONST';

import type {InspectionEvent, SnapshotFrom} from 'xstate';

import type {MFAFlowExit, MFAFlowOutcome} from './trackMFAFlowOutcome';

import trackMFAFlowOutcome from './trackMFAFlowOutcome';
import trackMFAFlowStart from './trackMFAFlowStart';

const {MFA_STATE, FLOW_EXIT} = CONST.MULTIFACTOR_AUTHENTICATION;

type MfaSnapshot = SnapshotFrom<typeof mfaMachine>;

/** What the recorder knows about the flow in progress. */
type FlowRecord = {
    scenarioName: MultifactorAuthenticationInitEvent['scenarioName'];
    accountID: number;

    /** The logger stamps lines with the email current at that moment, so a different one means the outcome lands in someone else's logs. */
    sessionEmail: string | null;

    startState: MFARegistrationStateSnapshot;
    isOutcomeReported: boolean;
};

function createFlowRecord(event: MultifactorAuthenticationInitEvent): FlowRecord {
    return {
        scenarioName: event.scenarioName,
        accountID: event.accountID,
        sessionEmail: getCurrentUserEmail(),
        startState: event.registrationStateAtStart,
        isOutcomeReported: false,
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
    return exit === FLOW_EXIT.CANCELLED_OFFLINE ? createLocalMFAError(CONST.MULTIFACTOR_AUTHENTICATION.REASON.LOCAL_ERRORS.CANCELED, 'User cancelled the MFA flow offline') : undefined;
}

/** Reads the registration state at the end of the flow. A failed read must not cost the outcome, so it only leaves the state out. */
async function readEndState(accountID: number): Promise<MFARegistrationStateSnapshot | undefined> {
    try {
        return await captureRegistrationState(accountID);
    } catch {
        return undefined;
    }
}

/**
 * Reports the outcome of the flow. Everything it needs from the flow is read before the first await, so the next flow can't mix
 * into this one. The registration state describes the flow's account, so it is left out once another session is active.
 */
async function reportOutcome(flow: FlowRecord, context: MfaContext, exit: MFAFlowExit): Promise<void> {
    const {accountID, sessionEmail, startState} = flow;
    const error = getOutcomeError(context, exit);
    const outcome: MFAFlowOutcome = {
        exit,
        isSuccessful: exit === FLOW_EXIT.OUTCOME && error === undefined,
        scenario: flow.scenarioName,
        scenarioResponse: context.scenarioResponse,
        error,
        authenticationMethod: context.authenticationMethod?.name,
        isRegistrationComplete: context.isRegistrationComplete,
        isAuthorizationComplete: context.scenarioResponse !== undefined,
        softPromptApproved: context.softPromptApproved,
        recoveryAttempts: context.recoveryAttempts,
        recoveredFrom: context.recoveredFrom,
        challengeRetries: context.challengeRetries,
        resendReasons: context.resendReasons,
        userRetries: context.userRetries,
    };
    const hasSessionChanged = () => exit === FLOW_EXIT.ACCOUNT_CHANGED || getCurrentUserEmail() !== sessionEmail;

    if (hasSessionChanged()) {
        trackMFAFlowOutcome(outcome);
        return;
    }
    const endState = await readEndState(accountID);
    trackMFAFlowOutcome(hasSessionChanged() ? outcome : {...outcome, startState, endState});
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
            const exit = getExit(event, snapshot);
            if (exit && !flow.isOutcomeReported) {
                // Set before reporting, so a failed report can't turn into a second outcome.
                flow.isOutcomeReported = true;
                reportOutcome(flow, snapshot.context, exit).catch(reportRecorderFailure);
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
