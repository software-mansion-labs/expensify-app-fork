import {READ_COMMANDS, SIDE_EFFECT_REQUEST_COMMANDS, WRITE_COMMANDS} from '@libs/API/types';
import enhanceParameters from '@libs/Network/enhanceParameters';

import CONST from '@src/CONST';
import ONYXKEYS from '@src/ONYXKEYS';

import Onyx from 'react-native-onyx';

import HttpUtils from '../../src/libs/HttpUtils';
import waitForBatchedUpdates from '../utils/waitForBatchedUpdates';

const mockAlertUser = jest.fn<void, []>();
const mockGetQAAccessToken = jest.fn<string | null, [string]>(() => null);
const mockGetQAAuthorizationHeaders = jest.fn<Promise<Record<string, string> | undefined>, [string]>(() => Promise.resolve(undefined));
let mockPrepareRequestPayloadModule = '@libs/prepareRequestPayload/index.native.ts';
const mockPreparePrefetchRequest = jest.fn(() => ({prefetchKey: undefined as string | undefined, prefetchHeaders: undefined as Record<string, string> | undefined}));
const mockGetRequestCredentials = jest.fn<RequestCredentials, [string | undefined]>(() => 'omit');
const mockRequestCloudflareChallengeResolution = jest.fn<Promise<void>, []>(() => Promise.resolve());

jest.mock('@libs/actions/CloudflareChallenge', () => ({
    ...jest.requireActual<Record<string, unknown>>('@libs/actions/CloudflareChallenge'),
    getRequestCredentials: (command?: string) => mockGetRequestCredentials(command),
    requestCloudflareChallengeResolution: () => mockRequestCloudflareChallengeResolution(),
}));
jest.mock('@libs/actions/UpdateRequired', () => ({
    alertUser: () => mockAlertUser(),
}));
jest.mock('@libs/Prefetch/preparePrefetchRequest', () => ({
    __esModule: true,
    default: () => mockPreparePrefetchRequest(),
}));
jest.mock('@libs/CloudflareAccess/getQAAccessToken', () => ({
    __esModule: true,
    default: (url: string) => mockGetQAAccessToken(url),
}));
jest.mock('@libs/CloudflareAccess/getQAAuthorizationHeaders', () => ({
    __esModule: true,
    default: (url: string) => mockGetQAAuthorizationHeaders(url),
}));
// Jest resolves the native files, so this switches to the web payload to cover both platforms
jest.mock('@libs/prepareRequestPayload', () => ({
    __esModule: true,
    default: (...args: unknown[]) => jest.requireActual<{default: (...payloadArgs: unknown[]) => Promise<FormData>}>(mockPrepareRequestPayloadModule).default(...args),
}));

const RECONNECT_APP_PREFETCH_KEY = `${WRITE_COMMANDS.RECONNECT_APP}:1`;
const JWT_AUTH_TOKEN = 'eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiIxIn0.c2Vzc2lvbg';
const OVERRIDE_JWT_AUTH_TOKEN = 'eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiIyIn0.b3ZlcnJpZGU';
const HEX_AUTH_TOKEN = '0123456789ABCDEF0123456789ABCDEF';
const CLOUDFLARE_ACCESS_TOKEN = 'cloudflare-access-token';
const CLOUDFLARE_AUTHORIZATION_HEADERS = {Authorization: `Bearer ${CLOUDFLARE_ACCESS_TOKEN}`};

type SentRequest = {headers: HeadersInit | undefined; body: BodyInit | null | undefined};

function mockSuccessfulFetch(sentRequests: SentRequest[]) {
    global.fetch = jest.fn().mockImplementation((_url: string, init: RequestInit) => {
        sentRequests.push({headers: init.headers, body: init.body});
        return Promise.resolve({ok: true, status: 200, headers: {get: () => null}, json: () => Promise.resolve({jsonCode: CONST.JSON_CODE.SUCCESS})});
    });
}

function getSentAuthToken(body: BodyInit | null | undefined) {
    if (!(body instanceof FormData)) {
        throw new Error('Expected the request body to be FormData');
    }
    return body.get('authToken');
}

const PLATFORM_PAYLOAD_MODULES = [
    ['web', '@libs/prepareRequestPayload/index.ts'],
    ['native', '@libs/prepareRequestPayload/index.native.ts'],
];

function mockUpdateRequiredResponse(isPrefetched: boolean) {
    return {
        ok: true,
        status: 200,
        headers: {get: (name: string) => (name === 'nitroPrefetched' && isPrefetched ? 'true' : null)},
        json: () => Promise.resolve({jsonCode: CONST.JSON_CODE.UPDATE_REQUIRED}),
    };
}

function mockFetchResponse(message: string, jsonCode: number = CONST.JSON_CODE.EXP_ERROR) {
    global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: {get: () => null},
        json: () => Promise.resolve({jsonCode, message}),
    });
}

beforeAll(() => {
    Onyx.init({
        keys: ONYXKEYS,
    });
});

afterEach(() => {
    jest.restoreAllMocks();
    mockAlertUser.mockClear();
    mockPreparePrefetchRequest.mockReset().mockReturnValue({prefetchKey: undefined, prefetchHeaders: undefined});
    mockGetQAAccessToken.mockReset().mockReturnValue(null);
    mockGetQAAuthorizationHeaders.mockReset().mockResolvedValue(undefined);
    mockGetRequestCredentials.mockReset().mockReturnValue('omit');
    mockRequestCloudflareChallengeResolution.mockReset().mockResolvedValue(undefined);
    mockPrepareRequestPayloadModule = '@libs/prepareRequestPayload/index.native.ts';
});

describe('HttpUtils', () => {
    // The mapping is keyed on the server message alone, not the command. The messages are
    // pinned as literals so a change to the CONST values can't silently drift from what the
    // server really sends.
    it.each([
        ['Transaction already created.', WRITE_COMMANDS.REQUEST_MONEY],
        ['The request has already been paid', WRITE_COMMANDS.PAY_MONEY_REQUEST],
        // The API layer can re-wrap Auth's 400 as a 666.
        ['400 Unique Constraints Violation', WRITE_COMMANDS.CREATE_DISTANCE_REQUEST],
    ])('maps the jsonCode-666 rejection "%s" to ALREADY_CREATED', async (message, command) => {
        mockFetchResponse(message);

        await expect(HttpUtils.xhr(command, {})).rejects.toMatchObject({
            message: CONST.ERROR.ALREADY_CREATED,
            title: message,
        });
    });

    it('leaves a jsonCode-666 response with an unrecognized message untouched', async () => {
        mockFetchResponse('Some other error');

        await expect(HttpUtils.xhr(WRITE_COMMANDS.PAY_MONEY_REQUEST, {})).resolves.toMatchObject({jsonCode: CONST.JSON_CODE.EXP_ERROR, message: 'Some other error'});
    });

    it('rejects a jsonCode-503 response so the queue rolls back and retries it', async () => {
        mockFetchResponse('This action is unavailable right now. Please try again shortly.', CONST.JSON_CODE.SERVICE_UNAVAILABLE);

        await expect(HttpUtils.xhr(WRITE_COMMANDS.ADD_COMMENT, {})).rejects.toMatchObject({
            message: CONST.ERROR.SERVICE_UNAVAILABLE,
            status: '503',
        });
    });

    it('still maps the duplicate-record message to DUPLICATE_RECORD when it arrives as a 400', async () => {
        mockFetchResponse('400 Unique Constraints Violation', CONST.JSON_CODE.BAD_REQUEST);

        await expect(HttpUtils.xhr(WRITE_COMMANDS.CREATE_DISTANCE_REQUEST, {})).rejects.toMatchObject({
            message: CONST.ERROR.DUPLICATE_RECORD,
            title: CONST.ERROR_TITLE.DUPLICATE_RECORD,
        });
    });

    it('retries a prefetched 426 without the prefetchKey instead of showing Update Required', async () => {
        // Given a startup prefetch that was sent with a body saved by the previous build, so the server answered 426,
        // and a fresh request that the server accepts
        mockPreparePrefetchRequest.mockReturnValueOnce({prefetchKey: RECONNECT_APP_PREFETCH_KEY, prefetchHeaders: {prefetchKey: RECONNECT_APP_PREFETCH_KEY}});
        const responses = [mockUpdateRequiredResponse(true), {ok: true, status: 200, headers: {get: () => null}, json: () => Promise.resolve({jsonCode: CONST.JSON_CODE.SUCCESS})}];
        const requestHeaders: Array<HeadersInit | undefined> = [];
        global.fetch = jest.fn().mockImplementation((_url: string, init: RequestInit) => {
            requestHeaders.push(init.headers);
            return Promise.resolve(responses.shift());
        });

        // When the new build sends ReconnectApp and gets the prefetched 426
        const response = await HttpUtils.xhr(WRITE_COMMANDS.RECONNECT_APP, {});

        // Then the request is sent again without the prefetchKey, so nitro-fetch can't serve the stale cached 426,
        // and the app isn't blocked because the server accepted the current build
        expect(requestHeaders).toEqual([{prefetchKey: RECONNECT_APP_PREFETCH_KEY}, undefined]);
        expect(mockAlertUser).not.toHaveBeenCalled();
        expect(response).toMatchObject({jsonCode: CONST.JSON_CODE.SUCCESS});
    });

    it('shows Update Required when the retry of a prefetched 426 also gets a 426', async () => {
        // Given the installed build itself is below the server's minimum version, so both the prefetch and the retry get a 426
        mockPreparePrefetchRequest.mockReturnValueOnce({prefetchKey: RECONNECT_APP_PREFETCH_KEY, prefetchHeaders: {prefetchKey: RECONNECT_APP_PREFETCH_KEY}});
        const fetchMock = jest.fn().mockResolvedValueOnce(mockUpdateRequiredResponse(true)).mockResolvedValueOnce(mockUpdateRequiredResponse(false));
        global.fetch = fetchMock;

        // When ReconnectApp is sent
        await HttpUtils.xhr(WRITE_COMMANDS.RECONNECT_APP, {});

        // Then it is retried only once, because the second 426 came from the server, and the user is asked to update
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(mockAlertUser).toHaveBeenCalledTimes(1);
    });

    describe.each(PLATFORM_PAYLOAD_MODULES)('on %s', (_platform, payloadModule) => {
        beforeEach(() => {
            mockPrepareRequestPayloadModule = payloadModule;
        });

        it('sends a JWT authToken in the Authorization header as well as the body', async () => {
            // Given an account on Auth's JWT beta
            const sentRequests: SentRequest[] = [];
            mockSuccessfulFetch(sentRequests);

            // When a request is sent with its JWT
            await HttpUtils.xhr(WRITE_COMMANDS.ADD_COMMENT, {authToken: JWT_AUTH_TOKEN});

            // Then Cloudflare can validate the token from the header, and the server keeps reading it from the body
            expect(sentRequests.at(0)?.headers).toEqual({Authorization: `Bearer ${JWT_AUTH_TOKEN}`});
            expect(getSentAuthToken(sentRequests.at(0)?.body)).toBe(JWT_AUTH_TOKEN);
        });

        it('keeps a hex authToken in the body and sends no Authorization header', async () => {
            // Given an account that is not on Auth's JWT beta
            const sentRequests: SentRequest[] = [];
            mockSuccessfulFetch(sentRequests);

            // When a request is sent with its hex token
            await HttpUtils.xhr(WRITE_COMMANDS.ADD_COMMENT, {authToken: HEX_AUTH_TOKEN});

            // Then the body carries it as before, because only a JWT can be validated as a Bearer token
            expect(sentRequests.at(0)?.headers).toBeUndefined();
            expect(getSentAuthToken(sentRequests.at(0)?.body)).toBe(HEX_AUTH_TOKEN);
        });

        it('sends the JWT LogOut passes in the header and the body instead of the session one', async () => {
            // Given a session JWT, and LogOut sending a different token, as the 2FA flows also do
            await Onyx.merge(ONYXKEYS.SESSION, {authToken: JWT_AUTH_TOKEN});
            await waitForBatchedUpdates();
            const sentRequests: SentRequest[] = [];
            mockSuccessfulFetch(sentRequests);
            const command = SIDE_EFFECT_REQUEST_COMMANDS.LOG_OUT;

            // When the request goes through the same parameter enhancement as Request.ts
            await HttpUtils.xhr(command, enhanceParameters(command, {authToken: OVERRIDE_JWT_AUTH_TOKEN}));

            // Then the header and the body carry the caller's token, so the edge and the server see the session the caller meant
            expect(sentRequests.at(0)?.headers).toEqual({Authorization: `Bearer ${OVERRIDE_JWT_AUTH_TOKEN}`});
            expect(getSentAuthToken(sentRequests.at(0)?.body)).toBe(OVERRIDE_JWT_AUTH_TOKEN);
        });

        it('sends the Cloudflare Access bearer in the header and keeps a JWT in the body on a QA request', async () => {
            // Given an active Cloudflare Access session for the QA server, whose bearer takes the Authorization header
            mockGetQAAccessToken.mockReturnValue(CLOUDFLARE_ACCESS_TOKEN);
            mockGetQAAuthorizationHeaders.mockResolvedValue(CLOUDFLARE_AUTHORIZATION_HEADERS);
            const sentRequests: SentRequest[] = [];
            mockSuccessfulFetch(sentRequests);

            // When a request is sent with a JWT
            await HttpUtils.xhr(WRITE_COMMANDS.ADD_COMMENT, {authToken: JWT_AUTH_TOKEN});

            // Then Cloudflare gets its bearer in the header, and the body authenticates the request with Expensify.
            // Catches the JWT header replacing the Access bearer, or the request reaching QA without the bearer
            expect(sentRequests.at(0)?.headers).toEqual(CLOUDFLARE_AUTHORIZATION_HEADERS);
            expect(getSentAuthToken(sentRequests.at(0)?.body)).toBe(JWT_AUTH_TOKEN);
        });
    });

    it('asks for the Cloudflare Access headers of the URL the request is sent to', async () => {
        // Given a request whose URL decides whether it goes to the QA server
        const sentURLs: string[] = [];
        global.fetch = jest.fn().mockImplementation((url: string) => {
            sentURLs.push(url);
            return Promise.resolve({ok: true, status: 200, headers: {get: () => null}, json: () => Promise.resolve({jsonCode: CONST.JSON_CODE.SUCCESS})});
        });

        // When the request is sent
        await HttpUtils.xhr(WRITE_COMMANDS.ADD_COMMENT, {authToken: JWT_AUTH_TOKEN});

        // Then the QA check gets the full request URL, once.
        // Catches passing the command name or the API root, which would never match the QA origin and send QA requests without a bearer
        expect(mockGetQAAuthorizationHeaders).toHaveBeenCalledTimes(1);
        expect(mockGetQAAuthorizationHeaders).toHaveBeenCalledWith(sentURLs.at(0));
    });

    it('does not register a prefetch template for a request carrying the Cloudflare Access bearer', async () => {
        // Given ReconnectApp, which the app prefetches, sent to the QA server with an active Cloudflare Access session
        mockGetQAAccessToken.mockReturnValue(CLOUDFLARE_ACCESS_TOKEN);
        mockGetQAAuthorizationHeaders.mockResolvedValue(CLOUDFLARE_AUTHORIZATION_HEADERS);
        mockPreparePrefetchRequest.mockReturnValue({prefetchKey: RECONNECT_APP_PREFETCH_KEY, prefetchHeaders: {prefetchKey: RECONNECT_APP_PREFETCH_KEY}});
        const sentRequests: SentRequest[] = [];
        mockSuccessfulFetch(sentRequests);

        // When ReconnectApp is sent
        await HttpUtils.xhr(WRITE_COMMANDS.RECONNECT_APP, {authToken: JWT_AUTH_TOKEN});

        // Then the prefetch is skipped and the request carries only the bearer.
        // Catches a nitro-fetch template saving the short-lived token and replaying it, expired, at the next app start
        expect(mockPreparePrefetchRequest).not.toHaveBeenCalled();
        expect(sentRequests.at(0)?.headers).toEqual(CLOUDFLARE_AUTHORIZATION_HEADERS);
    });

    it('keeps the prefetch and the JWT header on a request without the Cloudflare Access bearer', async () => {
        // Given ReconnectApp, which the app prefetches, sent to a server other than QA (or QA with no Cloudflare session)
        mockPreparePrefetchRequest.mockReturnValue({prefetchKey: RECONNECT_APP_PREFETCH_KEY, prefetchHeaders: {prefetchKey: RECONNECT_APP_PREFETCH_KEY}});
        const sentRequests: SentRequest[] = [];
        mockSuccessfulFetch(sentRequests);

        // When ReconnectApp is sent with a JWT
        await HttpUtils.xhr(WRITE_COMMANDS.RECONNECT_APP, {authToken: JWT_AUTH_TOKEN});

        // Then it is prefetched and carries the JWT header as before.
        // Catches skipping the prefetch for every request, which would slow down every app start
        expect(mockPreparePrefetchRequest).toHaveBeenCalledTimes(1);
        expect(sentRequests.at(0)?.headers).toEqual({Authorization: `Bearer ${JWT_AUTH_TOKEN}`, prefetchKey: RECONNECT_APP_PREFETCH_KEY});
    });

    it('fails without sending when the Cloudflare Access renewal before sending fails', async () => {
        // Given the access token is near expiry and its renewal fails on the network
        const transientError = new TypeError('Failed to fetch');
        mockGetQAAuthorizationHeaders.mockRejectedValue(transientError);
        const sentRequests: SentRequest[] = [];
        mockSuccessfulFetch(sentRequests);

        // When a request is sent
        // Then it rejects like any network failure, so the queue retries it later, and nothing is sent.
        // Catches sending the request with an expired bearer (or none) after the renewal failed
        await expect(HttpUtils.xhr(WRITE_COMMANDS.ADD_COMMENT, {authToken: JWT_AUTH_TOKEN})).rejects.toBe(transientError);
        expect(sentRequests).toHaveLength(0);
    });

    it('keeps the Authorization header when it retries a prefetched 426', async () => {
        // Given a prefetched ReconnectApp that got a 426, sent by an account on Auth's JWT beta
        mockPreparePrefetchRequest.mockReturnValueOnce({prefetchKey: RECONNECT_APP_PREFETCH_KEY, prefetchHeaders: {prefetchKey: RECONNECT_APP_PREFETCH_KEY}});
        const responses = [mockUpdateRequiredResponse(true), {ok: true, status: 200, headers: {get: () => null}, json: () => Promise.resolve({jsonCode: CONST.JSON_CODE.SUCCESS})}];
        const requestHeaders: Array<HeadersInit | undefined> = [];
        global.fetch = jest.fn().mockImplementation((_url: string, init: RequestInit) => {
            requestHeaders.push(init.headers);
            return Promise.resolve(responses.shift());
        });

        // When ReconnectApp is sent and retried
        await HttpUtils.xhr(WRITE_COMMANDS.RECONNECT_APP, {authToken: JWT_AUTH_TOKEN});

        // Then the retry still carries the header, because it reuses the same authToken
        expect(requestHeaders).toEqual([{Authorization: `Bearer ${JWT_AUTH_TOKEN}`, prefetchKey: RECONNECT_APP_PREFETCH_KEY}, {Authorization: `Bearer ${JWT_AUTH_TOKEN}`}]);
    });

    it('retries a challenged BeginSignIn once with include credentials after the challenge resolves', async () => {
        // Given a BeginSignIn request challenged by Cloudflare, followed by a successful retry once cleared
        const challengeResponse = {
            ok: false,
            status: CONST.HTTP_STATUS.FORBIDDEN,
            statusText: 'Forbidden',
            headers: {
                get: (name: string) => (name === CONST.CLOUDFLARE_CHALLENGE.MITIGATED_HEADER ? CONST.CLOUDFLARE_CHALLENGE.MITIGATED.CHALLENGE : null),
            },
        };
        const successResponse = {
            ok: true,
            status: 200,
            headers: {get: () => null},
            json: () => Promise.resolve({jsonCode: CONST.JSON_CODE.SUCCESS}),
        };
        const responses = [challengeResponse, successResponse];
        const sentCredentials: Array<RequestCredentials | undefined> = [];
        mockRequestCloudflareChallengeResolution.mockImplementationOnce(() => {
            mockGetRequestCredentials.mockImplementation((command) => (command === READ_COMMANDS.BEGIN_SIGNIN ? 'include' : 'omit'));
            return Promise.resolve();
        });
        global.fetch = jest.fn().mockImplementation((_url: string, init: RequestInit) => {
            sentCredentials.push(init.credentials);
            return Promise.resolve(responses.shift());
        });

        // When BeginSignIn is sent
        const response = await HttpUtils.xhr(READ_COMMANDS.BEGIN_SIGNIN, {});

        // Then the challenge modal resolves once and the retry sends include credentials
        expect(mockRequestCloudflareChallengeResolution).toHaveBeenCalledTimes(1);
        expect(sentCredentials).toEqual(['omit', 'include']);
        expect(response).toMatchObject({jsonCode: CONST.JSON_CODE.SUCCESS});
    });

    it('fails without asking again when a retried BeginSignIn is challenged a second time', async () => {
        // Given both the initial BeginSignIn and its retry receive a Cloudflare challenge
        const challengeResponse = {
            ok: false,
            status: CONST.HTTP_STATUS.FORBIDDEN,
            statusText: 'Forbidden',
            headers: {
                get: (name: string) => (name === CONST.CLOUDFLARE_CHALLENGE.MITIGATED_HEADER ? CONST.CLOUDFLARE_CHALLENGE.MITIGATED.CHALLENGE : null),
            },
        };
        const fetchMock = jest.fn().mockResolvedValueOnce(challengeResponse).mockResolvedValueOnce(challengeResponse);
        global.fetch = fetchMock;

        // When BeginSignIn is sent
        // Then it stops after one retry and rejects with the service interrupted error
        await expect(HttpUtils.xhr(READ_COMMANDS.BEGIN_SIGNIN, {})).rejects.toMatchObject({
            message: CONST.ERROR.EXPENSIFY_SERVICE_INTERRUPTED,
            status: CONST.HTTP_STATUS.FORBIDDEN.toString(),
        });
        expect(mockRequestCloudflareChallengeResolution).toHaveBeenCalledTimes(1);
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('does not trigger Cloudflare challenge recovery for commands other than BeginSignIn', async () => {
        // Given a non-BeginSignIn command receives a 403 with the Cloudflare challenge header
        const fetchMock = jest.fn().mockResolvedValueOnce({
            ok: false,
            status: CONST.HTTP_STATUS.FORBIDDEN,
            statusText: 'Forbidden',
            headers: {
                get: (name: string) => (name === CONST.CLOUDFLARE_CHALLENGE.MITIGATED_HEADER ? CONST.CLOUDFLARE_CHALLENGE.MITIGATED.CHALLENGE : null),
            },
        });
        global.fetch = fetchMock;

        // When that command is sent
        // Then it fails immediately without opening the challenge modal
        await expect(HttpUtils.xhr(WRITE_COMMANDS.ADD_COMMENT, {})).rejects.toMatchObject({
            message: 'Forbidden',
            status: CONST.HTTP_STATUS.FORBIDDEN.toString(),
        });
        expect(mockRequestCloudflareChallengeResolution).not.toHaveBeenCalled();
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });
});
