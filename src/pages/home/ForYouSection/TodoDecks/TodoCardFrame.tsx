/**
 * The bordered frame every Home to-do card shares, with "Skip for now" under the card's content.
 */
import Button from '@components/Button';

import useLocalize from '@hooks/useLocalize';
import useStyleUtils from '@hooks/useStyleUtils';
import useTheme from '@hooks/useTheme';
import useThemeStyles from '@hooks/useThemeStyles';

import CONST from '@src/CONST';

import type {ReactNode} from 'react';

import React from 'react';
import {View} from 'react-native';

type TodoCardFrameProps = {
    children: ReactNode;

    /** Called by the quiet "Skip for now" button at the bottom of the card, the button version of swiping it to the left */
    onSkip: () => void;
};

function TodoCardFrame({children, onSkip}: TodoCardFrameProps) {
    const styles = useThemeStyles();
    const StyleUtils = useStyleUtils();
    const theme = useTheme();
    const {translate} = useLocalize();

    return (
        <View style={[styles.borderedContentCardLarge, StyleUtils.getBackgroundColorStyle(theme.cardBG), styles.overflowHidden, styles.pb2]}>
            {children}
            <Button
                size={CONST.BUTTON_SIZE.SMALL}
                onPress={onSkip}
                innerStyles={styles.bgTransparent}
                sentryLabel={CONST.SENTRY_LABEL.HOME_PAGE.TODO_CARD_SKIP}
            >
                <Button.Text style={styles.textSupporting}>{translate('homePage.forYouSection.skipForNow')}</Button.Text>
            </Button>
        </View>
    );
}

export default TodoCardFrame;
