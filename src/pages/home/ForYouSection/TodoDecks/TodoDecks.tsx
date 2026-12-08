/**
 * The Home To-dos as card decks. A deck that runs out of cards celebrates before it collapses, and the cards below
 * slide up into its place. Once every deck is gone, what the parent passes as children fades in.
 */
import useLayoutSpacing from '@hooks/useLayoutSpacing';
import useThemeStyles from '@hooks/useThemeStyles';

import arraysEqual from '@src/utils/arraysEqual';

import type {ReactNode} from 'react';

import React, {useState} from 'react';
import Animated, {FadeIn, FadeOut, LinearTransition} from 'react-native-reanimated';

import type {HomeTodoDeck, HomeTodoDeckKey} from './getHomeTodoDecks';

import TodoDeck from './TodoDeck';

type TodoDecksProps = {
    decks: HomeTodoDeck[];

    /** Shown in place of the decks once none is left, after the last one has finished celebrating */
    children: ReactNode;
};

function getDeckKeysWithCards(decks: HomeTodoDeck[]): HomeTodoDeckKey[] {
    return decks.filter((deck) => deck.cards.length > 0).map((deck) => deck.deckKey);
}

function TodoDecks({decks, children}: TodoDecksProps) {
    const styles = useThemeStyles();
    const {cardPaddingHorizontal} = useLayoutSpacing();

    // A deck celebrates when its last card goes, whether the user acted on it or skipped it. The decks that had cards
    // on the previous render tell which ones just ran out. Adjusted during render, so the celebration shows in the
    // same frame the last card leaves.
    const deckKeysWithCards = getDeckKeysWithCards(decks);
    const [previousDeckKeysWithCards, setPreviousDeckKeysWithCards] = useState(deckKeysWithCards);
    const [celebratingDeckKeys, setCelebratingDeckKeys] = useState<HomeTodoDeckKey[]>([]);
    if (!arraysEqual(previousDeckKeysWithCards, deckKeysWithCards)) {
        const finishedDeckKeys = previousDeckKeysWithCards.filter((deckKey) => !deckKeysWithCards.includes(deckKey));
        setPreviousDeckKeysWithCards(deckKeysWithCards);
        setCelebratingDeckKeys((currentDeckKeys) => [
            ...currentDeckKeys.filter((deckKey) => !deckKeysWithCards.includes(deckKey)),
            ...finishedDeckKeys.filter((deckKey) => !currentDeckKeys.includes(deckKey)),
        ]);
    }

    const finishCelebration = (deckKey: HomeTodoDeckKey) => {
        setCelebratingDeckKeys((currentDeckKeys) => currentDeckKeys.filter((currentDeckKey) => currentDeckKey !== deckKey));
    };

    const visibleDecks = decks.filter((deck) => deck.cards.length > 0 || celebratingDeckKeys.includes(deck.deckKey));

    return (
        <>
            {visibleDecks.map((deck) => (
                <Animated.View
                    key={deck.deckKey}
                    layout={LinearTransition}
                    exiting={FadeOut}
                    style={[cardPaddingHorizontal, styles.mt4, styles.mb2]}
                >
                    <TodoDeck
                        deckKey={deck.deckKey}
                        cards={deck.cards}
                        isCelebrating={celebratingDeckKeys.includes(deck.deckKey)}
                        onCelebrationFinish={finishCelebration}
                    />
                </Animated.View>
            ))}
            {visibleDecks.length === 0 && (
                <Animated.View
                    entering={FadeIn}
                    layout={LinearTransition}
                >
                    {children}
                </Animated.View>
            )}
        </>
    );
}

export default TodoDecks;
