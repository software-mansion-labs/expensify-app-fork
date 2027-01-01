import type {MfaMachineEvent} from '@components/MultifactorAuthentication/machine/machineEvents';
import createActors from '@components/MultifactorAuthentication/machine/mfaActors';
import createFlowRecorder from '@components/MultifactorAuthentication/observability/createFlowRecorder';

import {getCurrentUserAccountID} from '@libs/CurrentUserStore';

import CONST from '@src/CONST';

import type * as SentryModule from '@sentry/react-native';

import {MFA_TEST_ACCOUNT_ID} from 'tests/utils/mfa/flowFixtures';
import {getDrivingJourneyPaths, getMfaShortestPaths} from 'tests/utils/mfa/flowPaths';
import formatForSecretSearch from 'tests/utils/mfa/formatForSecretSearch';
import replayFlowPath from 'tests/utils/mfa/replayFlowPath';
import waitForBatchedUpdates from 'tests/utils/waitForBatchedUpdates';

jest.mock('@sentry/react-native', () => ({
    ...jest.requireActual<typeof SentryModule>('@sentry/react-native'),
    addBreadcrumb: jest.fn(),
    captureException: jest.fn(),
    captureMessage: jest.fn(),
}));
jest.mock('@libs/Log', () => ({__esModule: true, default: {info: jest.fn(), warn: jest.fn(), hmmm: jest.fn(), alert: jest.fn()}}));
// The recorder reports a flow in full only while the account that started it is signed in.
jest.mock('@libs/CurrentUserStore', () => ({getCurrentUserAccountID: jest.fn(), getCurrentUserEmail: jest.fn()}));
// The outcome telemetry reads this at the end of the flow. Its values don't matter here, only that the outcome is reported.
jest.mock('@components/MultifactorAuthentication/biometrics/captureRegistrationState', () => ({
    __esModule: true,
    default: () => Promise.resolve({hasServerCredentials: false, hasLocalCredentials: false, hasEverAcceptedSoftPrompt: false}),
}));

const {
    addBreadcrumb: mockAddBreadcrumb,
    captureException: mockCaptureException,
    captureMessage: mockCaptureMessage,
} = jest.requireMock<{
    addBreadcrumb: jest.Mock<void, [{message: string; data?: {event?: string}}]>;
    captureException: jest.Mock;
    captureMessage: jest.Mock;
}>('@sentry/react-native');
const mockLog = jest.requireMock<{default: Record<'info' | 'warn' | 'hmmm' | 'alert', jest.Mock<void, [message: string, ...parameters: unknown[]]>>}>('@libs/Log').default;

const MFA_STATE = CONST.MULTIFACTOR_AUTHENTICATION.MFA_STATE;
const ALL_PATHS = [...getMfaShortestPaths(), ...getDrivingJourneyPaths().flatMap((journey) => journey.paths)];

type ReplayedActor = ReturnType<typeof replayFlowPath>;

const INTERRUPTIONS = [
    {description: 'the app closes the modal', endFlow: (actor: ReplayedActor) => actor.send({type: 'CLOSE_MODAL'})},
    {description: 'the account changes', endFlow: (actor: ReplayedActor) => actor.send({type: 'ACCOUNT_CHANGED'})},
    {description: 'the actor stops', endFlow: (actor: ReplayedActor) => actor.stop()},
];

/** How many log lines so far report the start or the outcome of a flow. */
function countLogLines(pattern: RegExp): number {
    return [...mockLog.info.mock.calls, ...mockLog.warn.mock.calls].filter(([message]) => pattern.test(message)).length;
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
    return formatForSecretSearch(value).match(SECRET_PATTERN) ?? [];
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

// These tests replay every path of the machine graph, so a transition added to the machine is checked here automatically.
describe('MFA flow telemetry invariants', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        jest.mocked(getCurrentUserAccountID).mockReturnValue(MFA_TEST_ACCOUNT_ID);
    });

    it.each(INTERRUPTIONS)('reports one start and one outcome for every flow when $description', async ({endFlow}) => {
        // Given every path through the machine, since a flow can be interrupted at any of its steps
        const wrongPaths: string[] = [];
        for (const path of ALL_PATHS) {
            jest.clearAllMocks();
            const acceptedInits = path.steps.filter(({event}, index) => event.type === 'INIT' && path.steps.at(index - 1)?.state.value === MFA_STATE.CLOSED).length;

            // When the flow is cut short where its path leaves it
            const actor = replayFlowPath(path, {inspect: createFlowRecorder()});
            endFlow(actor);
            await waitForBatchedUpdates();
            const outcomesBeforeStop = countLogLines(/^\[MFA\] MFA Flow (Success|Error)/);
            // Stopping reports any flow that is still open, so the outcomes are also counted before it. Otherwise it would hide a missing one.
            actor.stop();
            await waitForBatchedUpdates();

            const starts = countLogLines(/^\[MFA\] Flow started$/);
            const outcomes = countLogLines(/^\[MFA\] MFA Flow (Success|Error)/);
            if (starts !== acceptedInits || outcomesBeforeStop !== acceptedInits || outcomes !== acceptedInits) {
                wrongPaths.push(
                    `${path.steps.map(({event}) => event.type).join(', ')}: ${acceptedInits} flows, ${starts} starts, ${outcomesBeforeStop} outcomes before the stop, ${outcomes} in total`,
                );
            }
        }

        // Then each flow left exactly one start and one outcome in the logs, because a start without an outcome looks like a crash
        expect(ALL_PATHS.length).toBeGreaterThan(0);
        expect(wrongPaths).toEqual([]);
    });

    it('never names a breadcrumb in a way Sentry filters out', () => {
        // Given every path through the machine, since any step or event can end up in a breadcrumb
        for (const path of ALL_PATHS) {
            // When the flow runs with the real recorder
            replayFlowPath(path, {inspect: createFlowRecorder()}).stop();
        }

        // Then the signing step was covered, since its actor is the one whose name Sentry would filter
        const breadcrumbs = mockAddBreadcrumb.mock.calls.map(([breadcrumb]) => breadcrumb);
        const events = new Set(breadcrumbs.map(({data}) => data?.event));
        expect(events).toContain('xstate.done.actor.signChallenge');

        // And neither a name nor an event contains "auth", because Sentry would show [Filtered] instead
        const names = new Set([...breadcrumbs.map(({message}) => message), ...events]);
        expect([...names].filter((name) => name && /auth/i.test(name))).toEqual([]);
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

        // When the flows run with the real recorder and the real finalize actor, which runs the scenario's callback
        const {finalizeOutcome} = createActors();
        const actors = ALL_PATHS.map((path) => replayFlowPath(path, {inspect: createFlowRecorder(), finalizeOutcome, mapEvent}));
        await waitForBatchedUpdates();
        for (const actor of actors) {
            actor.stop();
        }
        // A stopped flow reports its outcome only after another read of the registration state.
        await waitForBatchedUpdates();

        // Then outcomes were reported and every secret was in play, since otherwise finding none would prove nothing
        expect(sentSecrets).toEqual(new Set(Object.values(SECRET)));
        expect(mockLog.info).toHaveBeenCalledWith('[MFA] Flow started', true, expect.anything());
        expect(mockLog.info).toHaveBeenCalledWith('[MFA] MFA Flow Success', true, expect.anything());
        expect(mockLog.info).toHaveBeenCalledWith(`[MFA] MFA Flow Error: ${CONST.MULTIFACTOR_AUTHENTICATION.FLOW_EXIT.STOPPED}`, true, expect.anything());
        expect(mockCaptureMessage).toHaveBeenCalled();
        expect(mockAddBreadcrumb).toHaveBeenCalled();

        // And none of them left the app, because logs and Sentry are readable by people who must not see them
        const reported = [mockAddBreadcrumb, mockCaptureException, mockCaptureMessage, ...Object.values(mockLog)].map((mock): unknown => mock.mock.calls);
        expect(findSecrets(reported)).toEqual([]);
    });
});
