import {act, fireEvent, render, screen} from '@testing-library/react-native';

import {useAppLoadSkeletonVisibility} from '@hooks/useInFlightRequests';
import useResponsiveLayout from '@hooks/useResponsiveLayout';
import useTodoCounts from '@hooks/useTodoCounts';

import {WRITE_COMMANDS} from '@libs/API/types';
import Navigation from '@libs/Navigation/Navigation';
import type * as NetworkStateModule from '@libs/NetworkState';

import ForYouSection from '@pages/home/ForYouSection';
import useTimeSensitiveItems from '@pages/home/TimeSensitiveSection/useTimeSensitiveItems';

import CONST from '@src/CONST';
import ONYXKEYS from '@src/ONYXKEYS';
import ROUTES from '@src/ROUTES';
import type {AnyRequest, Domain, TransactionViolations} from '@src/types/onyx';

import type * as ReactNavigation from '@react-navigation/native';

import React from 'react';
import Onyx from 'react-native-onyx';

import getOnyxValue from '../utils/getOnyxValue';
import {createMockReport} from '../utils/ReportTestUtils';
import waitForBatchedUpdatesWithAct from '../utils/waitForBatchedUpdatesWithAct';

let mockIsOffline = false;

jest.mock('@libs/Navigation/Navigation', () => ({
    navigate: jest.fn(),
    getActiveRouteWithoutParams: jest.fn(() => ''),
    isNavigationReady: jest.fn(() => Promise.resolve()),
}));

jest.mock('@hooks/useResponsiveLayout', () => jest.fn());

jest.mock('@hooks/useTodoCounts', () => jest.fn());

// `useNetwork` reads this through `useSyncExternalStore` without a notification, so set it before the render
// under test rather than after.
jest.mock('@libs/NetworkState', () => ({
    ...jest.requireActual<typeof NetworkStateModule>('@libs/NetworkState'),
    getIsOffline: () => mockIsOffline,
}));

jest.mock('@pages/home/ForYouSection/ForYouSkeleton', () => () => {
    const ReactModule = jest.requireActual<typeof React>('react');
    return ReactModule.createElement('View', {testID: 'for-you-skeleton'});
});

// Stubbed, but the stub forwards `isCopyLoading` so these tests can tell whether the date, greeting and placeholder
// are behind skeleton bars. What the bars actually look like is exercised in ConciergePromptBoxTest.
jest.mock('@pages/home/ForYouSection/ConciergePromptBox', () => ({isCopyLoading}: {isCopyLoading: boolean}) => {
    const ReactModule = jest.requireActual<typeof React>('react');
    return ReactModule.createElement('View', {testID: 'concierge-prompt-box'}, isCopyLoading ? ReactModule.createElement('View', {testID: 'concierge-copy-skeleton'}) : null);
});

jest.mock('@pages/home/TimeSensitiveSection/useTimeSensitiveItems', () => jest.fn(() => []));

// ForYouSection calls useIsFocused() to freeze useTodoCounts when unfocused; this test renders it outside a
// NavigationContainer, so stub the focus hook (useTodoCounts is mocked, so the focus value itself is irrelevant).
jest.mock('@react-navigation/native', () => {
    const actualNavigation: typeof ReactNavigation = jest.requireActual('@react-navigation/native');

    return {
        ...actualNavigation,
        useIsFocused: jest.fn(() => true),
        useFocusEffect: jest.fn(),
    };
});

jest.mock('@hooks/useNavigateToTransactionThread', () => jest.fn(() => jest.fn()));

// A deck's cards render report and expense previews, which need far more data than these tests seed. The tests
// cover which cards For You deals into which deck and how the decks come and go, so each deck renders the keys of
// its cards instead. A celebrating deck renders text that finishes the celebration when pressed, standing in for
// its timer.
const CELEBRATION_TEXT = 'celebrating';
type MockTodoDeckProps = {deckKey: string; cards: Array<{key: string}>; isCelebrating: boolean; onCelebrationFinish: (deckKey: string) => void};
jest.mock('@pages/home/ForYouSection/TodoDecks/TodoDeck', () => {
    const ReactModule = jest.requireActual<typeof React>('react');
    return ({deckKey, cards, isCelebrating, onCelebrationFinish}: MockTodoDeckProps) =>
        cards.length === 0 && isCelebrating
            ? ReactModule.createElement('Text', {testID: `todoDeck-${deckKey}`, onPress: () => onCelebrationFinish(deckKey)}, 'celebrating')
            : ReactModule.createElement('Text', {testID: `todoDeck-${deckKey}`}, cards.map((card) => card.key).join(','));
});

// useReviewFlaggedExpenses runs the flagged-expense scan only while the screen is focused. The test harness has
// no real navigation state, so mock useIsFocused with a toggleable flag: default focused so the review row
// renders, flip it to exercise the blurred path (scan skipped, last count retained).
let mockIsFocused = true;
jest.mock('@react-navigation/native', () => {
    const actualNav = jest.requireActual<typeof ReactNavigation>('@react-navigation/native');
    return {
        ...actualNav,
        useIsFocused: () => mockIsFocused,
        useFocusEffect: jest.fn(),
    };
});

jest.mock('@hooks/useLocalize', () =>
    jest.fn(() => ({
        translate: jest.fn((key: string, params?: Record<string, unknown>) => {
            if (key === 'homePage.forYouSection.begin') {
                return 'Begin';
            }
            return params ? `${key}:${JSON.stringify(params)}` : key;
        }),
        numberFormat: jest.fn((num: number) => num.toString()),
        localeCompare: jest.fn((a: string, b: string) => a.localeCompare(b)),
    })),
);

jest.mock('@hooks/useThemeStyles', () =>
    jest.fn(
        () =>
            new Proxy(
                {},
                {
                    get: () => jest.fn(() => ({})),
                },
            ),
    ),
);

jest.mock('@hooks/useTheme', () => jest.fn(() => ({})));

const USER_SHIELD_ASSET = {testID: 'user-shield-icon'};

// Onyx's key for a domain's pending adminship requesters. Referenced through a variable (rather than a literal
// property name) so the snake_case key doesn't trip the naming-convention lint rule on these object literals.
const DOMAIN_ADMIN_REQUESTERS_KEY = 'domain_adminRequesters' as const;

jest.mock('@hooks/useLazyAsset', () => ({
    useMemoizedLazyExpensifyIcons: jest.fn(() => ({
        UserShield: USER_SHIELD_ASSET,
    })),
    useMemoizedLazyIllustrations: jest.fn(() => ({
        ThumbsUpStars: null,
        Fireworks: null,
    })),
}));

jest.mock('react-native-reanimated', () => {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return
    return require('react-native-reanimated/mock');
});

const mockNavigate = jest.mocked(Navigation.navigate);
const mockUseResponsiveLayout = jest.mocked(useResponsiveLayout);
const mockUseTodoCounts = jest.mocked(useTodoCounts);
const mockUseTimeSensitiveItems = jest.mocked(useTimeSensitiveItems);

const ACCOUNT_ID = 12345;

// The cutoff splits "new" (on/after) from "old" (before) users.
const NEW_USER_TRIAL_START = '2099-01-01';
const OLD_USER_TRIAL_START = '2000-01-01';

const TODO_DECK_TEST_ID_PATTERN = /^todoDeck-/;

function getDeckTestID(deckKey: string) {
    return `todoDeck-${deckKey}`;
}

type TodoReport = {reportID: string};
type TodoFixture = {
    reportsToSubmit: TodoReport[];
    reportsToApprove: TodoReport[];
    reportsToPay: TodoReport[];
    reportsToExport: TodoReport[];
};

const BASE_TODOS: TodoFixture = {
    reportsToSubmit: [],
    reportsToApprove: [],
    reportsToPay: [],
    reportsToExport: [],
};

/**
 * Seeds the Onyx collections the ForYouSection hook scans so that each provided transaction surfaces as a
 * flagged expense: an OPEN expense report owned by the current user, a transaction on it, and a
 * reviewable (MISSING_CATEGORY) violation. Mirrors the data shape exercised in FlaggedExpensesTest.
 */
async function seedFlaggedExpenses(...expenses: Array<{transactionID: string; reportID: string}>) {
    const violations: TransactionViolations = [{type: CONST.VIOLATION_TYPES.VIOLATION, name: CONST.VIOLATIONS.MISSING_CATEGORY}];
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
            Onyx.set(`${ONYXKEYS.COLLECTION.TRANSACTION_VIOLATIONS}${transactionID}`, violations),
        ]),
    );
}
/**
 * Seeds a domain where ACCOUNT_ID is an admin, along with a set of pending domain_adminRequesters entries.
 */
async function seedDomainAdmin(domainAccountID: number, requesterAccountIDs: number[]) {
    const domain: Domain = {
        validated: true,
        accountID: domainAccountID,
        email: `domain${domainAccountID}@example.com`,
        // eslint-disable-next-line @typescript-eslint/naming-convention
        domain_defaultSecurityGroupID: '',
        [DOMAIN_ADMIN_REQUESTERS_KEY]: Object.fromEntries(requesterAccountIDs.map((requesterAccountID) => [requesterAccountID, 'read' as const])),
    };
    Reflect.set(domain, `${CONST.DOMAIN.EXPENSIFY_ADMIN_ACCESS_PREFIX}1`, ACCOUNT_ID);
    await Onyx.set(`${ONYXKEYS.COLLECTION.DOMAIN}${domainAccountID}`, domain);
}

// Drive the component by controlling the mocked hook's return value from the report-bucket fixtures.
function setTodoCounts(todos: TodoFixture) {
    const reportIDs = (reports: TodoReport[]) => reports.map((report) => report.reportID);
    mockUseTodoCounts.mockReturnValue({
        counts: {
            [CONST.SEARCH.SEARCH_KEYS.SUBMIT]: todos.reportsToSubmit.length,
            [CONST.SEARCH.SEARCH_KEYS.APPROVE]: todos.reportsToApprove.length,
            [CONST.SEARCH.SEARCH_KEYS.PAY]: todos.reportsToPay.length,
            [CONST.SEARCH.SEARCH_KEYS.EXPORT]: todos.reportsToExport.length,
        },
        reportIDs: {
            [CONST.SEARCH.SEARCH_KEYS.SUBMIT]: reportIDs(todos.reportsToSubmit),
            [CONST.SEARCH.SEARCH_KEYS.APPROVE]: reportIDs(todos.reportsToApprove),
            [CONST.SEARCH.SEARCH_KEYS.PAY]: reportIDs(todos.reportsToPay),
            [CONST.SEARCH.SEARCH_KEYS.EXPORT]: reportIDs(todos.reportsToExport),
        },
    });
}

// ConciergePromptBox is mocked, so these props are inert here. They only satisfy ForYouSection's required prop types.
const conciergeMenuProps = {isConciergeMenuVisible: false, setIsConciergeMenuVisible: () => {}};

// ForYouSection takes the app load gate as a prop, so the harness reads it the way HomePage does. That keeps the
// cases below driving the gate through Onyx.
function ForYouSectionHarness() {
    const isInitialLoad = useAppLoadSkeletonVisibility();

    return (
        <ForYouSection
            isInitialLoad={isInitialLoad}
            {...conciergeMenuProps}
        />
    );
}

function renderForYouSection() {
    return render(<ForYouSectionHarness />);
}

function pressFirstBeginButton() {
    const [firstButton] = screen.getAllByText('Begin');
    fireEvent.press(firstButton);
}

const buildRequest = (command: AnyRequest['command'], extra: Partial<AnyRequest> = {}): AnyRequest => ({
    command,
    data: {},
    ...extra,
});

async function setAppLoadState({hasLoadedApp, isLoadingApp, requests = []}: {hasLoadedApp: boolean; isLoadingApp: boolean; requests?: AnyRequest[]}) {
    await act(async () => {
        await Onyx.multiSet({
            [ONYXKEYS.HAS_LOADED_APP]: hasLoadedApp,
            [ONYXKEYS.IS_LOADING_APP]: isLoadingApp,
            [ONYXKEYS.PERSISTED_REQUESTS]: requests,
            [ONYXKEYS.PERSISTED_ONGOING_REQUESTS]: null,
            [ONYXKEYS.NVP_ONBOARDING]: {hasCompletedGuidedSetupFlow: true},
        });
    });
    await waitForBatchedUpdatesWithAct();
}

describe('ForYouSection', () => {
    beforeAll(() => {
        Onyx.init({keys: ONYXKEYS});
    });

    beforeEach(async () => {
        mockIsOffline = false;
        mockIsFocused = true;
        mockUseResponsiveLayout.mockReturnValue({
            shouldUseNarrowLayout: false,
            isSmallScreenWidth: false,
            isInNarrowPaneModal: false,
            isExtraSmallScreenHeight: false,
            isMediumScreenWidth: false,
            isLargeScreenWidth: true,
            isExtraLargeScreenWidth: false,
            isExtraSmallScreenWidth: false,
            isSmallScreen: false,
            onboardingIsMediumOrLargerScreenWidth: true,
            isInLandscapeMode: false,
        });

        setTodoCounts(BASE_TODOS);
        mockUseTimeSensitiveItems.mockReturnValue([]);

        await act(async () => {
            await Onyx.multiSet({
                [ONYXKEYS.SESSION]: {accountID: ACCOUNT_ID, email: 'test@example.com'},
                [ONYXKEYS.IS_LOADING_APP]: false,
            });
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

    describe('app load gate', () => {
        it('shows the skeleton during a cold OpenApp load', async () => {
            await setAppLoadState({
                hasLoadedApp: false,
                isLoadingApp: false,
                requests: [buildRequest(WRITE_COMMANDS.OPEN_APP)],
            });

            renderForYouSection();
            await waitForBatchedUpdatesWithAct();

            expect(screen.getByTestId('for-you-skeleton')).toBeOnTheScreen();
        });

        it('uses IS_LOADING_APP as a cold restart recovery fallback after HAS_LOADED_APP hydrates false', async () => {
            await setAppLoadState({
                hasLoadedApp: false,
                isLoadingApp: true,
            });

            renderForYouSection();
            await waitForBatchedUpdatesWithAct();

            expect(screen.getByTestId('for-you-skeleton')).toBeOnTheScreen();
        });

        it('does not show the skeleton after loading settles without an OpenApp request', async () => {
            await setAppLoadState({
                hasLoadedApp: false,
                isLoadingApp: false,
            });

            renderForYouSection();
            await waitForBatchedUpdatesWithAct();

            expect(screen.queryByTestId('for-you-skeleton')).not.toBeOnTheScreen();
        });

        it('does not show the skeleton on a cached start with a stranded loading flag', async () => {
            await setAppLoadState({
                hasLoadedApp: true,
                isLoadingApp: true,
            });

            renderForYouSection();
            await waitForBatchedUpdatesWithAct();

            expect(screen.queryByTestId('for-you-skeleton')).not.toBeOnTheScreen();
        });

        it('does not show the skeleton for a warm ReconnectApp', async () => {
            await setAppLoadState({
                hasLoadedApp: true,
                isLoadingApp: true,
                requests: [buildRequest(WRITE_COMMANDS.RECONNECT_APP)],
            });

            renderForYouSection();
            await waitForBatchedUpdatesWithAct();

            expect(screen.queryByTestId('for-you-skeleton')).not.toBeOnTheScreen();
        });

        it('does not show the skeleton for an account switch after the app has loaded', async () => {
            await setAppLoadState({
                hasLoadedApp: true,
                isLoadingApp: true,
                requests: [buildRequest(WRITE_COMMANDS.OPEN_APP)],
            });

            renderForYouSection();
            await waitForBatchedUpdatesWithAct();

            expect(screen.queryByTestId('for-you-skeleton')).not.toBeOnTheScreen();
        });

        it('ignores IS_LOADING_REPORT_DATA while the app is unloaded', async () => {
            await setAppLoadState({
                hasLoadedApp: false,
                isLoadingApp: false,
            });

            renderForYouSection();
            await waitForBatchedUpdatesWithAct();

            await act(async () => {
                await Onyx.set(ONYXKEYS.IS_LOADING_REPORT_DATA, true);
            });
            await waitForBatchedUpdatesWithAct();

            expect(screen.queryByTestId('for-you-skeleton')).not.toBeOnTheScreen();
        });

        it('drops both skeletons for an OpenApp initiated offline', async () => {
            mockIsOffline = true;
            await setAppLoadState({
                hasLoadedApp: false,
                isLoadingApp: false,
                requests: [buildRequest(WRITE_COMMANDS.OPEN_APP, {initiatedOffline: true})],
            });

            renderForYouSection();
            await waitForBatchedUpdatesWithAct();

            expect(screen.queryByTestId('for-you-skeleton')).not.toBeOnTheScreen();
            expect(screen.queryByTestId('concierge-copy-skeleton')).not.toBeOnTheScreen();
        });

        it('drops both skeletons on an offline restart with a stranded loading flag and no request', async () => {
            mockIsOffline = true;
            await setAppLoadState({
                hasLoadedApp: false,
                isLoadingApp: true,
            });

            renderForYouSection();
            await waitForBatchedUpdatesWithAct();

            expect(screen.queryByTestId('for-you-skeleton')).not.toBeOnTheScreen();
            expect(screen.queryByTestId('concierge-copy-skeleton')).not.toBeOnTheScreen();
        });

        it('keeps both skeletons while an OpenApp queued online is pending', async () => {
            mockIsOffline = true;
            await setAppLoadState({
                hasLoadedApp: false,
                isLoadingApp: false,
                requests: [buildRequest(WRITE_COMMANDS.OPEN_APP)],
            });

            renderForYouSection();
            await waitForBatchedUpdatesWithAct();

            expect(screen.getByTestId('for-you-skeleton')).toBeOnTheScreen();
            expect(screen.getByTestId('concierge-copy-skeleton')).toBeOnTheScreen();
        });
    });

    describe('EmptyState', () => {
        it('renders EmptyState when there are no todos', async () => {
            // Given an old user with nothing to do
            await act(async () => {
                setTodoCounts(BASE_TODOS);
                await Onyx.set(ONYXKEYS.NVP_FIRST_DAY_FREE_TRIAL, OLD_USER_TRIAL_START);
            });
            await waitForBatchedUpdatesWithAct();

            // When the section renders
            renderForYouSection();
            await waitForBatchedUpdatesWithAct();

            // Then no deck shows and the empty state takes their place
            expect(screen.queryByTestId(TODO_DECK_TEST_ID_PATTERN)).not.toBeOnTheScreen();
            expect(screen.getByTestId('forYouEmptyState')).toBeOnTheScreen();
        });
    });

    describe('new-vs-old user visibility', () => {
        it('renders nothing for a new user with no todos', async () => {
            await act(async () => {
                setTodoCounts(BASE_TODOS);
                await Onyx.set(ONYXKEYS.NVP_FIRST_DAY_FREE_TRIAL, NEW_USER_TRIAL_START);
            });
            await waitForBatchedUpdatesWithAct();

            renderForYouSection();
            await waitForBatchedUpdatesWithAct();

            expect(screen.queryByText('homePage.toDos')).not.toBeOnTheScreen();
            expect(screen.queryByTestId('forYouEmptyState')).not.toBeOnTheScreen();
            expect(screen.queryByTestId(TODO_DECK_TEST_ID_PATTERN)).not.toBeOnTheScreen();
        });

        it('renders the empty state for an old user with no todos', async () => {
            await act(async () => {
                setTodoCounts(BASE_TODOS);
                await Onyx.set(ONYXKEYS.NVP_FIRST_DAY_FREE_TRIAL, OLD_USER_TRIAL_START);
            });
            await waitForBatchedUpdatesWithAct();

            renderForYouSection();
            await waitForBatchedUpdatesWithAct();

            expect(screen.getByTestId('forYouEmptyState')).toBeOnTheScreen();
        });

        it('renders the to-do decks for a new user who has todos', async () => {
            // Given a new user with one report to submit
            await act(async () => {
                setTodoCounts({
                    ...BASE_TODOS,
                    reportsToSubmit: [{reportID: '1'}],
                });
                await Onyx.set(ONYXKEYS.NVP_FIRST_DAY_FREE_TRIAL, NEW_USER_TRIAL_START);
            });
            await waitForBatchedUpdatesWithAct();

            // When the section renders
            renderForYouSection();
            await waitForBatchedUpdatesWithAct();

            // Then the submit deck holds that report's card
            expect(screen.getByTestId(getDeckTestID(CONST.SEARCH.SEARCH_KEYS.SUBMIT))).toHaveTextContent(`${CONST.SEARCH.SEARCH_KEYS.SUBMIT}_1`);
        });

        it('keeps the section visible for a new user after to-dos clear once a to-do has been seen', async () => {
            // Given a new user with one report to submit, which marks a to-do as seen
            await act(async () => {
                setTodoCounts({
                    ...BASE_TODOS,
                    reportsToSubmit: [{reportID: '1'}],
                });
                await Onyx.set(ONYXKEYS.NVP_FIRST_DAY_FREE_TRIAL, NEW_USER_TRIAL_START);
            });
            await waitForBatchedUpdatesWithAct();

            const {rerender} = renderForYouSection();
            await waitForBatchedUpdatesWithAct();
            expect(screen.getByTestId(getDeckTestID(CONST.SEARCH.SEARCH_KEYS.SUBMIT))).toBeOnTheScreen();

            // When the report is submitted and its deck finishes celebrating
            setTodoCounts(BASE_TODOS);
            rerender(<ForYouSectionHarness />);
            await waitForBatchedUpdatesWithAct();
            fireEvent.press(screen.getByText(CELEBRATION_TEXT));
            await waitForBatchedUpdatesWithAct();

            // Then the section stays, now showing the empty state
            expect(screen.getByTestId('forYouEmptyState')).toBeOnTheScreen();
            expect(screen.queryByTestId(TODO_DECK_TEST_ID_PATTERN)).not.toBeOnTheScreen();
        });

        it('renders nothing for a user still going through onboarding before the trial date arrives', async () => {
            await act(async () => {
                // No NVP_FIRST_DAY_FREE_TRIAL yet (the NVP arrives later during onboarding).
                setTodoCounts(BASE_TODOS);
                await Onyx.set(ONYXKEYS.NVP_ONBOARDING, {hasCompletedGuidedSetupFlow: false});
            });
            await waitForBatchedUpdatesWithAct();

            renderForYouSection();
            await waitForBatchedUpdatesWithAct();

            expect(screen.queryByTestId('forYouEmptyState')).not.toBeOnTheScreen();
            expect(screen.queryByTestId(TODO_DECK_TEST_ID_PATTERN)).not.toBeOnTheScreen();
        });

        it('still shows the skeleton during the initial load for a new user', async () => {
            await act(async () => {
                await Onyx.set(ONYXKEYS.NVP_FIRST_DAY_FREE_TRIAL, NEW_USER_TRIAL_START);
                await Onyx.set(ONYXKEYS.NVP_ONBOARDING, {hasCompletedGuidedSetupFlow: true});
                await Onyx.set(ONYXKEYS.IS_LOADING_APP, true);
                await Onyx.set(ONYXKEYS.PERSISTED_REQUESTS, [buildRequest(WRITE_COMMANDS.OPEN_APP)]);
            });
            await waitForBatchedUpdatesWithAct();

            renderForYouSection();
            await waitForBatchedUpdatesWithAct();

            expect(screen.getByTestId('concierge-prompt-box')).toBeOnTheScreen();
            expect(screen.getByTestId('for-you-skeleton')).toBeOnTheScreen();
            expect(screen.queryByText('homePage.toDos')).not.toBeOnTheScreen();
        });

        it('shows the skeleton during the initial load before the onboarding NVP arrives', async () => {
            await act(async () => {
                await Onyx.set(ONYXKEYS.NVP_FIRST_DAY_FREE_TRIAL, NEW_USER_TRIAL_START);
                await Onyx.set(ONYXKEYS.NVP_ONBOARDING, null);
                await Onyx.set(ONYXKEYS.IS_LOADING_APP, true);
                await Onyx.set(ONYXKEYS.PERSISTED_REQUESTS, [buildRequest(WRITE_COMMANDS.OPEN_APP)]);
            });
            await waitForBatchedUpdatesWithAct();

            renderForYouSection();
            await waitForBatchedUpdatesWithAct();

            expect(screen.getByTestId('for-you-skeleton')).toBeOnTheScreen();
        });

        it('drops the skeleton once the onboarding NVP reports the user is still onboarding', async () => {
            await act(async () => {
                await Onyx.set(ONYXKEYS.NVP_FIRST_DAY_FREE_TRIAL, NEW_USER_TRIAL_START);
                await Onyx.set(ONYXKEYS.NVP_ONBOARDING, {hasCompletedGuidedSetupFlow: false});
                await Onyx.set(ONYXKEYS.IS_LOADING_APP, true);
                await Onyx.set(ONYXKEYS.PERSISTED_REQUESTS, [buildRequest(WRITE_COMMANDS.OPEN_APP)]);
            });
            await waitForBatchedUpdatesWithAct();

            renderForYouSection();
            await waitForBatchedUpdatesWithAct();

            expect(screen.queryByTestId('for-you-skeleton')).not.toBeOnTheScreen();
            expect(screen.getByTestId('concierge-prompt-box')).toBeOnTheScreen();
        });
    });

    describe('fix deck', () => {
        it('is not rendered when there are no flagged expenses', async () => {
            // Given a report to submit and no flagged expense
            await act(async () => {
                setTodoCounts({
                    ...BASE_TODOS,
                    reportsToSubmit: [{reportID: '1'}],
                });
            });
            await waitForBatchedUpdatesWithAct();

            // When the section renders
            renderForYouSection();
            await waitForBatchedUpdatesWithAct();

            // Then only the submit deck shows
            expect(screen.queryByTestId(getDeckTestID(CONST.HOME.TODO_FIX_DECK))).not.toBeOnTheScreen();
            expect(screen.getByTestId(getDeckTestID(CONST.SEARCH.SEARCH_KEYS.SUBMIT))).toBeOnTheScreen();
        });

        it('holds one card per flagged expense', async () => {
            // Given two flagged expenses
            await act(async () => {
                setTodoCounts(BASE_TODOS);
                await seedFlaggedExpenses({transactionID: 't1', reportID: 'r1'}, {transactionID: 't2', reportID: 'r2'});
            });
            await waitForBatchedUpdatesWithAct();

            // When the section renders
            renderForYouSection();
            await waitForBatchedUpdatesWithAct();

            // Then each expense gets its own card, so the user can fix them one at a time
            expect(screen.getByTestId(getDeckTestID(CONST.HOME.TODO_FIX_DECK))).toHaveTextContent(`${CONST.HOME.TODO_FIX_DECK}_t1,${CONST.HOME.TODO_FIX_DECK}_t2`);
        });

        it('renders the fix deck above the submit, approve, pay and export decks', async () => {
            // Given a to-do in every bucket
            await act(async () => {
                setTodoCounts({
                    ...BASE_TODOS,
                    reportsToSubmit: [{reportID: 's1'}],
                    reportsToApprove: [{reportID: 'a1'}],
                    reportsToPay: [{reportID: 'p1'}],
                    reportsToExport: [{reportID: 'e1'}],
                });
                await seedFlaggedExpenses({transactionID: 't1', reportID: 'r1'});
            });
            await waitForBatchedUpdatesWithAct();

            // When the section renders
            renderForYouSection();
            await waitForBatchedUpdatesWithAct();

            // Then the decks keep the order the To-dos rows had
            const deckKeysInOrder = [
                CONST.HOME.TODO_FIX_DECK,
                CONST.SEARCH.SEARCH_KEYS.SUBMIT,
                CONST.SEARCH.SEARCH_KEYS.APPROVE,
                CONST.SEARCH.SEARCH_KEYS.PAY,
                CONST.SEARCH.SEARCH_KEYS.EXPORT,
            ];
            expect(screen.getAllByTestId(TODO_DECK_TEST_ID_PATTERN)).toEqual(deckKeysInOrder.map((deckKey) => screen.getByTestId(getDeckTestID(deckKey))));
        });

        it('does not surface flagged expenses while the Home tab is blurred (scan skipped)', async () => {
            // Given a flagged expense and a blurred Home tab
            mockIsFocused = false;
            await act(async () => {
                setTodoCounts(BASE_TODOS);
                await seedFlaggedExpenses({transactionID: 't1', reportID: 'r1'});
            });
            await waitForBatchedUpdatesWithAct();

            // When the section renders
            renderForYouSection();
            await waitForBatchedUpdatesWithAct();

            // Then the scan is skipped and no fix deck shows
            expect(screen.queryByTestId(getDeckTestID(CONST.HOME.TODO_FIX_DECK))).not.toBeOnTheScreen();
        });

        it('keeps the last flagged cards after the Home tab is blurred (no flash to empty)', async () => {
            // Given a fix deck rendered while Home is focused
            await act(async () => {
                setTodoCounts(BASE_TODOS);
                await seedFlaggedExpenses({transactionID: 't1', reportID: 'r1'});
            });
            await waitForBatchedUpdatesWithAct();

            const {rerender} = renderForYouSection();
            await waitForBatchedUpdatesWithAct();
            expect(screen.getByTestId(getDeckTestID(CONST.HOME.TODO_FIX_DECK))).toHaveTextContent(`${CONST.HOME.TODO_FIX_DECK}_t1`);

            // When the Home tab is blurred
            mockIsFocused = false;
            rerender(<ForYouSectionHarness />);
            await waitForBatchedUpdatesWithAct();

            // Then the hook keeps its last list, so the deck doesn't flash away and celebrate
            expect(screen.getByTestId(getDeckTestID(CONST.HOME.TODO_FIX_DECK))).toHaveTextContent(`${CONST.HOME.TODO_FIX_DECK}_t1`);
        });

        it('is not rendered when a violated transaction is not on a current-user OPEN expense report', async () => {
            // Given a violation on an expense in a submitted report
            await act(async () => {
                setTodoCounts(BASE_TODOS);
                await Onyx.set(
                    `${ONYXKEYS.COLLECTION.REPORT}r1`,
                    createMockReport({
                        reportID: 'r1',
                        type: CONST.REPORT.TYPE.EXPENSE,
                        ownerAccountID: ACCOUNT_ID,
                        stateNum: CONST.REPORT.STATE_NUM.SUBMITTED,
                        statusNum: CONST.REPORT.STATUS_NUM.SUBMITTED,
                    }),
                );
                await Onyx.set(`${ONYXKEYS.COLLECTION.TRANSACTION}t1`, {transactionID: 't1', reportID: 'r1'});
                await Onyx.set(`${ONYXKEYS.COLLECTION.TRANSACTION_VIOLATIONS}t1`, [{type: CONST.VIOLATION_TYPES.VIOLATION, name: CONST.VIOLATIONS.MISSING_CATEGORY}]);
            });
            await waitForBatchedUpdatesWithAct();

            // When the section renders
            renderForYouSection();
            await waitForBatchedUpdatesWithAct();

            // Then the expense isn't the user's to fix, so no fix deck shows
            expect(screen.queryByTestId(getDeckTestID(CONST.HOME.TODO_FIX_DECK))).not.toBeOnTheScreen();
        });
    });

    describe('skipped cards', () => {
        it('leaves a skipped card out of its deck', async () => {
            // Given two reports to approve, the first of which the user skipped
            await act(async () => {
                setTodoCounts({
                    ...BASE_TODOS,
                    reportsToApprove: [{reportID: '3'}, {reportID: '4'}],
                });
                await Onyx.set(ONYXKEYS.RAM_ONLY_HOME_SKIPPED_TODOS, {[`${CONST.SEARCH.SEARCH_KEYS.APPROVE}_3`]: true});
            });
            await waitForBatchedUpdatesWithAct();

            // When the section renders
            renderForYouSection();
            await waitForBatchedUpdatesWithAct();

            // Then only the other report is left in the approve deck
            expect(screen.getByTestId(getDeckTestID(CONST.SEARCH.SEARCH_KEYS.APPROVE))).toHaveTextContent(`${CONST.SEARCH.SEARCH_KEYS.APPROVE}_4`);
        });

        it('brings skipped cards back from the empty state', async () => {
            // Given an old user who skipped their only report to approve
            await act(async () => {
                setTodoCounts({
                    ...BASE_TODOS,
                    reportsToApprove: [{reportID: '3'}],
                });
                await Onyx.set(ONYXKEYS.NVP_FIRST_DAY_FREE_TRIAL, OLD_USER_TRIAL_START);
                await Onyx.set(ONYXKEYS.RAM_ONLY_HOME_SKIPPED_TODOS, {[`${CONST.SEARCH.SEARCH_KEYS.APPROVE}_3`]: true});
            });
            await waitForBatchedUpdatesWithAct();

            renderForYouSection();
            await waitForBatchedUpdatesWithAct();
            expect(screen.getByTestId('forYouEmptyState')).toBeOnTheScreen();

            // When the user presses "Show skipped items"
            fireEvent.press(screen.getByText('homePage.forYouSection.showSkippedItems'));
            await waitForBatchedUpdatesWithAct();

            // Then the skip list is cleared and the card is back in its deck
            expect(await getOnyxValue(ONYXKEYS.RAM_ONLY_HOME_SKIPPED_TODOS)).toBeUndefined();
            expect(screen.getByTestId(getDeckTestID(CONST.SEARCH.SEARCH_KEYS.APPROVE))).toHaveTextContent(`${CONST.SEARCH.SEARCH_KEYS.APPROVE}_3`);
            expect(screen.queryByTestId('forYouEmptyState')).not.toBeOnTheScreen();
        });

        it('offers skipped cards back even while something else in the card needs the user', async () => {
            // Given a time-sensitive item and a skipped report to approve
            mockUseTimeSensitiveItems.mockReturnValue([<React.Fragment key="timeSensitiveItem" />]);
            await act(async () => {
                setTodoCounts({
                    ...BASE_TODOS,
                    reportsToApprove: [{reportID: '3'}],
                });
                await Onyx.set(ONYXKEYS.RAM_ONLY_HOME_SKIPPED_TODOS, {[`${CONST.SEARCH.SEARCH_KEYS.APPROVE}_3`]: true});
            });
            await waitForBatchedUpdatesWithAct();

            // When the section renders
            renderForYouSection();
            await waitForBatchedUpdatesWithAct();

            // Then the empty state stays away, but the skipped card can still be brought back
            expect(screen.queryByTestId('forYouEmptyState')).not.toBeOnTheScreen();
            expect(screen.getByText('homePage.forYouSection.showSkippedItems')).toBeOnTheScreen();
        });

        it('does not offer skipped cards back when nothing was skipped', async () => {
            // Given an old user with nothing to do and nothing skipped
            await act(async () => {
                setTodoCounts(BASE_TODOS);
                await Onyx.set(ONYXKEYS.NVP_FIRST_DAY_FREE_TRIAL, OLD_USER_TRIAL_START);
            });
            await waitForBatchedUpdatesWithAct();

            // When the section renders
            renderForYouSection();
            await waitForBatchedUpdatesWithAct();

            // Then the empty state has no "Show skipped items" button
            expect(screen.getByTestId('forYouEmptyState')).toBeOnTheScreen();
            expect(screen.queryByText('homePage.forYouSection.showSkippedItems')).not.toBeOnTheScreen();
        });
    });

    describe('deck completion', () => {
        it('celebrates a deck whose last card goes before the empty state shows', async () => {
            // Given an old user with one report to approve
            await act(async () => {
                setTodoCounts({
                    ...BASE_TODOS,
                    reportsToApprove: [{reportID: '3'}],
                });
                await Onyx.set(ONYXKEYS.NVP_FIRST_DAY_FREE_TRIAL, OLD_USER_TRIAL_START);
            });
            await waitForBatchedUpdatesWithAct();

            const {rerender} = renderForYouSection();
            await waitForBatchedUpdatesWithAct();

            // When the report is approved and leaves the approve bucket
            setTodoCounts(BASE_TODOS);
            rerender(<ForYouSectionHarness />);
            await waitForBatchedUpdatesWithAct();

            // Then the deck stays to celebrate, and the empty state waits for it
            expect(screen.getByTestId(getDeckTestID(CONST.SEARCH.SEARCH_KEYS.APPROVE))).toHaveTextContent(CELEBRATION_TEXT);
            expect(screen.queryByTestId('forYouEmptyState')).not.toBeOnTheScreen();

            // When the celebration finishes
            fireEvent.press(screen.getByText(CELEBRATION_TEXT));
            await waitForBatchedUpdatesWithAct();

            // Then the deck goes and the empty state takes its place
            expect(screen.queryByTestId(getDeckTestID(CONST.SEARCH.SEARCH_KEYS.APPROVE))).not.toBeOnTheScreen();
            expect(screen.getByTestId('forYouEmptyState')).toBeOnTheScreen();
        });

        it('does not celebrate decks that were empty on the first render', async () => {
            // Given an old user with nothing to do
            await act(async () => {
                setTodoCounts(BASE_TODOS);
                await Onyx.set(ONYXKEYS.NVP_FIRST_DAY_FREE_TRIAL, OLD_USER_TRIAL_START);
            });
            await waitForBatchedUpdatesWithAct();

            // When the section renders
            renderForYouSection();
            await waitForBatchedUpdatesWithAct();

            // Then nothing celebrates, since no card left while the user watched
            expect(screen.queryByText(CELEBRATION_TEXT)).not.toBeOnTheScreen();
        });
    });

    describe('domain admin requests row', () => {
        it('is not rendered when there are no pending domain admin requests', async () => {
            await act(async () => {
                setTodoCounts(BASE_TODOS);
            });
            await waitForBatchedUpdatesWithAct();

            renderForYouSection();
            await waitForBatchedUpdatesWithAct();

            expect(screen.queryByText(/homePage\.forYouSection\.reviewDomainAdminRequests/)).not.toBeOnTheScreen();
        });

        it('renders with the count-1 string when exactly one request is pending', async () => {
            await act(async () => {
                setTodoCounts(BASE_TODOS);
                await seedDomainAdmin(1, [999]);
            });
            await waitForBatchedUpdatesWithAct();

            renderForYouSection();
            await waitForBatchedUpdatesWithAct();

            expect(screen.getByText('homePage.forYouSection.reviewDomainAdminRequests:{"count":1}')).toBeOnTheScreen();
        });

        it('renders with the count-N string when multiple requests are pending', async () => {
            await act(async () => {
                setTodoCounts(BASE_TODOS);
                await seedDomainAdmin(1, [998, 999]);
            });
            await waitForBatchedUpdatesWithAct();

            renderForYouSection();
            await waitForBatchedUpdatesWithAct();

            expect(screen.getByText('homePage.forYouSection.reviewDomainAdminRequests:{"count":2}')).toBeOnTheScreen();
        });

        it('exposes a Begin CTA and uses the UserShield icon asset', async () => {
            await act(async () => {
                setTodoCounts(BASE_TODOS);
                await seedDomainAdmin(1, [999]);
            });
            await waitForBatchedUpdatesWithAct();

            const {UNSAFE_root: unsafeRoot} = renderForYouSection();
            await waitForBatchedUpdatesWithAct();

            expect(screen.getByText('Begin')).toBeOnTheScreen();

            const matchingNodes = unsafeRoot.findAll((node) => node.props && (node.props as {icon?: unknown}).icon === USER_SHIELD_ASSET);
            expect(matchingNodes.length).toBeGreaterThan(0);
        });

        it('navigates to DOMAIN_ADMINS when only one domain has pending requests', async () => {
            await act(async () => {
                setTodoCounts(BASE_TODOS);
                await seedDomainAdmin(1, [999]);
            });
            await waitForBatchedUpdatesWithAct();

            renderForYouSection();
            await waitForBatchedUpdatesWithAct();

            pressFirstBeginButton();

            expect(mockNavigate).toHaveBeenCalledTimes(1);
            expect(mockNavigate).toHaveBeenCalledWith(ROUTES.DOMAIN_ADMINS.getRoute(1));
        });

        it('navigates to DOMAINS_LIST when multiple domains have pending requests', async () => {
            await act(async () => {
                setTodoCounts(BASE_TODOS);
                await seedDomainAdmin(1, [999]);
                await seedDomainAdmin(2, [998]);
            });
            await waitForBatchedUpdatesWithAct();

            renderForYouSection();
            await waitForBatchedUpdatesWithAct();

            pressFirstBeginButton();

            expect(mockNavigate).toHaveBeenCalledTimes(1);
            expect(mockNavigate).toHaveBeenCalledWith(ROUTES.DOMAINS_LIST.getRoute());
        });

        it('disappears once the last pending request is cleared (set to a tombstone)', async () => {
            await act(async () => {
                setTodoCounts(BASE_TODOS);
                await seedDomainAdmin(1, [999]);
            });
            await waitForBatchedUpdatesWithAct();

            renderForYouSection();
            await waitForBatchedUpdatesWithAct();

            expect(screen.getByText('homePage.forYouSection.reviewDomainAdminRequests:{"count":1}')).toBeOnTheScreen();

            const clearedRequesterAccountID = 999;
            await act(async () => {
                await Onyx.merge(`${ONYXKEYS.COLLECTION.DOMAIN}1`, {[DOMAIN_ADMIN_REQUESTERS_KEY]: {[clearedRequesterAccountID]: null}});
            });
            await waitForBatchedUpdatesWithAct();

            expect(screen.queryByText(/homePage\.forYouSection\.reviewDomainAdminRequests/)).not.toBeOnTheScreen();
        });
    });
});
