import {act, fireEvent, render, screen} from '@testing-library/react-native';

import useNetworkWithOfflineStatus from '@hooks/useNetworkWithOfflineStatus';

import {denyTransaction, fireAndForgetDenyTransaction} from '@libs/actions/MultifactorAuthentication';
import Navigation from '@libs/Navigation/Navigation';

import AuthorizeTransactionPage from '@pages/MultifactorAuthentication/AuthorizeTransactionPage';

import CONST from '@src/CONST';
import ONYXKEYS from '@src/ONYXKEYS';

import React from 'react';
import Onyx from 'react-native-onyx';
import waitForBatchedUpdatesWithAct from 'tests/utils/waitForBatchedUpdatesWithAct';

const TRANSACTION_ID = '123';
const ACCOUNT_ID = 1;
const BACK_BUTTON = 'back-button';
const CONFIRM_BUTTON = 'confirm-deny';
const DENY_BUTTON = 'deny-button';
const DENIED_SCREEN = 'denied-screen';

type ReactNativeMock = {
    Pressable: React.ComponentType<{testID: string; accessibilityRole: 'button'; onPress: () => void}>;
    View: React.ComponentType<{testID: string}>;
};

type CancelConfirmModalProps = {isVisible: boolean; onConfirm: () => void};

let lastCancelConfirmModalProps: CancelConfirmModalProps | undefined;

jest.mock('@hooks/useNetworkWithOfflineStatus', () => jest.fn());
jest.mock('@hooks/useCurrentUserPersonalDetails', () => () => ({accountID: 1}));
jest.mock('@hooks/useBeforeRemove', () => jest.fn());
jest.mock('@libs/Navigation/Navigation', () => ({closeRHPFlow: jest.fn()}));
jest.mock('@libs/actions/MultifactorAuthentication', () => ({denyTransaction: jest.fn(), fireAndForgetDenyTransaction: jest.fn()}));
jest.mock('@components/MultifactorAuthentication/Context', () => ({useMultifactorAuthentication: () => ({executeScenario: jest.fn()})}));
jest.mock('@components/MultifactorAuthentication/config/scenarios', () => ({}));
jest.mock('@components/MultifactorAuthentication/config/scenarios/AuthorizeTransaction', () => {
    const {View} = jest.requireActual<ReactNativeMock>('react-native');
    return {DeniedTransactionSuccessScreen: () => <View testID="denied-screen" />};
});
jest.mock(
    '@components/ScreenWrapper',
    () =>
        ({children}: {children: React.ReactNode}) =>
            children,
);
jest.mock('@pages/MultifactorAuthentication/AuthorizeTransactionPage/AuthorizeTransactionContent', () => () => null);
jest.mock('@pages/MultifactorAuthentication/AuthorizeTransactionPage/AuthorizeTransactionActions', () => {
    const {Pressable} = jest.requireActual<ReactNativeMock>('react-native');
    return Object.assign(({children}: {children: React.ReactNode}) => children, {
        AuthorizeButton: () => null,
        DenyButton: ({onPress}: {onPress: () => void}) => (
            <Pressable
                testID="deny-button"
                accessibilityRole="button"
                onPress={onPress}
            />
        ),
    });
});
jest.mock('@components/Header/composed/HeaderWithBackButtonAndTitle', () => {
    const {Pressable} = jest.requireActual<ReactNativeMock>('react-native');
    return ({onBackButtonPress}: {onBackButtonPress: () => void}) => (
        <Pressable
            testID="back-button"
            accessibilityRole="button"
            onPress={onBackButtonPress}
        />
    );
});
jest.mock('@components/MultifactorAuthentication/components/Modals', () => {
    const {Pressable} = jest.requireActual<ReactNativeMock>('react-native');
    return {
        AuthorizeTransactionCancelConfirmModal: (props: CancelConfirmModalProps) => {
            lastCancelConfirmModalProps = props;
            return props.isVisible ? (
                <Pressable
                    testID="confirm-deny"
                    accessibilityRole="button"
                    onPress={props.onConfirm}
                />
            ) : null;
        },
    };
});

function setOffline(isOffline: boolean) {
    jest.mocked(useNetworkWithOfflineStatus).mockReturnValue({isOffline, lastOfflineAt: {current: undefined}, lastOnlineAt: {current: undefined}});
}

// The page reads only the route's transaction, so the navigation props are left out.
// eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
const pageProps = {route: {params: {transactionID: TRANSACTION_ID}}} as unknown as React.ComponentProps<typeof AuthorizeTransactionPage>;

function renderPage() {
    return render(<AuthorizeTransactionPage {...pageProps} />);
}

describe('MultifactorAuthenticationScenarioAuthorizeTransactionPage', () => {
    beforeEach(async () => {
        jest.clearAllMocks();
        lastCancelConfirmModalProps = undefined;
        setOffline(false);
        await act(async () => {
            await Onyx.clear();
            await Onyx.merge(ONYXKEYS.TRANSACTIONS_PENDING_3DS_REVIEW, {[TRANSACTION_ID]: {transactionID: TRANSACTION_ID}});
        });
        await waitForBatchedUpdatesWithAct();
    });

    it('denies the transaction for the account that reviewed it when the user presses Deny', async () => {
        // Given a review whose deny the server accepts
        jest.mocked(denyTransaction).mockResolvedValue({httpStatusCode: 200, reason: CONST.MULTIFACTOR_AUTHENTICATION.REASON.FLOW_OUTCOMES.TRANSACTION_DENIED, message: undefined});
        renderPage();
        await waitForBatchedUpdatesWithAct();

        // When the user presses Deny
        fireEvent.press(screen.getByTestId(DENY_BUTTON));
        await waitForBatchedUpdatesWithAct();

        // Then the deny goes out with this account, because a lost one is sent again only while the same account is active
        expect(denyTransaction).toHaveBeenCalledTimes(1);
        expect(denyTransaction).toHaveBeenCalledWith({transactionID: TRANSACTION_ID}, ACCOUNT_ID);
        expect(screen.getByTestId(DENIED_SCREEN)).toBeOnTheScreen();
    });

    it('denies the transaction when the user confirms leaving the review online', async () => {
        // Given the cancel modal is open
        renderPage();
        await waitForBatchedUpdatesWithAct();
        fireEvent.press(screen.getByTestId(BACK_BUTTON));

        // When the user confirms
        fireEvent.press(screen.getByTestId(CONFIRM_BUTTON));

        // Then the deny is sent for the account that reviewed the transaction, and the review closes
        expect(fireAndForgetDenyTransaction).toHaveBeenCalledWith({transactionID: TRANSACTION_ID}, ACCOUNT_ID);
        expect(Navigation.closeRHPFlow).toHaveBeenCalledTimes(1);
    });

    it('hides the cancel modal when the device goes offline, because the deny it promises cannot be sent', async () => {
        // Given the cancel modal is open
        const {rerender} = renderPage();
        await waitForBatchedUpdatesWithAct();
        fireEvent.press(screen.getByTestId(BACK_BUTTON));
        expect(screen.getByTestId(CONFIRM_BUTTON)).toBeOnTheScreen();

        // When the device goes offline
        setOffline(true);
        rerender(<AuthorizeTransactionPage {...pageProps} />);

        // Then the modal is gone
        expect(screen.queryByTestId(CONFIRM_BUTTON)).not.toBeOnTheScreen();

        // When a confirm still lands, e.g. a tap that was on its way
        act(() => lastCancelConfirmModalProps?.onConfirm());

        // Then the review closes without a decision, so no deny marks the transaction as handled and the review comes back once online
        expect(fireAndForgetDenyTransaction).not.toHaveBeenCalled();
        expect(Navigation.closeRHPFlow).toHaveBeenCalledTimes(1);
    });
});
