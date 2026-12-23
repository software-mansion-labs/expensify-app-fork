/**
 * Which requests carry the Cloudflare Access bearer, and the renewal before sending once the access token is near expiry.
 * The session actions are mocked: their own invariants live in CloudflareSessionTest.
 */
import type * as ConfigModule from '@libs/CloudflareAccess/Config';
import {isQAServerRequest} from '@libs/CloudflareAccess/Config';
import getQAAuthorizationHeadersNative from '@libs/CloudflareAccess/getQAAuthorizationHeaders/index.native';
import getQAAuthorizationHeaders from '@libs/CloudflareAccess/getQAAuthorizationHeaders/index.web';

import {getAccessTokenAfterRefresh, isSessionNearExpiry, refreshCloudflareSession} from '@userActions/CloudflareSession';
import {readCloudflareSession} from '@userActions/CloudflareSessionStorage';

jest.mock('@userActions/CloudflareSessionStorage', () => ({
    __esModule: true,
    readCloudflareSession: jest.fn(),
}));

// Mocked through the bare paths the code under test imports, so the module under test gets these mocks whichever file Jest resolves
jest.mock('@userActions/CloudflareSession', () => ({
    __esModule: true,
    refreshCloudflareSession: jest.fn(),
    isSessionNearExpiry: jest.fn(),
    getAccessTokenAfterRefresh: jest.fn(),
}));

jest.mock('@libs/CloudflareAccess/Config', () => ({
    __esModule: true,
    ...jest.requireActual<typeof ConfigModule>('@libs/CloudflareAccess/Config'),
    isQAServerRequest: jest.fn(() => false),
}));

const QA_API_ROOT = 'https://qa.example.com/';
const QA_URL = `${QA_API_ROOT}api/AddComment`;
const OTHER_URL = 'https://www.expensify.com/api/AddComment';
const SESSION_A = {accessToken: 'oauth:access-a', refreshToken: 'oauth:refresh-a', expiresAt: 1900000000000};
const SESSION_B = {accessToken: 'oauth:access-b', refreshToken: 'oauth:refresh-b', expiresAt: 1900000900000};

beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(isQAServerRequest).mockImplementation((url: string) => url.startsWith(QA_API_ROOT));
    jest.mocked(readCloudflareSession).mockReturnValue(SESSION_A);
    jest.mocked(isSessionNearExpiry).mockReturnValue(false);
    jest.mocked(refreshCloudflareSession).mockResolvedValue({status: 'refreshed', session: SESSION_B});
    jest.mocked(getAccessTokenAfterRefresh).mockReturnValue(SESSION_B.accessToken);
});

describe('getQAAuthorizationHeaders on web', () => {
    it('attaches the stored access token as the bearer on a QA request', async () => {
        // Given a stored session with more than a minute left, and a request to the QA server
        // When the headers for the request are built
        const headers = await getQAAuthorizationHeaders(QA_URL);

        // Then the request carries the stored token without renewing it.
        // Catches a request going to QA without the bearer, or a renewal spent on every request
        expect(headers).toEqual({Authorization: `Bearer ${SESSION_A.accessToken}`});
        expect(refreshCloudflareSession).not.toHaveBeenCalled();
    });

    it('attaches nothing to a request for another server, even with a live session', async () => {
        // Given a stored session, but a request to a server other than QA
        // When the headers for the request are built
        const headers = await getQAAuthorizationHeaders(OTHER_URL);

        // Then no header is built and nothing is renewed.
        // Catches the Cloudflare token leaking to production or any other origin
        expect(headers).toBeUndefined();
        expect(refreshCloudflareSession).not.toHaveBeenCalled();
    });

    it('attaches nothing to a QA request when no session is stored', async () => {
        // Given no Cloudflare session in this tab
        jest.mocked(readCloudflareSession).mockReturnValue(null);

        // When the headers for a QA request are built
        const headers = await getQAAuthorizationHeaders(QA_URL);

        // Then there is no header, so the caller falls back to the JWT header.
        // Catches a `Bearer undefined` header, or a renewal attempted with no session
        expect(headers).toBeUndefined();
        expect(refreshCloudflareSession).not.toHaveBeenCalled();
    });

    it('renews a session near expiry before sending, and sends the token from the renewal', async () => {
        // Given a stored session with less than a minute left, and a renewal whose pair storage doesn't hold
        // (storage can change during the renewal, so the pair may not have been saved)
        jest.mocked(isSessionNearExpiry).mockReturnValue(true);

        // When the headers for a QA request are built
        const headers = await getQAAuthorizationHeaders(QA_URL);

        // Then the stored session is checked, renewed once with its own access token, and the request carries the
        // token taken from the renewal result.
        // Catches sending the dying stored token after a renewal, or renewing with the wrong token
        expect(isSessionNearExpiry).toHaveBeenCalledWith(SESSION_A);
        expect(refreshCloudflareSession).toHaveBeenCalledTimes(1);
        expect(refreshCloudflareSession).toHaveBeenCalledWith(SESSION_A.accessToken);
        expect(getAccessTokenAfterRefresh).toHaveBeenCalledWith({status: 'refreshed', session: SESSION_B});
        expect(headers).toEqual({Authorization: `Bearer ${SESSION_B.accessToken}`});
    });

    it('sends no bearer when the renewal before sending was refused', async () => {
        // Given a session near expiry whose renewal is refused, after which this tab reads as having no session
        jest.mocked(isSessionNearExpiry).mockReturnValue(true);
        jest.mocked(refreshCloudflareSession).mockResolvedValue({status: 'reauth-required'});
        jest.mocked(getAccessTokenAfterRefresh).mockReturnValue(undefined);

        // When the headers for a QA request are built
        const headers = await getQAAuthorizationHeaders(QA_URL);

        // Then there is no header.
        // Catches falling back to the stored token captured before the renewal, or a `Bearer undefined` header
        expect(headers).toBeUndefined();
    });

    it('rejects when the renewal before sending fails for a transient reason', async () => {
        // Given a session near expiry and a renewal that fails on the network
        const transientError = new TypeError('Failed to fetch');
        jest.mocked(isSessionNearExpiry).mockReturnValue(true);
        jest.mocked(refreshCloudflareSession).mockRejectedValue(transientError);

        // When the headers for a QA request are built
        // Then the failure propagates as-is, so the request fails like any network failure instead of going out.
        // Catches swallowing the error and sending the expired token anyway
        await expect(getQAAuthorizationHeaders(QA_URL)).rejects.toBe(transientError);
    });
});

describe('getQAAuthorizationHeaders on native', () => {
    it('attaches nothing, even to a QA request with a live session', async () => {
        // Given every check the web module makes would pass
        // When the native stub builds the headers for a QA request
        const headers = await getQAAuthorizationHeadersNative(QA_URL);

        // Then it has none and reads nothing, so the auth code stays out of the mobile bundles.
        // Catches the native file re-exporting the web implementation
        expect(headers).toBeUndefined();
        expect(readCloudflareSession).not.toHaveBeenCalled();
        expect(refreshCloudflareSession).not.toHaveBeenCalled();
    });
});
