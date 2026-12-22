import type {MfaMachineEvent} from '@components/MultifactorAuthentication/machine/machineEvents';
import createActors from '@components/MultifactorAuthentication/machine/mfaActors';
import type mfaMachine from '@components/MultifactorAuthentication/machine/mfaMachine';

import CONST from '@src/CONST';

import type * as SentryModule from '@sentry/react-native';
import type {InspectionEvent, SnapshotFrom, StateValue} from 'xstate';

import {inspect as formatValue} from 'node:util';
import {getDrivingJourneyPaths, getMfaShortestPaths} from 'tests/utils/mfa/flowPaths';
import replayFlowPath from 'tests/utils/mfa/replayFlowPath';
import waitForBatchedUpdates from 'tests/utils/waitForBatchedUpdates';
import {matchesState} from 'xstate';

jest.mock('@sentry/react-native', () => ({
    ...jest.requireActual<typeof SentryModule>('@sentry/react-native'),
    addBreadcrumb: jest.fn(),
    captureMessage: jest.fn(),
}));
jest.mock('@libs/Log', () => ({__esModule: true, default: {info: jest.fn(), warn: jest.fn(), hmmm: jest.fn(), alert: jest.fn()}}));
// The outcome telemetry reads this at the end of the flow. Its values don't matter here, only that the outcome is reported.
jest.mock('@components/MultifactorAuthentication/biometrics/captureRegistrationState', () => ({
    __esModule: true,
    default: () => Promise.resolve({hasServerCredentials: false, hasLocalCredentials: false, hasEverAcceptedSoftPrompt: false}),
}));

const {addBreadcrumb: mockAddBreadcrumb, captureMessage: mockCaptureMessage} = jest.requireMock<{addBreadcrumb: jest.Mock; captureMessage: jest.Mock}>('@sentry/react-native');
const mockLog = jest.requireMock<{default: Record<'info' | 'warn' | 'hmmm' | 'alert', jest.Mock>}>('@libs/Log').default;

const MFA_STATE = CONST.MULTIFACTOR_AUTHENTICATION.MFA_STATE;
const FINALIZING_OUTCOME = `${MFA_STATE.OPEN}.${MFA_STATE.FLOW}.${MFA_STATE.OUTCOME}.${MFA_STATE.FINALIZING_OUTCOME}`;
const OFFLINE = `${MFA_STATE.OPEN}.${MFA_STATE.NETWORK}.${MFA_STATE.OFFLINE}`;

const OUTCOME_ENDING = 'outcome';

/** The only ways a flow ends today without an outcome being reported for it. Any other one is a new gap in the telemetry. */
const KNOWN_ENDING_WITHOUT_OUTCOME = {
    OFFLINE_CANCEL: 'canceled offline',
    CONFIRMED_OFFLINE_CANCEL: 'cancel confirmed offline',
    CLOSED_BY_APP: 'closed by the app',
    STOPPED: 'actor stopped',
} as const;

const ALL_PATHS = [...getMfaShortestPaths(), ...getDrivingJourneyPaths().flatMap((journey) => journey.paths)];

type ReplayedActor = ReturnType<typeof replayFlowPath>;

function getEndingWithoutOutcome(eventType: string, isStopped: boolean, wasOffline: boolean): string {
    if (isStopped) {
        return KNOWN_ENDING_WITHOUT_OUTCOME.STOPPED;
    }
    if (eventType === 'CLOSE_MODAL') {
        return KNOWN_ENDING_WITHOUT_OUTCOME.CLOSED_BY_APP;
    }
    if (eventType === 'REQUEST_CANCEL' && wasOffline) {
        return KNOWN_ENDING_WITHOUT_OUTCOME.OFFLINE_CANCEL;
    }
    if (eventType === 'CONFIRM_CANCEL' && wasOffline) {
        return KNOWN_ENDING_WITHOUT_OUTCOME.CONFIRMED_OFFLINE_CANCEL;
    }
    return `unknown ending on ${eventType}`;
}

/** Records how each flow that starts on the observed actor ends. A correct flow has exactly one ending. */
function createEndingsObserver() {
    const flows: string[][] = [];
    let currentFlow: string[] | undefined;
    let previousValue: StateValue = MFA_STATE.CLOSED;

    const observe = (inspectionEvent: InspectionEvent) => {
        if (inspectionEvent.type !== '@xstate.snapshot' || inspectionEvent.actorRef.sessionId !== inspectionEvent.rootId) {
            return;
        }
        // `inspect` types every snapshot as unknown, and the check above leaves only the root actor's.
        // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
        const {value, status} = inspectionEvent.snapshot as SnapshotFrom<typeof mfaMachine>;
        const isOpen = matchesState(MFA_STATE.OPEN, value);
        const isStopped = status !== 'active';

        if (isOpen && !matchesState(MFA_STATE.OPEN, previousValue)) {
            currentFlow = [];
            flows.push(currentFlow);
        }
        if (matchesState(FINALIZING_OUTCOME, value) && !matchesState(FINALIZING_OUTCOME, previousValue)) {
            currentFlow?.push(OUTCOME_ENDING);
        }
        if (currentFlow && (isStopped || !isOpen)) {
            if (currentFlow.length === 0) {
                currentFlow.push(getEndingWithoutOutcome(inspectionEvent.event.type, isStopped, matchesState(OFFLINE, previousValue)));
            }
            currentFlow = undefined;
        }
        previousValue = value;
    };

    return {observe, flows};
}

const INTERRUPTIONS = [
    {description: 'the app closes the modal', endFlow: (actor: ReplayedActor) => actor.send({type: 'CLOSE_MODAL'})},
    {description: 'the actor stops', endFlow: (actor: ReplayedActor) => actor.stop()},
];

/** Replays every path, interrupts it where it ends, and returns the endings of each flow it started. */
function getFlowEndings(endFlow: (actor: ReplayedActor) => unknown): string[][] {
    return ALL_PATHS.flatMap((path) => {
        const {observe, flows} = createEndingsObserver();
        const actor = replayFlowPath(path, {inspect: observe});
        endFlow(actor);
        actor.stop();
        return flows;
    });
}

/** Marks every secret the tests put in a flow, so one search finds any of them in whatever was reported. */
const SECRET_PATTERN = /mfa-secret-[a-z-]+/g;
const SECRET = {
    PAYLOAD_PIN: 'mfa-secret-payload-pin',
    VALIDATE_CODE: 'mfa-secret-validate-code',
    REGISTRATION_CHALLENGE: 'mfa-secret-registration-challenge',
    KEY_ID: 'mfa-secret-key-id',
    KEY_CLIENT_DATA: 'mfa-secret-key-client-data',
    KEY_ATTESTATION: 'mfa-secret-key-attestation',
    SIGNING_KEY_ID: 'mfa-secret-signing-key-id',
    AUTHENTICATOR_DATA: 'mfa-secret-authenticator-data',
    SIGNED_CLIENT_DATA: 'mfa-secret-signed-client-data',
    SIGNATURE: 'mfa-secret-signature',
    RESPONSE_PIN: 'mfa-secret-response-pin',
} as const;

function findSecrets(value: unknown): string[] {
    // `JSON.stringify` drops the message of an `Error`, which is exactly where a secret could hide.
    return formatValue(value, {depth: null, maxArrayLength: null, maxStringLength: null}).match(SECRET_PATTERN) ?? [];
}

/** Puts a secret in every field of a flow event that carries private data in production. */
function addSecrets(event: MfaMachineEvent): MfaMachineEvent {
    switch (event.type) {
        case 'INIT':
            return {...event, payload: {pin: SECRET.PAYLOAD_PIN, cardID: 'mfa-test-card'}};
        case 'VALIDATE_CODE_ENTERED':
            return {...event, validateCode: SECRET.VALIDATE_CODE};
        case 'xstate.done.actor.requestRegistrationChallenge':
            return event.output.success ? {...event, output: {...event.output, challenge: {...event.output.challenge, challenge: SECRET.REGISTRATION_CHALLENGE}}} : event;
        case 'xstate.done.actor.createCredential':
            return event.output.success
                ? {
                      ...event,
                      output: {
                          ...event.output,
                          keyInfo: {rawId: SECRET.KEY_ID, type: CONST.PASSKEY_CREDENTIAL_TYPE, response: {clientDataJSON: SECRET.KEY_CLIENT_DATA, attestationObject: SECRET.KEY_ATTESTATION}},
                      },
                  }
                : event;
        case 'xstate.done.actor.authorize':
            return event.output.success
                ? {
                      ...event,
                      output: {
                          ...event.output,
                          signedChallenge: {
                              rawId: SECRET.SIGNING_KEY_ID,
                              type: CONST.PASSKEY_CREDENTIAL_TYPE,
                              response: {authenticatorData: SECRET.AUTHENTICATOR_DATA, clientDataJSON: SECRET.SIGNED_CLIENT_DATA, signature: SECRET.SIGNATURE},
                          },
                      },
                  }
                : event;
        case 'xstate.done.actor.executeScenarioAction':
            return event.output.success ? {...event, output: {...event.output, scenarioResponse: {...event.output.scenarioResponse, body: {pin: SECRET.RESPONSE_PIN}}}} : event;
        default:
            return event;
    }
}

// Both suites replay every path of the machine graph, so a transition added to the machine is checked here automatically.
describe('MFA flow telemetry invariants', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it.each(INTERRUPTIONS)('gives every started flow exactly one ending when $description', ({endFlow}) => {
        // Given every path through the machine, since a flow can be interrupted at any of its steps
        // When each flow is cut short where its path leaves it
        const endings = getFlowEndings(endFlow);

        // Then each flow reported one outcome or left through a known gap, because a start without an ending looks like a crash
        const allowedEndings = new Set<string>([OUTCOME_ENDING, ...Object.values(KNOWN_ENDING_WITHOUT_OUTCOME)]);
        expect(endings.length).toBeGreaterThan(0);
        expect(endings.filter((flowEndings) => flowEndings.length !== 1 || !flowEndings.every((ending) => allowedEndings.has(ending)))).toEqual([]);
    });

    it('still needs every known ending without an outcome', () => {
        // Given the endings that are allowed to go unreported today
        const knownEndings = Object.values(KNOWN_ENDING_WITHOUT_OUTCOME);

        // When every path is interrupted in every way
        const seenEndings = new Set(INTERRUPTIONS.flatMap(({endFlow}) => getFlowEndings(endFlow)).flat());

        // Then each of them still happens, because a gap that was closed must not stay allowed
        expect(knownEndings.filter((ending) => !seenEndings.has(ending))).toEqual([]);
    });

    it('never reports a secret the flow carries', async () => {
        // Given every path with recognizable secrets in the user's input, the keys, the signature and the scenario data
        const sentSecrets = new Set<string>();
        const mapEvent = (event: MfaMachineEvent) => {
            const eventWithSecrets = addSecrets(event);
            for (const secret of findSecrets(eventWithSecrets)) {
                sentSecrets.add(secret);
            }
            return eventWithSecrets;
        };

        // When the flows run with the real finalize actor, which reports their outcomes
        const {finalizeOutcome} = createActors();
        const actors = ALL_PATHS.map((path) => replayFlowPath(path, {finalizeOutcome, mapEvent}));
        await waitForBatchedUpdates();
        for (const actor of actors) {
            actor.stop();
        }

        // Then outcomes were reported and every secret was in play, since otherwise finding none would prove nothing
        expect(sentSecrets).toEqual(new Set(Object.values(SECRET)));
        expect(mockLog.info).toHaveBeenCalledWith('[MFA] MFA Flow Success', false, expect.anything());
        expect(mockCaptureMessage).toHaveBeenCalled();
        expect(mockAddBreadcrumb).toHaveBeenCalled();

        // And none of them left the app, because logs and Sentry are readable by people who must not see them
        const reported = [mockAddBreadcrumb, mockCaptureMessage, ...Object.values(mockLog)].map((mock): unknown => mock.mock.calls);
        expect(findSecrets(reported)).toEqual([]);
    });
});
