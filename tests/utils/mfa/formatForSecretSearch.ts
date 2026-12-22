/** Turns everything a mock received into text, so a test can check that private data isn't in it. */
import {inspect} from 'node:util';

/** `JSON.stringify` drops the message of an `Error`, which is exactly where private data could hide. */
function formatForSecretSearch(value: unknown): string {
    return inspect(value, {depth: null, maxArrayLength: null, maxStringLength: null});
}

export default formatForSecretSearch;
