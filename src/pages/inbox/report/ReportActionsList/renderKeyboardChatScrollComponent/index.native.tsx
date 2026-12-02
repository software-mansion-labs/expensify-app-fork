/**
 * The chat list follows the keyboard through react-native-keyboard-controller's KeyboardChatScrollView, which moves the content with the scroll
 * view's contentInset and offset instead of relaying out the screen every frame.
 */
import {Actions, States, useActionSheetAwareScrollViewActions, useActionSheetAwareScrollViewState} from '@components/ActionSheetAwareScrollView/ActionSheetAwareScrollViewContext';
import type {ActionSheetAwareScrollViewProps} from '@components/ActionSheetAwareScrollView/types';

import useSafeAreaPaddings from '@hooks/useSafeAreaPaddings';

import {useActionListContext} from '@pages/inbox/ActionListContext';
import getNewestEndScrollOffset from '@pages/inbox/report/ReportActionsList/getNewestEndScrollOffset';

import CONST from '@src/CONST';

import React, {useEffect, useRef} from 'react';
import {KeyboardChatScrollView, KeyboardController, useKeyboardHandler} from 'react-native-keyboard-controller';
import {useAnimatedReaction, useSharedValue} from 'react-native-reanimated';

function KeyboardChatScrollComponent(props: ActionSheetAwareScrollViewProps) {
    const {paddingBottom} = useSafeAreaPaddings(true);
    const {keyboardInsetRef, scrollOffsetRef, getListRef} = useActionListContext();
    const {currentActionSheetState} = useActionSheetAwareScrollViewState();
    const {transitionActionSheetStateWorklet, resetStateMachine} = useActionSheetAwareScrollViewActions();
    // A list that mounts under an open keyboard gets its inset without a keyboard event, so nothing lifts its content.
    const isWaitingForMountInsetRef = useRef(KeyboardController.isVisible());
    const isKeyboardOpen = useSharedValue(KeyboardController.isVisible());

    // The action sheet state machine learns about the keyboard and finishes popover transitions from the scroll view that
    // hosts the list. ActionSheetAwareScrollView did that on iOS; this list replaces it.
    useKeyboardHandler(
        {
            onStart: (event) => {
                'worklet';

                const isOpening = event.height > 0;
                if (isOpening === isKeyboardOpen.get()) {
                    return;
                }
                isKeyboardOpen.set(isOpening);
                transitionActionSheetStateWorklet({
                    type: isOpening ? Actions.OPEN_KEYBOARD : Actions.CLOSE_KEYBOARD,
                });
            },
        },
        [],
    );
    useAnimatedReaction(
        () => currentActionSheetState.get().current.state,
        (state) => {
            if (state !== States.POPOVER_CLOSED) {
                return;
            }
            transitionActionSheetStateWorklet({type: Actions.END_TRANSITION});
        },
    );
    useEffect(() => () => resetStateMachine(), [resetStateMachine]);

    // The resizing screen takes over when this list unmounts, so the inset it published no longer applies.
    useEffect(
        () => () => {
            keyboardInsetRef.current = 0;
        },
        [keyboardInsetRef],
    );

    return (
        <KeyboardChatScrollView
            {...props}
            inverted
            offset={paddingBottom}
            keyboardLiftBehavior="always"
            onContentInsetChange={(insets) => {
                // The list is inverted, so the keyboard inset sits at the top edge of the scroll view.
                keyboardInsetRef.current = insets.top;
                if (!isWaitingForMountInsetRef.current || insets.top <= 0) {
                    return;
                }
                isWaitingForMountInsetRef.current = false;
                // Keep the newest messages above the keyboard, unless the list opened away from them (e.g. on a linked message).
                if (scrollOffsetRef.current > CONST.REPORT.ACTIONS.ACTION_VISIBLE_THRESHOLD) {
                    return;
                }
                getListRef()?.current?.scrollToOffset({
                    offset: getNewestEndScrollOffset(insets.top),
                    animated: false,
                });
            }}
        />
    );
}

function renderKeyboardChatScrollComponent(props: ActionSheetAwareScrollViewProps) {
    return <KeyboardChatScrollComponent {...props} />;
}

export default renderKeyboardChatScrollComponent;
