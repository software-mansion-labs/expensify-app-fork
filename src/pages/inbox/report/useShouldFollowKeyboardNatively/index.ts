/** Web has no keyboard frame events to follow, so the report screen always resizes through its KeyboardAvoidingView. */
// The report ID only matters on native, where the report's layout decides; it's kept for the shared signature.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
function useShouldFollowKeyboardNatively(_reportID: string | undefined): boolean {
    return false;
}

export default useShouldFollowKeyboardNatively;
