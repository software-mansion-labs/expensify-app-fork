/**
 * A Home to-do card for a report the user has to submit, approve, pay or export. The card body is the same report
 * preview the chat shows, so its View and main action buttons behave exactly as they do there.
 */
import useConfirmApproval from '@components/MoneyReportHeaderPrimaryAction/useConfirmApproval';
import MoneyRequestReportPreview from '@components/ReportActionItem/MoneyRequestReportPreview';
import {ShowContextMenuStateContext} from '@components/ShowContextMenuContext';
import {defaultShowContextMenuStateContextValue} from '@components/ShowContextMenuContext/default';
import type {ShowContextMenuStateContextType} from '@components/ShowContextMenuContext/types';

import useOnyx from '@hooks/useOnyx';
import useReportIsArchived from '@hooks/useReportIsArchived';

import getNonEmptyStringOnyxID from '@libs/getNonEmptyStringOnyxID';

import CONST from '@src/CONST';
import ONYXKEYS from '@src/ONYXKEYS';
import type {Report, ReportAction} from '@src/types/onyx';

import noop from 'lodash/noop';
import React from 'react';

import type {HomeTodoDeckKey} from './getHomeTodoDecks';

import SwipeableTodoCard from './SwipeableTodoCard';
import TodoCardFrame from './TodoCardFrame';

// The chat's long-press menu acts on the chat message, which Home doesn't show
const NO_CONTEXT_MENU_STATE: ShowContextMenuStateContextType = {...defaultShowContextMenuStateContextValue, shouldDisplayContextMenu: false};

type ReportTodoCardProps = {
    /** The approve deck lets the user swipe a card to the right to approve it; the other decks only offer their button */
    deckKey: HomeTodoDeckKey;

    reportID: string;

    /** Called when the user skips the card with the button or by swiping it to the left */
    onSkip: () => void;
};

/**
 * The preview needs the chat's report preview action, which is only in Onyx once the chat's actions were loaded.
 * Until then, a stand-in built from the report gives the preview the fields it reads: the linked report and its type.
 */
function buildReportPreviewActionFromReport(report: Report): ReportAction<typeof CONST.REPORT.ACTIONS.TYPE.REPORT_PREVIEW> {
    return {
        reportActionID: report.parentReportActionID ?? report.reportID,
        reportID: report.chatReportID,
        actionName: CONST.REPORT.ACTIONS.TYPE.REPORT_PREVIEW,
        created: report.created ?? '',
        childReportID: report.reportID,
        childType: report.type,
        originalMessage: {linkedReportID: report.reportID},
    };
}

function ReportTodoCardBody({reportID, onSkip}: Omit<ReportTodoCardProps, 'deckKey'>) {
    const [report] = useOnyx(`${ONYXKEYS.COLLECTION.REPORT}${reportID}`);
    const chatReportID = report?.chatReportID;
    const parentReportActionID = report?.parentReportActionID;
    const [chatReport] = useOnyx(`${ONYXKEYS.COLLECTION.REPORT}${getNonEmptyStringOnyxID(chatReportID)}`);
    const [reportPreviewAction] = useOnyx(`${ONYXKEYS.COLLECTION.REPORT_ACTIONS}${getNonEmptyStringOnyxID(chatReportID)}`, {
        selector: (reportActions) => (parentReportActionID ? reportActions?.[parentReportActionID] : undefined),
    });

    if (!report) {
        return null;
    }

    return (
        <TodoCardFrame onSkip={onSkip}>
            <ShowContextMenuStateContext.Provider value={NO_CONTEXT_MENU_STATE}>
                <MoneyRequestReportPreview
                    iouReportID={reportID}
                    iouReport={report}
                    policyID={report.policyID}
                    chatReportID={chatReportID}
                    chatReport={chatReport}
                    action={reportPreviewAction ?? buildReportPreviewActionFromReport(report)}
                />
            </ShowContextMenuStateContext.Provider>
        </TodoCardFrame>
    );
}

type ApproveReportTodoCardProps = Omit<ReportTodoCardProps, 'deckKey'> & {
    isSwipeEnabled: boolean;
};

function ApproveReportTodoCard({reportID, onSkip, isSwipeEnabled}: ApproveReportTodoCardProps) {
    const [chatReportID] = useOnyx(`${ONYXKEYS.COLLECTION.REPORT}${reportID}`, {selector: (report) => report?.chatReportID});
    const isChatReportArchived = useReportIsArchived(chatReportID);
    // The card leaves the deck as soon as the report is approved, so there is no approved animation to start
    const {confirmApproval, isAnyTransactionOnHold} = useConfirmApproval(reportID, noop, isChatReportArchived);

    return (
        <SwipeableTodoCard
            onSwipeLeft={onSkip}
            // With held expenses the user has to pick between approving all or only the rest, which only the button's menu offers
            onSwipeRight={isAnyTransactionOnHold ? undefined : confirmApproval}
            isSwipeEnabled={isSwipeEnabled}
        >
            <ReportTodoCardBody
                reportID={reportID}
                onSkip={onSkip}
            />
        </SwipeableTodoCard>
    );
}

function ReportTodoCard({deckKey, reportID, onSkip}: ReportTodoCardProps) {
    // A report with several expenses shows them in a horizontal carousel, and dragging it must scroll the carousel
    const [isSwipeEnabled = true] = useOnyx(ONYXKEYS.DERIVED.REPORT_TRANSACTIONS_AND_VIOLATIONS, {
        selector: (reportsTransactionsAndViolations) => Object.keys(reportsTransactionsAndViolations?.[reportID]?.transactions ?? {}).length <= 1,
    });

    if (deckKey === CONST.SEARCH.SEARCH_KEYS.APPROVE) {
        return (
            <ApproveReportTodoCard
                reportID={reportID}
                onSkip={onSkip}
                isSwipeEnabled={isSwipeEnabled}
            />
        );
    }

    // Submitting, paying and exporting can open a menu or a popover anchored to their button, so the card only
    // offers them through the button and swiping it to the right does nothing
    return (
        <SwipeableTodoCard
            onSwipeLeft={onSkip}
            isSwipeEnabled={isSwipeEnabled}
        >
            <ReportTodoCardBody
                reportID={reportID}
                onSkip={onSkip}
            />
        </SwipeableTodoCard>
    );
}

export default ReportTodoCard;
