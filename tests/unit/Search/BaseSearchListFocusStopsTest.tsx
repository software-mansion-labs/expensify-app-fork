import {act, fireEvent, render, screen} from '@testing-library/react-native';

import {PressableWithFeedback} from '@components/Pressable';
import type BaseSearchListProps from '@components/Search/SearchList/BaseSearchList/types';
import type {SearchListFocusStop} from '@components/Search/SearchList/BaseSearchList/types';
import type {SearchListItem} from '@components/Search/SearchList/ListItem/types';
import useSearchListFocusTarget from '@components/Search/SearchList/ListItem/useSearchListFocusTarget';
import type {ListItemFocusEventHandler} from '@components/SelectionList/ListItem/types';
import Text from '@components/Text';

import {EXPAND_COLLAPSE_DURATION} from '@hooks/useExpandCollapseAnimation';

import CONST from '@src/CONST';
import ONYXKEYS from '@src/ONYXKEYS';

import type * as NativeNavigation from '@react-navigation/native';
import type {FlashListRef} from '@shopify/flash-list';

import React, {createRef} from 'react';
import {View} from 'react-native';
import Onyx from 'react-native-onyx';

import waitForBatchedUpdates from '../../utils/waitForBatchedUpdates';

type ShortcutCallback = (event?: {stopPropagation: () => void}) => void;

const shortcuts: Record<string, {callback: ShortcutCallback; isActive: boolean}> = {};

jest.mock('@hooks/useKeyboardShortcut', () => (key: {shortcutKey: string}, callback: ShortcutCallback, config?: {isActive?: boolean}) => {
    shortcuts[key.shortcutKey] = {callback, isActive: config?.isActive ?? true};
});

const mockRevealFocusStop = jest.fn();
const mockUseRevealFocusStop = jest.fn<typeof mockRevealFocusStop, [unknown]>(() => mockRevealFocusStop);
jest.mock('@components/Search/SearchList/BaseSearchList/useRevealFocusStop', () => (params: unknown) => mockUseRevealFocusStop(params));

let mockTabBarCoveredHeight = 0;
jest.mock('@components/Navigation/TabBarBottomContent/useTabBarCoveredHeight', () => () => mockTabBarCoveredHeight);

let mockIsSyncFocusInProgress = false;
jest.mock('@hooks/useSyncFocus/useSyncFocusImplementation', () => ({
    ...jest.requireActual<Record<string, unknown>>('@hooks/useSyncFocus/useSyncFocusImplementation'),
    isSyncFocusInProgress: () => mockIsSyncFocusInProgress,
}));

let mockEditingCellState = {focusedCellId: undefined, isEditingCell: false, wasRecentlyEditingCell: false};
jest.mock('@components/EditableCell', () => ({
    ...jest.requireActual<Record<string, unknown>>('@components/EditableCell'),
    useEditingCellState: () => mockEditingCellState,
}));
jest.mock('@components/Navigation/TabBarBottomContent/useTabRootScrollProps', () => (contentContainerStyle: unknown) => ({contentContainerStyle}));

jest.mock('@react-navigation/native', () => ({
    ...jest.requireActual<typeof NativeNavigation>('@react-navigation/native'),
    useIsFocused: () => true,
    createNavigationContainerRef: jest.fn(() => ({
        getCurrentRoute: jest.fn(),
        addListener: jest.fn(() => jest.fn()),
        removeListener: jest.fn(),
        isReady: jest.fn(() => true),
        getState: jest.fn(),
    })),
}));

// Jest resolves the native list, which has no keyboard focus, so the web list is loaded by its file name.
const BaseSearchList = jest.requireActual<{default: React.ComponentType<BaseSearchListProps>}>('@components/Search/SearchList/BaseSearchList/index.tsx').default;

// eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- test rows only need their keys
const DATA = [{keyForList: 'group-0'}, {keyForList: 'group-1'}] as SearchListItem[];

const GROUP_0_STOP: SearchListFocusStop = {keyForList: 'group-0', rowIndex: 0, isRow: true};
const GROUP_1_STOP: SearchListFocusStop = {keyForList: 'group-1', rowIndex: 1, isRow: true};
const EXPENSE_STOP: SearchListFocusStop = {keyForList: 'txn-0', rowIndex: 0, isRow: false};

/** The first group is open with one expense inside its row, and the second group is closed. */
const STOPS_WITH_OPEN_GROUP: SearchListFocusStop[] = [GROUP_0_STOP, EXPENSE_STOP, GROUP_1_STOP];

const STOPS_WITH_CLOSED_GROUP: SearchListFocusStop[] = [GROUP_0_STOP, GROUP_1_STOP];

/** Moves focus that lost its stop to the row that held it, as a list does for an expense whose group closed */
const resolveToHoldingRow = (prevStop: SearchListFocusStop, prevIndex: number, stops: readonly SearchListFocusStop[]) =>
    stops.findIndex((stop) => stop.isRow && stop.rowIndex === prevStop.rowIndex);

const activateExpense = jest.fn();

function ExpenseRow() {
    const {ref, isFocused, onFocus} = useSearchListFocusTarget({keyForList: EXPENSE_STOP.keyForList, activate: activateExpense});
    return (
        <PressableWithFeedback
            ref={ref}
            testID="expense"
            onFocus={onFocus}
            accessibilityRole={CONST.ROLE.BUTTON}
            accessibilityLabel="expense"
            sentryLabel={CONST.SENTRY_LABEL.SEARCH.EXPANDED_TRANSACTION_ROW}
        >
            <Text>{isFocused ? 'expense focused' : 'expense'}</Text>
        </PressableWithFeedback>
    );
}

function GroupRow({item, onFocus}: {item: SearchListItem; onFocus?: ListItemFocusEventHandler}) {
    return (
        <View>
            <PressableWithFeedback
                testID={`row-${item.keyForList}`}
                onFocus={onFocus}
                accessibilityRole={CONST.ROLE.BUTTON}
                accessibilityLabel={item.keyForList ?? ''}
                sentryLabel={CONST.SENTRY_LABEL.SEARCH.TRANSACTION_GROUP_LIST_ITEM}
            >
                <Text>{item.keyForList}</Text>
            </PressableWithFeedback>
            {item.keyForList === 'group-0' && <ExpenseRow />}
        </View>
    );
}

function renderList(
    focusStops: SearchListFocusStop[] | undefined,
    {
        onSelectRow = jest.fn(),
        onActivateNestedStop = jest.fn(),
        resolveFocusStopIndex,
        contentContainerStyle,
        isBulkActionBarVisible,
    }: Partial<Pick<BaseSearchListProps, 'onSelectRow' | 'onActivateNestedStop' | 'resolveFocusStopIndex' | 'contentContainerStyle' | 'isBulkActionBarVisible'>> = {},
) {
    const ref = createRef<FlashListRef<SearchListItem>>();
    const renderItem: BaseSearchListProps['renderItem'] = (item, index, onFocus) => (
        <GroupRow
            item={item}
            onFocus={onFocus}
        />
    );
    const listElement = (stops: SearchListFocusStop[] | undefined) => (
        <BaseSearchList
            data={DATA}
            columns={[]}
            newTransactions={[]}
            renderItem={renderItem}
            onSelectRow={onSelectRow}
            ref={ref}
            flattenedItemsLength={DATA.length}
            focusStops={stops}
            onActivateNestedStop={onActivateNestedStop}
            resolveFocusStopIndex={resolveFocusStopIndex}
            contentContainerStyle={contentContainerStyle}
            isBulkActionBarVisible={isBulkActionBarVisible}
        />
    );
    const result = render(listElement(focusStops));
    return {...result, rerenderWithStops: (stops: SearchListFocusStop[]) => result.rerender(listElement(stops))};
}

function pressKey(shortcutKey: string) {
    act(() => {
        const shortcut = shortcuts[shortcutKey];
        // A key the list isn't listening to would do nothing, which a test for Enter doing nothing must not mistake for a pass.
        if (!shortcut?.isActive) {
            throw new Error(`The ${shortcutKey} shortcut isn't active`);
        }
        shortcut.callback({stopPropagation: () => {}});
    });
}

beforeAll(() => Onyx.init({keys: ONYXKEYS}));

beforeEach(() => {
    mockRevealFocusStop.mockClear();
    mockUseRevealFocusStop.mockClear();
    mockTabBarCoveredHeight = 0;
    mockIsSyncFocusInProgress = false;
    mockEditingCellState = {focusedCellId: undefined, isEditingCell: false, wasRecentlyEditingCell: false};
    activateExpense.mockClear();
});

afterEach(async () => {
    for (const key of Object.keys(shortcuts)) {
        delete shortcuts[key];
    }
    await Onyx.clear();
});

describe('BaseSearchList with focus stops', () => {
    it("moves the arrow keys through an open group's expense before the next group", async () => {
        // Given a list whose first group is open
        renderList(STOPS_WITH_OPEN_GROUP);

        // When the down arrow is pressed twice
        pressKey('ArrowDown');
        pressKey('ArrowDown');
        await waitForBatchedUpdates();

        // Then the expense inside the open group has focus, and the list was asked to bring it into view
        expect(screen.getByText('expense focused')).toBeOnTheScreen();
        expect(mockRevealFocusStop).toHaveBeenLastCalledWith(EXPENSE_STOP);
    });

    it('selects the row when Enter is pressed on a group', () => {
        // Given focus on the first group
        const onSelectRow = jest.fn();
        renderList(STOPS_WITH_OPEN_GROUP, {onSelectRow});
        pressKey('ArrowDown');

        // When Enter is pressed
        pressKey('Enter');

        // Then the group's row is selected, not anything nested in it
        expect(onSelectRow).toHaveBeenCalledWith(DATA.at(0));
        expect(activateExpense).not.toHaveBeenCalled();
    });

    it('does what a click does when Enter is pressed on an expense', () => {
        // Given focus on the expense inside the open group
        const onSelectRow = jest.fn();
        const onActivateNestedStop = jest.fn();
        renderList(STOPS_WITH_OPEN_GROUP, {onSelectRow, onActivateNestedStop});
        pressKey('ArrowDown');
        pressKey('ArrowDown');

        // When Enter is pressed
        pressKey('Enter');

        // Then the expense's own action runs, rather than selecting the group row that holds it
        expect(activateExpense).toHaveBeenCalledTimes(1);
        expect(onActivateNestedStop).toHaveBeenCalledWith(EXPENSE_STOP);
        expect(onSelectRow).not.toHaveBeenCalled();
    });

    it('moves focus to an expense that takes focus by Tab or click, without scrolling', () => {
        // Given a list whose first group is open
        renderList(STOPS_WITH_OPEN_GROUP);

        // When the expense itself takes focus
        const stopPropagation = jest.fn();
        fireEvent(screen.getByTestId('expense'), 'focus', {nativeEvent: {}, stopPropagation});

        // Then the event stops there, so the group row around it can't take focus back
        expect(stopPropagation).toHaveBeenCalled();

        // And Enter now acts on the expense, while the list didn't scroll to an element the user just reached
        pressKey('Enter');
        expect(activateExpense).toHaveBeenCalledTimes(1);
        expect(mockRevealFocusStop).not.toHaveBeenCalled();
    });

    it("doesn't move focus for a focus event that only mirrors where focus already is", () => {
        // Given a list whose first group is open
        renderList(STOPS_WITH_OPEN_GROUP);

        // When the expense takes browser focus because a cell is mirroring the list's focus, not because of the user
        mockIsSyncFocusInProgress = true;
        fireEvent(screen.getByTestId('expense'), 'focus', {nativeEvent: {}, stopPropagation: jest.fn()});
        mockIsSyncFocusInProgress = false;

        // Then the list's focus stays where it was, so mirrored cells can't move it back and forth
        expect(screen.queryByText('expense focused')).not.toBeOnTheScreen();
    });

    it('keeps focus on the same group when the stops above it change, without scrolling', () => {
        // Given focus on the second group, below an open group
        const onSelectRow = jest.fn();
        const {rerenderWithStops} = renderList(STOPS_WITH_OPEN_GROUP, {onSelectRow});
        pressKey('ArrowDown');
        pressKey('ArrowDown');
        pressKey('ArrowDown');
        const revealCallCount = mockRevealFocusStop.mock.calls.length;

        // When the first group closes, so the focused group moves up one stop
        rerenderWithStops(STOPS_WITH_CLOSED_GROUP);

        // Then Enter selects the second group, and moving focus with the stops didn't scroll the list
        pressKey('Enter');
        expect(onSelectRow).toHaveBeenCalledWith(DATA.at(1));
        expect(mockRevealFocusStop).toHaveBeenCalledTimes(revealCallCount);
    });

    it('brings the group into view when it closes under its focused expense', () => {
        // Given focus on the open group's expense, with a focus resolver that moves focus to the row holding the stop
        const {rerenderWithStops} = renderList(STOPS_WITH_OPEN_GROUP, {resolveFocusStopIndex: resolveToHoldingRow});
        pressKey('ArrowDown');
        pressKey('ArrowDown');
        mockRevealFocusStop.mockClear();

        // When the group closes, as a click on its arrow does, so its expense is no longer a stop
        rerenderWithStops(STOPS_WITH_CLOSED_GROUP);

        // Then focus moves to the group, and the list scrolls to it
        expect(mockRevealFocusStop).toHaveBeenLastCalledWith(GROUP_0_STOP);
    });

    it('does nothing on Enter on a nested stop that registered no action', () => {
        // Given focus on a nested stop with no Enter action, like an expense pending delete
        const onActivateNestedStop = jest.fn();
        const unregisteredStop: SearchListFocusStop = {...EXPENSE_STOP, keyForList: 'txn-unregistered'};
        renderList([GROUP_0_STOP, EXPENSE_STOP, unregisteredStop, GROUP_1_STOP], {onActivateNestedStop});
        pressKey('ArrowDown');
        pressKey('ArrowDown');
        pressKey('ArrowDown');

        // When Enter is pressed
        pressKey('Enter');

        // Then the list isn't told a stop was activated, unlike Enter on the registered expense above it
        expect(onActivateNestedStop).not.toHaveBeenCalled();
        expect(activateExpense).not.toHaveBeenCalled();
    });

    it('keeps the header padding, the tab bar and cell editing out of what it scrolls', () => {
        // Given a list under a 100px floating header and above an 80px tab bar, right after a cell was edited
        mockTabBarCoveredHeight = 80;
        mockEditingCellState = {focusedCellId: undefined, isEditingCell: false, wasRecentlyEditingCell: true};

        // When the list renders
        renderList(STOPS_WITH_OPEN_GROUP, {contentContainerStyle: {paddingTop: 100}});

        // Then the scroll keeps rows clear of both, and holds off while editing has only just ended
        expect(mockUseRevealFocusStop).toHaveBeenLastCalledWith(expect.objectContaining({topInset: 100, bottomInset: 80, isCellEditInProgress: true}));
    });

    it('keeps rows clear of the floating bulk action bar while a selection shows it', () => {
        // Given a wide layout, which has no tab bar, and no selection
        renderList(STOPS_WITH_OPEN_GROUP);
        expect(mockUseRevealFocusStop).toHaveBeenLastCalledWith(expect.objectContaining({bottomInset: 0}));

        // When a selection shows the bulk action bar over the bottom of the list
        renderList(STOPS_WITH_OPEN_GROUP, {isBulkActionBarVisible: true});

        // Then the scroll keeps rows above the bar
        expect(mockUseRevealFocusStop).toHaveBeenLastCalledWith(expect.not.objectContaining({bottomInset: 0}));
    });

    it('keeps rows clear of the tab bar when it covers more than the bulk action bar', () => {
        // Given a tab bar taller than the bulk action bar
        mockTabBarCoveredHeight = 1000;

        // When the list renders with a selection that shows the bar
        renderList(STOPS_WITH_OPEN_GROUP, {isBulkActionBarVisible: true});

        // Then the scroll keeps rows above whichever covers more
        expect(mockUseRevealFocusStop).toHaveBeenLastCalledWith(expect.objectContaining({bottomInset: 1000}));
    });

    it('reveals a stop that replaced the focused one at the same position', () => {
        // Given focus on the open group's expense, with a resolver that keeps focus at the same position, as one that
        // moves from "Show more" to the first expense of the page it loaded does
        const {rerenderWithStops} = renderList(STOPS_WITH_OPEN_GROUP, {resolveFocusStopIndex: (prevStop, prevIndex) => prevIndex});
        pressKey('ArrowDown');
        pressKey('ArrowDown');
        mockRevealFocusStop.mockClear();

        // When another stop takes the expense's place
        const replacingStop: SearchListFocusStop = {...EXPENSE_STOP, keyForList: 'txn-1'};
        rerenderWithStops([GROUP_0_STOP, replacingStop, GROUP_1_STOP]);

        // Then the list scrolls to it, although the focused position didn't change
        expect(mockRevealFocusStop).toHaveBeenCalledWith(replacingStop);
    });
});

describe('BaseSearchList when Enter selects a row', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it("brings the group's row into view once its column labels have animated in", () => {
        // Given focus on the first group
        renderList(STOPS_WITH_CLOSED_GROUP);
        pressKey('ArrowDown');
        mockRevealFocusStop.mockClear();

        // When Enter opens it
        pressKey('Enter');

        // Then the whole row is brought into view once the open animation ends and the list has laid it out again
        act(() => jest.advanceTimersByTime(EXPAND_COLLAPSE_DURATION));
        expect(mockRevealFocusStop).not.toHaveBeenCalled();
        act(() => jest.runOnlyPendingTimers());
        expect(mockRevealFocusStop).toHaveBeenCalledWith(GROUP_0_STOP);
    });

    it("scrolls to where the group's row is once it has opened, not where it was on Enter", () => {
        // Given Enter was just pressed on the first group
        const {rerenderWithStops} = renderList(STOPS_WITH_CLOSED_GROUP);
        pressKey('ArrowDown');
        pressKey('Enter');
        mockRevealFocusStop.mockClear();

        // When the group's row moves while it opens, as when a row is added above it
        const movedGroupStop = {...GROUP_0_STOP, rowIndex: 1};
        rerenderWithStops([movedGroupStop, {...GROUP_1_STOP, rowIndex: 2}]);
        act(() => {
            jest.advanceTimersByTime(EXPAND_COLLAPSE_DURATION);
            jest.runOnlyPendingTimers();
        });

        // Then the list scrolls to the row where it is now
        expect(mockRevealFocusStop).toHaveBeenCalledWith(movedGroupStop);
    });

    it('does not scroll back to the group once focus has moved on', () => {
        // Given Enter was just pressed on the first group
        renderList(STOPS_WITH_CLOSED_GROUP);
        pressKey('ArrowDown');
        pressKey('Enter');

        // When focus moves to the next group before the group finishes opening
        pressKey('ArrowDown');
        mockRevealFocusStop.mockClear();
        act(() => {
            jest.advanceTimersByTime(EXPAND_COLLAPSE_DURATION);
            jest.runOnlyPendingTimers();
        });

        // Then the list doesn't scroll back to the group the user left
        expect(mockRevealFocusStop).not.toHaveBeenCalled();
    });
});

describe('BaseSearchList without focus stops', () => {
    it('brings each row the arrow keys reach into view the same way as a focus stop', () => {
        // Given a list that moves focus from row to row, as ungrouped Search does
        renderList(undefined);

        // When the down arrow is pressed twice
        pressKey('ArrowDown');
        pressKey('ArrowDown');

        // Then the second row is revealed as a row stop, so it only scrolls as far as needed and clears the floating header
        expect(mockRevealFocusStop).toHaveBeenLastCalledWith({keyForList: 'group-1', rowIndex: 1, isRow: true});
    });

    it('selects the focused row on Enter', () => {
        // Given a list that moves focus from row to row, with focus on the second row
        const onSelectRow = jest.fn();
        renderList(undefined, {onSelectRow});
        pressKey('ArrowDown');
        pressKey('ArrowDown');

        // When Enter is pressed
        pressKey('Enter');

        // Then that row is selected
        expect(onSelectRow).toHaveBeenCalledWith(DATA.at(1));
    });

    it('moves focus to a row that takes focus by Tab or click, without scrolling', () => {
        // Given a list that moves focus from row to row, with focus on the first row
        const onSelectRow = jest.fn();
        renderList(undefined, {onSelectRow});
        pressKey('ArrowDown');
        mockRevealFocusStop.mockClear();

        // When the second row takes focus, as Tab or a click gives it
        fireEvent(screen.getByTestId('row-group-1'), 'focus', {nativeEvent: {}, stopPropagation: jest.fn()});

        // Then focus moves there without scrolling, and Enter selects it
        expect(mockRevealFocusStop).not.toHaveBeenCalled();
        pressKey('Enter');
        expect(onSelectRow).toHaveBeenCalledWith(DATA.at(1));
    });
});
