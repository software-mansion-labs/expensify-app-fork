/**
 * A Home to-do card for one of the user's own expenses with a violation they can fix. A category violation is fixed
 * right on the card with the category picker. Any other violation opens the expense, where the field can be edited.
 */
import Button from '@components/Button';
import usePopoverEditState from '@components/EditableCell/usePopoverEditState';
import TransactionPreview from '@components/ReportActionItem/TransactionPreview';
import type {ListItem} from '@components/SelectionList/types';
import StatusBadge from '@components/StatusBadge';
import Text from '@components/Text';
import InlineCategoryPicker from '@components/TransactionItemRow/DataCells/InlineCategoryPicker';

import useLocalize from '@hooks/useLocalize';
import useNavigateToTransactionThread from '@hooks/useNavigateToTransactionThread';
import useOnyx from '@hooks/useOnyx';
import useTheme from '@hooks/useTheme';
import useThemeStyles from '@hooks/useThemeStyles';
import useTransactionInlineEdit from '@hooks/useTransactionInlineEdit';
import {violationNameToField} from '@hooks/useViolations';

import {isCategoryMissing} from '@libs/CategoryUtils';
import getNonEmptyStringOnyxID from '@libs/getNonEmptyStringOnyxID';
import {getIOUActionForTransactionID} from '@libs/ReportActionsUtils';
import {getReportStatusColorStyle, getReportStatusTranslation} from '@libs/ReportUtils';

import CONST from '@src/CONST';
import ONYXKEYS from '@src/ONYXKEYS';
import ROUTES from '@src/ROUTES';

import React from 'react';
import {View} from 'react-native';

import SwipeableTodoCard from './SwipeableTodoCard';
import TodoCardFrame from './TodoCardFrame';

type FixTodoCardProps = {
    reportID: string;
    transactionID: string;

    /** Called when the user skips the card with the button or by swiping it to the left */
    onSkip: () => void;
};

function FixTodoCard({reportID, transactionID, onSkip}: FixTodoCardProps) {
    const styles = useThemeStyles();
    const theme = useTheme();
    const {translate} = useLocalize();
    const [report] = useOnyx(`${ONYXKEYS.COLLECTION.REPORT}${reportID}`);
    const [chatReport] = useOnyx(`${ONYXKEYS.COLLECTION.REPORT}${getNonEmptyStringOnyxID(report?.chatReportID)}`);
    const [transaction] = useOnyx(`${ONYXKEYS.COLLECTION.TRANSACTION}${transactionID}`);
    const [reportActions] = useOnyx(`${ONYXKEYS.COLLECTION.REPORT_ACTIONS}${reportID}`);
    // The card shows only the flagged expense, but the header counts the whole report, as the report preview does
    const [reportExpenseCount = 1] = useOnyx(ONYXKEYS.DERIVED.REPORT_TRANSACTIONS_AND_VIOLATIONS, {
        selector: (reportsTransactionsAndViolations) => Object.keys(reportsTransactionsAndViolations?.[reportID]?.transactions ?? {}).length || undefined,
    });
    const [hasCategoryViolation] = useOnyx(`${ONYXKEYS.COLLECTION.TRANSACTION_VIOLATIONS}${transactionID}`, {
        selector: (violations) => !!violations?.some((violation) => violationNameToField[violation.name]?.(violation) === 'category'),
    });
    const navigateToTransactionThread = useNavigateToTransactionThread();
    const {canEditCategory, onEditCategory} = useTransactionInlineEdit({transactionID});

    const reportActionList = Object.values(reportActions ?? {});
    const iouAction = getIOUActionForTransactionID(reportActionList, transactionID);
    const selectedCategory = isCategoryMissing(transaction?.category) ? '' : (transaction?.category ?? '');
    const canFixCategory = !!hasCategoryViolation && canEditCategory;

    const {anchorRef, isPopoverVisible, popoverPosition, popoverHeight, anchorAlignment, shouldOpenAbove, startEditing, cancelEditing, handleSave} = usePopoverEditState({
        canEdit: canFixCategory,
        value: selectedCategory,
        onSave: onEditCategory,
    });

    const openExpense = () => {
        navigateToTransactionThread({
            transactionID,
            reportActions: reportActionList,
            report,
            transaction,
            siblingTransactionIDs: [transactionID],
            backTo: ROUTES.HOME,
        });
    };

    const fixExpense = () => {
        if (canFixCategory) {
            startEditing();
            return;
        }
        openExpense();
    };

    const saveCategory = (item: ListItem) => {
        handleSave(item.keyForList);
    };

    const reportStatus = getReportStatusTranslation({stateNum: report?.stateNum, statusNum: report?.statusNum, translate});
    const reportStatusColorStyle = getReportStatusColorStyle(theme, report?.stateNum, report?.statusNum);

    return (
        <SwipeableTodoCard
            onSwipeLeft={onSkip}
            onSwipeRight={fixExpense}
        >
            <TodoCardFrame onSkip={onSkip}>
                <View style={[styles.p4, styles.gap4]}>
                    <View style={styles.gap1}>
                        <Text
                            style={styles.headerText}
                            numberOfLines={1}
                        >
                            {report?.reportName}
                        </Text>
                        <View style={[styles.flexRow, styles.alignItemsCenter]}>
                            {!!reportStatus && (
                                <StatusBadge
                                    text={reportStatus}
                                    backgroundColor={reportStatusColorStyle?.backgroundColor}
                                    textColor={reportStatusColorStyle?.textColor}
                                    badgeStyles={styles.mr1}
                                />
                            )}
                            <Text style={[styles.textLabelSupporting, styles.lh16]}>{translate('iou.expenseCount', {count: reportExpenseCount})}</Text>
                        </View>
                    </View>
                    <TransactionPreview
                        iouReportID={reportID}
                        reportID={reportID}
                        chatReport={chatReport}
                        action={iouAction}
                        transactionID={transactionID}
                        transactionPreviewWidth="100%"
                        isBillSplit={false}
                        isTrackExpense={false}
                        onPreviewPressed={openExpense}
                    />
                    <View style={[styles.flexRow, styles.gap2]}>
                        <Button
                            style={styles.flex1}
                            onPress={openExpense}
                            sentryLabel={CONST.SENTRY_LABEL.HOME_PAGE.TODO_CARD_VIEW}
                        >
                            <Button.Text>{translate('common.view')}</Button.Text>
                        </Button>
                        <View
                            ref={anchorRef}
                            style={styles.flex1}
                        >
                            <Button
                                variant={CONST.BUTTON_VARIANT.DANGER}
                                onPress={fixExpense}
                                sentryLabel={CONST.SENTRY_LABEL.HOME_PAGE.TODO_CARD_FIX}
                            >
                                <Button.Text>{translate('homePage.forYouSection.fix')}</Button.Text>
                            </Button>
                        </View>
                    </View>
                </View>
            </TodoCardFrame>
            {canFixCategory && (
                <InlineCategoryPicker
                    policyID={report?.policyID}
                    onSave={onEditCategory}
                    selectedCategory={selectedCategory}
                    isVisible={isPopoverVisible}
                    onClose={cancelEditing}
                    anchorPosition={popoverPosition}
                    anchorAlignment={anchorAlignment}
                    popoverHeight={popoverHeight}
                    shouldMeasureAnchorPositionFromTop={!shouldOpenAbove}
                    shouldSwitchPositionIfOverflow={false}
                    onSelected={saveCategory}
                    ownerAccountID={report?.ownerAccountID}
                />
            )}
        </SwipeableTodoCard>
    );
}

export default FixTodoCard;
