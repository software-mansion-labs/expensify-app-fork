import BaseWidgetItem from '@components/BaseWidgetItem';
import Button from '@components/Button';
import WidgetContainer from '@components/WidgetContainer';

import {useMemoizedLazyExpensifyIcons} from '@hooks/useLazyAsset';
import useLocalize from '@hooks/useLocalize';
import useOnyx from '@hooks/useOnyx';
import useThemeStyles from '@hooks/useThemeStyles';
import useTodoCounts from '@hooks/useTodoCounts';

import {restoreSkippedHomeTodos} from '@libs/actions/HomeTodoSkip';
import {setHasSeenForYouTodo} from '@libs/actions/Todos';

import useTimeSensitiveItems from '@pages/home/TimeSensitiveSection/useTimeSensitiveItems';

import CONST from '@src/CONST';
import ONYXKEYS from '@src/ONYXKEYS';
import {hasCompletedGuidedSetupFlowSelector} from '@src/selectors/Onboarding';

import {useIsFocused} from '@react-navigation/native';
import React, {useEffect} from 'react';
import {View} from 'react-native';

import ConciergePromptBox from './ConciergePromptBox';
import EmptyState from './EmptyState';
import ForYouBody from './ForYouBody';
import shouldHideForYouSection from './shouldHideForYouSection';
import getHomeTodoDecks from './TodoDecks/getHomeTodoDecks';
import TodoDecks from './TodoDecks/TodoDecks';
import useApproveAccountMergeRequests from './useApproveAccountMergeRequests';
import useClearHomeTodoReviewOnFocus from './useClearHomeTodoReviewOnFocus';
import useReviewDomainAdminRequests from './useReviewDomainAdminRequests';
import useReviewFlaggedExpenses from './useReviewFlaggedExpenses';

type ForYouSectionProps = {
    /** Whether the app load skeleton is showing. */
    isInitialLoad: boolean;

    /** Concierge "+" menu visibility, owned by HomePage so it survives this section's remount on breakpoint change. */
    isConciergeMenuVisible: boolean;
    setIsConciergeMenuVisible: React.Dispatch<React.SetStateAction<boolean>>;
};

function ForYouSection({isInitialLoad, isConciergeMenuVisible, setIsConciergeMenuVisible}: ForYouSectionProps) {
    const styles = useThemeStyles();
    const {translate} = useLocalize();
    const isFocused = useIsFocused();
    const {reportIDs: todoReportIDs} = useTodoCounts(isFocused, true);
    const [skippedTodos] = useOnyx(ONYXKEYS.RAM_ONLY_HOME_SKIPPED_TODOS);
    const [firstDayFreeTrial] = useOnyx(ONYXKEYS.NVP_FIRST_DAY_FREE_TRIAL);
    const [onboarding] = useOnyx(ONYXKEYS.NVP_ONBOARDING);
    const isOnboardingCompleted = hasCompletedGuidedSetupFlowSelector(onboarding);
    const [hasSeenForYouTodo = false] = useOnyx(ONYXKEYS.NVP_HAS_SEEN_FOR_YOU_TODO);
    const flaggedExpenses = useReviewFlaggedExpenses();
    const {count: domainAdminRequestsCount, reviewDomainAdminRequests} = useReviewDomainAdminRequests();
    const {count: accountMergeRequestsCount, approveAccountMergeRequests} = useApproveAccountMergeRequests();
    const timeSensitiveItems = useTimeSensitiveItems();
    useClearHomeTodoReviewOnFocus();

    const icons = useMemoizedLazyExpensifyIcons(['UserShield']);

    const todoItems = [
        {
            key: 'reviewDomainAdminRequests',
            sentryLabel: CONST.SENTRY_LABEL.HOME_PAGE.FOR_YOU_ITEM.REVIEW_DOMAIN_ADMIN_REQUESTS,
            buttonSentryLabel: CONST.SENTRY_LABEL.HOME_PAGE.FOR_YOU_ITEM_BUTTON.REVIEW_DOMAIN_ADMIN_REQUESTS,
            count: domainAdminRequestsCount,
            icon: icons.UserShield,
            translationKey: 'homePage.forYouSection.reviewDomainAdminRequests' as const,
            handler: reviewDomainAdminRequests,
        },
        {
            key: 'approveAccountMergeRequests',
            sentryLabel: CONST.SENTRY_LABEL.HOME_PAGE.FOR_YOU_ITEM.APPROVE_ACCOUNT_MERGE_REQUESTS,
            buttonSentryLabel: CONST.SENTRY_LABEL.HOME_PAGE.FOR_YOU_ITEM_BUTTON.APPROVE_ACCOUNT_MERGE_REQUESTS,
            count: accountMergeRequestsCount,
            icon: icons.UserShield,
            translationKey: 'homePage.forYouSection.approveAccountMergeRequests' as const,
            handler: approveAccountMergeRequests,
        },
    ].filter((item) => item.count > 0);

    const forYouRows: React.ReactNode[] = todoItems.map(({key, count, icon, translationKey, handler, sentryLabel, buttonSentryLabel}) => (
        <BaseWidgetItem
            key={key}
            sentryLabel={sentryLabel}
            buttonSentryLabel={buttonSentryLabel}
            icon={icon}
            title={translate(translationKey, {count})}
            ctaText={translate('homePage.forYouSection.begin')}
            onCtaPress={handler}
            buttonVariant={CONST.BUTTON_VARIANT.SUCCESS}
        />
    ));

    const {decks: todoDecks, hasSkippedCards} = getHomeTodoDecks(todoReportIDs, flaggedExpenses, skippedTodos);
    const hasAnyTodoCards = todoDecks.some((deck) => deck.cards.length > 0);

    const hasAnyTodos = hasAnyTodoCards || todoItems.length > 0;

    // Persist a one-time flag the first time a to-do appears so the section stays visible even when later empty.
    useEffect(() => {
        if (isInitialLoad || !hasAnyTodos || hasSeenForYouTodo) {
            return;
        }
        setHasSeenForYouTodo();
    }, [isInitialLoad, hasAnyTodos, hasSeenForYouTodo]);

    const hideForYou = shouldHideForYouSection({
        hasAnyTodos,
        hasSeenTodo: hasSeenForYouTodo,
        firstDayFreeTrial,
        cutoffDate: CONST.HOME.FOR_YOU_NEW_USER_CUTOFF_DATE,
        isOnboardingCompleted,
    });

    // A user known to be mid-onboarding has no body once loaded, so a shimmer would appear and then collapse
    // (see the flashing empty state in issue #81846). Every other case gets the skeleton, including one whose
    // onboarding NVP has not landed: the rest of the hide rules read NVPs that arrive with app load, and waiting
    // on them leaves the card a bare Concierge box for the whole load on a cold cache.
    const shouldShowSkeletonBody = isOnboardingCompleted !== false;

    const visibleForYouRows = hideForYou ? [] : forYouRows;

    // Once the decks are done, the empty state stands in for them only if nothing else in the card needs the user
    const shouldShowEmptyState = visibleForYouRows.length === 0 && timeSensitiveItems.length === 0;

    // Nothing but the Concierge box renders when the body is empty, which is the only case that needs the tighter
    // bottom padding. A visible For You card always has decks or the empty state in its body.
    const hasBodyContent = isInitialLoad ? shouldShowSkeletonBody : timeSensitiveItems.length > 0 || !hideForYou;

    // The card always renders so the Concierge input stays on the home page.
    return (
        <WidgetContainer
            containerStyles={hasBodyContent ? undefined : [styles.pb3]}
            titleContent={
                <ConciergePromptBox
                    isMenuVisible={isConciergeMenuVisible}
                    setIsMenuVisible={setIsConciergeMenuVisible}
                    isCopyLoading={isInitialLoad}
                />
            }
        >
            <ForYouBody
                isInitialLoad={isInitialLoad}
                shouldShowSkeleton={shouldShowSkeletonBody}
                timeSensitiveRows={timeSensitiveItems}
                todoRows={visibleForYouRows}
            >
                {!hideForYou && (
                    <TodoDecks decks={todoDecks}>
                        {shouldShowEmptyState && <EmptyState />}
                        {hasSkippedCards && (
                            <View style={[styles.alignItemsCenter, styles.mb5]}>
                                <Button
                                    size={CONST.BUTTON_SIZE.SMALL}
                                    onPress={restoreSkippedHomeTodos}
                                    sentryLabel={CONST.SENTRY_LABEL.HOME_PAGE.SHOW_SKIPPED_TODOS}
                                >
                                    <Button.Text>{translate('homePage.forYouSection.showSkippedItems')}</Button.Text>
                                </Button>
                            </View>
                        )}
                    </TodoDecks>
                )}
            </ForYouBody>
        </WidgetContainer>
    );
}

export default ForYouSection;
