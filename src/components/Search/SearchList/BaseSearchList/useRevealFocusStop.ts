/** Scrolls the Search list just far enough to show the focus stop the arrow keys moved to. */
import type {SearchListItem} from '@components/Search/SearchList/ListItem/types';

import getScrollDeltaToReveal from '@libs/getScrollDeltaToReveal';

import type {FlashListRef} from '@shopify/flash-list';
import type {RefObject} from 'react';

import {useEffect, useRef} from 'react';

import type {SearchListFocusTarget} from './SearchListFocusTargetContext';
import type {SearchListFocusStop} from './types';

type UseRevealFocusStopParams = {
    listRef: RefObject<FlashListRef<SearchListItem> | null>;

    /** Nested targets by key, which are measured in place of the row that holds them */
    focusTargetsRef: RefObject<Map<string, SearchListFocusTarget>>;

    /** How much of the list's top a floating header and a sticky column header cover */
    topInset: number;

    /** How much of the list's bottom a floating tab bar or bulk action bar covers */
    bottomInset: number;

    /** Scrolling while a cell is edited would blur it or move it out from under the cursor */
    isCellEditInProgress: boolean;
};

function isElement(node: unknown): node is Element {
    return typeof Element !== 'undefined' && node instanceof Element;
}

function cancelFrame(frameID: number | undefined) {
    if (frameID === undefined) {
        return;
    }
    cancelAnimationFrame(frameID);
}

/**
 * Returns a function that scrolls the Search list just far enough to show a focus stop, and not at all when it is already
 * in view, so stepping through an open group doesn't throw its rows out of sight.
 */
function useRevealFocusStop({listRef, focusTargetsRef, topInset, bottomInset, isCellEditInProgress}: UseRevealFocusStopParams) {
    const retryFrameRef = useRef<number | undefined>(undefined);

    useEffect(() => () => cancelFrame(retryFrameRef.current), []);

    const revealFocusStop = (stop: SearchListFocusStop, canRetry = true) => {
        // A retry still queued for a stop the focus already left would scroll the list back to it.
        cancelFrame(retryFrameRef.current);
        const list = listRef.current;
        if (!list || isCellEditInProgress) {
            return;
        }

        const stickyRowHeight = stop.stickyRowIndex === undefined ? 0 : (list.getLayout(stop.stickyRowIndex)?.height ?? 0);
        // What the header, a sticky group row and the tab bar cover isn't visible.
        const visibleTop = topInset + stickyRowHeight;
        const visibleHeight = list.getWindowSize().height - visibleTop - bottomInset;
        const targetNode = focusTargetsRef.current.get(stop.keyForList)?.ref.current;
        const scrollableNode: unknown = list.getScrollableNode();

        let scrollOffset: number;
        let top: number;
        let height: number;
        let isRowTallerThanList = false;
        if (isElement(targetNode) && isElement(scrollableNode)) {
            // The element's offset is current even right after a jump, unlike the list's own.
            scrollOffset = scrollableNode.scrollTop;
            const targetRect = targetNode.getBoundingClientRect();
            top = targetRect.top - scrollableNode.getBoundingClientRect().top;
            height = targetRect.height;
        } else {
            const rowLayout = list.getLayout(stop.rowIndex);
            if (!rowLayout) {
                return;
            }
            scrollOffset = list.getAbsoluteLastScrollOffset();
            top = rowLayout.y + list.getFirstItemOffset() - scrollOffset;

            // An open group's header is at the top of its row, and revealing a row taller than the list would show its
            // bottom instead. Like a nested target whose row isn't rendered, it's measured again once the row is in view.
            isRowTallerThanList = stop.isRow && rowLayout.height > visibleHeight;
            height = stop.isRow && !isRowTallerThanList ? rowLayout.height : 0;
        }

        const shouldMeasureAgain = (!stop.isRow || isRowTallerThanList) && !targetNode && canRetry;
        const delta = getScrollDeltaToReveal({top, height}, {top: visibleTop, height: visibleHeight});

        // The browser stops a scroll at either end of the list, so only an offset inside it really moves the list.
        const maxScrollOffset = isElement(scrollableNode) ? scrollableNode.scrollHeight - scrollableNode.clientHeight : Infinity;
        const nextScrollOffset = Math.max(0, Math.min(scrollOffset + delta, maxScrollOffset));
        if (nextScrollOffset !== scrollOffset) {
            // An announced scroll holds back FlashList's cell reordering until it ends, so only a real one is announced.
            list.announceProgrammaticScroll();

            // A jump to a row that will be measured again isn't animated, so the second scroll starts where it landed.
            list.scrollToOffset({offset: nextScrollOffset, animated: !shouldMeasureAgain});
        }

        if (!shouldMeasureAgain) {
            return;
        }

        // The row renders its nested targets, and they register, in the frames after it scrolls into view.
        retryFrameRef.current = requestAnimationFrame(() => {
            retryFrameRef.current = undefined;
            revealFocusStop(stop, false);
        });
    };

    return revealFocusStop;
}

export default useRevealFocusStop;
