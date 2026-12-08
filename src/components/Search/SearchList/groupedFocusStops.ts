import type {SearchListFocusStop} from './BaseSearchList/types';
import type {SearchListItem} from './ListItem/types';

import {isGroupChildrenContainerItem} from './ListItem/types';

type BuildGroupedFocusStopsParams = {
    /** The rows the list renders, where wide layouts split each group into a header row and a children row */
    listData: SearchListItem[];
};

/**
 * Returns the arrow-key focus stops of the grouped expense list: one per rendered row, except the children rows of
 * wide layouts, which the arrow keys skip so focus goes from one group's header to the next.
 */
function buildGroupedFocusStops({listData}: BuildGroupedFocusStopsParams): SearchListFocusStop[] {
    const stops: SearchListFocusStop[] = [];

    for (const [rowIndex, item] of listData.entries()) {
        // Focus is tracked by key, so a row without one can't be told apart from the others.
        if (!item.keyForList || isGroupChildrenContainerItem(item)) {
            continue;
        }
        stops.push({keyForList: item.keyForList, rowIndex, isRow: true});
    }

    return stops;
}

export default buildGroupedFocusStops;
