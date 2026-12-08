import ONYXKEYS from '@src/ONYXKEYS';

import Onyx from 'react-native-onyx';

/**
 * "Skip for now" on a Home to-do card hides it until the user asks for skipped cards back or reloads the app. The
 * skipped cards are kept in memory only, so nothing is sent to the server.
 */

function skipHomeTodo(todoKey: string) {
    return Onyx.merge(ONYXKEYS.RAM_ONLY_HOME_SKIPPED_TODOS, {[todoKey]: true});
}

function restoreSkippedHomeTodos() {
    return Onyx.set(ONYXKEYS.RAM_ONLY_HOME_SKIPPED_TODOS, null);
}

export {skipHomeTodo, restoreSkippedHomeTodos};
