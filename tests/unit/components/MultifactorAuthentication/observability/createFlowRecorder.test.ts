import type {MFARegistrationStateSnapshot} from '@components/MultifactorAuthentication/biometrics/captureRegistrationState';
import type {MfaMachineEvent} from '@components/MultifactorAuthentication/machine/machineEvents';
import createFlowRecorder from '@components/MultifactorAuthentication/observability/createFlowRecorder';

import {createMFAErrorFromApiResponse} from '@libs/MultifactorAuthentication/shared/MFAResult';

import CONST from '@src/CONST';

import createInitEvent, {
    MFA_TEST_ACCOUNT_ID,
    MFA_TEST_AUTH_METHOD,
    MFA_TEST_CANCEL_ERROR,
    MFA_TEST_FINALIZE_OUTCOME_SHOW_SCREEN,
    MFA_TEST_REGISTRATION_STATE_AT_START,
    MFA_TEST_SCENARIO_ACTION_ERROR,
    MFA_TEST_SCENARIO_RESPONSE,
    MFA_TEST_SIGNED_CHALLENGE,
} from 'tests/utils/mfa/flowFixtures';
import {actorErrorEventType, createActorDoneEvent} from 'tests/utils/mfa/flowPaths';
import startPendingFlowActor from 'tests/utils/mfa/startPendingFlowActor';
import waitForBatchedUpdates from 'tests/utils/waitForBatchedUpdates';

type LoggedData = Record<string, unknown>;

const mockCaptureRegistrationState = jest.fn<Promise<MFARegistrationStateSnapshot>, [accountID: number]>();
let mockSessionEmail: string | null;

jest.mock('@components/MultifactorAuthentication/biometrics/captureRegistrationState', () => ({
    __esModule: true,
    default: (accountID: number) => mockCaptureRegistrationState(accountID),
}));
jest.mock('@libs/CurrentUserStore', () => ({getCurrentUserEmail: () => mockSessionEmail}));
jest.mock('@sentry/react-native', () => ({captureMessage: jest.fn(), addBreadcrumb: jest.fn()}));
jest.mock('@libs/Log', () => ({__esModule: true, default: {info: jest.fn(), warn: jest.fn()}}));

const mockLog = jest.requireMock<{
    default: {info: jest.Mock<void, [message: string, sendNow: boolean, parameters: {mfa: LoggedData}]>; warn: jest.Mock<void, [message: string, parameters: {mfa: LoggedData}]>};
}>('@libs/Log').default;

const {MFA_STATE, REASON, FLOW_EXIT} = CONST.MULTIFACTOR_AUTHENTICATION;
const END_STATE: MFARegistrationStateSnapshot = {hasServerCredentials: true, hasLocalCredentials: true, hasEverAcceptedSoftPrompt: true};
const FIRST_SESSION = 'first@example.com';
const SECOND_SESSION = 'second@example.com';

const START_EVENTS: MfaMachineEvent[] = [
    createInitEvent(),
    createActorDoneEvent('validateDevice', {success: true}),
    createActorDoneEvent('loadRegistrationState', {hasServerCredentials: true, hasLocalCredentials: true, hasEverAcceptedSoftPrompt: true}),
];
const SIGNED_EVENT = createActorDoneEvent('authorize', {success: true, signedChallenge: MFA_TEST_SIGNED_CHALLENGE, authenticationMethod: MFA_TEST_AUTH_METHOD});
const SUCCEEDED_EVENT = createActorDoneEvent('executeScenarioAction', {success: true, scenarioResponse: MFA_TEST_SCENARIO_RESPONSE});
const FAILED_EVENT = createActorDoneEvent('executeScenarioAction', {success: false, error: MFA_TEST_SCENARIO_ACTION_ERROR});
const CLOSE_EVENTS: MfaMachineEvent[] = [{type: 'CLOSE_MODAL'}, {type: 'MODAL_CLOSED'}];

/** Starts a recorded flow and sends it the given events. The steps never settle on their own. */
function startRecordedFlow(events: MfaMachineEvent[]) {
    const actor = startPendingFlowActor({inspect: createFlowRecorder()});
    const sendAll = (nextEvents: MfaMachineEvent[]) => {
        for (const event of nextEvents) {
            actor.send(event);
        }
    };
    sendAll(events);
    return {actor, sendAll};
}

/** Every log line so far whose message matches, with the data sent under `mfa`. */
function getLogLines(pattern: RegExp) {
    const infoLines = mockLog.info.mock.calls.map(([message, , parameters]) => ({message, data: parameters.mfa}));
    const warnLines = mockLog.warn.mock.calls.map(([message, parameters]) => ({message, data: parameters.mfa}));
    return [...infoLines, ...warnLines].filter(({message}) => pattern.test(message));
}

const getOutcomes = () => getLogLines(/MFA Flow (Success|Error)/);
const getStarts = () => getLogLines(/Flow started/);

describe('createFlowRecorder', () => {
    beforeEach(() => {
        jest.resetAllMocks();
        mockCaptureRegistrationState.mockResolvedValue(END_STATE);
        mockSessionEmail = FIRST_SESSION;
    });

    describe('outcome', () => {
        it('reports a successful flow with the registration state from both of its ends', async () => {
            // Given a flow whose scenario action succeeds
            const {actor} = startRecordedFlow([...START_EVENTS, SIGNED_EVENT, SUCCEEDED_EVENT]);

            // When the registration state is read
            await waitForBatchedUpdates();

            // Then one start and one outcome describe the whole flow
            expect(getStarts()).toEqual([
                {message: '[MFA] Flow started', data: {scenario: CONST.MULTIFACTOR_AUTHENTICATION.SCENARIO.BIOMETRICS_TEST, isOffline: false, ...MFA_TEST_REGISTRATION_STATE_AT_START}},
            ]);
            expect(getOutcomes()).toEqual([
                {
                    message: '[MFA] MFA Flow Success',
                    data: expect.objectContaining({
                        exit: FLOW_EXIT.OUTCOME,
                        isSuccessful: true,
                        isAuthorizationComplete: true,
                        authenticationMethod: MFA_TEST_AUTH_METHOD.name,
                        startState: MFA_TEST_REGISTRATION_STATE_AT_START,
                        endState: END_STATE,
                    }),
                },
            ]);
            expect(mockCaptureRegistrationState).toHaveBeenCalledWith(MFA_TEST_ACCOUNT_ID);

            actor.stop();
        });

        it('reports the outcome of a flow closed while its scenario callback still runs', async () => {
            // Given a failed flow whose callback hasn't returned
            const {actor, sendAll} = startRecordedFlow([...START_EVENTS, SIGNED_EVENT, FAILED_EVENT]);

            // When the user closes the modal and the actor stops before the registration state is read
            sendAll([{type: 'REQUEST_CANCEL'}]);
            actor.stop();
            await waitForBatchedUpdates();

            // Then the outcome still arrives, once and with its real reason, because leaving early doesn't change how the flow ended
            expect(getOutcomes()).toEqual([
                {
                    message: `[MFA] MFA Flow Error: ${MFA_TEST_SCENARIO_ACTION_ERROR.reason}`,
                    data: expect.objectContaining({exit: FLOW_EXIT.OUTCOME, isAuthorizationComplete: false}),
                },
            ]);
        });

        it('reports an offline cancel as canceled, although it skips the outcome', async () => {
            // Given a flow on its device check while offline
            const {actor, sendAll} = startRecordedFlow([createInitEvent(), {type: 'NETWORK_OFFLINE'}]);

            // When the user goes back, which closes the modal without the scenario's cancel
            sendAll([{type: 'REQUEST_CANCEL'}]);
            await waitForBatchedUpdates();

            // Then the outcome counts as a cancel by the user, told apart by its exit
            expect(getOutcomes()).toEqual([
                {
                    message: `[MFA] MFA Flow Error: ${REASON.LOCAL_ERRORS.CANCELED}`,
                    data: expect.objectContaining({exit: FLOW_EXIT.CANCELLED_OFFLINE, isSuccessful: false, failureClassification: 'routine', endState: END_STATE}),
                },
            ]);

            actor.stop();
        });

        it.each([
            {description: 'a plain cancel', error: MFA_TEST_CANCEL_ERROR},
            {description: 'a denied transaction', error: createMFAErrorFromApiResponse(200, REASON.FLOW_OUTCOMES.TRANSACTION_DENIED, undefined)},
        ])('reports $description confirmed by the user with the error the cancel returned', async ({error}) => {
            // Given a flow with the cancel dialog up
            const {actor, sendAll} = startRecordedFlow([createInitEvent(), {type: 'REQUEST_CANCEL'}]);

            // When the user confirms and the cancel returns
            sendAll([{type: 'CONFIRM_CANCEL'}, createActorDoneEvent('cancelScenario', error)]);
            await waitForBatchedUpdates();

            // Then telemetry learns how the cancel ended, not just that there was one
            expect(getOutcomes()).toEqual([
                {message: `[MFA] MFA Flow Error: ${error.reason}`, data: expect.objectContaining({exit: FLOW_EXIT.OUTCOME, error: expect.objectContaining({reason: error.reason})})},
            ]);

            actor.stop();
        });

        it("never reports an exception's own message", async () => {
            // Given a step that throws an exception whose message holds private data
            const {actor} = startRecordedFlow([createInitEvent(), {type: actorErrorEventType('validateDevice'), actorId: 'validateDevice', error: new TypeError('private-marker')}]);

            // When the outcome is reported
            await waitForBatchedUpdates();

            // Then only the exception's name leaves the app
            expect(getOutcomes()).toHaveLength(1);
            expect(getOutcomes().at(0)?.data).toMatchObject({error: {message: 'Device check threw: TypeError'}});
            expect(JSON.stringify([mockLog.info.mock.calls, mockLog.warn.mock.calls])).not.toContain('private-marker');

            actor.stop();
        });

        it('reports each flow of a long-lived actor on its own', async () => {
            // Given a flow that succeeded and closed
            const {actor, sendAll} = startRecordedFlow([
                ...START_EVENTS,
                SIGNED_EVENT,
                SUCCEEDED_EVENT,
                createActorDoneEvent('finalizeOutcome', MFA_TEST_FINALIZE_OUTCOME_SHOW_SCREEN),
                ...CLOSE_EVENTS,
            ]);

            // When another one starts on the same actor before the first outcome is sent, and fails
            sendAll([...START_EVENTS, SIGNED_EVENT, FAILED_EVENT]);
            await waitForBatchedUpdates();

            // Then neither outcome holds anything of the other
            expect(getStarts()).toHaveLength(2);
            expect(getOutcomes().map(({data}) => data)).toEqual([
                expect.objectContaining({isSuccessful: true, isAuthorizationComplete: true}),
                expect.objectContaining({isSuccessful: false, isAuthorizationComplete: false}),
            ]);

            actor.stop();
        });

        it('leaves out the end state when reading it fails', async () => {
            // Given the registration state can't be read
            mockCaptureRegistrationState.mockRejectedValue(new Error('Keystore read failed'));

            // When a flow succeeds
            const {actor} = startRecordedFlow([...START_EVENTS, SIGNED_EVENT, SUCCEEDED_EVENT]);
            await waitForBatchedUpdates();

            // Then the outcome is reported without it, because the outcome matters more than the comparison
            expect(getOutcomes()).toEqual([{message: '[MFA] MFA Flow Success', data: expect.objectContaining({startState: MFA_TEST_REGISTRATION_STATE_AT_START, endState: undefined})}]);

            actor.stop();
        });
    });

    describe('session change', () => {
        it.each([
            {
                description: 'the account changes',
                exit: FLOW_EXIT.ACCOUNT_CHANGED,
                endFlow: ({actor}: ReturnType<typeof startRecordedFlow>) => actor.send({type: 'CLOSE_MODAL'}),
            },
            {description: 'the user signs out', exit: FLOW_EXIT.STOPPED, endFlow: ({actor}: ReturnType<typeof startRecordedFlow>) => actor.stop()},
        ])('reports the flow without registration states when $description', ({exit, endFlow}) => {
            // Given a flow in progress when the session changes
            const flow = startRecordedFlow(START_EVENTS);
            mockSessionEmail = SECOND_SESSION;

            // When the app ends the flow
            endFlow(flow);

            // Then the outcome goes out at once with nothing about the first account, since the line lands in the second one's logs
            expect(getOutcomes()).toEqual([
                {message: `[MFA] MFA Flow Error: ${exit}`, data: expect.objectContaining({exit, failureClassification: 'routine', startState: undefined, endState: undefined})},
            ]);
            expect(mockCaptureRegistrationState).not.toHaveBeenCalled();

            flow.actor.stop();
        });

        it('drops the registration states when the session changes while they are read', async () => {
            // Given a flow that succeeded and is reading its end state
            const {actor} = startRecordedFlow([...START_EVENTS, SIGNED_EVENT, SUCCEEDED_EVENT]);
            expect(mockCaptureRegistrationState).toHaveBeenCalledTimes(1);

            // When the session changes before the read finishes
            mockSessionEmail = SECOND_SESSION;
            await waitForBatchedUpdates();

            // Then the outcome is the flow's own, but without the first account's registration states
            expect(getOutcomes()).toEqual([{message: '[MFA] MFA Flow Success', data: expect.objectContaining({exit: FLOW_EXIT.OUTCOME, startState: undefined, endState: undefined})}]);

            actor.stop();
        });
    });

    describe('when telemetry fails', () => {
        it('keeps the flow working and reports the next flow, even when the logger throws on the failure too', async () => {
            // Given a logger that throws on every line
            const failToLog = () => {
                throw new Error('Log is down');
            };
            mockLog.info.mockImplementation(failToLog);
            mockLog.warn.mockImplementation(failToLog);

            // When a whole flow runs
            const {actor, sendAll} = startRecordedFlow([...START_EVENTS, SIGNED_EVENT, SUCCEEDED_EVENT]);
            await waitForBatchedUpdates();

            // Then the flow still reaches its outcome and closes, because an exception inside `inspect` would freeze the machine
            expect(actor.getSnapshot().matches({[MFA_STATE.OPEN]: {[MFA_STATE.FLOW]: MFA_STATE.OUTCOME}})).toBe(true);
            sendAll(CLOSE_EVENTS);
            expect(actor.getSnapshot().matches(MFA_STATE.CLOSED)).toBe(true);

            // When the logger recovers and another flow runs
            mockLog.info.mockReset();
            mockLog.warn.mockReset();
            sendAll([...START_EVENTS, SIGNED_EVENT, SUCCEEDED_EVENT]);
            await waitForBatchedUpdates();

            // Then it is reported normally
            expect(getStarts()).toHaveLength(1);
            expect(getOutcomes()).toHaveLength(1);

            actor.stop();
        });

        it("reports a failure of its own by the exception's name only", () => {
            // Given the start line fails with a message that holds private data
            mockLog.info.mockImplementationOnce(() => {
                throw new RangeError('private-marker');
            });

            // When a flow starts
            const {actor} = startRecordedFlow([createInitEvent()]);

            // Then the failure is visible, without the message
            expect(getLogLines(/telemetry failed/)).toEqual([{message: '[MFA] Flow telemetry failed', data: expect.objectContaining({errorName: 'RangeError'})}]);
            expect(JSON.stringify(mockLog.warn.mock.calls)).not.toContain('private-marker');

            actor.stop();
        });
    });
});
