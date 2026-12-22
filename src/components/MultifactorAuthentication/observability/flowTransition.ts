/**
 * Describes one step of the MFA flow for telemetry. It turns an event and the machine's new snapshot into a transition that holds
 * only what may leave the app, so nothing built on top of it can report a secret the event carried.
 */
import type {MfaMachineEvent} from '@components/MultifactorAuthentication/machine/machineEvents';
import type mfaMachine from '@components/MultifactorAuthentication/machine/mfaMachine';

import type {MultifactorAuthenticationReason} from '@libs/MultifactorAuthentication/shared/types';

import CONST from '@src/CONST';

import type {SnapshotFrom, StateValue} from 'xstate';

const {MFA_STATE, REASON} = CONST.MULTIFACTOR_AUTHENTICATION;

/** The steps with a request out, where the network decides whether its answer arrives. */
const REQUEST_STEPS: ReadonlySet<string> = new Set([
    MFA_STATE.REQUESTING_REGISTRATION_CHALLENGE,
    MFA_STATE.REGISTERING_KEY,
    MFA_STATE.SIGNING_CHALLENGE,
    MFA_STATE.AWAITING_RESULT,
    MFA_STATE.CANCELLING_IN_FLIGHT,
    MFA_STATE.CANCELLING,
]);

type MfaSnapshot = SnapshotFrom<typeof mfaMachine>;

/** The parts of the machine's state telemetry compares between two snapshots. */
type FlowPosition = {
    /** Name of the innermost state the flow is in, or of the modal's own state once the flow is over. */
    step: string;
    isCancelConfirmVisible: boolean;
    isOffline: boolean;
};

/** What an event says about the step that ended with it. Only these fields of a result ever leave this module. */
type StepResult = {
    hasFailed: boolean;
    reason?: MultifactorAuthenticationReason;
    httpStatusCode?: number;
};

type FlowTransition = {
    /** Type of the event, without the state path XState puts in a timer's name. */
    eventName: string;
    from: FlowPosition;
    to: FlowPosition;

    /** Undefined when the event finished no step. */
    result: StepResult | undefined;

    /** Whether the flow depends on the network now: a request is out, or the next one waits for the connection. */
    dependsOnNetwork: boolean;
};

const INITIAL_POSITION: FlowPosition = {step: MFA_STATE.CLOSED, isCancelConfirmVisible: false, isOffline: false};

function getInnermostState(value: StateValue | undefined): string | undefined {
    return typeof value === 'object' ? getInnermostState(Object.values(value).at(0)) : value;
}

function getPosition({value}: MfaSnapshot, previous: FlowPosition): FlowPosition {
    if (typeof value === 'string') {
        // The network isn't tracked once the modal starts closing, so the last known status stays.
        return {step: value, isCancelConfirmVisible: false, isOffline: previous.isOffline};
    }
    const {flow, cancelConfirm, network} = value[MFA_STATE.OPEN];
    return {
        step: getInnermostState(flow) ?? previous.step,
        isCancelConfirmVisible: cancelConfirm === MFA_STATE.CANCEL_CONFIRM_VISIBLE,
        isOffline: network === MFA_STATE.OFFLINE,
    };
}

/** Returns what the event says about a finished step, or undefined for an event that finishes none. */
function getStepResult(event: MfaMachineEvent): StepResult | undefined {
    if ('error' in event) {
        return {hasFailed: true, reason: REASON.LOCAL_ERRORS.UNHANDLED_EXCEPTION};
    }
    if (!('output' in event)) {
        return undefined;
    }
    const {output} = event;
    if ('reason' in output) {
        // The cancel always returns the error the flow ends with, also when it did what the user asked for.
        return {hasFailed: false, reason: output.reason, httpStatusCode: output.httpStatusCode};
    }
    if ('success' in output && !output.success) {
        return {hasFailed: true, reason: output.error.reason, httpStatusCode: output.error.httpStatusCode};
    }
    return {hasFailed: false};
}

/** XState names a timer's event after the delay and the state's full path. The path repeats the step the flow left, so it is cut. */
function getEventName({type}: MfaMachineEvent): string {
    return type.startsWith('xstate.after.') ? type.split('.').slice(0, 3).join('.') : type;
}

function getFlowTransition(event: MfaMachineEvent, snapshot: MfaSnapshot, from: FlowPosition): FlowTransition {
    const to = getPosition(snapshot, from);
    return {eventName: getEventName(event), from, to, result: getStepResult(event), dependsOnNetwork: snapshot.hasTag('waitingForNetwork') || REQUEST_STEPS.has(to.step)};
}

export {getFlowTransition, INITIAL_POSITION};
export type {FlowPosition, FlowTransition, MfaSnapshot};
