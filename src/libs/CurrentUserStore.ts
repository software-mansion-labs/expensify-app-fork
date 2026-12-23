import ONYXKEYS from '@src/ONYXKEYS';

/**
 * Session email/account ID/auth-token mirror with no imports beyond Onyx. Keeps Log and light
 * consumers away from NetworkStore, which imports Log, and from
 * actions/Session, which drags the whole session layer into their import graphs.
 */
import Onyx from 'react-native-onyx';

let currentUserEmail: string | null = null;
let currentUserAccountID: number | undefined;
let sessionAuthToken: string | null = null;

Onyx.connectWithoutView({
    key: ONYXKEYS.SESSION,
    callback: (val) => {
        currentUserEmail = val?.email ?? null;
        currentUserAccountID = val?.accountID;
        sessionAuthToken = val?.authToken ?? null;
    },
});

function getCurrentUserEmail(): string | null {
    return currentUserEmail;
}

function getCurrentUserAccountID(): number | undefined {
    return currentUserAccountID;
}

function hasAuthToken(): boolean {
    return !!sessionAuthToken;
}

export {getCurrentUserAccountID, getCurrentUserEmail, hasAuthToken};
