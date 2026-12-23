import type {MFARegistrationStateSnapshot} from '@components/MultifactorAuthentication/biometrics/captureRegistrationState';

import Log from '@libs/Log';

type MFAFlowStartContext = {
    scenario: string;
    isOffline: boolean;
    registrationState: MFARegistrationStateSnapshot;
};

function trackMFAFlowStart(context: MFAFlowStartContext): void {
    const extra = {
        scenario: context.scenario,
        isOffline: context.isOffline,
        ...context.registrationState,
    };

    // Sent at once, because a queued line reaches Sentry under whichever session is active by then.
    Log.info('[MFA] Flow started', true, {mfa: extra});
}

export default trackMFAFlowStart;
