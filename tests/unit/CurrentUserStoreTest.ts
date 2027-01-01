import {getCurrentUserAccountID, hasAuthToken} from '@libs/CurrentUserStore';

import ONYXKEYS from '@src/ONYXKEYS';

import Onyx from 'react-native-onyx';

describe('hasAuthToken', () => {
    beforeAll(() => {
        Onyx.init({keys: ONYXKEYS});
    });

    beforeEach(() => Onyx.clear());

    it('returns false while the session holds no auth token', () =>
        Onyx.merge(ONYXKEYS.SESSION, {email: 'user@test.com'}).then(() => {
            expect(hasAuthToken()).toBe(false);
        }));

    it('returns true once the session holds an auth token', () =>
        Onyx.merge(ONYXKEYS.SESSION, {authToken: 'abc123'}).then(() => {
            expect(hasAuthToken()).toBe(true);
        }));

    it('returns false again once the auth token is cleared', () =>
        Onyx.merge(ONYXKEYS.SESSION, {authToken: 'abc123'})
            .then(() => Onyx.merge(ONYXKEYS.SESSION, {authToken: null}))
            .then(() => {
                expect(hasAuthToken()).toBe(false);
            }));
});

describe('getCurrentUserAccountID', () => {
    beforeAll(() => {
        Onyx.init({keys: ONYXKEYS});
    });

    it('follows the account of the session', async () => {
        // Given a signed-in account
        await Onyx.merge(ONYXKEYS.SESSION, {accountID: 1});
        expect(getCurrentUserAccountID()).toBe(1);

        // When another account signs in
        await Onyx.merge(ONYXKEYS.SESSION, {accountID: 2});

        // Then its ID is returned, because callers compare it with the account they started under
        expect(getCurrentUserAccountID()).toBe(2);

        // When the session is cleared
        await Onyx.clear();

        // Then no account is left, so nothing can match the previous one
        expect(getCurrentUserAccountID()).toBeUndefined();
    });
});
