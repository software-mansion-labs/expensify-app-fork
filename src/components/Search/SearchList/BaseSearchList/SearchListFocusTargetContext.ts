/** Lets targets nested in a row, like an open group's expenses, join the list's arrow-key focus, since only the row knows where they are */
import type {ExtendedTargetedEvent} from '@components/SelectionList/ListItem/types';

import type {ComponentRef, RefObject} from 'react';
import type {NativeSyntheticEvent, View} from 'react-native';

import {createContext, useContext} from 'react';

type SearchListFocusTarget = {
    /** The element the list measures to scroll the target into view */
    ref: RefObject<ComponentRef<typeof View> | null>;

    /** What Enter does while the target has focus, matching a click on it. Without it, Enter does nothing there. */
    activate?: () => void;
};

type SearchListFocusTargetContextValue = {
    /**
     * Moves the list's arrow-key focus to the target with this key
     * @returns whether the list has a focus stop for the key. Without one, the row around the target keeps the focus.
     */
    moveFocusToTarget: (keyForList: string, event: NativeSyntheticEvent<ExtendedTargetedEvent>) => boolean;

    /** @returns the function that unregisters the target */
    registerFocusTarget: (keyForList: string, target: SearchListFocusTarget) => () => void;
};

const defaultValue: SearchListFocusTargetContextValue = {
    moveFocusToTarget: () => false,
    registerFocusTarget: () => () => {},
};

const SearchListFocusTargetContext = createContext<SearchListFocusTargetContextValue>(defaultValue);

function useSearchListFocusTargetContext() {
    return useContext(SearchListFocusTargetContext);
}

export default SearchListFocusTargetContext;
export {useSearchListFocusTargetContext};
export type {SearchListFocusTarget, SearchListFocusTargetContextValue};
