/**
 * Whether the report's chat list and composer follow the keyboard on their own (KeyboardChatScrollView and
 * KeyboardStickyFooter) instead of the screen resizing through its KeyboardAvoidingView. Layouts that are sized from the
 * space left above the keyboard keep the resizing screen.
 */
import useConciergeAskState from '@hooks/useConciergeAskState';
import useOnyx from '@hooks/useOnyx';
import useResponsiveLayout from '@hooks/useResponsiveLayout';

import {isMoneyRequestReport} from '@libs/ReportUtils';

import ONYXKEYS from '@src/ONYXKEYS';
import {isEmptyObject} from '@src/types/utils/EmptyObject';

function useShouldFollowKeyboardNatively(reportID: string | undefined): boolean {
    const {isInLandscapeMode} = useResponsiveLayout();
    // The Concierge welcome is centered in the space left above the composer.
    const {shouldShowWelcome: isConciergeWelcomeShown} = useConciergeAskState(reportID);
    const [isComposerFullSize = false] = useOnyx(`${ONYXKEYS.COLLECTION.REPORT_IS_COMPOSER_FULL_SIZE}${reportID}`);
    // Expense reports can render a table instead of the chat list, and the table doesn't follow the keyboard.
    const [isExpenseReport = false] = useOnyx(`${ONYXKEYS.COLLECTION.REPORT}${reportID}`, {
        selector: (report) => !!report && isMoneyRequestReport(report),
    });
    // The report screen shows these errors in a row below the composer, which the keyboard would cover.
    const [hasReportErrorRow = false] = useOnyx(`${ONYXKEYS.COLLECTION.REPORT}${reportID}`, {
        selector: (report) => !isEmptyObject(report?.errorFields?.createReport ?? report?.errors),
    });

    return !isExpenseReport && !isComposerFullSize && !isConciergeWelcomeShown && !isInLandscapeMode && !hasReportErrorRow;
}

export default useShouldFollowKeyboardNatively;
