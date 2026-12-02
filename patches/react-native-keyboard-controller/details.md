# `react-native-keyboard-controller` patches

### [react-native-keyboard-controller+1.22.4+001+fix-insets-in-landscape.patch](react-native-keyboard-controller+1.22.4+001+fix-insets-in-landscape.patch)

- Reason:
  
    ```
    In EdgeToEdgeReactViewGroup.setupWindowInsets(), the library unconditionally applies navBarInsets.left and navBarInsets.right as margins on the content view, even though the bottom margin is already conditional on navigationBarTranslucent. In landscape mode on Android, the navigation bar moves to the side of the screen, and these unconditional margins shrink the content area by the nav bar width. This causes useSafeAreaFrame() to report a reduced windowWidth and useSafeAreaInsets() to return 0 for left/right insets, since the SafeAreaProvider view no longer overlaps with the nav bar area. The patch makes left/right margins respect the same shouldApplyZeroPaddingBottom condition used for the bottom margin.
    ```
  
- Upstream PR/issue: -
- E/App issue: https://github.com/Expensify/App/issues/87307
- PR introducing patch: https://github.com/Expensify/App/pull/87376

### [react-native-keyboard-controller+1.22.4+002+apply-initial-keyboard-state-on-ui-thread.patch](react-native-keyboard-controller+1.22.4+002+apply-initial-keyboard-state-on-ui-thread.patch)

- Reason:
  
    ```
    KeyboardAvoidingView sets its starting keyboard state from the JS thread when it mounts. Reanimated applies those writes on the UI thread later, once the JS thread is free. When a screen opens with a focused input, such as a chat with a draft, the keyboard can open before that happens. The late writes then reset the view to "keyboard closed, height 0", so it never adds the bottom padding and the composer stays behind the keyboard. The patch applies the starting state on the UI thread and skips it if a keyboard event arrived after the keyboard handlers were attached. The same sync runs again whenever the handlers are attached again. That happens when a frozen screen, such as a chat covered by another screen, becomes visible. The keyboard may have opened or closed while it was frozen, and without the sync the chat kept the old keyboard padding below the composer. The autofocus part is the change from the upstream PR below.
    ```
  
- Upstream PR/issue: https://github.com/kirillzyusko/react-native-keyboard-controller/pull/1685
- E/App issue: https://github.com/Expensify/App/pull/100733#issuecomment-6411009930, https://github.com/Expensify/App/issues/106859
- PR introducing patch: https://github.com/Expensify/App/pull/106003

### [react-native-keyboard-controller+1.22.4+003+reset-keyboard-avoiding-style-when-disabled.patch](react-native-keyboard-controller+1.22.4+003+reset-keyboard-avoiding-style-when-disabled.patch)

- Reason:
  
    ```
    When KeyboardAvoidingView's `enabled` turns false, its animated style returns `{}`. Reanimated doesn't remove props an animated style set before, so a view disabled while the keyboard is open keeps its last keyboard padding. The report screen turns its KeyboardAvoidingView off on native while the chat list and composer follow the keyboard themselves, and turns it back on for layouts that need the resized screen (full-size composer, landscape). Without the reset, the padding left over after switching back stacked with the composer's own lift. The patch returns zeroed values for the behavior instead of `{}`.
    ```
  
- Upstream PR/issue: -
- E/App issue: https://github.com/Expensify/App/issues/105683
- PR introducing patch: -

### [react-native-keyboard-controller+1.22.4+004+sync-chat-scroll-view-with-open-keyboard-on-mount.patch](react-native-keyboard-controller+1.22.4+004+sync-chat-scroll-view-with-open-keyboard-on-mount.patch)

- Reason:
  
    ```
    KeyboardChatScrollView only reacts to keyboard events, so a list that mounts while the keyboard is already open starts with no keyboard padding and its content stays behind the keyboard. That happens when a report opens with a draft (the composer focuses right away) or when the report list remounts with a new key while the keyboard is up. The patch starts the padding from the current keyboard state on the UI thread when the list mounts, unless a keyboard event already arrived.
    ```
  
- Upstream PR/issue: -
- E/App issue: https://github.com/Expensify/App/issues/105683
- PR introducing patch: -

### [react-native-keyboard-controller+1.22.4+005+scroll-chat-scroll-view-with-command.patch](react-native-keyboard-controller+1.22.4+005+scroll-chat-scroll-view-with-command.patch)

- Reason:
  
    ```
    On iOS, KeyboardChatScrollView moves the list for the keyboard through an animated `contentOffset` prop, and only sends it when the offset changes. The next React render of the list puts back the `contentOffset` React rendered, so the list jumps away from the keyboard offset. In the report screen that happens whenever the list re-renders with the keyboard open, e.g. when a long-press menu opens, and when the keyboard comes back the lift is computed from the wrong position, leaving the newest messages behind the keyboard. The patch moves the list with a `scrollTo` command instead, which React renders don't undo. The command runs before the new keyboard inset reaches the scroll view, so the patch also turns on `scrollToOverflowEnabled` to stop React Native from clamping the offset to the old inset.
    ```
  
- Upstream PR/issue: -
- E/App issue: https://github.com/Expensify/App/issues/105683
- PR introducing patch: -

### [react-native-keyboard-controller+1.22.4+006+move-chat-scroll-view-on-instant-keyboard-transitions.patch](react-native-keyboard-controller+1.22.4+006+move-chat-scroll-view-on-instant-keyboard-transitions.patch)

- Reason:
  
    ```
    On Android, KeyboardChatScrollView changes the keyboard padding in `onStart`/`onEnd` and scrolls the content back into place in `onMove`. When the keyboard shows or hides without an animation, e.g. when a modal such as the report's long-press menu takes focus from the composer and gives it back, Android sends no `onMove`. The padding change was then never offset by a scroll, and each instant show or hide left the list one keyboard height away from where it was, so the newest messages ended up behind the keyboard. The patch runs the `onMove` logic for the final keyboard height in `onEnd` when no `onMove` arrived since `onStart`.
    ```
  
- Upstream PR/issue: -
- E/App issue: https://github.com/Expensify/App/issues/105683
- PR introducing patch: -
