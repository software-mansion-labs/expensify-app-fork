/**
 * Scroll offset of the newest end of the inverted report list. Outside iOS the keyboard inset doesn't move it.
 */
// The inset only moves the end on iOS; it's kept for the shared signature.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
function getNewestEndScrollOffset(_keyboardInset: number): number {
    return 0;
}

export default getNewestEndScrollOffset;
