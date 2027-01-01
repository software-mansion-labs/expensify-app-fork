import type {MFARegistrationStateSnapshot} from '@components/MultifactorAuthentication/biometrics/captureRegistrationState';
import type {MfaMachineEvent} from '@components/MultifactorAuthentication/machine/machineEvents';
import createFlowRecorder from '@components/MultifactorAuthentication/observability/createFlowRecorder';

import type {MFAError} from '@libs/MultifactorAuthentication/shared/MFAResult';
import {createLocalMFAError, createMFAErrorFromApiResponse} from '@libs/MultifactorAuthentication/shared/MFAResult';

import CONST from '@src/CONST';

import createInitEvent, {
    MFA_TEST_ACCOUNT_ID,
    MFA_TEST_AUTH_METHOD,
    MFA_TEST_CANCEL_ERROR,
    MFA_TEST_FINALIZE_OUTCOME_SHOW_SCREEN,
    MFA_TEST_KEY_INFO,
    MFA_TEST_LOST_ANSWER_ERROR,
    MFA_TEST_NO_PENDING_REGISTRATION_CHALLENGE_ERROR,
    MFA_TEST_REGISTRATION_CHALLENGE,
    MFA_TEST_REGISTRATION_REQUIRED_ERROR,
    MFA_TEST_REGISTRATION_STATE_AT_START,
    MFA_TEST_SCENARIO_ACTION_ERROR,
    MFA_TEST_SCENARIO_RESPONSE,
    MFA_TEST_SIGNED_CHALLENGE,
    MFA_TEST_VALIDATE_CODE,
} from 'tests/utils/mfa/flowFixtures';
import {actorErrorEventType, createActorDoneEvent} from 'tests/utils/mfa/flowPaths';
import formatForSecretSearch from 'tests/utils/mfa/formatForSecretSearch';
import startPendingFlowActor from 'tests/utils/mfa/startPendingFlowActor';
import waitForBatchedUpdates from 'tests/utils/waitForBatchedUpdates';
import {SimulatedClock} from 'xstate';

type LoggedData = Record<string, unknown>;

const mockCaptureRegistrationState = jest.fn<Promise<MFARegistrationStateSnapshot>, [accountID: number]>();
let mockSessionAccountID: number | undefined;
let mockIsOffline: boolean;

jest.mock('@components/MultifactorAuthentication/biometrics/captureRegistrationState', () => ({
    __esModule: true,
    default: (accountID: number) => mockCaptureRegistrationState(accountID),
}));
jest.mock('@libs/CurrentUserStore', () => ({getCurrentUserAccountID: () => mockSessionAccountID}));
jest.mock('@libs/NetworkState', () => ({
    ...jest.requireActual<Record<string, unknown>>('@libs/NetworkState'),
    getIsOffline: () => mockIsOffline,
}));
jest.mock('@sentry/react-native', () => ({captureException: jest.fn(), captureMessage: jest.fn(), addBreadcrumb: jest.fn()}));
jest.mock('@libs/Log', () => ({__esModule: true, default: {info: jest.fn(), warn: jest.fn()}}));

const mockLog = jest.requireMock<{
    default: {info: jest.Mock<void, [message: string, sendNow: boolean, parameters: {mfa: LoggedData}]>; warn: jest.Mock<void, [message: string, parameters: {mfa: LoggedData}]>};
}>('@libs/Log').default;

const {
    addBreadcrumb: mockAddBreadcrumb,
    captureException: mockCaptureException,
    captureMessage: mockCaptureMessage,
} = jest.requireMock<{
    addBreadcrumb: jest.Mock<void, [{message: string; level: string; data: LoggedData}]>;
    captureException: jest.Mock;
    captureMessage: jest.Mock;
}>('@sentry/react-native');

const {MFA_STATE, REASON, FLOW_EXIT, MAX_NETWORK_BREADCRUMBS} = CONST.MULTIFACTOR_AUTHENTICATION;
const END_STATE: MFARegistrationStateSnapshot = {hasServerCredentials: true, hasLocalCredentials: true, hasEverAcceptedSoftPrompt: true};
const SECOND_ACCOUNT_ID = MFA_TEST_ACCOUNT_ID + 1;
// `expect.stringContaining` is typed as `any`, which can't be assigned inside a matcher object literal.
const FRAME_IN_THIS_FILE: unknown = expect.stringContaining('createFlowRecorder.test.ts');

const START_EVENTS: MfaMachineEvent[] = [
    createInitEvent(),
    createActorDoneEvent('validateDevice', {success: true}),
    createActorDoneEvent('loadRegistrationState', {hasServerCredentials: true, hasLocalCredentials: true, hasEverAcceptedSoftPrompt: true}),
];
/** The start of a flow whose device isn't registered yet. It stops on the validate-code screen. */
const NEW_USER_EVENTS: MfaMachineEvent[] = [
    createInitEvent(),
    createActorDoneEvent('validateDevice', {success: true}),
    createActorDoneEvent('loadRegistrationState', {hasServerCredentials: false, hasLocalCredentials: false, hasEverAcceptedSoftPrompt: false}),
];
const CODE_ENTERED_EVENT: MfaMachineEvent = {type: 'VALIDATE_CODE_ENTERED', validateCode: MFA_TEST_VALIDATE_CODE};
/** From the validate-code screen until the request that registers the new key goes out. */
const REGISTRATION_EVENTS: MfaMachineEvent[] = [
    CODE_ENTERED_EVENT,
    createActorDoneEvent('requestRegistrationChallenge', {success: true, challenge: MFA_TEST_REGISTRATION_CHALLENGE}),
    {type: 'SOFT_PROMPT_APPROVED'},
    createActorDoneEvent('createCredential', {success: true, keyInfo: MFA_TEST_KEY_INFO}),
];
const SIGNED_EVENT = createActorDoneEvent('authorize', {success: true, signedChallenge: MFA_TEST_SIGNED_CHALLENGE, authenticationMethod: MFA_TEST_AUTH_METHOD});
const SUCCEEDED_EVENT = createActorDoneEvent('executeScenarioAction', {success: true, scenarioResponse: MFA_TEST_SCENARIO_RESPONSE});
const FAILED_EVENT = createActorDoneEvent('executeScenarioAction', {success: false, error: MFA_TEST_SCENARIO_ACTION_ERROR});
const CLOSE_EVENTS: MfaMachineEvent[] = [{type: 'CLOSE_MODAL'}, {type: 'MODAL_CLOSED'}];
const ACCOUNT_CHANGED_EVENTS: MfaMachineEvent[] = [{type: 'ACCOUNT_CHANGED'}, {type: 'MODAL_CLOSED'}];

/** Starts a recorded flow and sends it the given events. The steps never settle on their own, and the timers follow the clock. */
function startRecordedFlow(events: MfaMachineEvent[], clock?: SimulatedClock) {
    const actor = startPendingFlowActor({inspect: createFlowRecorder(), clock});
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
/** Every breadcrumb so far, with its level next to its data. */
const getBreadcrumbs = () => mockAddBreadcrumb.mock.calls.map(([{level, data}]): LoggedData => ({level, ...data}));

const getBreadcrumbMessages = () => mockAddBreadcrumb.mock.calls.map(([{message}]) => message);

const getStarts = () => getLogLines(/Flow started/);

describe('createFlowRecorder', () => {
    beforeEach(() => {
        jest.resetAllMocks();
        mockCaptureRegistrationState.mockResolvedValue(END_STATE);
        mockSessionAccountID = MFA_TEST_ACCOUNT_ID;
        mockIsOffline = false;
    });

    // Stopping the actor can report an outcome that arrives only after another read, so it must not land in the next test.
    afterEach(waitForBatchedUpdates);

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

            // Then only the exception's name and the place it was thrown in leave the app, because its message can quote what the user typed
            expect(getOutcomes()).toHaveLength(1);
            expect(getOutcomes().at(0)?.data).toMatchObject({error: {message: 'Device check threw: TypeError', stack: FRAME_IN_THIS_FILE}});
            expect(formatForSecretSearch([mockLog.info.mock.calls, mockLog.warn.mock.calls])).not.toContain('private-marker');

            actor.stop();
        });

        it('reports a machine stopped by an unhandled exception as a failure that needs an issue', async () => {
            // Given a flow in progress
            const {actor, sendAll} = startRecordedFlow(START_EVENTS);
            // Without an error observer XState rethrows the exception globally, which would fail the test.
            actor.subscribe({error: () => {}});

            // When the network watcher throws, which no transition handles
            // `MfaMachineEvent` leaves this event out, because the machine has no transition for it.
            // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
            sendAll([{type: 'xstate.error.actor.watchNetwork', actorId: 'watchNetwork', error: new TypeError('private-marker')} as unknown as MfaMachineEvent]);
            await waitForBatchedUpdates();

            // Then it isn't mistaken for a sign-out, because the modal is stuck and only an issue would tell us
            expect(actor.getSnapshot().status).toBe('error');
            expect(getOutcomes()).toEqual([
                {
                    message: `[MFA] MFA Flow Error: ${REASON.LOCAL_ERRORS.UNHANDLED_EXCEPTION}`,
                    data: expect.objectContaining({exit: FLOW_EXIT.CRASHED, failureClassification: 'anomalous', error: expect.objectContaining({message: 'State machine threw: TypeError'})}),
                },
            ]);
            expect(mockCaptureException).toHaveBeenCalledTimes(1);
            expect(mockCaptureMessage).not.toHaveBeenCalled();
            expect(formatForSecretSearch([mockLog.warn.mock.calls, mockCaptureException.mock.calls, mockAddBreadcrumb.mock.calls])).not.toContain('private-marker');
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

            // Then neither outcome holds anything of the other, or a success could be read as a failure of the next flow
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

    describe('breadcrumbs', () => {
        const SCENARIO = CONST.MULTIFACTOR_AUTHENTICATION.SCENARIO.BIOMETRICS_TEST;

        it('leaves one for every step, named after the step', () => {
            // Given a flow whose scenario action the backend rejects
            const {actor} = startRecordedFlow([...START_EVENTS, SIGNED_EVENT, FAILED_EVENT]);

            // When the trail is read back
            const breadcrumbs = getBreadcrumbs();

            // Then it shows the way with the event behind each step, and only the failure stands out as an error. The start isn't there,
            // because the logger already leaves `Flow started` in the trail
            const shared = {level: 'info', scenario: SCENARIO, isOffline: false};
            expect(getBreadcrumbMessages()).toEqual([
                '[MFA] validatingDevice → decidingRegistration',
                '[MFA] decidingRegistration → signingChallenge',
                '[MFA] signingChallenge → awaitingResult',
                '[MFA] awaitingResult → finalizingOutcome',
            ]);
            expect(breadcrumbs).toEqual([
                {...shared, from: MFA_STATE.VALIDATING_DEVICE, to: MFA_STATE.DECIDING_REGISTRATION, event: 'xstate.done.actor.validateDevice'},
                {...shared, from: MFA_STATE.DECIDING_REGISTRATION, to: MFA_STATE.SIGNING_CHALLENGE, event: 'xstate.done.actor.loadRegistrationState'},
                {...shared, from: MFA_STATE.SIGNING_CHALLENGE, to: MFA_STATE.AWAITING_RESULT, event: 'xstate.done.actor.signChallenge'},
                {
                    ...shared,
                    level: 'error',
                    from: MFA_STATE.AWAITING_RESULT,
                    to: MFA_STATE.FINALIZING_OUTCOME,
                    event: 'xstate.done.actor.executeScenarioAction',
                    reason: MFA_TEST_SCENARIO_ACTION_ERROR.reason,
                    httpStatusCode: MFA_TEST_SCENARIO_ACTION_ERROR.httpStatusCode,
                },
            ]);

            actor.stop();
        });

        it('says in the start line that the flow started offline', () => {
            // Given a device that is offline, which the machine learns only after INIT
            mockIsOffline = true;

            // When a flow starts
            const {actor} = startRecordedFlow([createInitEvent()]);

            // Then the start line says so, because it is the only trace of that moment
            expect(getStarts().at(0)?.data).toMatchObject({isOffline: true});
            expect(getBreadcrumbs()).toEqual([]);

            actor.stop();
        });

        it('names a timer by its delay alone', () => {
            // Given the scenario action is out
            const clock = new SimulatedClock();
            const actor = startPendingFlowActor({inspect: createFlowRecorder(), clock});
            for (const event of [...START_EVENTS, SIGNED_EVENT]) {
                actor.send(event);
            }

            // When its request timeout passes
            clock.increment(CONST.MULTIFACTOR_AUTHENTICATION.REQUEST_TIMEOUT_MS);

            // Then the event says which timer it was, without the path of the state, which `from` already gives
            expect(getBreadcrumbs().at(-1)).toMatchObject({from: MFA_STATE.AWAITING_RESULT, event: 'xstate.after.requestTimeout'});

            actor.stop();
        });

        it("marks a step that threw as an error, without the exception's message", () => {
            // Given a step that throws an exception whose message holds private data
            const {actor} = startRecordedFlow([createInitEvent(), {type: actorErrorEventType('validateDevice'), actorId: 'validateDevice', error: new Error('private-marker')}]);

            // When its breadcrumb is read back
            const breadcrumb = getBreadcrumbs().at(-1);

            // Then it tells an exception from an expected failure and keeps the message out of Sentry
            expect(breadcrumb).toMatchObject({level: 'error', reason: REASON.LOCAL_ERRORS.UNHANDLED_EXCEPTION});
            expect(formatForSecretSearch(breadcrumb)).not.toContain('private-marker');

            actor.stop();
        });

        it('says that a failed signing cleared the local key', () => {
            // Given a flow waiting for the signature
            const {actor, sendAll} = startRecordedFlow(START_EVENTS);

            // When signing fails on an unusable key, which the actor then deletes
            const error = createLocalMFAError(REASON.LOCAL_ERRORS.HSM.KEY_NOT_FOUND, undefined);
            sendAll([createActorDoneEvent('authorize', {success: false, error, isLocalKeyCleared: true})]);

            // Then the breadcrumb of that step says so, because nothing else explains why the key is gone
            expect(getBreadcrumbs().at(-1)).toMatchObject({level: 'error', from: MFA_STATE.SIGNING_CHALLENGE, reason: error.reason, isLocalKeyCleared: true});

            actor.stop();
        });

        it('shows a scenario callback that threw', () => {
            // Given a flow whose callback is still running
            const {actor, sendAll} = startRecordedFlow([...START_EVENTS, SIGNED_EVENT, SUCCEEDED_EVENT]);

            // When the callback throws
            sendAll([createActorDoneEvent('finalizeOutcome', {...MFA_TEST_FINALIZE_OUTCOME_SHOW_SCREEN, callbackError: {errorName: 'TypeError', errorCode: undefined}})]);

            // Then it stands out as an error, although the user still sees the success screen
            expect(getBreadcrumbs().at(-1)).toMatchObject({level: 'error', from: MFA_STATE.FINALIZING_OUTCOME, to: MFA_STATE.SUCCESS, errorName: 'TypeError'});

            actor.stop();
        });

        it('shows both results of a cancel that races the scenario action', () => {
            // Given a confirmed cancel next to a scenario action that is already out
            const {actor, sendAll} = startRecordedFlow([...START_EVENTS, SIGNED_EVENT, {type: 'REQUEST_CANCEL'}, {type: 'CONFIRM_CANCEL'}]);
            mockAddBreadcrumb.mockClear();

            // When the action fails and the cancel then returns
            sendAll([FAILED_EVENT, createActorDoneEvent('cancelScenario', MFA_TEST_CANCEL_ERROR)]);

            // Then the held result is visible although the flow didn't move, and the cancel is no error, since the user asked for it
            expect(getBreadcrumbMessages()).toEqual(['[MFA] Result received in cancellingInFlight', '[MFA] cancellingInFlight → finalizingOutcome']);
            expect(getBreadcrumbs()).toEqual([
                expect.objectContaining({level: 'error', from: MFA_STATE.CANCELLING_IN_FLIGHT, to: MFA_STATE.CANCELLING_IN_FLIGHT, reason: MFA_TEST_SCENARIO_ACTION_ERROR.reason}),
                expect.objectContaining({level: 'info', from: MFA_STATE.CANCELLING_IN_FLIGHT, to: MFA_STATE.FINALIZING_OUTCOME, reason: MFA_TEST_CANCEL_ERROR.reason}),
            ]);

            actor.stop();
        });

        it.each([
            {description: 'got no answer', error: MFA_TEST_LOST_ANSWER_ERROR, level: 'error'},
            {description: 'denied the transaction', error: createMFAErrorFromApiResponse(200, REASON.FLOW_OUTCOMES.TRANSACTION_DENIED, undefined), level: 'info'},
            {
                description: 'found the transaction already approved',
                error: createMFAErrorFromApiResponse(400, REASON.CLIENT_ERRORS.ALREADY_APPROVED_DENY_ATTEMPTED, undefined),
                level: 'info',
            },
        ])('marks a cancel that $description with the level $level', ({error, level}) => {
            // Given a confirmed cancel whose request is out
            const {actor, sendAll} = startRecordedFlow([createInitEvent(), {type: 'REQUEST_CANCEL'}, {type: 'CONFIRM_CANCEL'}]);
            mockAddBreadcrumb.mockClear();

            // When the cancel returns
            sendAll([createActorDoneEvent('cancelScenario', error)]);

            // Then only a cancel that went wrong is an error, because the flow opens a Sentry issue for it and its trail should agree
            expect(getBreadcrumbs()).toEqual([expect.objectContaining({level, from: MFA_STATE.CANCELLING, reason: error.reason})]);

            actor.stop();
        });

        it('shows the cancel dialog opening and closing', () => {
            // Given a flow on its device check
            const {actor, sendAll} = startRecordedFlow([createInitEvent()]);
            mockAddBreadcrumb.mockClear();

            // When the user opens the dialog and changes their mind
            sendAll([{type: 'REQUEST_CANCEL'}, {type: 'DISMISS_CANCEL'}]);

            // Then both are in the trail, because the step alone doesn't show them
            expect(getBreadcrumbs().map(({event}) => event)).toEqual(['REQUEST_CANCEL', 'DISMISS_CANCEL']);
            expect(getBreadcrumbMessages()).toEqual(['[MFA] Cancel dialog opened in validatingDevice', '[MFA] Cancel dialog closed in validatingDevice']);

            actor.stop();
        });

        it('shows a network change only while the flow depends on the network', () => {
            // Given a flow on its device check, which works offline
            const {actor, sendAll} = startRecordedFlow([createInitEvent()]);
            mockAddBreadcrumb.mockClear();

            // When the network drops and returns
            sendAll([{type: 'NETWORK_OFFLINE'}, {type: 'NETWORK_ONLINE'}]);

            // Then the trail stays clean, since nothing was affected
            expect(getBreadcrumbs()).toEqual([]);

            // When the same happens with the scenario action out
            sendAll([...START_EVENTS.slice(1), SIGNED_EVENT]);
            mockAddBreadcrumb.mockClear();
            sendAll([{type: 'NETWORK_OFFLINE'}, {type: 'NETWORK_ONLINE'}]);

            // Then both changes are visible, because they can explain a lost answer
            expect(getBreadcrumbMessages()).toEqual(['[MFA] Network offline in awaitingResult', '[MFA] Network online in awaitingResult']);
            expect(getBreadcrumbs()).toEqual([
                expect.objectContaining({from: MFA_STATE.AWAITING_RESULT, to: MFA_STATE.AWAITING_RESULT, event: 'NETWORK_OFFLINE', isOffline: true}),
                expect.objectContaining({from: MFA_STATE.AWAITING_RESULT, to: MFA_STATE.AWAITING_RESULT, event: 'NETWORK_ONLINE', isOffline: false}),
            ]);

            actor.stop();
        });

        it('limits the breadcrumbs of a flapping network, but not of the steps', () => {
            // Given the scenario action is out
            const {actor, sendAll} = startRecordedFlow([...START_EVENTS, SIGNED_EVENT]);
            mockAddBreadcrumb.mockClear();

            // When the network flaps more often than the limit allows and the action then fails
            const flaps = Array.from({length: MAX_NETWORK_BREADCRUMBS}, (): MfaMachineEvent[] => [{type: 'NETWORK_OFFLINE'}, {type: 'NETWORK_ONLINE'}]).flat();
            sendAll([...flaps, FAILED_EVENT]);

            // Then the flaps stop at the limit and the step still gets its breadcrumb, because Sentry keeps only the latest ones
            expect(getBreadcrumbs()).toHaveLength(MAX_NETWORK_BREADCRUMBS + 1);
            expect(getBreadcrumbs().at(-1)).toMatchObject({level: 'error', to: MFA_STATE.FINALIZING_OUTCOME});

            actor.stop();
        });
    });

    describe('history', () => {
        const {REQUEST_TIMEOUT_MS, RETRY_DELAY_MS, CANCEL_TIMEOUT_MS} = CONST.MULTIFACTOR_AUTHENTICATION;
        const LOST_EVENT = createActorDoneEvent('executeScenarioAction', {success: false, error: MFA_TEST_LOST_ANSWER_ERROR});
        beforeEach(() => {
            jest.useFakeTimers();
        });

        afterEach(() => {
            jest.useRealTimers();
        });

        /** Starts a recorded flow whose timers and measured time both follow `wait`. */
        function startTimedFlow(events: MfaMachineEvent[]) {
            const clock = new SimulatedClock();
            const wait = (duration: number) => {
                jest.setSystemTime(Date.now() + duration);
                clock.increment(duration);
            };
            return {...startRecordedFlow(events, clock), wait};
        }

        /** Stops the flow and returns the data of its only outcome. */
        async function getOutcome(actor: ReturnType<typeof startPendingFlowActor>) {
            actor.stop();
            await jest.runAllTimersAsync();
            expect(getOutcomes()).toHaveLength(1);
            return getOutcomes().at(0)?.data;
        }

        it('counts each re-send by its cause and each retry by the user', async () => {
            // Given a lost answer, a lost re-send and a user who double-taps "Try again", whose request then hangs once
            const {actor, sendAll, wait} = startTimedFlow([...START_EVENTS, SIGNED_EVENT, LOST_EVENT]);
            wait(RETRY_DELAY_MS);
            sendAll([LOST_EVENT, {type: 'RETRY_WITH_NEW_CHALLENGE'}, {type: 'RETRY_WITH_NEW_CHALLENGE'}, SIGNED_EVENT]);
            wait(REQUEST_TIMEOUT_MS);
            wait(RETRY_DELAY_MS);

            // When the last re-send succeeds
            sendAll([SUCCEEDED_EVENT]);

            // Then the outcome says how hard the success was, with the two causes apart, since they point at different problems
            expect(await getOutcome(actor)).toMatchObject({isSuccessful: true, resendsAfterNoResponse: 1, resendsAfterTimeout: 1, userRetries: 1});
        });

        it.each([
            {description: 'held until the device is back online', events: [{type: 'NETWORK_OFFLINE'} as const, LOST_EVENT, RETRY_DELAY_MS, {type: 'NETWORK_ONLINE'} as const]},
            {
                description: 'whose pause the network changed in',
                events: [LOST_EVENT, {type: 'NETWORK_OFFLINE'} as const, {type: 'NETWORK_ONLINE'} as const, RETRY_DELAY_MS],
            },
        ])('counts a re-send $description as caused by the lost answer', async ({events}) => {
            // Given a scenario action whose answer was lost around a dropped connection
            const {actor, sendAll, wait} = startTimedFlow([...START_EVENTS, SIGNED_EVENT]);
            for (const eventOrPause of events) {
                if (typeof eventOrPause === 'number') {
                    wait(eventOrPause);
                } else {
                    sendAll([eventOrPause]);
                }
            }

            // When the re-sent action succeeds
            sendAll([SUCCEEDED_EVENT]);

            // Then it is counted once by its real cause, because a timeout would point at a slow server instead of the connection
            expect(await getOutcome(actor)).toMatchObject({isSuccessful: true, resendsAfterNoResponse: 1, resendsAfterTimeout: 0});
        });

        it("doesn't count a re-send that never went out", async () => {
            // Given a lost answer whose re-send waits for the network
            const {actor, sendAll, wait} = startTimedFlow([...START_EVENTS, SIGNED_EVENT, {type: 'NETWORK_OFFLINE'}, LOST_EVENT]);
            wait(RETRY_DELAY_MS);

            // When the user leaves before the network returns
            sendAll([{type: 'REQUEST_CANCEL'}]);

            // Then no re-send is reported, because the server never got one
            expect(await getOutcome(actor)).toMatchObject({resendsAfterNoResponse: 0, resendsAfterTimeout: 0, endedInStep: MFA_STATE.WAITING_TO_RESEND});
        });

        it('counts a repeated request for a lost challenge only once it goes out', async () => {
            // Given a lost challenge that the flow is about to request again
            const lostChallengeEvent = createActorDoneEvent('authorize', {success: false, error: MFA_TEST_LOST_ANSWER_ERROR});
            const {actor, sendAll, wait} = startTimedFlow([...START_EVENTS, lostChallengeEvent]);

            // When the request goes out after the pause and the flow succeeds
            wait(RETRY_DELAY_MS);
            sendAll([SIGNED_EVENT, SUCCEEDED_EVENT]);

            // Then it is counted
            expect(await getOutcome(actor)).toMatchObject({isSuccessful: true, challengeRetries: 1});
        });

        it.each([
            {description: 'during the pause before it', pause: 0, endedInStep: MFA_STATE.AWAITING_CHALLENGE_RETRY},
            {description: 'while it waits for the network', pause: RETRY_DELAY_MS, endedInStep: MFA_STATE.WAITING_TO_SIGN},
        ])("doesn't count a repeated challenge request when the user leaves $description", async ({pause, endedInStep}) => {
            // Given a challenge lost because the connection dropped
            const lostChallengeEvent = createActorDoneEvent('authorize', {success: false, error: MFA_TEST_LOST_ANSWER_ERROR});
            const {actor, sendAll, wait} = startTimedFlow([...START_EVENTS, lostChallengeEvent, {type: 'NETWORK_OFFLINE'}]);
            wait(pause);

            // When the user leaves before the challenge is requested again
            sendAll([{type: 'REQUEST_CANCEL'}]);

            // Then no retry is reported, because the server never got one
            expect(await getOutcome(actor)).toMatchObject({challengeRetries: 0, endedInStep});
        });

        it.each([
            {
                description: 'registering the key',
                events: [...NEW_USER_EVENTS, ...REGISTRATION_EVENTS, createActorDoneEvent('registerCredential', {success: false, error: MFA_TEST_NO_PENDING_REGISTRATION_CHALLENGE_ERROR})],
                cause: {reason: MFA_TEST_NO_PENDING_REGISTRATION_CHALLENGE_ERROR.reason, step: MFA_STATE.REGISTERING_KEY},
            },
            {
                description: 'signing the challenge',
                events: [...START_EVENTS, createActorDoneEvent('authorize', {success: false, error: MFA_TEST_REGISTRATION_REQUIRED_ERROR})],
                cause: {reason: MFA_TEST_REGISTRATION_REQUIRED_ERROR.reason, step: MFA_STATE.SIGNING_CHALLENGE},
            },
            {
                description: 'the scenario action',
                events: [...START_EVENTS, SIGNED_EVENT, createActorDoneEvent('executeScenarioAction', {success: false, error: MFA_TEST_REGISTRATION_REQUIRED_ERROR})],
                cause: {reason: MFA_TEST_REGISTRATION_REQUIRED_ERROR.reason, step: MFA_STATE.EXECUTING_SCENARIO_ACTION},
            },
        ])('names the failure a recovery started from after $description, and the registration that followed', async ({events, cause}) => {
            // Given a flow that went back to registration because the server didn't know the key or its challenge
            const {actor, sendAll} = startTimedFlow(events);

            // When the user registers a new key and the flow succeeds
            sendAll([...REGISTRATION_EVENTS, createActorDoneEvent('registerCredential', {success: true}), SIGNED_EVENT, SUCCEEDED_EVENT]);

            // Then the success still shows the recovery and its cause, since nothing else tells that the first key was unusable
            expect(await getOutcome(actor)).toMatchObject({
                isSuccessful: true,
                isRegistrationComplete: true,
                softPromptApproved: true,
                recoveryAttempts: 1,
                recoveredFrom: cause,
            });
        });

        it("doesn't take an earlier failure for the cause of a recovery", async () => {
            // Given a user who entered a wrong code first, which needs no recovery
            const {actor, sendAll} = startTimedFlow([
                ...NEW_USER_EVENTS,
                CODE_ENTERED_EVENT,
                createActorDoneEvent('requestRegistrationChallenge', {success: false, error: createMFAErrorFromApiResponse(401, REASON.CLIENT_ERRORS.INVALID_VALIDATE_CODE, undefined)}),
            ]);

            // When registering the key later fails in a way the flow recovers from
            sendAll([...REGISTRATION_EVENTS, createActorDoneEvent('registerCredential', {success: false, error: MFA_TEST_NO_PENDING_REGISTRATION_CHALLENGE_ERROR})]);

            // Then the recovery is explained by that failure, because the wrong code had nothing to do with it
            expect(await getOutcome(actor)).toMatchObject({
                recoveryAttempts: 1,
                recoveredFrom: {reason: MFA_TEST_NO_PENDING_REGISTRATION_CHALLENGE_ERROR.reason, step: MFA_STATE.REGISTERING_KEY},
            });
        });

        it('keeps the cause of the first recovery when a later step fails in a recoverable way too', async () => {
            // Given a flow that already recovered from an unknown key
            const {actor, sendAll} = startTimedFlow([
                ...START_EVENTS,
                createActorDoneEvent('authorize', {success: false, error: MFA_TEST_REGISTRATION_REQUIRED_ERROR}),
                ...REGISTRATION_EVENTS,
            ]);

            // When registering the new key fails
            sendAll([createActorDoneEvent('registerCredential', {success: false, error: MFA_TEST_NO_PENDING_REGISTRATION_CHALLENGE_ERROR})]);

            // Then the outcome names the last failure as the error and the first one as the cause, because each answers a different question
            expect(await getOutcome(actor)).toMatchObject({
                isRegistrationComplete: false,
                error: {reason: MFA_TEST_NO_PENDING_REGISTRATION_CHALLENGE_ERROR.reason},
                recoveredFrom: {reason: MFA_TEST_REGISTRATION_REQUIRED_ERROR.reason, step: MFA_STATE.SIGNING_CHALLENGE},
                endedInStep: MFA_STATE.REGISTERING_KEY,
            });
        });

        it.each([
            {description: 'before the scenario action', events: [], endedInStep: MFA_STATE.VALIDATING_DEVICE},
            {description: 'while the scenario action runs', events: [...START_EVENTS.slice(1), SIGNED_EVENT], endedInStep: MFA_STATE.EXECUTING_SCENARIO_ACTION},
            // The dialog stops these two prompts, so the flow already waits in another step when the user confirms.
            {description: 'during the signing prompt', events: START_EVENTS.slice(1), endedInStep: MFA_STATE.SIGNING_CHALLENGE},
            {description: 'during the prompt that creates the key', events: [...NEW_USER_EVENTS.slice(1), ...REGISTRATION_EVENTS.slice(0, -1)], endedInStep: MFA_STATE.CREATING_KEY},
        ])('reports the step the cancel dialog was opened in, not the wait for the cancel, $description', async ({events, endedInStep}) => {
            // Given the user confirmed a cancel
            const {actor, wait} = startTimedFlow([createInitEvent(), ...events, {type: 'REQUEST_CANCEL'}, {type: 'CONFIRM_CANCEL'}]);

            // When the flow is cut off while the cancel is still running
            wait(CANCEL_TIMEOUT_MS / 2);

            // Then the outcome shows where the user gave up, because the wait for the cancel says nothing about why
            expect(await getOutcome(actor)).toMatchObject({exit: FLOW_EXIT.STOPPED, isCancelConfirmed: true, endedInStep});
        });

        it("doesn't count a confirmation the machine refused", async () => {
            // Given a cancel dialog that is already dismissed
            const {actor, sendAll} = startTimedFlow([createInitEvent(), {type: 'REQUEST_CANCEL'}, {type: 'DISMISS_CANCEL'}]);

            // When a late tap on its confirm button still arrives and the flow moves on
            sendAll([{type: 'CONFIRM_CANCEL'}, ...START_EVENTS.slice(1)]);

            // Then the outcome shows no cancel and the real last step, because the user stayed in the flow
            expect(await getOutcome(actor)).toMatchObject({isCancelConfirmed: false, endedInStep: MFA_STATE.SIGNING_CHALLENGE});
        });

        it('reports the step of the dialog the user confirmed, not of one they dismissed', async () => {
            // Given a user who dismissed the dialog during the device check and opened it again while the key was being registered
            const {actor, sendAll} = startTimedFlow([
                createInitEvent(),
                {type: 'REQUEST_CANCEL'},
                {type: 'DISMISS_CANCEL'},
                ...NEW_USER_EVENTS.slice(1),
                ...REGISTRATION_EVENTS,
                {type: 'REQUEST_CANCEL'},
            ]);

            // When the registration finishes behind the dialog and the user then confirms
            sendAll([createActorDoneEvent('registerCredential', {success: true}), {type: 'CONFIRM_CANCEL'}]);

            // Then the outcome shows where the user gave up, not where the flow got to meanwhile
            expect(await getOutcome(actor)).toMatchObject({isCancelConfirmed: true, endedInStep: MFA_STATE.REGISTERING_KEY});
        });

        it('keeps the step the cancel dialog was opened in when the flow ends on the unconfirmed screen', async () => {
            // Given a cancel confirmed while the scenario action runs, which gets no answer in time
            const {actor, sendAll, wait} = startTimedFlow([...START_EVENTS, SIGNED_EVENT, {type: 'REQUEST_CANCEL'}, {type: 'CONFIRM_CANCEL'}]);
            wait(CANCEL_TIMEOUT_MS);

            // When the user closes the screen that says the result is unknown
            sendAll([{type: 'REQUEST_CANCEL'}]);

            // Then the outcome still shows where the user gave up, so grouping by step doesn't miss this cancel
            expect(await getOutcome(actor)).toMatchObject({isCancelConfirmed: true, endedInStep: MFA_STATE.EXECUTING_SCENARIO_ACTION, error: {reason: REASON.LOCAL_ERRORS.UNCONFIRMED}});
        });

        it.each([
            {description: 'before the scenario action', events: [], expected: {exit: FLOW_EXIT.CANCELLED_OFFLINE, error: {reason: REASON.LOCAL_ERRORS.CANCELED}}},
            {
                description: 'after trying again',
                events: [SIGNED_EVENT, LOST_EVENT, RETRY_DELAY_MS, LOST_EVENT, {type: 'RETRY_WITH_NEW_CHALLENGE'} as const],
                expected: {exit: FLOW_EXIT.OUTCOME, error: {reason: REASON.LOCAL_ERRORS.UNCONFIRMED}},
            },
        ])('reports that the user confirmed a cancel offline $description', async ({events, expected}) => {
            // Given a cancel dialog opened online, and a connection that dropped under it
            const {actor, sendAll, wait} = startTimedFlow(START_EVENTS);
            for (const eventOrPause of events) {
                if (typeof eventOrPause === 'number') {
                    wait(eventOrPause);
                } else {
                    sendAll([eventOrPause]);
                }
            }
            sendAll([{type: 'REQUEST_CANCEL'}, {type: 'NETWORK_OFFLINE'}]);

            // When the user confirms it
            sendAll([{type: 'CONFIRM_CANCEL'}]);

            // Then the outcome says so and names the prompt the dialog stopped, although offline the machine ends the flow without running the cancel
            expect(await getOutcome(actor)).toMatchObject({...expected, isCancelConfirmed: true, endedInStep: MFA_STATE.SIGNING_CHALLENGE});
        });

        it('measures the whole flow and its last scenario action', async () => {
            // Given a flow where the user takes 5 seconds to sign, and a first request that hangs
            const {actor, sendAll, wait} = startTimedFlow(START_EVENTS);
            wait(5000);
            sendAll([SIGNED_EVENT]);
            wait(REQUEST_TIMEOUT_MS);
            wait(RETRY_DELAY_MS);

            // When the re-sent request takes 3 seconds
            wait(3000);
            sendAll([SUCCEEDED_EVENT]);

            // Then the action's time covers only the request that decided, and the flow's time everything
            expect(await getOutcome(actor)).toMatchObject({scenarioActionDurationMs: 3000, flowDurationMs: 5000 + REQUEST_TIMEOUT_MS + RETRY_DELAY_MS + 3000});
        });

        it("measures a scenario action by its own answer, although the flow waits for the cancel's", async () => {
            // Given a cancel racing a scenario action that took 2 seconds to fail
            const {actor, sendAll, wait} = startTimedFlow([...START_EVENTS, SIGNED_EVENT, {type: 'REQUEST_CANCEL'}, {type: 'CONFIRM_CANCEL'}]);
            wait(2000);
            sendAll([FAILED_EVENT]);

            // When the cancel returns 4 seconds later
            wait(4000);
            sendAll([createActorDoneEvent('cancelScenario', MFA_TEST_CANCEL_ERROR)]);

            // Then the time spent on the cancel isn't blamed on the action
            expect(await getOutcome(actor)).toMatchObject({scenarioActionDurationMs: 2000, flowDurationMs: 6000});
        });

        it('measures a scenario action that is still running when the flow is cut off', async () => {
            // Given a scenario action that has been out for 2 seconds
            const {actor, wait} = startTimedFlow([...START_EVENTS, SIGNED_EVENT]);
            wait(2000);

            // When the flow is cut off
            const outcome = await getOutcome(actor);

            // Then the time so far is reported, because how long the user waited may be why they left
            expect(outcome).toMatchObject({exit: FLOW_EXIT.STOPPED, scenarioActionDurationMs: 2000});
        });

        it('leaves the action time out of a flow that never got to it', async () => {
            // Given a flow still signing
            const {actor} = startTimedFlow(START_EVENTS);

            // When it is cut off
            const outcome = await getOutcome(actor);

            // Then there is no action time, rather than a zero that would pull the average down
            expect(outcome).toMatchObject({scenarioActionDurationMs: undefined, endedInStep: MFA_STATE.SIGNING_CHALLENGE});
        });
    });

    describe('lost answers', () => {
        const {REQUEST_TIMEOUT_MS, RETRY_DELAY_MS, CANCEL_TIMEOUT_MS} = CONST.MULTIFACTOR_AUTHENTICATION;
        const LOST: {success: false; error: MFAError} = {success: false, error: MFA_TEST_LOST_ANSWER_ERROR};
        const LOST_ACTION_EVENT = createActorDoneEvent('executeScenarioAction', LOST);
        const LOST_CHALLENGE_EVENT = createActorDoneEvent('authorize', LOST);
        const LEAVE_EVENT: MfaMachineEvent = {type: 'REQUEST_CANCEL'};
        const GO_OFFLINE: MfaMachineEvent = {type: 'NETWORK_OFFLINE'};
        const GO_ONLINE: MfaMachineEvent = {type: 'NETWORK_ONLINE'};

        /** Runs a flow of events and pauses, given in milliseconds, and returns the data of its only outcome. */
        async function runFlow(script: Array<MfaMachineEvent | number>) {
            const clock = new SimulatedClock();
            const {actor} = startRecordedFlow([], clock);
            for (const eventOrPause of script) {
                if (typeof eventOrPause === 'number') {
                    clock.increment(eventOrPause);
                } else {
                    actor.send(eventOrPause);
                }
            }
            await waitForBatchedUpdates();
            const outcomes = getOutcomes();
            actor.stop();
            expect(outcomes).toHaveLength(1);
            return outcomes.at(0)?.data;
        }

        const NETWORKS = [
            {network: 'online', during: [], wasOnlineThroughWait: true, failureClassification: 'anomalous'},
            {network: 'offline until the end', during: [GO_OFFLINE], wasOnlineThroughWait: false, failureClassification: 'routine'},
            {network: 'offline for a moment', during: [GO_OFFLINE, GO_ONLINE], wasOnlineThroughWait: false, failureClassification: 'routine'},
        ];
        const REQUESTS = [
            {request: 'the registration challenge', before: [...NEW_USER_EVENTS, CODE_ENTERED_EVENT], lostEvent: createActorDoneEvent('requestRegistrationChallenge', LOST)},
            {
                request: 'the key registration',
                before: [...NEW_USER_EVENTS, ...REGISTRATION_EVENTS],
                lostEvent: createActorDoneEvent('registerCredential', LOST),
            },
            {
                // A lost challenge is requested again by itself, so only the last request decides.
                request: 'the authorization challenge',
                before: [...START_EVENTS, ...Array.from({length: CONST.MULTIFACTOR_AUTHENTICATION.MAX_CHALLENGE_RETRIES}, () => [LOST_CHALLENGE_EVENT, RETRY_DELAY_MS]).flat()],
                lostEvent: LOST_CHALLENGE_EVENT,
            },
            {
                request: 'the cancel',
                before: [createInitEvent(), {type: 'REQUEST_CANCEL'} as const, {type: 'CONFIRM_CANCEL'} as const],
                lostEvent: createActorDoneEvent('cancelScenario', MFA_TEST_LOST_ANSWER_ERROR),
            },
        ];

        it.each(REQUESTS.flatMap((request) => NETWORKS.map((network) => ({...request, ...network}))))(
            'reports a lost answer to $request as $failureClassification when the device was $network',
            async ({before, during, lostEvent, wasOnlineThroughWait, failureClassification}) => {
                // Given the request is out, and the network does this while it waits
                // When its answer is lost
                const outcome = await runFlow([...before, ...during, lostEvent]);

                // Then only a loss with the device online the whole time asks for attention, because a dropped connection explains the others
                expect(outcome).toMatchObject({error: {reason: REASON.LOCAL_ERRORS.NO_RESPONSE}, wasOnlineThroughWait, failureClassification});
            },
        );

        it.each(NETWORKS)('reports an unanswered wallet request as $failureClassification when the device was $network', async ({during, wasOnlineThroughWait, failureClassification}) => {
            // Given the wallet is waiting for card data, and the network does this meanwhile
            const reason = REASON.LOCAL_ERRORS.WALLET_PROVISIONING_FAILED;
            const error: MFAError = {reason, httpStatusCode: 0, message: undefined, source: CONST.MULTIFACTOR_AUTHENTICATION.FAILURE_SOURCE.NO_RESPONSE};

            // When the request gets no answer
            const outcome = await runFlow([...START_EVENTS, SIGNED_EVENT, ...during, createActorDoneEvent('executeScenarioAction', {success: false, error})]);

            // Then it is judged like any other lost answer, although its reason only picks the wallet's failure screen
            expect(outcome).toMatchObject({error: {reason}, wasOnlineThroughWait, failureClassification});
        });

        it("doesn't count the time a request was held for the network as part of its wait", async () => {
            // Given a code entered offline, which the flow holds until the device is back online
            const heldRequest = [GO_OFFLINE, CODE_ENTERED_EVENT, GO_ONLINE];

            // When the request goes out then and its answer is lost
            const outcome = await runFlow([...NEW_USER_EVENTS, ...heldRequest, createActorDoneEvent('requestRegistrationChallenge', LOST)]);

            // Then the loss needs attention, because the device was online from the moment the request went out
            expect(outcome).toMatchObject({error: {reason: REASON.LOCAL_ERRORS.NO_RESPONSE}, wasOnlineThroughWait: true, failureClassification: 'anomalous'});
        });

        it('judges a lost challenge by its last request, since every retry starts a new wait', async () => {
            // Given a first challenge lost offline and requested again online
            // When the last retry is lost online
            const retries = Array.from({length: CONST.MULTIFACTOR_AUTHENTICATION.MAX_CHALLENGE_RETRIES}, () => [RETRY_DELAY_MS, LOST_CHALLENGE_EVENT]).flat();
            const outcome = await runFlow([...START_EVENTS, GO_OFFLINE, LOST_CHALLENGE_EVENT, GO_ONLINE, ...retries]);

            // Then the first drop doesn't excuse it
            expect(outcome).toMatchObject({error: {reason: REASON.LOCAL_ERRORS.NO_RESPONSE}, wasOnlineThroughWait: true, failureClassification: 'anomalous'});
        });

        it.each([
            {description: 'both requests hung online', script: [REQUEST_TIMEOUT_MS, RETRY_DELAY_MS, REQUEST_TIMEOUT_MS, LEAVE_EVENT], wasOnlineThroughWait: true},
            {description: 'the re-sent request was lost offline', script: [LOST_ACTION_EVENT, RETRY_DELAY_MS, GO_OFFLINE, LOST_ACTION_EVENT, LEAVE_EVENT], wasOnlineThroughWait: false},
            {description: 'the user left offline with the request out', script: [GO_OFFLINE, LEAVE_EVENT], wasOnlineThroughWait: false},
            {
                description: 'a cancel in flight ran out of time online',
                script: [{type: 'REQUEST_CANCEL'} as const, {type: 'CONFIRM_CANCEL'} as const, CANCEL_TIMEOUT_MS, LEAVE_EVENT],
                wasOnlineThroughWait: true,
            },
            {
                description: 'the device went offline during a cancel in flight',
                script: [{type: 'REQUEST_CANCEL'} as const, {type: 'CONFIRM_CANCEL'} as const, GO_OFFLINE, GO_ONLINE, CANCEL_TIMEOUT_MS, LEAVE_EVENT],
                wasOnlineThroughWait: false,
            },
            {
                description: 'the action was lost online and the challenge of a retry offline',
                script: [
                    LOST_ACTION_EVENT,
                    RETRY_DELAY_MS,
                    LOST_ACTION_EVENT,
                    {type: 'RETRY_WITH_NEW_CHALLENGE'} as const,
                    LOST_CHALLENGE_EVENT,
                    RETRY_DELAY_MS,
                    GO_OFFLINE,
                    LOST_CHALLENGE_EVENT,
                    LEAVE_EVENT,
                ],
                wasOnlineThroughWait: true,
            },
            {
                description: 'the action was lost offline and the challenge of a retry online',
                script: [
                    LOST_ACTION_EVENT,
                    RETRY_DELAY_MS,
                    GO_OFFLINE,
                    LOST_ACTION_EVENT,
                    GO_ONLINE,
                    {type: 'RETRY_WITH_NEW_CHALLENGE'} as const,
                    LOST_CHALLENGE_EVENT,
                    RETRY_DELAY_MS,
                    LOST_CHALLENGE_EVENT,
                    LEAVE_EVENT,
                ],
                wasOnlineThroughWait: false,
            },
        ])('judges an unconfirmed result by the lost scenario action when $description', async ({script, wasOnlineThroughWait}) => {
            // Given the scenario action is out
            // When its result stays unknown this way and the user leaves
            const outcome = await runFlow([...START_EVENTS, SIGNED_EVENT, ...script]);

            // Then the network during that action decides, since no other request can say what happened to it
            expect(outcome).toMatchObject({
                error: {reason: REASON.LOCAL_ERRORS.UNCONFIRMED},
                wasOnlineThroughWait,
                failureClassification: wasOnlineThroughWait ? 'anomalous' : 'routine',
            });
        });

        it('says nothing about the network when the flow failed for another reason', async () => {
            // Given a scenario action lost offline and re-sent
            // When the server rejects the re-sent one
            const outcome = await runFlow([...START_EVENTS, SIGNED_EVENT, GO_OFFLINE, LOST_ACTION_EVENT, RETRY_DELAY_MS, GO_ONLINE, FAILED_EVENT]);

            // Then the earlier loss doesn't show, because it isn't why the flow failed
            expect(outcome).toMatchObject({error: {reason: MFA_TEST_SCENARIO_ACTION_ERROR.reason}, wasOnlineThroughWait: undefined});
        });
    });

    describe('session change', () => {
        it("doesn't take a modal closed before the outcome for an account change", async () => {
            // Given a flow in progress whose session stays the same
            const {actor, sendAll} = startRecordedFlow(START_EVENTS);

            // When something closes the modal
            sendAll([{type: 'CLOSE_MODAL'}]);
            await waitForBatchedUpdates();

            // Then the outcome keeps its details, since it can't land in another account's logs
            expect(getOutcomes()).toEqual([
                {
                    message: `[MFA] MFA Flow Error: ${FLOW_EXIT.STOPPED}`,
                    data: expect.objectContaining({exit: FLOW_EXIT.STOPPED, endedInStep: MFA_STATE.SIGNING_CHALLENGE, failureClassification: 'routine'}),
                },
            ]);

            actor.stop();
        });

        it.each([
            {
                description: 'the account changes',
                exit: FLOW_EXIT.ACCOUNT_CHANGED,
                endFlow: ({actor}: ReturnType<typeof startRecordedFlow>) => actor.send({type: 'ACCOUNT_CHANGED'}),
            },
            {
                description: 'the account changes and the provider unmounts',
                exit: FLOW_EXIT.ACCOUNT_CHANGED,
                endFlow: ({actor}: ReturnType<typeof startRecordedFlow>) => actor.stop(),
            },
            {
                description: 'the user signs out',
                sessionAccountID: CONST.DEFAULT_NUMBER_ID,
                exit: FLOW_EXIT.STOPPED,
                endFlow: ({actor}: ReturnType<typeof startRecordedFlow>) => actor.send({type: 'ACCOUNT_CHANGED'}),
            },
            {
                description: 'the user signs out and the provider unmounts',
                sessionAccountID: CONST.DEFAULT_NUMBER_ID,
                exit: FLOW_EXIT.STOPPED,
                endFlow: ({actor}: ReturnType<typeof startRecordedFlow>) => actor.stop(),
            },
        ])('reports only the interruption when $description', ({exit, endFlow, sessionAccountID = SECOND_ACCOUNT_ID}) => {
            // Given a flow in progress when the session changes
            const flow = startRecordedFlow(START_EVENTS);
            mockSessionAccountID = sessionAccountID;

            // When the app ends the flow
            endFlow(flow);

            // Then the outcome goes out at once with nothing about the first account, since the line lands in the second one's logs
            expect(getOutcomes()).toEqual([{message: `[MFA] MFA Flow Error: ${exit}`, data: {exit, isSuccessful: false, failureClassification: 'routine'}}]);
            expect(mockLog.info).toHaveBeenLastCalledWith(`[MFA] MFA Flow Error: ${exit}`, true, expect.anything());
            expect(mockCaptureRegistrationState).not.toHaveBeenCalled();

            flow.actor.stop();
        });

        it.each([
            {description: 'fails', answer: FAILED_EVENT},
            {description: 'succeeds', answer: SUCCEEDED_EVENT},
        ])("reports an interruption when the previous session's request $description before the app closes the flow", async ({answer}) => {
            // Given the session changes while the scenario action is out
            const {actor, sendAll} = startRecordedFlow([...START_EVENTS, SIGNED_EVENT]);
            mockSessionAccountID = SECOND_ACCOUNT_ID;

            // When the answer arrives first and only then the app closes the flow
            sendAll([answer, ...ACCOUNT_CHANGED_EVENTS]);
            await waitForBatchedUpdates();

            // Then the outcome holds nothing of the answer and opens no Sentry issue, because both would land in the second session
            expect(getOutcomes()).toEqual([
                {
                    message: `[MFA] MFA Flow Error: ${FLOW_EXIT.ACCOUNT_CHANGED}`,
                    data: {exit: FLOW_EXIT.ACCOUNT_CHANGED, isSuccessful: false, failureClassification: 'routine'},
                },
            ]);
            expect(mockCaptureMessage).not.toHaveBeenCalled();

            actor.stop();
        });

        it("keeps the previous session's answer out of the breadcrumbs", async () => {
            // Given the session changes while the new key is being registered
            const {actor, sendAll} = startRecordedFlow([...NEW_USER_EVENTS, ...REGISTRATION_EVENTS]);
            mockSessionAccountID = SECOND_ACCOUNT_ID;
            mockAddBreadcrumb.mockClear();

            // When the server refuses the key in a way that makes the machine start a recovery, and then the app closes the flow
            sendAll([createActorDoneEvent('registerCredential', {success: false, error: MFA_TEST_NO_PENDING_REGISTRATION_CHALLENGE_ERROR}), ...ACCOUNT_CHANGED_EVENTS]);
            await waitForBatchedUpdates();

            // Then nothing of it is reported, because the breadcrumbs and the outcome now belong to the second session
            expect(getBreadcrumbs()).toEqual([]);
            expect(getOutcomes().map(({data}) => data)).toEqual([{exit: FLOW_EXIT.ACCOUNT_CHANGED, isSuccessful: false, failureClassification: 'routine'}]);

            actor.stop();
        });

        it.each([
            {description: 'another account', sessionAccountID: SECOND_ACCOUNT_ID, exit: FLOW_EXIT.ACCOUNT_CHANGED},
            {description: 'a sign-out', sessionAccountID: CONST.DEFAULT_NUMBER_ID, exit: FLOW_EXIT.STOPPED},
        ])('drops a failed outcome when the session changes to $description while the end state is read', async ({sessionAccountID, exit}) => {
            // Given a flow that failed and is reading its end state
            const {actor} = startRecordedFlow([...START_EVENTS, SIGNED_EVENT, FAILED_EVENT]);
            expect(mockCaptureRegistrationState).toHaveBeenCalledTimes(1);

            // When the session changes before the read finishes
            mockSessionAccountID = sessionAccountID;
            await waitForBatchedUpdates();

            // Then only the interruption is reported, because the error and the scenario belong to the first account
            expect(getOutcomes()).toEqual([{message: `[MFA] MFA Flow Error: ${exit}`, data: {exit, isSuccessful: false, failureClassification: 'routine'}}]);
            expect(mockCaptureMessage).not.toHaveBeenCalled();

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

            // Then it is reported normally, because one bad flow must not silence the ones after it
            expect(getStarts()).toHaveLength(1);
            expect(getOutcomes()).toHaveLength(1);

            actor.stop();
        });

        it.each([
            {description: 'reaches its outcome', before: [...START_EVENTS, SIGNED_EVENT], events: [SUCCEEDED_EVENT], expected: {exit: FLOW_EXIT.OUTCOME, isSuccessful: true}},
            {
                description: 'is cancelled offline',
                before: START_EVENTS,
                events: [{type: 'NETWORK_OFFLINE'} as const, {type: 'REQUEST_CANCEL'} as const],
                expected: {exit: FLOW_EXIT.CANCELLED_OFFLINE},
            },
        ])('still reports the outcome when the breadcrumb of the event that $description throws', async ({before, events, expected}) => {
            // Given a flow in progress and a Sentry that fails on every breadcrumb from now on
            const {actor, sendAll} = startRecordedFlow(before);
            mockAddBreadcrumb.mockImplementation(() => {
                throw new Error('Sentry is down');
            });

            // When the flow ends and its modal closes
            sendAll([...events, ...CLOSE_EVENTS]);
            await waitForBatchedUpdates();

            // Then the outcome is the real one, because losing a breadcrumb must not cost it or turn a success into a cancel
            expect(getOutcomes().map(({data}) => data)).toEqual([expect.objectContaining(expected)]);

            actor.stop();
        });

        it('reports a failure that repeats on every step once per flow', () => {
            // Given a Sentry that fails on every breadcrumb
            mockAddBreadcrumb.mockImplementation(() => {
                throw new Error('Sentry is down');
            });

            // When a whole flow runs
            const {actor, sendAll} = startRecordedFlow([...START_EVENTS, SIGNED_EVENT, SUCCEEDED_EVENT, ...CLOSE_EVENTS]);

            // Then one line says the telemetry is broken, because more of them would add nothing but noise
            expect(getLogLines(/telemetry failed/)).toHaveLength(1);

            // When another flow runs
            sendAll([...START_EVENTS, SIGNED_EVENT, SUCCEEDED_EVENT, ...CLOSE_EVENTS]);

            // Then it gets its own line, so the number of affected flows stays visible
            expect(getLogLines(/telemetry failed/)).toHaveLength(2);

            actor.stop();
        });

        it('still records the first step when the start line throws', async () => {
            // Given a logger that fails on the start line only
            mockLog.info.mockImplementationOnce(() => {
                throw new Error('Log is down');
            });

            // When the flow fails in its first step
            const error = createLocalMFAError(REASON.LOCAL_ERRORS.AUTHENTICATION_TYPE_NOT_SUPPORTED, undefined);
            const {actor} = startRecordedFlow([createInitEvent(), createActorDoneEvent('validateDevice', {success: false, error})]);
            await waitForBatchedUpdates();

            // Then the outcome and the breadcrumb name that step, because the lost line says nothing about where the flow was
            expect(getOutcomes().map(({data}) => data)).toEqual([expect.objectContaining({endedInStep: MFA_STATE.VALIDATING_DEVICE})]);
            expect(getBreadcrumbs().at(0)).toMatchObject({from: MFA_STATE.VALIDATING_DEVICE, reason: error.reason});

            actor.stop();
        });

        it("reports a failure of its own by the exception's name only", () => {
            // Given the start line fails with a message that holds private data
            mockLog.info.mockImplementationOnce(() => {
                throw new RangeError('private-marker');
            });

            // When a flow starts
            const {actor} = startRecordedFlow([createInitEvent()]);

            // Then the failure is visible, or missing telemetry would look like no flows, and its message stays in the app
            expect(getLogLines(/telemetry failed/)).toEqual([{message: '[MFA] Flow telemetry failed', data: expect.objectContaining({errorName: 'RangeError'})}]);
            expect(formatForSecretSearch(mockLog.warn.mock.calls)).not.toContain('private-marker');

            actor.stop();
        });
    });
});
