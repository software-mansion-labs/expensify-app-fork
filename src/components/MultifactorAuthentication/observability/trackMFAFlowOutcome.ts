import type {MFARegistrationStateSnapshot} from '@components/MultifactorAuthentication/biometrics/captureRegistrationState';
import type {MultifactorAuthenticationScenario, MultifactorAuthenticationScenarioResponse} from '@components/MultifactorAuthentication/config/types';

import Log from '@libs/Log';
import type {MFAError} from '@libs/MultifactorAuthentication/shared/MFAResult';
import type {AuthTypeName} from '@libs/MultifactorAuthentication/shared/types';

import CONST from '@src/CONST';

import type {ValueOf} from 'type-fest';

import * as Sentry from '@sentry/react-native';

import type {HistorySummary} from './flowHistory';

import {isLostAnswerError} from './flowTransition';

type FailureClassification = 'routine' | 'alternative_outcome' | 'anomalous' | 'unclassified';

type MFAFlowExit = ValueOf<typeof CONST.MULTIFACTOR_AUTHENTICATION.FLOW_EXIT>;

type MFAFlowOutcome = HistorySummary & {
    /** A flow cut off by an account change reports no details, so it goes through `trackMFAFlowSessionChange` instead. */
    exit: Exclude<MFAFlowExit, typeof CONST.MULTIFACTOR_AUTHENTICATION.FLOW_EXIT.ACCOUNT_CHANGED>;
    scenario: MultifactorAuthenticationScenario;

    /** Without the response's `body`, which carries scenario secrets like the card PIN. */
    scenarioResponse: Pick<MultifactorAuthenticationScenarioResponse, 'httpStatusCode' | 'reason' | 'message'> | undefined;

    /** Undefined for a success, and for a flow that was interrupted before it had a result. */
    error: MFAError | undefined;
    authenticationMethod: AuthTypeName | undefined;
    softPromptApproved: boolean;
    recoveryAttempts: number;
    startState: MFARegistrationStateSnapshot;

    /** Left out when reading it failed. */
    endState?: MFARegistrationStateSnapshot;
};

/** How a flow interrupted from outside counts, since nothing failed in it. */
const INTERRUPTION_CLASSIFICATION: FailureClassification = 'routine';

/** The dashboards filter on this text, so every line about an unsuccessful flow is built here. */
function getFlowErrorMessage(cause: string): string {
    return `MFA Flow Error: ${cause}`;
}

function classifyFailure({exit, error, wasOnlineThroughWait}: MFAFlowOutcome): FailureClassification {
    if (exit === CONST.MULTIFACTOR_AUTHENTICATION.FLOW_EXIT.STOPPED) {
        return INTERRUPTION_CLASSIFICATION;
    }
    if (!error) {
        return 'unclassified';
    }
    // An answer lost while the device was offline is the user's connection, not a bug. Missing data doesn't count as offline, so a
    // mistake in tracking the wait shows up as an issue instead of hiding one.
    if (isLostAnswerError(error) && wasOnlineThroughWait === false) {
        return 'routine';
    }
    if (CONST.MULTIFACTOR_AUTHENTICATION.ROUTINE_FAILURES.has(error.reason)) {
        return 'routine';
    }
    if (CONST.MULTIFACTOR_AUTHENTICATION.ALTERNATIVE_OUTCOMES.has(error.reason)) {
        return 'alternative_outcome';
    }
    if (CONST.MULTIFACTOR_AUTHENTICATION.ANOMALOUS_FAILURES.has(error.reason)) {
        return 'anomalous';
    }
    return 'unclassified';
}

/**
 * Builds the exception Sentry shows for a failure with known stack frames. Sentry applies source maps only to the stack of an exception,
 * not to text in `extra`. The original exception can't be sent, because its message can hold user data.
 */
function createReportableException(message: string, stack: string): Error {
    const exception = new Error(message);
    // The first line has to be a header, because Sentry's parser can skip it.
    exception.stack = `${exception.name}: ${message}\n${stack}`;
    return exception;
}

/**
 * Reports how a flow ended: always as a log line, and as a Sentry event when the failure isn't an expected one. The log line goes
 * first, so an exception from Sentry can't take the outcome with it.
 */
function trackMFAFlowOutcome(outcome: MFAFlowOutcome): void {
    const {scenario, error} = outcome;
    const isSuccessful = outcome.exit === CONST.MULTIFACTOR_AUTHENTICATION.FLOW_EXIT.OUTCOME && error === undefined;
    const failureClassification = isSuccessful ? undefined : classifyFailure(outcome);
    const eventMessage = isSuccessful ? 'MFA Flow Success' : getFlowErrorMessage(error?.reason ?? outcome.exit);

    // The scenario response `body` carries scenario secrets: the reveal scenarios put the card PIN and the PAN, expiration and
    // CVV there. Every reported field is therefore listed by name instead of spreading the outcome.
    const extra = {
        exit: outcome.exit,
        endedInStep: outcome.endedInStep,
        isSuccessful,
        scenario,
        scenarioResponse: {
            httpStatusCode: outcome.scenarioResponse?.httpStatusCode,
            reason: outcome.scenarioResponse?.reason,
            message: outcome.scenarioResponse?.message,
        },
        error: {
            reason: error?.reason,
            httpStatusCode: error?.httpStatusCode,
            message: error?.message,
            source: error?.source,
            stack: error?.stack,
        },
        failureClassification,
        authenticationMethod: outcome.authenticationMethod,
        isRegistrationComplete: outcome.isRegistrationComplete,
        isAuthorizationComplete: outcome.scenarioResponse !== undefined,
        softPromptApproved: outcome.softPromptApproved,
        recoveryAttempts: outcome.recoveryAttempts,
        recoveredFrom: outcome.recoveredFrom,
        challengeRetries: outcome.challengeRetries,
        resendsAfterNoResponse: outcome.resendsAfterNoResponse,
        resendsAfterTimeout: outcome.resendsAfterTimeout,
        userRetries: outcome.userRetries,
        isCancelConfirmed: outcome.isCancelConfirmed,
        scenarioActionDurationMs: outcome.scenarioActionDurationMs,
        flowDurationMs: outcome.flowDurationMs,
        wasOnlineThroughWait: outcome.wasOnlineThroughWait,
        startState: outcome.startState,
        endState: outcome.endState,
    };

    if (isSuccessful || failureClassification === 'routine' || failureClassification === 'alternative_outcome') {
        // Sent at once, because a queued line reaches Sentry under whichever session is active by then.
        Log.info(`[MFA] ${eventMessage}`, true, {mfa: extra});
        return;
    }

    Log.warn(`[MFA] ${eventMessage}`, {mfa: extra});
    const captureContext = {
        level: 'error' as const,
        tags: {
            [CONST.TELEMETRY.TAGS.MFA_SCENARIO]: scenario,
            ...(error && {[CONST.TELEMETRY.TAGS.MFA_ERROR_REASON]: error.reason}),
            [CONST.TELEMETRY.TAGS.MFA_RECOVERY_ATTEMPTS]: String(outcome.recoveryAttempts),
        },
        extra,
        fingerprint: ['mfa-flow-outcome', 'error', error?.reason ?? outcome.scenarioResponse?.reason ?? 'unknown'],
    };
    if (error?.stack) {
        Sentry.captureException(createReportableException(eventMessage, error.stack), captureContext);
        return;
    }
    Sentry.captureMessage(eventMessage, captureContext);
}

export default trackMFAFlowOutcome;
export {getFlowErrorMessage, INTERRUPTION_CLASSIFICATION};
export type {MFAFlowExit, MFAFlowOutcome};
