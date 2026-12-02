/**
 * Moves the composer with the keyboard through a transform on the UI thread, so it doesn't wait for the JS thread while a
 * heavy report is still rendering.
 */
import useSafeAreaPaddings from '@hooks/useSafeAreaPaddings';

import React from 'react';
import {KeyboardController, useKeyboardHandler} from 'react-native-keyboard-controller';
import Animated, {useAnimatedStyle, useSharedValue} from 'react-native-reanimated';

import type KeyboardStickyFooterProps from './types';

function KeyboardStickyFooter({children, isEnabled}: KeyboardStickyFooterProps) {
    const {paddingBottom} = useSafeAreaPaddings(true);
    // Seeded from the keyboard's current state, so a footer that mounts while the keyboard opens or closes doesn't start stale.
    const keyboardHeight = useSharedValue(KeyboardController.isVisible() ? KeyboardController.state().height : 0);

    useKeyboardHandler(
        {
            onMove: (event) => {
                'worklet';

                keyboardHeight.set(event.height);
            },
            onInteractive: (event) => {
                'worklet';

                keyboardHeight.set(event.height);
            },
            onEnd: (event) => {
                'worklet';

                keyboardHeight.set(event.height);
            },
        },
        [],
    );

    // The bottom safe area already sits under the composer, so it only moves by the rest of the keyboard height.
    const animatedStyle = useAnimatedStyle(() => ({
        transform: [{translateY: isEnabled ? -Math.max(keyboardHeight.get() - paddingBottom, 0) : 0}],
    }));

    return <Animated.View style={animatedStyle}>{children}</Animated.View>;
}

export default KeyboardStickyFooter;
