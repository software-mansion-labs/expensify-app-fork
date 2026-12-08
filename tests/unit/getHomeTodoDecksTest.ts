import getHomeTodoDecks from '@pages/home/ForYouSection/TodoDecks/getHomeTodoDecks';

import CONST from '@src/CONST';

const NO_REPORTS = {
    [CONST.SEARCH.SEARCH_KEYS.SUBMIT]: [],
    [CONST.SEARCH.SEARCH_KEYS.APPROVE]: [],
    [CONST.SEARCH.SEARCH_KEYS.PAY]: [],
    [CONST.SEARCH.SEARCH_KEYS.EXPORT]: [],
};

describe('getHomeTodoDecks', () => {
    it('returns every deck in display order, empty ones included', () => {
        // Given no to-dos at all
        // When the decks are built
        const {decks, hasSkippedCards} = getHomeTodoDecks(NO_REPORTS, [], undefined);

        // Then all five decks are there, so a deck that just ran out still has a slot to celebrate in
        expect(decks.map((deck) => deck.deckKey)).toEqual([
            CONST.HOME.TODO_FIX_DECK,
            CONST.SEARCH.SEARCH_KEYS.SUBMIT,
            CONST.SEARCH.SEARCH_KEYS.APPROVE,
            CONST.SEARCH.SEARCH_KEYS.PAY,
            CONST.SEARCH.SEARCH_KEYS.EXPORT,
        ]);
        expect(decks.every((deck) => deck.cards.length === 0)).toBe(true);
        expect(hasSkippedCards).toBe(false);
    });

    it('deals one card per report and one per flagged expense, keyed by deck', () => {
        // Given reports in two buckets and a flagged expense
        const reportIDs = {...NO_REPORTS, [CONST.SEARCH.SEARCH_KEYS.SUBMIT]: ['1', '2'], [CONST.SEARCH.SEARCH_KEYS.PAY]: ['3']};
        const flaggedExpenses = [{transactionID: 't1', reportID: '1'}];

        // When the decks are built
        const {decks} = getHomeTodoDecks(reportIDs, flaggedExpenses, undefined);

        // Then the cards keep the bucket order, and a report that is both flagged and waiting to be submitted gets a
        // separate card in each deck, with keys that don't collide
        expect(decks.at(0)?.cards).toEqual([{key: `${CONST.HOME.TODO_FIX_DECK}_t1`, reportID: '1', transactionID: 't1'}]);
        expect(decks.at(1)?.cards).toEqual([
            {key: `${CONST.SEARCH.SEARCH_KEYS.SUBMIT}_1`, reportID: '1'},
            {key: `${CONST.SEARCH.SEARCH_KEYS.SUBMIT}_2`, reportID: '2'},
        ]);
        expect(decks.at(3)?.cards).toEqual([{key: `${CONST.SEARCH.SEARCH_KEYS.PAY}_3`, reportID: '3'}]);
    });

    it('leaves skipped cards out and says some were skipped', () => {
        // Given two reports to approve and a flagged expense, where the user skipped one report and the expense
        const reportIDs = {...NO_REPORTS, [CONST.SEARCH.SEARCH_KEYS.APPROVE]: ['4', '5']};
        const flaggedExpenses = [{transactionID: 't1', reportID: '1'}];
        const skippedTodos = {[`${CONST.SEARCH.SEARCH_KEYS.APPROVE}_4`]: true, [`${CONST.HOME.TODO_FIX_DECK}_t1`]: true};

        // When the decks are built
        const {decks, hasSkippedCards} = getHomeTodoDecks(reportIDs, flaggedExpenses, skippedTodos);

        // Then only the report the user didn't skip is dealt, and the empty state can offer the others back
        expect(decks.at(0)?.cards).toEqual([]);
        expect(decks.at(2)?.cards).toEqual([{key: `${CONST.SEARCH.SEARCH_KEYS.APPROVE}_5`, reportID: '5'}]);
        expect(hasSkippedCards).toBe(true);
    });

    it('does not count a skip whose card is gone', () => {
        // Given a skip left over from a report that has since been approved
        const skippedTodos = {[`${CONST.SEARCH.SEARCH_KEYS.APPROVE}_4`]: true};

        // When the decks are built
        const {hasSkippedCards} = getHomeTodoDecks(NO_REPORTS, [], skippedTodos);

        // Then nothing is reported as skipped, so the empty state doesn't offer a button that brings nothing back
        expect(hasSkippedCards).toBe(false);
    });
});
