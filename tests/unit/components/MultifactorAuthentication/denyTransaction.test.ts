import {makeRequestWithSideEffects} from '@libs/API';
import {getCurrentUserAccountID} from '@libs/CurrentUserStore';
import Log from '@libs/Log';
import MainQueueStore from '@libs/Network/MainQueueStore';
import {getIsOffline, refresh, subscribe} from '@libs/NetworkState';
import forwardLogsToSentry from '@libs/telemetry/forwardLogsToSentry';

import {denyTransaction, fireAndForgetDenyTransaction} from '@userActions/MultifactorAuthentication';

import CONST from '@src/CONST';
import ONYXKEYS from '@src/ONYXKEYS';

import Onyx from 'react-native-onyx';
import getOnyxValue from 'tests/utils/getOnyxValue';
import waitForBatchedUpdates from 'tests/utils/waitForBatchedUpdates';

jest.mock('@libs/API');
jest.mock('@libs/CurrentUserStore', () => ({
    ...jest.requireActual<Record<string, unknown>>('@libs/CurrentUserStore'),
    getCurrentUserAccountID: jest.fn(),
}));
jest.mock('@libs/telemetry/forwardLogsToSentry');
jest.mock('@libs/NetworkState', () => ({
    ...jest.requireActual<Record<string, unknown>>('@libs/NetworkState'),
    getIsOffline: jest.fn(() => false),
    refresh: jest.fn(),
    subscribe: jest.fn(() => () => {}),
}));

const REASON = CONST.MULTIFACTOR_AUTHENTICATION.REASON;
const RETRY_DELAY_MS = CONST.MULTIFACTOR_AUTHENTICATION.RETRY_DELAY_MS;
const TRANSACTION_ID = 'txn-deny';
const FIRST_ACCOUNT_ID = 1;
const SECOND_ACCOUNT_ID = 2;
// A failed request resolves with an empty response instead of rejecting.
const LOST = undefined;
const DENIED = {jsonCode: 200, message: undefined};
// A request the platform keeps open, e.g. under full packet loss.
const HANGING = new Promise<undefined>(() => {});

const makeRequestMock = jest.mocked(makeRequestWithSideEffects);
const writeInfoLog = Log.info.bind(Log);
const logInfoSpy = jest.spyOn(Log, 'info').mockImplementation(() => {});
const logHmmmSpy = jest.spyOn(Log, 'hmmm').mockImplementation(() => {});

/** Every log line about a lost deny answer, without the ones other modules leave. */
function getLostDenyLogs() {
    return [...logInfoSpy.mock.calls, ...logHmmmSpy.mock.calls].filter(([message]) => message.startsWith('[MFA]'));
}

function throwFromLogger() {
    throw new Error('Log is down');
}

/** Whether this device still remembers deciding on the transaction. */
async function isLocalDecisionKept() {
    const reviews = await getOnyxValue(ONYXKEYS.LOCALLY_PROCESSED_3DS_TRANSACTION_REVIEWS);
    return reviews?.[TRANSACTION_ID] !== undefined;
}

beforeAll(() => {
    Onyx.init({keys: ONYXKEYS});
});

beforeEach(async () => {
    jest.clearAllMocks();
    makeRequestMock.mockReset();
    logInfoSpy.mockImplementation(() => {});
    jest.mocked(getIsOffline).mockReturnValue(false);
    jest.mocked(getCurrentUserAccountID).mockReturnValue(FIRST_ACCOUNT_ID);

    // The API is mocked, so the deny's optimistic data never lands; this stands for the decision made on this device
    await Onyx.clear();
    await Onyx.set(ONYXKEYS.LOCALLY_PROCESSED_3DS_TRANSACTION_REVIEWS, {[TRANSACTION_ID]: CONST.MULTIFACTOR_AUTHENTICATION.LOCALLY_PROCESSED_TRANSACTION_ACTION.DENY});
});

describe('denyTransaction', () => {
    beforeEach(() => {
        jest.useFakeTimers();
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    it('sends the deny once when it gets an answer', async () => {
        // Given the deny gets its answer
        makeRequestMock.mockResolvedValueOnce(DENIED);

        // When the user denies
        const result = await denyTransaction({transactionID: TRANSACTION_ID}, FIRST_ACCOUNT_ID);

        // Then the deny goes out once and the flow sees the answer
        expect(makeRequestMock).toHaveBeenCalledTimes(1);
        expect(result.reason).toBe(REASON.FLOW_OUTCOMES.TRANSACTION_DENIED);
    });

    it('does not re-send a deny the server answered with an error', async () => {
        // Given the server answers the deny with an error
        makeRequestMock.mockResolvedValueOnce({jsonCode: CONST.HTTP_STATUS.INTERNAL_SERVER_ERROR, message: CONST.ERROR.EXPENSIFY_SERVICE_INTERRUPTED});

        // When the user denies
        const result = await denyTransaction({transactionID: TRANSACTION_ID}, FIRST_ACCOUNT_ID);

        // Then the deny goes out once, since the server did get it, and the flow sees the error
        expect(makeRequestMock).toHaveBeenCalledTimes(1);
        expect(result.reason).toBe(REASON.SERVER_ERRORS.UNRECOGNIZED);
    });

    it('re-sends a deny whose answer was lost and returns the second answer', async () => {
        // Given the first deny's answer is lost and the second one arrives
        makeRequestMock.mockResolvedValueOnce(LOST).mockResolvedValueOnce(DENIED);

        // When the user denies and the pause before the re-send passes
        const resultPromise = denyTransaction({transactionID: TRANSACTION_ID}, FIRST_ACCOUNT_ID);
        await jest.advanceTimersByTimeAsync(RETRY_DELAY_MS);

        // Then the deny goes out twice and the flow sees the answer, keeping the local decision
        const result = await resultPromise;
        expect(makeRequestMock).toHaveBeenCalledTimes(2);
        expect(result.reason).toBe(REASON.FLOW_OUTCOMES.TRANSACTION_DENIED);
        expect(await isLocalDecisionKept()).toBe(true);
    });

    it('waits for the network before re-sending', async () => {
        // Given the device is offline when the deny's answer is lost
        let notifyNetworkChange: (() => void) | undefined;
        jest.mocked(subscribe).mockImplementationOnce((callback) => {
            notifyNetworkChange = callback;
            return () => {};
        });
        jest.mocked(getIsOffline).mockReturnValue(true);
        makeRequestMock.mockResolvedValueOnce(LOST).mockResolvedValueOnce(DENIED);

        // When the user denies and the pause before the re-send passes
        const resultPromise = denyTransaction({transactionID: TRANSACTION_ID}, FIRST_ACCOUNT_ID);
        await jest.advanceTimersByTimeAsync(RETRY_DELAY_MS);

        // Then nothing is re-sent while offline
        expect(makeRequestMock).toHaveBeenCalledTimes(1);

        // When the device is back online
        jest.mocked(getIsOffline).mockReturnValue(false);
        notifyNetworkChange?.();

        // Then the deny goes out again
        const result = await resultPromise;
        expect(makeRequestMock).toHaveBeenCalledTimes(2);
        expect(result.reason).toBe(REASON.FLOW_OUTCOMES.TRANSACTION_DENIED);
    });

    it('holds the re-send when the device turns out to be offline only after the answer is lost', async () => {
        // Given the answer is lost while the device still reads as online, as right after a dropped connection
        let notifyNetworkChange: (() => void) | undefined;
        jest.mocked(subscribe).mockImplementationOnce((callback) => {
            notifyNetworkChange = callback;
            return () => {};
        });
        makeRequestMock.mockResolvedValueOnce(LOST).mockResolvedValueOnce(DENIED);

        // When the user denies and almost the whole pause passes
        const resultPromise = denyTransaction({transactionID: TRANSACTION_ID}, FIRST_ACCOUNT_ID);
        await jest.advanceTimersByTimeAsync(RETRY_DELAY_MS - 1);

        // Then the network state is re-fetched and nothing is re-sent before the pause passes
        expect(refresh).toHaveBeenCalledTimes(1);
        expect(makeRequestMock).toHaveBeenCalledTimes(1);

        // When the device is reported offline before the pause ends
        jest.mocked(getIsOffline).mockReturnValue(true);
        await jest.advanceTimersByTimeAsync(1);

        // Then the re-send is held instead of being spent on the dead connection
        expect(makeRequestMock).toHaveBeenCalledTimes(1);

        // When the device is back online
        jest.mocked(getIsOffline).mockReturnValue(false);
        notifyNetworkChange?.();

        // Then the deny goes out again
        const result = await resultPromise;
        expect(makeRequestMock).toHaveBeenCalledTimes(2);
        expect(result.reason).toBe(REASON.FLOW_OUTCOMES.TRANSACTION_DENIED);
    });

    it.each([
        {description: 'another account signed in', accountID: SECOND_ACCOUNT_ID},
        {description: 'the user signed out', accountID: undefined},
    ])('does not re-send the deny when $description while it waited for the network', async ({accountID}) => {
        // Given the device is offline when the deny's answer is lost
        let notifyNetworkChange: (() => void) | undefined;
        jest.mocked(subscribe).mockImplementationOnce((callback) => {
            notifyNetworkChange = callback;
            return () => {};
        });
        jest.mocked(getIsOffline).mockReturnValue(true);
        makeRequestMock.mockResolvedValueOnce(LOST);
        const resultPromise = denyTransaction({transactionID: TRANSACTION_ID}, FIRST_ACCOUNT_ID);
        await jest.advanceTimersByTimeAsync(RETRY_DELAY_MS);

        // When the session changes before the device is back online
        jest.mocked(getCurrentUserAccountID).mockReturnValue(accountID);
        jest.mocked(getIsOffline).mockReturnValue(false);
        notifyNetworkChange?.();

        // Then nothing goes out, because the request would carry the new session and not the one that denied
        const result = await resultPromise;
        expect(makeRequestMock).toHaveBeenCalledTimes(1);
        expect(result.reason).toBe(REASON.LOCAL_ERRORS.NO_RESPONSE);
        expect(getLostDenyLogs()).toEqual([['[MFA] Deny answer lost', true, {mfa: {isResent: false, hasTimedOut: false, reason: REASON.LOCAL_ERRORS.NO_RESPONSE}}]]);
    });

    describe('past the re-send window', () => {
        it('gives up on the re-send once the re-send window passes', async () => {
            // Given the device is offline when the deny's answer is lost
            const unsubscribe = jest.fn();
            let notifyNetworkChange: (() => void) | undefined;
            jest.mocked(subscribe).mockImplementationOnce((callback) => {
                notifyNetworkChange = callback;
                return unsubscribe;
            });
            jest.mocked(getIsOffline).mockReturnValue(true);
            makeRequestMock.mockResolvedValueOnce(LOST);

            const resultPromise = denyTransaction({transactionID: TRANSACTION_ID}, FIRST_ACCOUNT_ID);

            // When the re-send window passes without the network
            await jest.advanceTimersByTimeAsync(CONST.MULTIFACTOR_AUTHENTICATION.DENY_RESEND_WINDOW_MS);

            // Then the flow sees a lost answer, and the Review can come back while the transaction is still pending
            const result = await resultPromise;
            expect(result.reason).toBe(REASON.LOCAL_ERRORS.NO_RESPONSE);
            expect(await isLocalDecisionKept()).toBe(false);
            expect(unsubscribe).toHaveBeenCalledTimes(1);

            // And a later reconnect sends nothing
            jest.mocked(getIsOffline).mockReturnValue(false);
            notifyNetworkChange?.();
            await jest.advanceTimersByTimeAsync(0);
            expect(makeRequestMock).toHaveBeenCalledTimes(1);
        });

        it('still re-sends when the network is back just before the re-send window ends', async () => {
            // Given the device is offline when the deny's answer is lost
            let notifyNetworkChange: (() => void) | undefined;
            jest.mocked(subscribe).mockImplementationOnce((callback) => {
                notifyNetworkChange = callback;
                return () => {};
            });
            jest.mocked(getIsOffline).mockReturnValue(true);
            makeRequestMock.mockResolvedValueOnce(LOST).mockResolvedValueOnce(DENIED);

            const resultPromise = denyTransaction({transactionID: TRANSACTION_ID}, FIRST_ACCOUNT_ID);
            await jest.advanceTimersByTimeAsync(CONST.MULTIFACTOR_AUTHENTICATION.DENY_RESEND_WINDOW_MS - 1);

            // When the device is back online
            jest.mocked(getIsOffline).mockReturnValue(false);
            notifyNetworkChange?.();

            // Then the deny goes out again
            const result = await resultPromise;
            expect(makeRequestMock).toHaveBeenCalledTimes(2);
            expect(result.reason).toBe(REASON.FLOW_OUTCOMES.TRANSACTION_DENIED);
        });

        it('does not re-send when the network is the first to report back after the re-send window', async () => {
            // Given the device is offline when the deny's answer is lost
            let notifyNetworkChange: (() => void) | undefined;
            jest.mocked(subscribe).mockImplementationOnce((callback) => {
                notifyNetworkChange = callback;
                return () => {};
            });
            jest.mocked(getIsOffline).mockReturnValue(true);
            makeRequestMock.mockResolvedValueOnce(LOST);

            const resultPromise = denyTransaction({transactionID: TRANSACTION_ID}, FIRST_ACCOUNT_ID);
            await jest.advanceTimersByTimeAsync(RETRY_DELAY_MS);

            // When the app was suspended past the re-send window, so its timer hasn't run, and the device is back online
            jest.setSystemTime(Date.now() + CONST.MULTIFACTOR_AUTHENTICATION.DENY_RESEND_WINDOW_MS);
            jest.mocked(getIsOffline).mockReturnValue(false);
            notifyNetworkChange?.();

            // Then nothing is re-sent
            const result = await resultPromise;
            expect(makeRequestMock).toHaveBeenCalledTimes(1);
            expect(result.reason).toBe(REASON.LOCAL_ERRORS.NO_RESPONSE);
            expect(await isLocalDecisionKept()).toBe(false);
        });

        it('gives up on the re-send when the network is back in time but the re-sent deny hangs, before the flow stops waiting', async () => {
            // Given the device is offline when the deny's answer is lost, and the re-sent deny will hang
            let notifyNetworkChange: (() => void) | undefined;
            jest.mocked(subscribe).mockImplementationOnce((callback) => {
                notifyNetworkChange = callback;
                return () => {};
            });
            jest.mocked(getIsOffline).mockReturnValue(true);
            makeRequestMock.mockResolvedValueOnce(LOST).mockReturnValueOnce(HANGING);
            const startedAt = Date.now();

            const resultPromise = denyTransaction({transactionID: TRANSACTION_ID}, FIRST_ACCOUNT_ID);
            await jest.advanceTimersByTimeAsync(CONST.MULTIFACTOR_AUTHENTICATION.DENY_RESEND_WINDOW_MS - 1);

            // When the device is back online at the last moment and the re-sent deny gets no answer
            jest.mocked(getIsOffline).mockReturnValue(false);
            notifyNetworkChange?.();
            await jest.advanceTimersByTimeAsync(CONST.MULTIFACTOR_AUTHENTICATION.DENY_REQUEST_TIMEOUT_MS);

            // Then the deny settles as lost while the cancelling flow still waits for it, so the flow never times out with the local decision kept
            const result = await resultPromise;
            expect(result.reason).toBe(REASON.LOCAL_ERRORS.NO_RESPONSE);
            expect(Date.now() - startedAt).toBeLessThan(CONST.MULTIFACTOR_AUTHENTICATION.CANCEL_TIMEOUT_MS);
            expect(await isLocalDecisionKept()).toBe(false);
        });
    });

    it('does not pause past the re-send window', async () => {
        // Given the deny hangs and the app is suspended past the re-send window just before the request timeout
        makeRequestMock.mockReturnValueOnce(HANGING);
        const settled = jest.fn();
        denyTransaction({transactionID: TRANSACTION_ID}, FIRST_ACCOUNT_ID).then(settled);
        await jest.advanceTimersByTimeAsync(CONST.MULTIFACTOR_AUTHENTICATION.DENY_REQUEST_TIMEOUT_MS - 1);
        jest.setSystemTime(Date.now() + CONST.MULTIFACTOR_AUTHENTICATION.DENY_RESEND_WINDOW_MS);

        // When the request times out and less than the pause passes
        await jest.advanceTimersByTimeAsync(1);
        await jest.advanceTimersByTimeAsync(RETRY_DELAY_MS - 1);

        // Then the deny has already settled as lost, without a re-send
        expect(settled).toHaveBeenCalledWith(expect.objectContaining({reason: REASON.LOCAL_ERRORS.NO_RESPONSE}));
        expect(makeRequestMock).toHaveBeenCalledTimes(1);
        expect(await isLocalDecisionKept()).toBe(false);
    });

    describe('when the request hangs', () => {
        it('keeps waiting for the answer until the request timeout', async () => {
            // Given the deny gets no answer yet
            makeRequestMock.mockReturnValueOnce(HANGING);
            const settled = jest.fn();
            denyTransaction({transactionID: TRANSACTION_ID}, FIRST_ACCOUNT_ID).then(settled);

            // When almost the whole request timeout passes
            await jest.advanceTimersByTimeAsync(CONST.MULTIFACTOR_AUTHENTICATION.DENY_REQUEST_TIMEOUT_MS - 1);

            // Then the deny is still waiting and nothing was re-sent
            expect(settled).not.toHaveBeenCalled();
            expect(makeRequestMock).toHaveBeenCalledTimes(1);
        });

        it('re-sends a deny that hangs once its request times out', async () => {
            // Given the first deny hangs and the second one is answered
            makeRequestMock.mockReturnValueOnce(HANGING).mockResolvedValueOnce(DENIED);

            // When the request timeout and the pause before the re-send pass
            const resultPromise = denyTransaction({transactionID: TRANSACTION_ID}, FIRST_ACCOUNT_ID);
            await jest.advanceTimersByTimeAsync(CONST.MULTIFACTOR_AUTHENTICATION.DENY_REQUEST_TIMEOUT_MS + RETRY_DELAY_MS);

            // Then the deny goes out again instead of waiting for the platform to give up on the first one
            const result = await resultPromise;
            expect(makeRequestMock).toHaveBeenCalledTimes(2);
            expect(result.reason).toBe(REASON.FLOW_OUTCOMES.TRANSACTION_DENIED);
            expect(await isLocalDecisionKept()).toBe(true);
        });

        it('gives up and forgets the local decision when the re-sent deny hangs too', async () => {
            // Given both denies hang
            makeRequestMock.mockReturnValueOnce(HANGING).mockReturnValueOnce(HANGING);

            // When both request timeouts and the pause between them pass
            const resultPromise = denyTransaction({transactionID: TRANSACTION_ID}, FIRST_ACCOUNT_ID);
            await jest.advanceTimersByTimeAsync(CONST.MULTIFACTOR_AUTHENTICATION.DENY_REQUEST_TIMEOUT_MS * 2 + RETRY_DELAY_MS);

            // Then the flow sees a lost answer, and the Review can come back while the transaction is still pending
            const result = await resultPromise;
            expect(makeRequestMock).toHaveBeenCalledTimes(2);
            expect(result.reason).toBe(REASON.LOCAL_ERRORS.NO_RESPONSE);
            expect(await isLocalDecisionKept()).toBe(false);
        });

        it('forgets the local decision of a deny sent without waiting once its request times out, and logs it', async () => {
            // Given a cleanup deny hangs
            makeRequestMock.mockReturnValueOnce(HANGING);

            // When the request timeout passes
            fireAndForgetDenyTransaction({transactionID: TRANSACTION_ID}, FIRST_ACCOUNT_ID);
            await jest.advanceTimersByTimeAsync(CONST.MULTIFACTOR_AUTHENTICATION.DENY_REQUEST_TIMEOUT_MS);

            // Then the Review can come back while the transaction is still pending, and the log says why
            expect(makeRequestMock).toHaveBeenCalledTimes(1);
            expect(await isLocalDecisionKept()).toBe(false);
            expect(getLostDenyLogs()).toEqual([
                ['[MFA] Deny answer lost', true, {mfa: {transactionID: TRANSACTION_ID, isResent: false, hasTimedOut: true, reason: REASON.LOCAL_ERRORS.NO_RESPONSE}}],
            ]);
        });
    });

    it('forgets the local decision when the re-sent deny is lost too', async () => {
        // Given both denies lose their answer
        makeRequestMock.mockResolvedValueOnce(LOST).mockResolvedValueOnce(LOST);

        // When the user denies and the pause before the re-send passes
        const resultPromise = denyTransaction({transactionID: TRANSACTION_ID}, FIRST_ACCOUNT_ID);
        await jest.advanceTimersByTimeAsync(RETRY_DELAY_MS);

        // Then the flow sees a lost answer, and the Review can come back while the transaction is still pending
        const result = await resultPromise;
        expect(makeRequestMock).toHaveBeenCalledTimes(2);
        expect(result.reason).toBe(REASON.LOCAL_ERRORS.NO_RESPONSE);
        expect(await isLocalDecisionKept()).toBe(false);
    });
});

describe('the log of a lost deny answer', () => {
    let enqueueSpy: jest.SpyInstance | undefined;

    beforeEach(() => {
        jest.useFakeTimers();
    });

    afterEach(() => {
        jest.useRealTimers();
        // Restored here and not in the test, so a failed assertion can't leave them mocked for the next one
        enqueueSpy?.mockRestore();
        enqueueSpy = undefined;
        jest.mocked(forwardLogsToSentry).mockReset();
    });

    it('stays silent when the first deny is answered', async () => {
        // Given the deny gets its answer
        makeRequestMock.mockResolvedValueOnce(DENIED);

        // When the user denies
        await denyTransaction({transactionID: TRANSACTION_ID}, FIRST_ACCOUNT_ID);

        // Then nothing is logged, since no answer was lost
        expect(getLostDenyLogs()).toEqual([]);
    });

    it.each([
        {
            description: 'both denies hang',
            answer: () => makeRequestMock.mockReturnValueOnce(HANGING).mockReturnValueOnce(HANGING),
            expected: {isResent: true, hasTimedOut: true, reason: REASON.LOCAL_ERRORS.NO_RESPONSE},
        },
        {
            description: 'only the first deny hangs',
            answer: () => makeRequestMock.mockReturnValueOnce(HANGING).mockResolvedValueOnce(DENIED),
            expected: {isResent: true, hasTimedOut: true, reason: REASON.FLOW_OUTCOMES.TRANSACTION_DENIED},
        },
        {
            description: 'only the second deny hangs',
            answer: () => makeRequestMock.mockResolvedValueOnce(LOST).mockReturnValueOnce(HANGING),
            expected: {isResent: true, hasTimedOut: true, reason: REASON.LOCAL_ERRORS.NO_RESPONSE},
        },
        {
            description: 'the first answer is lost without a timeout',
            answer: () => makeRequestMock.mockResolvedValueOnce(LOST).mockResolvedValueOnce(DENIED),
            expected: {isResent: true, hasTimedOut: false, reason: REASON.FLOW_OUTCOMES.TRANSACTION_DENIED},
        },
        {
            description: 'the device stays offline past the re-send window',
            answer: () => {
                jest.mocked(getIsOffline).mockReturnValue(true);
                makeRequestMock.mockResolvedValueOnce(LOST);
            },
            expected: {isResent: false, hasTimedOut: false, reason: REASON.LOCAL_ERRORS.NO_RESPONSE},
        },
    ])('is one line saying how it ended when $description', async ({answer, expected}) => {
        // Given the answer to the first deny is lost
        answer();

        // When the deny settles
        const resultPromise = denyTransaction({transactionID: TRANSACTION_ID}, FIRST_ACCOUNT_ID);
        await jest.advanceTimersByTimeAsync(CONST.MULTIFACTOR_AUTHENTICATION.DENY_REQUEST_TIMEOUT_MS * 2 + CONST.MULTIFACTOR_AUTHENTICATION.DENY_RESEND_WINDOW_MS);
        await resultPromise;

        // Then a single line tells the whole story under the key that is forwarded to Sentry
        expect(getLostDenyLogs()).toEqual([['[MFA] Deny answer lost', true, {mfa: {transactionID: TRANSACTION_ID, ...expected}}]]);
    });

    it.each([
        {description: 'a deny that was already sent again', deny: denyTransaction, sentForMs: CONST.MULTIFACTOR_AUTHENTICATION.DENY_REQUEST_TIMEOUT_MS + RETRY_DELAY_MS, isResent: true},
        {description: 'a deny that would be sent again', deny: denyTransaction, sentForMs: 0, isResent: false},
        {description: 'a deny sent in the background', deny: fireAndForgetDenyTransaction, sentForMs: 0, isResent: false},
    ])('leaves out the transaction of $description when the session changed', async ({deny, sentForMs, isResent}) => {
        // Given a deny that gets no answer
        makeRequestMock.mockReturnValue(HANGING);
        const denyPromise = deny({transactionID: TRANSACTION_ID}, FIRST_ACCOUNT_ID);
        await jest.advanceTimersByTimeAsync(sentForMs);

        // When another session becomes active before the deny is given up on
        jest.mocked(getCurrentUserAccountID).mockReturnValue(SECOND_ACCOUNT_ID);
        await jest.advanceTimersByTimeAsync(CONST.MULTIFACTOR_AUTHENTICATION.DENY_REQUEST_TIMEOUT_MS * 2 + CONST.MULTIFACTOR_AUTHENTICATION.DENY_RESEND_WINDOW_MS);
        await denyPromise;

        // Then the line doesn't name the transaction, because it lands in the logs of an account that has nothing to do with it
        const [[, , parameters]] = getLostDenyLogs();
        expect(parameters).toEqual({mfa: {isResent, hasTimedOut: true, reason: REASON.LOCAL_ERRORS.NO_RESPONSE}});
    });

    it.each([
        {description: 'a deny that is sent again', deny: denyTransaction},
        {description: 'a deny sent in the background', deny: fireAndForgetDenyTransaction},
    ])('leaves out the transaction of $description when the session changed before it was sent', async ({deny}) => {
        // Given a flow of the first account that denies only after the second account became active
        jest.mocked(getCurrentUserAccountID).mockReturnValue(SECOND_ACCOUNT_ID);
        makeRequestMock.mockResolvedValue(LOST);

        // When the deny gets no answer
        const denyPromise = deny({transactionID: TRANSACTION_ID}, FIRST_ACCOUNT_ID);
        await jest.advanceTimersByTimeAsync(RETRY_DELAY_MS);
        await denyPromise;

        // Then the line doesn't name the transaction, because the account active when the deny started isn't the one it belongs to
        expect(getLostDenyLogs()).toHaveLength(1);
        expect(JSON.stringify(getLostDenyLogs())).not.toContain(TRANSACTION_ID);
    });

    it('reaches Sentry before another session can become active', async () => {
        // Given the real logger, which queues most lines and forwards them to Sentry later, under the session active by then
        logInfoSpy.mockImplementation(writeInfoLog);
        enqueueSpy = jest.spyOn(MainQueueStore, 'enqueue').mockResolvedValue({});
        const accountsNamingTransaction: Array<number | undefined> = [];
        jest.mocked(forwardLogsToSentry).mockImplementation((logPacket) => {
            if (!logPacket?.includes(TRANSACTION_ID)) {
                return;
            }
            accountsNamingTransaction.push(getCurrentUserAccountID());
        });
        makeRequestMock.mockResolvedValueOnce(LOST);

        // When a deny is lost, and the logger sends its queue after the session changed
        await fireAndForgetDenyTransaction({transactionID: TRANSACTION_ID}, FIRST_ACCOUNT_ID);
        jest.mocked(getCurrentUserAccountID).mockReturnValue(SECOND_ACCOUNT_ID);
        Log.info('Flush', true);

        // Then the transaction went out only under the account it belongs to
        expect(accountsNamingTransaction).toEqual([FIRST_ACCOUNT_ID]);
    });

    it('still returns the answer to the second deny when the logger throws', async () => {
        // Given a lost first answer, a second one that confirms the deny, and a logger that fails
        makeRequestMock.mockResolvedValueOnce(LOST).mockResolvedValueOnce(DENIED);
        logInfoSpy.mockImplementation(throwFromLogger);

        // When the user denies
        const resultPromise = denyTransaction({transactionID: TRANSACTION_ID}, FIRST_ACCOUNT_ID);
        await jest.advanceTimersByTimeAsync(RETRY_DELAY_MS);

        // Then the flow learns the transaction was denied, because the server confirmed it
        expect((await resultPromise).reason).toBe(REASON.FLOW_OUTCOMES.TRANSACTION_DENIED);
    });

    it('does not reject a deny sent in the background when the logger throws', async () => {
        // Given a lost answer and a logger that fails
        makeRequestMock.mockResolvedValueOnce(LOST);
        logInfoSpy.mockImplementation(throwFromLogger);

        // When the deny is sent
        const denyPromise = fireAndForgetDenyTransaction({transactionID: TRANSACTION_ID}, FIRST_ACCOUNT_ID);

        // Then it still settles, because nobody waits for it and a rejection would be unhandled
        await expect(denyPromise).resolves.toBeUndefined();
    });
});

describe('fireAndForgetDenyTransaction', () => {
    it('forgets the local decision when the deny is lost', async () => {
        // Given the deny's answer is lost
        makeRequestMock.mockResolvedValueOnce(LOST);

        // When the deny is sent without waiting for it
        fireAndForgetDenyTransaction({transactionID: TRANSACTION_ID}, FIRST_ACCOUNT_ID);
        await waitForBatchedUpdates();

        // Then it goes out once, and the Review can come back while the transaction is still pending
        expect(makeRequestMock).toHaveBeenCalledTimes(1);
        expect(await isLocalDecisionKept()).toBe(false);
    });

    it.each([
        {description: 'the deny is answered', settle: () => makeRequestMock.mockResolvedValueOnce(DENIED)},
        {description: 'the deny fails with an unexpected error', settle: () => makeRequestMock.mockRejectedValueOnce(new Error('Unexpected'))},
    ])('keeps the local decision when $description', async ({settle}) => {
        // Given the deny settles without losing its answer
        settle();

        // When the deny is sent without waiting for it
        fireAndForgetDenyTransaction({transactionID: TRANSACTION_ID}, FIRST_ACCOUNT_ID);
        await waitForBatchedUpdates();

        // Then this device keeps its decision, so the Review stays hidden
        expect(await isLocalDecisionKept()).toBe(true);
    });
});
