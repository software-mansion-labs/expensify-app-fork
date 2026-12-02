import {renderScrollComponent as renderActionSheetAwareScrollView} from '@components/ActionSheetAwareScrollView';

// Web has no keyboard frame events to follow, so the screen's KeyboardAvoidingView keeps handling the keyboard there.
export default renderActionSheetAwareScrollView;
