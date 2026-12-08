/**
 * Lets the user drag the top card of a Home to-do deck sideways: far enough to the left throws it off the screen and
 * skips it, far enough to the right runs its main action. A short drag springs the card back.
 */
import CONST from '@src/CONST';

import type {ReactNode} from 'react';
import type {LayoutChangeEvent} from 'react-native';

import React from 'react';
import {GestureDetector, usePanGesture} from 'react-native-gesture-handler';
import Animated, {interpolate, useAnimatedStyle, useSharedValue, withSpring, withTiming} from 'react-native-reanimated';
import {scheduleOnRN} from 'react-native-worklets';

// Horizontal movement needed before the drag takes over, so taps on the card's buttons and vertical scrolling of Home still work
const ACTIVE_OFFSET_X: [number, number] = [-15, 15];
const FAIL_OFFSET_Y: [number, number] = [-10, 10];

// The card tilts up to this many degrees as it travels one card width
const MAX_ROTATION_DEG = 8;

const FLY_OUT_DURATION_MS = 250;

// A card with no main action resists being dragged to the right instead of following the finger
const NO_ACTION_RESISTANCE = 0.2;

type SwipeableTodoCardProps = {
    children: ReactNode;

    /** Called once the card has left the screen to the left */
    onSwipeLeft: () => void;

    /**
     * Called once the card has sprung back from a swipe to the right. The card stays on screen because the action can
     * open something anchored to it or ask for confirmation first; the card leaves its deck once the action is done.
     * Without it the card can't be swiped to the right.
     */
    onSwipeRight?: () => void;

    /** Turned off when the card holds a horizontal list of its own, which would fight the swipe */
    isSwipeEnabled?: boolean;
};

function SwipeableTodoCard({children, onSwipeLeft, onSwipeRight, isSwipeEnabled = true}: SwipeableTodoCardProps) {
    const cardWidth = useSharedValue(0);
    const translateX = useSharedValue(0);
    const canSwipeRight = !!onSwipeRight;

    const runSwipeRight = () => {
        onSwipeRight?.();
    };

    const panGesture = usePanGesture({
        enabled: isSwipeEnabled,
        activeOffsetX: ACTIVE_OFFSET_X,
        failOffsetY: FAIL_OFFSET_Y,
        onUpdate: (event) => {
            translateX.set(event.translationX > 0 && !canSwipeRight ? event.translationX * NO_ACTION_RESISTANCE : event.translationX);
        },
        onDeactivate: (event) => {
            const width = cardWidth.get();
            const distance = translateX.get();
            const isFlungTheSameWay = Math.abs(event.velocityX) > CONST.HOME.TODO_CARD_SWIPE_VELOCITY_THRESHOLD && Math.sign(event.velocityX) === Math.sign(distance);
            const shouldCommit = Math.abs(distance) > width * CONST.HOME.TODO_CARD_SWIPE_THRESHOLD || isFlungTheSameWay;

            if (shouldCommit && distance < 0) {
                translateX.set(
                    withTiming(-width * 2, {duration: FLY_OUT_DURATION_MS}, (isFinished) => {
                        if (!isFinished) {
                            return;
                        }
                        scheduleOnRN(onSwipeLeft);
                    }),
                );
                return;
            }

            if (shouldCommit && distance > 0 && canSwipeRight) {
                translateX.set(
                    withSpring(0, undefined, (isFinished) => {
                        if (!isFinished) {
                            return;
                        }
                        scheduleOnRN(runSwipeRight);
                    }),
                );
                return;
            }

            translateX.set(withSpring(0));
        },
    });

    const animatedStyle = useAnimatedStyle(() => {
        const width = cardWidth.get() || 1;
        const rotation = interpolate(translateX.get(), [-width, 0, width], [-MAX_ROTATION_DEG, 0, MAX_ROTATION_DEG]);
        return {transform: [{translateX: translateX.get()}, {rotate: `${rotation}deg`}]};
    });

    // The width only feeds a transform, which doesn't enter layout, so storing it can't change the measured width
    const storeCardWidth = (event: LayoutChangeEvent) => {
        cardWidth.set(event.nativeEvent.layout.width);
    };

    return (
        <GestureDetector gesture={panGesture}>
            <Animated.View
                style={animatedStyle}
                onLayout={storeCardWidth}
            >
                {children}
            </Animated.View>
        </GestureDetector>
    );
}

export default SwipeableTodoCard;
