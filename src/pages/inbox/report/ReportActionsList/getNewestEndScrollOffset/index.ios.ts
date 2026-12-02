/**
 * Scroll offset of the newest end of the inverted report list. On iOS the keyboard inset is a native contentInset, so
 * the end moves to a negative offset while the keyboard is open.
 */
function getNewestEndScrollOffset(keyboardInset: number): number {
    return -keyboardInset;
}

export default getNewestEndScrollOffset;
