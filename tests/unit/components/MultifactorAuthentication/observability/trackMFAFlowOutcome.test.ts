import type {MFARegistrationStateSnapshot} from '@components/MultifactorAuthentication/biometrics/captureRegistrationState';
import trackMFAFlowOutcome from '@components/MultifactorAuthentication/observability/trackMFAFlowOutcome';

import {PASSKEY_AUTH_TYPE} from '@libs/MultifactorAuthentication/Passkeys/VALUES';
import {createLocalMFAError, createMFAErrorFromApiResponse} from '@libs/MultifactorAuthentication/shared/MFAResult';
import type {MultifactorAuthenticationReason} from '@libs/MultifactorAuthentication/shared/types';
import forwardLogsToSentry from '@libs/telemetry/forwardLogsToSentry';

import CONST from '@src/CONST';

import {defaultStackParser} from '@sentry/react';

jest.mock('@sentry/react-native', () => ({
    captureException: jest.fn(),
    captureMessage: jest.fn(),
    addBreadcrumb: jest.fn(),
    logger: {debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn()},
}));
jest.mock('@libs/Log', () => ({__esModule: true, default: {info: jest.fn(), warn: jest.fn()}}));

type LogMock = jest.Mock<void, [message: string, parameters: Record<string, unknown>]>;

// Read back through `requireMock` rather than off the imported modules: the mock factories are hoisted
// above every `const` in this file, and property-typed handles keep the assertions out of
// `@typescript-eslint/unbound-method`'s way.
const {
    captureException: mockCaptureException,
    captureMessage: mockCaptureMessage,
    logger: mockSentryLogger,
} = jest.requireMock<{captureException: jest.Mock<void, [exception: Error, captureContext: unknown]>; captureMessage: jest.Mock; logger: {warn: LogMock}}>('@sentry/react-native');
const {info: mockLogInfo, warn: mockLogWarn} = jest.requireMock<{default: {info: jest.Mock<void, [message: string, sendNow: boolean, parameters: Record<string, unknown>]>; warn: LogMock}}>(
    '@libs/Log',
).default;

const REASON = CONST.MULTIFACTOR_AUTHENTICATION.REASON;
const FLOW_EXIT = CONST.MULTIFACTOR_AUTHENTICATION.FLOW_EXIT;
const MFA_STATE = CONST.MULTIFACTOR_AUTHENTICATION.MFA_STATE;
const REGISTRATION_STATE: MFARegistrationStateSnapshot = {hasServerCredentials: true, hasLocalCredentials: true, hasEverAcceptedSoftPrompt: true};

// The reveal scenarios put the card PIN and the PAN/expiration/CVV in the scenario response body, so
// this exact object must never reach Sentry or the logs through any path out of the tracker.
const RECOVERED_FROM = {reason: REASON.CLIENT_ERRORS.REGISTRATION_REQUIRED, step: MFA_STATE.SIGNING_CHALLENGE};
const SECRET_BODY = {pin: '4321', pan: '4111111111111111', cvv: '737'};

// The type of the outcome has no `body`. These stand for a response that still gets there whole, e.g. by spreading it.
const SUCCESS_RESPONSE_WITH_BODY = {httpStatusCode: 200, reason: undefined, message: undefined, body: SECRET_BODY};
const REFUSED_RESPONSE_WITH_BODY = {httpStatusCode: 403, reason: REASON.CLIENT_ERRORS.UNRECOGNIZED, message: 'reveal refused', body: SECRET_BODY};

type FlowOutcomeContext = Parameters<typeof trackMFAFlowOutcome>[0];

function buildContext(overrides: Partial<FlowOutcomeContext> = {}): FlowOutcomeContext {
    return {
        exit: FLOW_EXIT.OUTCOME,
        endedInStep: MFA_STATE.EXECUTING_SCENARIO_ACTION,
        scenario: CONST.MULTIFACTOR_AUTHENTICATION.SCENARIO.REVEAL_PIN,
        scenarioResponse: SUCCESS_RESPONSE_WITH_BODY,
        error: undefined,
        authenticationMethod: undefined,
        isRegistrationComplete: false,
        softPromptApproved: false,
        recoveryAttempts: 0,
        recoveredFrom: undefined,
        challengeRetries: 0,
        resendsAfterNoResponse: 0,
        resendsAfterTimeout: 0,
        userRetries: 0,
        isCancelConfirmed: false,
        scenarioActionDurationMs: 1000,
        flowDurationMs: 5000,
        wasOnlineThroughWait: undefined,
        startState: REGISTRATION_STATE,
        endState: REGISTRATION_STATE,
        ...overrides,
    };
}

type ReasonTree = {[key: string]: MultifactorAuthenticationReason | ReasonTree};

function getAllReasons(tree: ReasonTree): MultifactorAuthenticationReason[] {
    return Object.values(tree).flatMap((value) => (typeof value === 'string' ? [value] : getAllReasons(value)));
}

const FAILURE_CLASSES = [
    {classification: 'routine', reasons: CONST.MULTIFACTOR_AUTHENTICATION.ROUTINE_FAILURES, isSentryIssue: false},
    {classification: 'alternative_outcome', reasons: CONST.MULTIFACTOR_AUTHENTICATION.ALTERNATIVE_OUTCOMES, isSentryIssue: false},
    {classification: 'anomalous', reasons: CONST.MULTIFACTOR_AUTHENTICATION.ANOMALOUS_FAILURES, isSentryIssue: true},
];

/** Every argument the tracker handed to Sentry and to the logger during one call, flattened for a single containment check. */
function everythingReported(): string {
    return JSON.stringify([mockCaptureMessage.mock.calls, mockLogWarn.mock.calls, mockLogInfo.mock.calls]);
}

describe('trackMFAFlowOutcome', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('reports the scenario response status, reason and message but never its body', () => {
        // Given a scenario response whose body holds the card's PIN and number
        // When the outcome is reported
        trackMFAFlowOutcome(buildContext({scenarioResponse: REFUSED_RESPONSE_WITH_BODY}));

        // Then the log explains the response without its body, because card secrets must not leave the app
        expect(mockLogInfo).toHaveBeenCalledWith(
            '[MFA] MFA Flow Success',
            true,
            expect.objectContaining({mfa: expect.objectContaining({scenarioResponse: {httpStatusCode: 403, reason: REASON.CLIENT_ERRORS.UNRECOGNIZED, message: 'reveal refused'}})}),
        );
        expect(everythingReported()).not.toContain(SECRET_BODY.pin);
        expect(everythingReported()).not.toContain(SECRET_BODY.pan);
    });

    it('never sends the response body to Sentry on the error path', () => {
        // Given a flow that failed although its response body holds card secrets
        // When the outcome is reported
        trackMFAFlowOutcome(buildContext({error: createLocalMFAError(REASON.LOCAL_ERRORS.UNHANDLED_EXCEPTION, 'reveal blew up')}));

        // Then it reaches both Sentry and the logs without any card secret, because both keep what they receive
        expect(mockCaptureMessage).toHaveBeenCalledTimes(1);
        expect(mockLogWarn).toHaveBeenCalledTimes(1);
        expect(everythingReported()).not.toContain(SECRET_BODY.pin);
        expect(everythingReported()).not.toContain(SECRET_BODY.cvv);
    });

    it('reports which part of the scenario action failed', () => {
        // Given a wallet flow whose backend call failed
        const error = {
            ...createMFAErrorFromApiResponse(500, REASON.LOCAL_ERRORS.WALLET_PROVISIONING_FAILED, 'provisioning failed'),
            source: CONST.MULTIFACTOR_AUTHENTICATION.FAILURE_SOURCE.BACKEND,
        };

        // When its outcome is tracked
        trackMFAFlowOutcome(buildContext({error}));

        // Then the source is reported next to the reason, which is the same for every wallet failure
        expect(mockLogWarn).toHaveBeenCalledWith(expect.any(String), {mfa: expect.objectContaining({error})});
    });

    it('sends a failure with stack frames as an exception, so Sentry can map them to the source', () => {
        // Given a flow that failed because of an exception thrown at a known place
        const stack = 'at validateDevice (https://new.expensify.com/main.js:1:200)\nat start (https://new.expensify.com/main.js:1:100)';
        const error = {...createLocalMFAError(REASON.LOCAL_ERRORS.UNHANDLED_EXCEPTION, 'Device check threw: TypeError'), stack};

        // When its outcome is tracked
        trackMFAFlowOutcome(buildContext({error}));

        // Then Sentry gets only an exception, because it doesn't apply source maps to frames sent as text
        expect(mockCaptureMessage).not.toHaveBeenCalled();
        expect(mockCaptureException).toHaveBeenCalledTimes(1);
        const [exception, captureContext] = mockCaptureException.mock.calls.at(0) ?? [];
        expect(exception?.message).toBe(`MFA Flow Error: ${REASON.LOCAL_ERRORS.UNHANDLED_EXCEPTION}`);

        // And Sentry's parser finds every frame in it, also when it skips the first line
        const frames = defaultStackParser(exception?.stack ?? '', 1);
        expect(frames.map(({function: name, lineno, colno}) => ({name, lineno, colno}))).toEqual([
            {name: 'start', lineno: 1, colno: 100},
            {name: 'validateDevice', lineno: 1, colno: 200},
        ]);

        // And the event keeps the grouping and the details of a failure sent without frames
        expect(captureContext).toMatchObject({
            level: 'error',
            tags: {[CONST.TELEMETRY.TAGS.MFA_ERROR_REASON]: REASON.LOCAL_ERRORS.UNHANDLED_EXCEPTION},
            extra: {error, failureClassification: 'anomalous'},
            fingerprint: ['mfa-flow-outcome', 'error', REASON.LOCAL_ERRORS.UNHANDLED_EXCEPTION],
        });
    });

    it('reports the recovery a successful flow needed and the failure it started from', () => {
        // Given a flow that succeeded after recovering from `Registration required`
        const context = buildContext({recoveryAttempts: 1, recoveredFrom: RECOVERED_FROM});

        // When its outcome is tracked
        trackMFAFlowOutcome(context);

        // Then the success log carries the recovery, since a successful flow reports nothing else about it
        expect(mockLogInfo).toHaveBeenCalledWith('[MFA] MFA Flow Success', true, {mfa: expect.objectContaining({recoveryAttempts: 1, recoveredFrom: RECOVERED_FROM})});
    });

    it('tags a failed flow with how many recoveries it went through, so failures after a recovery can be filtered', () => {
        // Given a flow that failed after recovering
        const context = buildContext({
            error: createLocalMFAError(REASON.LOCAL_ERRORS.UNHANDLED_EXCEPTION, 'failed after recovery'),
            recoveryAttempts: 1,
            recoveredFrom: RECOVERED_FROM,
        });

        // When its outcome is tracked
        trackMFAFlowOutcome(context);

        // Then the error event is tagged with the recovery count and carries the failure the recovery started from
        expect(mockCaptureMessage).toHaveBeenCalledWith(
            expect.any(String),
            expect.objectContaining({
                tags: expect.objectContaining({[CONST.TELEMETRY.TAGS.MFA_RECOVERY_ATTEMPTS]: '1'}),
                extra: expect.objectContaining({recoveryAttempts: 1, recoveredFrom: RECOVERED_FROM}),
            }),
        );
    });

    it('reports the re-sends and retries a successful flow needed', () => {
        // Given a flow that succeeded after a challenge retry, three re-sends and two user retries
        const context = buildContext({challengeRetries: 1, resendsAfterNoResponse: 1, resendsAfterTimeout: 2, userRetries: 2});

        // When its outcome is tracked
        trackMFAFlowOutcome(context);

        // Then the success log carries all of them
        expect(mockLogInfo).toHaveBeenCalledWith('[MFA] MFA Flow Success', true, {
            mfa: expect.objectContaining({challengeRetries: 1, resendsAfterNoResponse: 1, resendsAfterTimeout: 2, userRetries: 2}),
        });
    });

    it('reports the re-sends and retries a failed flow went through', () => {
        // Given a flow that failed after a challenge retry, three re-sends and two user retries
        const context = buildContext({
            error: createLocalMFAError(REASON.LOCAL_ERRORS.UNCONFIRMED, 'failed after re-sends'),
            challengeRetries: 1,
            resendsAfterNoResponse: 1,
            resendsAfterTimeout: 2,
            userRetries: 2,
        });

        // When its outcome is tracked
        trackMFAFlowOutcome(context);

        // Then the error event carries all of them
        expect(mockCaptureMessage).toHaveBeenCalledWith(
            expect.any(String),
            expect.objectContaining({
                extra: expect.objectContaining({challengeRetries: 1, resendsAfterNoResponse: 1, resendsAfterTimeout: 2, userRetries: 2}),
            }),
        );
    });

    it.each([
        {description: 'a flow the user left without knowing its result', reason: REASON.LOCAL_ERRORS.UNCONFIRMED},
        {description: 'a signed challenge the server refused', reason: REASON.CLIENT_ERRORS.AUTHENTICATION_REQUIRED},
    ])('classifies $description as anomalous', ({reason}) => {
        // Given a flow that failed with a reason the re-send introduced
        const context = buildContext({error: createLocalMFAError(reason, 'failed')});

        // When its outcome is tracked
        trackMFAFlowOutcome(context);

        // Then the error event says so, because neither is expected in a healthy flow
        expect(mockCaptureMessage).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({extra: expect.objectContaining({failureClassification: 'anomalous'})}));
    });

    it.each(
        [REASON.LOCAL_ERRORS.NO_RESPONSE, REASON.LOCAL_ERRORS.UNCONFIRMED].flatMap((reason) => [
            {reason, wasOnlineThroughWait: false, classification: 'routine', issueCount: 0},
            {reason, wasOnlineThroughWait: true, classification: 'anomalous', issueCount: 1},
            {reason, wasOnlineThroughWait: undefined, classification: 'anomalous', issueCount: 1},
        ]),
    )('classifies "$reason" as $classification when wasOnlineThroughWait is $wasOnlineThroughWait', ({reason, wasOnlineThroughWait, classification, issueCount}) => {
        // Given a flow that ended because an answer was lost
        const context = buildContext({error: createLocalMFAError(reason, 'lost'), wasOnlineThroughWait});

        // When its outcome is tracked
        trackMFAFlowOutcome(context);

        // Then only a known lost connection stays quiet, because missing data must not hide a server that hangs
        expect(everythingReported()).toContain(`"failureClassification":"${classification}"`);
        expect(mockCaptureMessage).toHaveBeenCalledTimes(issueCount);
    });

    it.each([
        {wasOnlineThroughWait: false, issueCount: 0},
        {wasOnlineThroughWait: true, issueCount: 1},
    ])('opens $issueCount issues for an unanswered wallet request when wasOnlineThroughWait is $wasOnlineThroughWait', ({wasOnlineThroughWait, issueCount}) => {
        // Given a wallet failure whose source says the answer was lost
        const {FAILURE_SOURCE} = CONST.MULTIFACTOR_AUTHENTICATION;
        const error = {...createMFAErrorFromApiResponse(0, REASON.LOCAL_ERRORS.WALLET_PROVISIONING_FAILED), source: FAILURE_SOURCE.NO_RESPONSE};

        // When its outcome is tracked
        trackMFAFlowOutcome(buildContext({error, wasOnlineThroughWait}));

        // Then a dropped connection stays quiet, while a server that hangs still asks for attention
        expect(mockCaptureMessage).toHaveBeenCalledTimes(issueCount);
    });

    it('keeps an error the server answered with anomalous, whatever the network did', () => {
        // Given a server error in a flow marked as offline during a wait
        const context = buildContext({error: createMFAErrorFromApiResponse(500, REASON.SERVER_ERRORS.UNRECOGNIZED, 'server failed'), wasOnlineThroughWait: false});

        // When its outcome is tracked
        trackMFAFlowOutcome(context);

        // Then it still opens an issue, since an answer that came can't be blamed on the connection
        expect(mockCaptureMessage).toHaveBeenCalledTimes(1);
    });

    it.each(getAllReasons(REASON))('gives "%s" one class, one log level and at most one Sentry issue', (reason) => {
        // Given a flow that failed with a reason, which must belong to exactly one class so its level isn't an accident
        const [failureClass, ...otherClasses] = FAILURE_CLASSES.filter(({reasons}) => reasons.has(reason));
        expect(failureClass).toBeDefined();
        expect(otherClasses).toEqual([]);

        // When its outcome is tracked
        trackMFAFlowOutcome(buildContext({error: createLocalMFAError(reason, 'failed')}));

        // Then only a class that means a bug opens a Sentry issue, so expected failures don't drown the real ones
        const issueCount = failureClass?.isSentryIssue ? 1 : 0;
        expect(mockCaptureMessage).toHaveBeenCalledTimes(issueCount);
        expect(mockLogWarn).toHaveBeenCalledTimes(issueCount);
        expect(mockLogInfo).toHaveBeenCalledTimes(1 - issueCount);
        expect(everythingReported()).toContain(`"failureClassification":"${failureClass?.classification}"`);
    });

    it.each([
        {description: 'a failed wallet provisioning', reason: REASON.LOCAL_ERRORS.WALLET_PROVISIONING_FAILED, classification: 'anomalous'},
        {description: 'a reported fraud', reason: REASON.FLOW_OUTCOMES.FRAUD_REPORTED, classification: 'alternative_outcome'},
    ])('classifies $description as $classification', ({reason, classification}) => {
        // Given a flow that ended with a reason whose class decides whether Sentry gets an issue
        const context = buildContext({error: createLocalMFAError(reason, 'ended')});

        // When its outcome is tracked
        trackMFAFlowOutcome(context);

        // Then the outcome names the class, because an unclassified failure can't be told apart from a forgotten one
        expect(everythingReported()).toContain(`"failureClassification":"${classification}"`);
    });

    it('delivers every outcome field to the log line, to Sentry logs as a scalar and to the Sentry event', () => {
        // Given a failed flow with every field set, each next to the attributes it must arrive as. The `satisfies` makes a new
        // field fail compilation until its attributes are listed here.
        const context = {
            exit: FLOW_EXIT.OUTCOME,
            endedInStep: MFA_STATE.EXECUTING_SCENARIO_ACTION,
            scenario: CONST.MULTIFACTOR_AUTHENTICATION.SCENARIO.REVEAL_PIN,
            scenarioResponse: REFUSED_RESPONSE_WITH_BODY,
            error: {...createMFAErrorFromApiResponse(500, REASON.SERVER_ERRORS.UNRECOGNIZED, 'server failed'), source: CONST.MULTIFACTOR_AUTHENTICATION.FAILURE_SOURCE.BACKEND},
            authenticationMethod: PASSKEY_AUTH_TYPE.NAME,
            isRegistrationComplete: true,
            softPromptApproved: true,
            recoveryAttempts: 1,
            recoveredFrom: RECOVERED_FROM,
            challengeRetries: 2,
            resendsAfterNoResponse: 4,
            resendsAfterTimeout: 5,
            userRetries: 3,
            isCancelConfirmed: true,
            scenarioActionDurationMs: 6000,
            flowDurationMs: 7000,
            wasOnlineThroughWait: true,
            startState: {hasServerCredentials: false, hasLocalCredentials: true, hasEverAcceptedSoftPrompt: false},
            endState: {hasServerCredentials: true, hasLocalCredentials: false, hasEverAcceptedSoftPrompt: true},
        } satisfies FlowOutcomeContext;
        const attributesByField = {
            exit: [
                ['mfa.exit', FLOW_EXIT.OUTCOME],
                ['mfa.isSuccessful', false],
            ],
            endedInStep: [['mfa.endedInStep', MFA_STATE.EXECUTING_SCENARIO_ACTION]],
            scenario: [['mfa.scenario', context.scenario]],
            scenarioResponse: [
                ['mfa.scenarioResponse.httpStatusCode', 403],
                ['mfa.scenarioResponse.reason', REASON.CLIENT_ERRORS.UNRECOGNIZED],
                ['mfa.scenarioResponse.message', 'reveal refused'],
                ['mfa.isAuthorizationComplete', true],
            ],
            error: [
                ['mfa.error.httpStatusCode', 500],
                ['mfa.error.reason', REASON.SERVER_ERRORS.UNRECOGNIZED],
                ['mfa.error.message', 'server failed'],
                ['mfa.error.source', CONST.MULTIFACTOR_AUTHENTICATION.FAILURE_SOURCE.BACKEND],
                ['mfa.failureClassification', 'anomalous'],
            ],
            authenticationMethod: [['mfa.authenticationMethod', PASSKEY_AUTH_TYPE.NAME]],
            isRegistrationComplete: [['mfa.isRegistrationComplete', true]],
            softPromptApproved: [['mfa.softPromptApproved', true]],
            recoveryAttempts: [['mfa.recoveryAttempts', 1]],
            recoveredFrom: [
                ['mfa.recoveredFrom.reason', RECOVERED_FROM.reason],
                ['mfa.recoveredFrom.step', RECOVERED_FROM.step],
            ],
            challengeRetries: [['mfa.challengeRetries', 2]],
            resendsAfterNoResponse: [['mfa.resendsAfterNoResponse', 4]],
            resendsAfterTimeout: [['mfa.resendsAfterTimeout', 5]],
            userRetries: [['mfa.userRetries', 3]],
            isCancelConfirmed: [['mfa.isCancelConfirmed', true]],
            scenarioActionDurationMs: [['mfa.scenarioActionDurationMs', 6000]],
            flowDurationMs: [['mfa.flowDurationMs', 7000]],
            wasOnlineThroughWait: [['mfa.wasOnlineThroughWait', true]],
            startState: [
                ['mfa.startState.hasServerCredentials', false],
                ['mfa.startState.hasLocalCredentials', true],
                ['mfa.startState.hasEverAcceptedSoftPrompt', false],
            ],
            endState: [
                ['mfa.endState.hasServerCredentials', true],
                ['mfa.endState.hasLocalCredentials', false],
                ['mfa.endState.hasEverAcceptedSoftPrompt', true],
            ],
        } satisfies Record<keyof FlowOutcomeContext, Array<[attribute: string, value: unknown]>>;

        // When its outcome is tracked and the log line goes through the real forwarding to Sentry
        trackMFAFlowOutcome(context);
        const [message, parameters] = mockLogWarn.mock.calls.at(0) ?? [];
        forwardLogsToSentry(JSON.stringify([{message: `[warn] ${message}`, parameters}]));

        // Then Sentry logs get every attribute, because the dashboard can only query what arrives there
        const [, forwardedAttributes = {}] = mockSentryLogger.warn.mock.calls.at(0) ?? [];
        expect(forwardedAttributes).toEqual(Object.fromEntries(Object.values(attributesByField).flat()));

        // And each one is a scalar, since Sentry can't filter by an array
        const nonScalarAttributes = Object.keys(forwardedAttributes).filter((attribute) => typeof forwardedAttributes[attribute] === 'object');
        expect(nonScalarAttributes).toEqual([]);

        // And the Sentry event carries the same fields, so an issue can be read without looking up its log line
        expect(mockCaptureMessage).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({extra: parameters?.mfa}));
    });

    it('keeps the log line when Sentry throws, and leaves the exception to the caller', () => {
        // Given Sentry fails on the event of an anomalous failure
        mockCaptureMessage.mockImplementationOnce(() => {
            throw new Error('Sentry is down');
        });
        const context = buildContext({error: createLocalMFAError(REASON.LOCAL_ERRORS.UNHANDLED_EXCEPTION, 'reveal blew up')});

        // When the outcome is tracked
        expect(() => trackMFAFlowOutcome(context)).toThrow('Sentry is down');

        // Then its only log line is already out, because a Sentry outage must not take the outcome with it
        expect(mockLogWarn).toHaveBeenCalledTimes(1);
        expect(mockLogWarn).toHaveBeenCalledWith(`[MFA] MFA Flow Error: ${REASON.LOCAL_ERRORS.UNHANDLED_EXCEPTION}`, expect.anything());
    });

    it('reports a stopped flow as routine, named after its exit', () => {
        // Given a flow interrupted from outside, which has no error
        const exit = FLOW_EXIT.STOPPED;
        const context = buildContext({exit, scenarioResponse: undefined, endState: undefined});

        // When its outcome is tracked
        trackMFAFlowOutcome(context);

        // Then the line says how the flow ended and opens no issue, because nothing failed
        expect(mockLogInfo).toHaveBeenCalledWith(`[MFA] MFA Flow Error: ${exit}`, true, {mfa: expect.objectContaining({exit, failureClassification: 'routine'})});
        expect(mockCaptureMessage).not.toHaveBeenCalled();
    });
});
