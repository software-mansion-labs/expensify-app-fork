/**
 * Builds the card decks of the Home To-dos: one deck of the user's own expenses with fixable violations, then one
 * deck per report bucket (submit, approve, pay, export), with the cards the user skipped left out.
 */
import type {TodoReportIDs} from '@hooks/useTodoCounts';

import type {FlaggedExpense} from '@pages/home/ForYouSection/useReviewFlaggedExpenses';

import CONST from '@src/CONST';
import type {HomeTodoSearchKey} from '@src/types/onyx';

import type {OnyxEntry} from 'react-native-onyx';

type HomeTodoDeckKey = typeof CONST.HOME.TODO_FIX_DECK | HomeTodoSearchKey;

type HomeTodoCard = {
    /** Identifies the card in the skipped set, unique across decks */
    key: string;

    reportID: string;

    /** Only set on the fix deck, where every card is one expense */
    transactionID?: string;
};

type HomeTodoDeck = {
    deckKey: HomeTodoDeckKey;
    cards: HomeTodoCard[];
};

type HomeTodoDecks = {
    /** Every deck in display order, including empty ones, so a deck that just ran out can still celebrate */
    decks: HomeTodoDeck[];

    /** Whether any card is hidden because the user skipped it */
    hasSkippedCards: boolean;
};

const REPORT_DECK_KEYS = [CONST.SEARCH.SEARCH_KEYS.SUBMIT, CONST.SEARCH.SEARCH_KEYS.APPROVE, CONST.SEARCH.SEARCH_KEYS.PAY, CONST.SEARCH.SEARCH_KEYS.EXPORT] as const;

function getHomeTodoCardKey(deckKey: HomeTodoDeckKey, id: string): string {
    return `${deckKey}_${id}`;
}

function getHomeTodoDecks(reportIDs: TodoReportIDs, flaggedExpenses: FlaggedExpense[], skippedTodos: OnyxEntry<Record<string, boolean>>): HomeTodoDecks {
    let hasSkippedCards = false;

    const isCardShown = (card: HomeTodoCard) => {
        if (!skippedTodos?.[card.key]) {
            return true;
        }
        hasSkippedCards = true;
        return false;
    };

    const fixDeck: HomeTodoDeck = {
        deckKey: CONST.HOME.TODO_FIX_DECK,
        cards: flaggedExpenses.map(({transactionID, reportID}) => ({key: getHomeTodoCardKey(CONST.HOME.TODO_FIX_DECK, transactionID), reportID, transactionID})).filter(isCardShown),
    };

    const reportDecks: HomeTodoDeck[] = REPORT_DECK_KEYS.map((deckKey) => ({
        deckKey,
        cards: reportIDs[deckKey].map((reportID) => ({key: getHomeTodoCardKey(deckKey, reportID), reportID})).filter(isCardShown),
    }));

    return {decks: [fixDeck, ...reportDecks], hasSkippedCards};
}

export default getHomeTodoDecks;
export type {HomeTodoCard, HomeTodoDeck, HomeTodoDeckKey};
