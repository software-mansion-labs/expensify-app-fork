import type {MFARegistrationStateSnapshot} from '@components/MultifactorAuthentication/biometrics/captureRegistrationState';
import type {MultifactorAuthenticationScenario, MultifactorAuthenticationScenarioResponse} from '@components/MultifactorAuthentication/config/types';

import Log from '@libs/Log';
import type {MFAError} from '@libs/MultifactorAuthentication/shared/MFAResult';
import type {AuthTypeName, MultifactorAuthenticationReason} from '@libs/MultifactorAuthentication/shared/types';

import CONST from '@src/CONST';

import type {ValueOf} from 'type-fest';

import * as Sentry from '@sentry/react-native';

import type {FlowStep, RecoveryCause} from './flowTransition';

/** The reasons a flow ends with when an answer never came. */
const LOST_ANSWER_REASONS = new Set<MultifactorAuthenticationReason>([
    CONST.MULTIFACTOR_AUTHENTICATION.REASON.LOCAL_ERRORS.NO_RESPONSE,
    CONST.MULTIFACTOR_AUTHENTICATION.REASON.LOCAL_ERRORS.UNCONFIRMED,
]);

type FailureClassification = 'routine' | 'alternative_outcome' | 'anomalous' | 'unclassified';

type MFAFlowExit = ValueOf<typeof CONST.MULTIFACTOR_AUTHENTICATION.FLOW_EXIT>;

type MFAFlowOutcome = {
    exit: MFAFlowExit;

    /** The last step before the flow ended. For a confirmed cancel it is the step the user confirmed it in. */
    endedInStep: FlowStep;
    isSuccessful: boolean;
    scenario: MultifactorAuthenticationScenario;

    /** Callers pass the scenario response as-is; only its status, reason and message ever leave this module. */
    scenarioResponse: MultifactorAuthenticationScenarioResponse | undefined;

    /** Undefined for a success, and for a flow that was interrupted before it had a result. */
    error: MFAError | undefined;
    authenticationMethod: AuthTypeName | undefined;
    isRegistrationComplete: boolean;
    isAuthorizationComplete: boolean;
    softPromptApproved: boolean;
    recoveryAttempts: number;
    recoveredFrom: RecoveryCause | undefined;

    /** Automatic requests for a new authorization challenge after its answer was lost. */
    challengeRetries: number;

    /** Automatic re-sends of the scenario action after its answer was lost. */
    resendsAfterNoResponse: number;

    /** Automatic re-sends of the scenario action after it took too long. */
    resendsAfterTimeout: number;

    /** Retries the user started with a fresh challenge after the app couldn't confirm the result. */
    userRetries: number;

    /** Whether the user confirmed the cancel dialog, also offline, where the flow ends without running the cancel. */
    isCancelConfirmed: boolean;

    /** How long the last scenario action took. For the wallet it includes the time the user spent in the native sheet. */
    scenarioActionDurationMs: number | undefined;

    /** From the start of the flow to its outcome, including the time it waited on the user. */
    flowDurationMs: number;

    /** Whether the device was online for the whole wait whose lost answer ended the flow. Undefined when another reason did. */
    wasOnlineThroughWait: boolean | undefined;

    /** Left out once another session is active, since the outcome then lands in that session's logs. */
    startState?: MFARegistrationStateSnapshot;

    /** Left out like `startState`, and when reading it failed. */
    endState?: MFARegistrationStateSnapshot;
};

function classifyFailure({exit, error, wasOnlineThroughWait}: MFAFlowOutcome): FailureClassification {
    // Nothing failed here: the flow was interrupted from outside.
    if (exit === CONST.MULTIFACTOR_AUTHENTICATION.FLOW_EXIT.ACCOUNT_CHANGED || exit === CONST.MULTIFACTOR_AUTHENTICATION.FLOW_EXIT.STOPPED) {
        return 'routine';
    }
    if (!error) {
        return 'unclassified';
    }
    // An answer lost while the device was offline is the user's connection, not a bug. Missing data doesn't count as offline, so a
    // mistake in tracking the wait shows up as an issue instead of hiding one.
    if (LOST_ANSWER_REASONS.has(error.reason) && wasOnlineThroughWait === false) {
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
 * Reports how a flow ended: always as a log line, and as a Sentry event when the failure isn't an expected one. The log line goes
 * first, so an exception from Sentry can't take the outcome with it.
 */
function trackMFAFlowOutcome(outcome: MFAFlowOutcome): void {
    const {scenario, error, isSuccessful} = outcome;
    const failureClassification = isSuccessful ? undefined : classifyFailure(outcome);
    const eventMessage = isSuccessful ? 'MFA Flow Success' : `MFA Flow Error: ${error?.reason ?? outcome.exit}`;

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
        },
        failureClassification,
        authenticationMethod: outcome.authenticationMethod,
        isRegistrationComplete: outcome.isRegistrationComplete,
        isAuthorizationComplete: outcome.isAuthorizationComplete,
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
    Sentry.captureMessage(eventMessage, {
        level: 'error',
        tags: {
            [CONST.TELEMETRY.TAGS.MFA_SCENARIO]: scenario,
            ...(error && {[CONST.TELEMETRY.TAGS.MFA_ERROR_REASON]: error.reason}),
            [CONST.TELEMETRY.TAGS.MFA_RECOVERY_ATTEMPTS]: String(outcome.recoveryAttempts),
        },
        extra,
        fingerprint: ['mfa-flow-outcome', 'error', error?.reason ?? outcome.scenarioResponse?.reason ?? 'unknown'],
    });
}

export default trackMFAFlowOutcome;
export type {MFAFlowExit, MFAFlowOutcome};
