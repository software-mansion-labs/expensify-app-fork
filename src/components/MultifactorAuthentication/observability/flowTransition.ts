/**
 * Describes one step of the MFA flow for telemetry. It turns an event and the machine's new snapshot into a transition that holds
 * only what may leave the app, so nothing built on top of it can report a secret the event carried.
 */
import type {MfaActorId, MfaMachineEvent} from '@components/MultifactorAuthentication/machine/machineEvents';
import type {MfaSnapshot} from '@components/MultifactorAuthentication/machine/mfaMachine';

import type {MFAError, MFAFailureSource} from '@libs/MultifactorAuthentication/shared/MFAResult';
import type {MultifactorAuthenticationReason} from '@libs/MultifactorAuthentication/shared/types';

import CONST from '@src/CONST';

import type {ValueOf} from 'type-fest';
import type {StateValue} from 'xstate';

const {ALTERNATIVE_OUTCOMES, FAILURE_SOURCE, MFA_STATE, REASON, ROUTINE_FAILURES} = CONST.MULTIFACTOR_AUTHENTICATION;

/** Name of a state of the MFA machine. */
type FlowStep = ValueOf<typeof MFA_STATE>;

/** The failure a recovery started from and the step it happened in. */
type RecoveryCause = {reason: MultifactorAuthenticationReason; step: FlowStep};

/** The actor whose answer the flow waits for in each step with a request out. A cancel in flight keeps waiting for the scenario action. */
const AWAITED_ACTORS = new Map<FlowStep, MfaActorId>([
    [MFA_STATE.REQUESTING_REGISTRATION_CHALLENGE, 'requestRegistrationChallenge'],
    [MFA_STATE.REGISTERING_KEY, 'registerCredential'],
    [MFA_STATE.SIGNING_CHALLENGE, 'authorize'],
    [MFA_STATE.AWAITING_RESULT, 'executeScenarioAction'],
    [MFA_STATE.CANCELLING_IN_FLIGHT, 'executeScenarioAction'],
    [MFA_STATE.CANCELLING, 'cancelScenario'],
]);

/** The parts of the machine's state telemetry compares between two snapshots. */
type FlowPosition = {
    /** Name of the innermost state the flow is in, or of the modal's own state once the flow is over. */
    step: FlowStep;
    isCancelConfirmVisible: boolean;
    isOffline: boolean;
};

/** What an event says about the step that ended with it. Only these fields of a result ever leave this module. */
type StepResult = {
    /** The actor that did the step's work. */
    actorId: MfaActorId;
    hasFailed: boolean;
    reason?: MultifactorAuthenticationReason;
    httpStatusCode?: number;
    source?: MFAFailureSource;

    /** Facts only some actors return, which go into the breadcrumb as they are. */
    details?: Record<string, string | boolean | undefined>;
};

type FlowTransition = {
    eventType: MfaMachineEvent['type'];
    from: FlowPosition;
    to: FlowPosition;

    /** Undefined when the event finished no step. */
    result: StepResult | undefined;

    /** Whether the flow depends on the network now: a request is out, or the next one waits for the connection. */
    isNetworkDependent: boolean;
};

const INITIAL_POSITION: FlowPosition = {step: MFA_STATE.CLOSED, isCancelConfirmVisible: false, isOffline: false};

const FLOW_STEPS: ReadonlySet<string> = new Set(Object.values(MFA_STATE));

function isFlowStep(state: string | undefined): state is FlowStep {
    return state !== undefined && FLOW_STEPS.has(state);
}

function getInnermostStep(value: StateValue | undefined): FlowStep | undefined {
    if (typeof value === 'object') {
        return getInnermostStep(Object.values(value).at(0));
    }
    return isFlowStep(value) ? value : undefined;
}

function getPosition({value}: MfaSnapshot, previous: FlowPosition, isOfflineAtStart: boolean | undefined): FlowPosition {
    if (typeof value === 'string') {
        // The network isn't tracked once the modal starts closing, so the last known status stays.
        return {step: value, isCancelConfirmVisible: false, isOffline: previous.isOffline};
    }
    const {flow, cancelConfirm, network} = value[MFA_STATE.OPEN];
    return {
        step: getInnermostStep(flow) ?? previous.step,
        isCancelConfirmVisible: cancelConfirm === MFA_STATE.CANCEL_CONFIRM_VISIBLE,
        isOffline: isOfflineAtStart ?? network === MFA_STATE.OFFLINE,
    };
}

/** Whether the step failed because no answer came. A scenario whose reason picks its own failure screen says so in the source. */
function isNoResponse({reason, source}: Pick<Partial<MFAError>, 'reason' | 'source'>): boolean {
    return reason === REASON.LOCAL_ERRORS.NO_RESPONSE || source === FAILURE_SOURCE.NO_RESPONSE;
}

/** Whether the flow failed because an answer was lost: the last request got none, or the app couldn't confirm the scenario action. */
function isLostAnswerError(error: MFAError): boolean {
    return isNoResponse(error) || error.reason === REASON.LOCAL_ERRORS.UNCONFIRMED;
}

/** Returns what the event says about a finished step, or undefined for an event that finishes none. */
function getStepResult(event: MfaMachineEvent): StepResult | undefined {
    if ('error' in event) {
        return {actorId: event.actorId, hasFailed: true, reason: REASON.LOCAL_ERRORS.UNHANDLED_EXCEPTION};
    }
    if (!('output' in event)) {
        return undefined;
    }
    const {output, actorId} = event;
    if ('reason' in output) {
        // The cancel always returns the error the flow ends with, also when it did what the user asked for, so its reason tells whether it failed.
        const isExpectedCancel = actorId === 'cancelScenario' && (ROUTINE_FAILURES.has(output.reason) || ALTERNATIVE_OUTCOMES.has(output.reason));
        return {actorId, hasFailed: !isExpectedCancel, reason: output.reason, httpStatusCode: output.httpStatusCode};
    }
    if ('success' in output && !output.success) {
        return {
            actorId,
            hasFailed: true,
            reason: output.error.reason,
            httpStatusCode: output.error.httpStatusCode,
            source: output.error.source,
            ...('hasClearedLocalKey' in output && {details: {hasClearedLocalKey: output.hasClearedLocalKey}}),
        };
    }
    if ('callbackError' in output && output.callbackError) {
        return {actorId, hasFailed: true, details: output.callbackError};
    }
    return {actorId, hasFailed: false};
}

/**
 * XState names a timer's event after the delay and the state's full path. The path repeats the step the flow left, so it is cut.
 * Sentry's data scrubber replaces a breadcrumb value containing "auth" with [Filtered], so the signing actor is renamed.
 */
function getEventName(type: MfaMachineEvent['type']): string {
    return type.startsWith('xstate.after.') ? type.split('.').slice(0, 3).join('.') : type.replace(/\.authorize$/, '.signChallenge');
}

/**
 * @param isOfflineAtStart The network status for the event that starts the flow, when the snapshot doesn't have it yet. Undefined for every other event.
 */
function getFlowTransition(event: MfaMachineEvent, snapshot: MfaSnapshot, from: FlowPosition, isOfflineAtStart: boolean | undefined): FlowTransition {
    const to = getPosition(snapshot, from, isOfflineAtStart);
    return {eventType: event.type, from, to, result: getStepResult(event), isNetworkDependent: snapshot.hasTag('waitingForNetwork') || AWAITED_ACTORS.has(to.step)};
}

export {AWAITED_ACTORS, getEventName, getFlowTransition, INITIAL_POSITION, isLostAnswerError, isNoResponse};
export type {FlowPosition, FlowStep, FlowTransition, RecoveryCause};
