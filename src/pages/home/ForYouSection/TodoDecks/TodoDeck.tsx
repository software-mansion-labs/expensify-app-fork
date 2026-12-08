/**
 * One Home to-do deck: its title with the number of cards left, the top card, and the edge of the next card peeking
 * out below it. Once the user works through the last card, the deck shows its celebration instead.
 */
import Text from '@components/Text';

import useLocalize from '@hooks/useLocalize';
import useStyleUtils from '@hooks/useStyleUtils';
import useTheme from '@hooks/useTheme';
import useThemeStyles from '@hooks/useThemeStyles';

import {skipHomeTodo} from '@libs/actions/HomeTodoSkip';

import CONST from '@src/CONST';

import React from 'react';
import {View} from 'react-native';
import Animated, {FadeIn} from 'react-native-reanimated';

import type {HomeTodoCard, HomeTodoDeckKey} from './getHomeTodoDecks';

import FixTodoCard from './FixTodoCard';
import ReportTodoCard from './ReportTodoCard';
import TodoDeckCelebration from './TodoDeckCelebration';

const DECK_TITLE_TRANSLATION_KEYS = {
    [CONST.HOME.TODO_FIX_DECK]: 'homePage.forYouSection.reviewExpenses',
    [CONST.SEARCH.SEARCH_KEYS.SUBMIT]: 'homePage.forYouSection.submit',
    [CONST.SEARCH.SEARCH_KEYS.APPROVE]: 'homePage.forYouSection.approve',
    [CONST.SEARCH.SEARCH_KEYS.PAY]: 'homePage.forYouSection.pay',
    [CONST.SEARCH.SEARCH_KEYS.EXPORT]: 'homePage.forYouSection.export',
} as const;

// The new top card grows into place from the size the peeking card had
const CARD_ENTER_DURATION_MS = 250;

type TodoDeckProps = {
    deckKey: HomeTodoDeckKey;
    cards: HomeTodoCard[];

    /** Whether the deck ran out of cards and should celebrate instead of showing its title */
    isCelebrating: boolean;

    /** Called once the celebration has held long enough, so the parent can collapse the deck */
    onCelebrationFinish: (deckKey: HomeTodoDeckKey) => void;
};

function TodoDeck({deckKey, cards, isCelebrating, onCelebrationFinish}: TodoDeckProps) {
    const styles = useThemeStyles();
    const StyleUtils = useStyleUtils();
    const theme = useTheme();
    const {translate} = useLocalize();
    const topCard = cards.at(0);

    const finishCelebration = () => {
        onCelebrationFinish(deckKey);
    };

    if (!topCard) {
        return isCelebrating ? <TodoDeckCelebration onFinish={finishCelebration} /> : null;
    }

    const skipTopCard = () => {
        skipHomeTodo(topCard.key);
    };

    return (
        <View style={[styles.gap3, cards.length > 1 && styles.mb2]}>
            <Text style={styles.textLabelSupporting}>{translate(DECK_TITLE_TRANSLATION_KEYS[deckKey], {count: cards.length})}</Text>
            <View>
                {cards.length > 1 && <View style={[styles.homeTodoDeckPeekingCard, styles.borderedContentCardLarge, StyleUtils.getBackgroundColorStyle(theme.cardBG)]} />}
                <Animated.View
                    key={topCard.key}
                    entering={FadeIn.duration(CARD_ENTER_DURATION_MS)}
                >
                    {topCard.transactionID ? (
                        <FixTodoCard
                            reportID={topCard.reportID}
                            transactionID={topCard.transactionID}
                            onSkip={skipTopCard}
                        />
                    ) : (
                        <ReportTodoCard
                            deckKey={deckKey}
                            reportID={topCard.reportID}
                            onSkip={skipTopCard}
                        />
                    )}
                </Animated.View>
            </View>
        </View>
    );
}

export default TodoDeck;
