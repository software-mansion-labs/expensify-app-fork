/**
 * Reports a flow whose session changed before its outcome went out. The logger puts the line under the session active now, so it
 * says only how the flow ended and nothing about what the previous account was doing.
 */
import Log from '@libs/Log';

import type {MFAFlowExit} from './trackMFAFlowOutcome';

function trackMFAFlowSessionChange(exit: MFAFlowExit): void {
    // Sent at once, because a queued line reaches Sentry under whichever session is active by then.
    Log.info(`[MFA] MFA Flow Error: ${exit}`, true, {mfa: {exit, isSuccessful: false, failureClassification: 'routine'}});
}

export default trackMFAFlowSessionChange;
