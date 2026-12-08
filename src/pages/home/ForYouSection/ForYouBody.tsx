/**
 * The For You card's body. One shimmer block stands in for the whole body during app load, rather than each
 * group deferring on its own, so no heading or row appears mid-load as its data lands.
 */
import useLocalize from '@hooks/useLocalize';

import HomeTaskGroup from '@pages/home/HomeTaskGroup';

import CONST from '@src/CONST';

import React from 'react';

import ForYouSkeleton from './ForYouSkeleton';

type ForYouBodyProps = {
    isInitialLoad: boolean;

    /** Only consulted while loading: a user known to be mid-onboarding gets no shimmer, since the body it stands in for is empty */
    shouldShowSkeleton: boolean;

    timeSensitiveRows: React.ReactNode[];

    /** The to-do card decks, shown between the time-sensitive group and the remaining to-dos */
    children: React.ReactNode;

    /** To-dos that aren't cards, such as domain requests, listed below the decks */
    todoRows: React.ReactNode[];
};

function ForYouBody({isInitialLoad, shouldShowSkeleton, timeSensitiveRows, children, todoRows}: ForYouBodyProps) {
    const {translate} = useLocalize();

    if (isInitialLoad) {
        return shouldShowSkeleton ? <ForYouSkeleton /> : null;
    }

    return (
        <>
            <HomeTaskGroup
                title={translate('homePage.timeSensitiveSection.title')}
                rows={timeSensitiveRows}
                expandToggleSentryLabel={CONST.SENTRY_LABEL.HOME_PAGE.SECTION_EXPAND_TOGGLE_TIME_SENSITIVE}
            />
            {children}
            <HomeTaskGroup
                title={translate('homePage.toDos')}
                rows={todoRows}
                expandToggleSentryLabel={CONST.SENTRY_LABEL.HOME_PAGE.SECTION_EXPAND_TOGGLE_TO_DOS}
                reducedTopGap={timeSensitiveRows.length > 0}
            />
        </>
    );
}

export default ForYouBody;
