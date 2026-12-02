import type KeyboardStickyFooterProps from './types';

// Web keeps the screen's KeyboardAvoidingView, so the composer doesn't move on its own there.
function KeyboardStickyFooter({children}: KeyboardStickyFooterProps) {
    return children;
}

export default KeyboardStickyFooter;
