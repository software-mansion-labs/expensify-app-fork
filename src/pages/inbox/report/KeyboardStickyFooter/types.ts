import type ChildrenProps from '@src/types/utils/ChildrenProps';

type KeyboardStickyFooterProps = ChildrenProps & {
    /** Whether the footer moves with the keyboard. Off while the screen resizes for the keyboard instead. */
    isEnabled: boolean;
};

export default KeyboardStickyFooterProps;
