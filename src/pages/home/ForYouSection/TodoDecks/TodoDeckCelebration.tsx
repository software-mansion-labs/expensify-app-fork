/**
 * The "All set!" thumbs up a Home to-do deck shows in place of its last card once the user has worked through it. It
 * holds for a moment and then tells the deck to collapse.
 */
import ImageSVG from '@components/ImageSVG';
import Text from '@components/Text';

import {useMemoizedLazyIllustrations} from '@hooks/useLazyAsset';
import useLocalize from '@hooks/useLocalize';
import useThemeStyles from '@hooks/useThemeStyles';

import CONST from '@src/CONST';

import React, {useEffect} from 'react';
import Animated, {FadeIn, ZoomIn} from 'react-native-reanimated';

const ILLUSTRATION_SIZE = 68;

// The text follows the thumbs up once it has mostly popped in
const TITLE_DELAY_MS = 150;

type TodoDeckCelebrationProps = {
    /** Called when the celebration has been on screen long enough, so the empty deck can collapse */
    onFinish: () => void;
};

function TodoDeckCelebration({onFinish}: TodoDeckCelebrationProps) {
    const styles = useThemeStyles();
    const {translate} = useLocalize();
    const illustrations = useMemoizedLazyIllustrations(['ThumbsUpStars']);

    useEffect(() => {
        const timer = setTimeout(onFinish, CONST.HOME.TODO_DECK_CELEBRATION_DURATION_MS);
        return () => clearTimeout(timer);
    }, [onFinish]);

    return (
        <Animated.View
            style={styles.forYouEmptyStateContainer}
            testID="todoDeckCelebration"
        >
            <Animated.View entering={ZoomIn.springify()}>
                <ImageSVG
                    src={illustrations.ThumbsUpStars}
                    width={ILLUSTRATION_SIZE}
                    height={ILLUSTRATION_SIZE}
                />
            </Animated.View>
            <Animated.View entering={FadeIn.delay(TITLE_DELAY_MS)}>
                <Text style={styles.forYouEmptyStateTitle}>{translate('homePage.forYouSection.allSet')}</Text>
            </Animated.View>
        </Animated.View>
    );
}

export default TodoDeckCelebration;
