import {act, renderHook} from '@testing-library/react-native';

import useReviewFlaggedExpenses from '@pages/home/ForYouSection/useReviewFlaggedExpenses';

import CONST from '@src/CONST';
import ONYXKEYS from '@src/ONYXKEYS';

import type * as ReactNavigation from '@react-navigation/native';

import Onyx from 'react-native-onyx';

import {createMockReport} from '../../utils/ReportTestUtils';
import waitForBatchedUpdatesWithAct from '../../utils/waitForBatchedUpdatesWithAct';

// The hook gates its O(n) scan on useIsFocused(). Mock it with a toggleable flag so tests can exercise the
// focused (live scan) and blurred (scan skipped, last list retained) paths.
let mockIsFocused = true;
jest.mock('@react-navigation/native', () => {
    const actualNav = jest.requireActual<typeof ReactNavigation>('@react-navigation/native');
    return {
        ...actualNav,
        useIsFocused: () => mockIsFocused,
    };
});

const ACCOUNT_ID = 1;

/**
 * Seeds the Onyx collections the hook scans so each provided transaction surfaces as a flagged expense:
 * an OPEN/OPEN expense report owned by the current user, a transaction on it, and a MISSING_CATEGORY violation.
 */
async function seedFlaggedExpenses(...expenses: Array<{transactionID: string; reportID: string}>) {
    await Promise.all(
        expenses.flatMap(({transactionID, reportID}) => [
            Onyx.set(
                `${ONYXKEYS.COLLECTION.REPORT}${reportID}`,
                createMockReport({
                    reportID,
                    type: CONST.REPORT.TYPE.EXPENSE,
                    ownerAccountID: ACCOUNT_ID,
                    stateNum: CONST.REPORT.STATE_NUM.OPEN,
                    statusNum: CONST.REPORT.STATUS_NUM.OPEN,
                }),
            ),
            Onyx.set(`${ONYXKEYS.COLLECTION.TRANSACTION}${transactionID}`, {transactionID, reportID, amount: 100, currency: 'USD', created: '2024-01-01', merchant: 'Test Merchant'}),
            Onyx.set(`${ONYXKEYS.COLLECTION.TRANSACTION_VIOLATIONS}${transactionID}`, [{type: CONST.VIOLATION_TYPES.VIOLATION, name: CONST.VIOLATIONS.MISSING_CATEGORY}]),
        ]),
    );
}

describe('useReviewFlaggedExpenses', () => {
    beforeAll(() => {
        Onyx.init({keys: ONYXKEYS});
    });

    beforeEach(async () => {
        mockIsFocused = true;
        await act(async () => {
            await Onyx.set(ONYXKEYS.SESSION, {accountID: ACCOUNT_ID, email: 'test@example.com'});
        });
        await waitForBatchedUpdatesWithAct();
    });

    afterEach(async () => {
        jest.clearAllMocks();
        await act(async () => {
            await Onyx.clear();
        });
        await waitForBatchedUpdatesWithAct();
    });

    it('returns no flagged expenses when nothing is flagged', async () => {
        const {result} = renderHook(() => useReviewFlaggedExpenses());
        await waitForBatchedUpdatesWithAct();

        expect(result.current).toEqual([]);
    });

    it('returns every flagged expense in scan order', async () => {
        await act(async () => {
            await seedFlaggedExpenses({transactionID: 't1', reportID: 'r1'}, {transactionID: 't2', reportID: 'r2'}, {transactionID: 't3', reportID: 'r3'});
        });
        await waitForBatchedUpdatesWithAct();

        const {result} = renderHook(() => useReviewFlaggedExpenses());
        await waitForBatchedUpdatesWithAct();

        expect(result.current.length).toBe(3);
    });

    it('updates the list live while the Home tab stays focused', async () => {
        await act(async () => {
            await seedFlaggedExpenses({transactionID: 't1', reportID: 'r1'});
        });
        await waitForBatchedUpdatesWithAct();

        const {result} = renderHook(() => useReviewFlaggedExpenses());
        await waitForBatchedUpdatesWithAct();
        expect(result.current.length).toBe(1);

        await act(async () => {
            await seedFlaggedExpenses({transactionID: 't2', reportID: 'r2'});
        });
        await waitForBatchedUpdatesWithAct();
        expect(result.current.length).toBe(2);
    });

    it('should list a flagged expense once its report arrives after the expense and its violation', async () => {
        // Given a flagged expense whose report is not in Onyx yet, so the report selector has nothing to accept
        await act(async () => {
            await Onyx.set(`${ONYXKEYS.COLLECTION.TRANSACTION}t1`, {transactionID: 't1', reportID: 'r1', amount: 100, currency: 'USD', created: '2024-01-01', merchant: 'Test Merchant'});
            await Onyx.set(`${ONYXKEYS.COLLECTION.TRANSACTION_VIOLATIONS}t1`, [{type: CONST.VIOLATION_TYPES.VIOLATION, name: CONST.VIOLATIONS.MISSING_CATEGORY}]);
        });
        await waitForBatchedUpdatesWithAct();

        const {result} = renderHook(() => useReviewFlaggedExpenses());
        await waitForBatchedUpdatesWithAct();
        expect(result.current.length).toBe(0);

        // When the report lands later, with no new write to the expense or its violation
        await act(async () => {
            await Onyx.set(
                `${ONYXKEYS.COLLECTION.REPORT}r1`,
                createMockReport({
                    reportID: 'r1',
                    type: CONST.REPORT.TYPE.EXPENSE,
                    ownerAccountID: ACCOUNT_ID,
                    stateNum: CONST.REPORT.STATE_NUM.OPEN,
                    statusNum: CONST.REPORT.STATUS_NUM.OPEN,
                }),
            );
        });
        await waitForBatchedUpdatesWithAct();

        // Then the transaction and violation selectors pick the expense up against the new report and the expense is listed
        expect(result.current.length).toBe(1);
    });

    it('skips the scan and returns nothing while the Home tab is blurred before any focused scan', async () => {
        await act(async () => {
            await seedFlaggedExpenses({transactionID: 't1', reportID: 'r1'});
        });
        await waitForBatchedUpdatesWithAct();

        mockIsFocused = false;
        const {result} = renderHook(() => useReviewFlaggedExpenses());
        await waitForBatchedUpdatesWithAct();

        expect(result.current.length).toBe(0);
    });

    it('retains the last focused list after the Home tab is blurred', async () => {
        await act(async () => {
            await seedFlaggedExpenses({transactionID: 't1', reportID: 'r1'}, {transactionID: 't2', reportID: 'r2'});
        });
        await waitForBatchedUpdatesWithAct();

        const {result, rerender} = renderHook(() => useReviewFlaggedExpenses());
        await waitForBatchedUpdatesWithAct();
        expect(result.current.length).toBe(2);

        // Blurring keeps the last computed list instead of flashing back to empty.
        mockIsFocused = false;
        rerender({});
        await waitForBatchedUpdatesWithAct();
        expect(result.current.length).toBe(2);
    });

    it('ignores changes while blurred and recomputes once the Home tab is refocused', async () => {
        await act(async () => {
            await seedFlaggedExpenses({transactionID: 't1', reportID: 'r1'});
        });
        await waitForBatchedUpdatesWithAct();

        const {result, rerender} = renderHook(() => useReviewFlaggedExpenses());
        await waitForBatchedUpdatesWithAct();
        expect(result.current.length).toBe(1);

        // A new flagged expense arrives while blurred: the scan is skipped, so the list stays cached.
        mockIsFocused = false;
        rerender({});
        await act(async () => {
            await seedFlaggedExpenses({transactionID: 't2', reportID: 'r2'});
        });
        await waitForBatchedUpdatesWithAct();
        expect(result.current.length).toBe(1);

        // Refocusing re-runs the scan and the list catches up.
        mockIsFocused = true;
        rerender({});
        await waitForBatchedUpdatesWithAct();
        expect(result.current.length).toBe(2);
    });

    /**
     * Regression guard: eligibility depends on forwarding history, but the hook doesn't subscribe to every
     * flagged report's full action history. A forward that lands via REPORT_ACTIONS alone (e.g. it hydrates
     * after REPORT on startup), with no accompanying report write, must still clear the row.
     */
    it('drops the expense once a forward lands, even when only REPORT_ACTIONS changes and the report itself does not', async () => {
        await act(async () => {
            await Onyx.set(`${ONYXKEYS.COLLECTION.POLICY}policyA`, {
                id: 'policyA',
                type: CONST.POLICY.TYPE.TEAM,
                autoReporting: true,
                autoReportingFrequency: CONST.POLICY.AUTO_REPORTING_FREQUENCIES.INSTANT,
            });
            await Onyx.set(
                `${ONYXKEYS.COLLECTION.REPORT}r1`,
                createMockReport({
                    reportID: 'r1',
                    type: CONST.REPORT.TYPE.EXPENSE,
                    ownerAccountID: ACCOUNT_ID,
                    policyID: 'policyA',
                    stateNum: CONST.REPORT.STATE_NUM.SUBMITTED,
                    statusNum: CONST.REPORT.STATUS_NUM.SUBMITTED,
                }),
            );
            await Onyx.set(`${ONYXKEYS.COLLECTION.TRANSACTION}t1`, {transactionID: 't1', reportID: 'r1', amount: 100, currency: 'USD', created: '2024-01-01', merchant: 'Test Merchant'});
            await Onyx.set(`${ONYXKEYS.COLLECTION.TRANSACTION_VIOLATIONS}t1`, [{type: CONST.VIOLATION_TYPES.VIOLATION, name: CONST.VIOLATIONS.MISSING_CATEGORY}]);
        });
        await waitForBatchedUpdatesWithAct();

        const {result} = renderHook(() => useReviewFlaggedExpenses());
        await waitForBatchedUpdatesWithAct();
        expect(result.current.length).toBe(1);

        // The forward lands on its own; r1 itself is never written again.
        await act(async () => {
            await Onyx.set(`${ONYXKEYS.COLLECTION.REPORT_ACTIONS}r1`, {
                submitted: {reportActionID: 'submitted', actionName: CONST.REPORT.ACTIONS.TYPE.SUBMITTED, created: '2024-01-01 00:00:00.000'},
                forwarded: {reportActionID: 'forwarded', actionName: CONST.REPORT.ACTIONS.TYPE.FORWARDED, created: '2024-01-02 00:00:00.000'},
            });
        });
        await waitForBatchedUpdatesWithAct();

        expect(result.current.length).toBe(0);
    });

    it('follows a flagged expense that moves to another report', async () => {
        // Given a flagged expense on r1
        await act(async () => {
            await seedFlaggedExpenses({transactionID: 't1', reportID: 'r1'});
        });
        await waitForBatchedUpdatesWithAct();

        const {result} = renderHook(() => useReviewFlaggedExpenses());
        await waitForBatchedUpdatesWithAct();
        expect(result.current).toEqual([{transactionID: 't1', reportID: 'r1'}]);

        // When the expense moves to another of the user's open reports, staying first in the list
        await act(async () => {
            await Onyx.set(
                `${ONYXKEYS.COLLECTION.REPORT}r2`,
                createMockReport({
                    reportID: 'r2',
                    type: CONST.REPORT.TYPE.EXPENSE,
                    ownerAccountID: ACCOUNT_ID,
                    stateNum: CONST.REPORT.STATE_NUM.OPEN,
                    statusNum: CONST.REPORT.STATUS_NUM.OPEN,
                }),
            );
            await Onyx.merge(`${ONYXKEYS.COLLECTION.TRANSACTION}t1`, {reportID: 'r2'});
        });
        await waitForBatchedUpdatesWithAct();

        // Then the hook hands out the new report, so the fix card shows and opens the right one
        expect(result.current).toEqual([{transactionID: 't1', reportID: 'r2'}]);
    });
});
