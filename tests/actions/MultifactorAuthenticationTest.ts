import {requestRegistrationChallenge, revealPINForCard} from '@libs/actions/MultifactorAuthentication';
import {makeRequestWithSideEffects} from '@libs/API';
import {SIDE_EFFECT_REQUEST_COMMANDS} from '@libs/API/types';
import Log from '@libs/Log';
import MARQETA_VALUES from '@libs/MultifactorAuthentication/shared/MarqetaValues';

import CONST from '@src/CONST';
import ONYXKEYS from '@src/ONYXKEYS';

import Onyx from 'react-native-onyx';

jest.mock('@libs/API');

const mockMakeRequestWithSideEffects = jest.mocked(makeRequestWithSideEffects);
const VALIDATE_CODE = '123456';

describe('actions/MultifactorAuthentication', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockMakeRequestWithSideEffects.mockResolvedValue(undefined);
    });

    it('marks the validate-code form as loading while requesting a registration challenge', async () => {
        await requestRegistrationChallenge(VALIDATE_CODE);

        expect(mockMakeRequestWithSideEffects).toHaveBeenCalledWith(
            SIDE_EFFECT_REQUEST_COMMANDS.REQUEST_AUTHENTICATION_CHALLENGE,
            {
                challengeType: 'registration',
                validateCode: VALIDATE_CODE,
            },
            expect.objectContaining({
                optimisticData: expect.arrayContaining([
                    {
                        key: ONYXKEYS.ACCOUNT,
                        onyxMethod: Onyx.METHOD.MERGE,
                        value: {
                            isLoading: true,
                            loadingForm: CONST.FORMS.VALIDATE_CODE_FORM,
                        },
                    },
                ]),
                finallyData: expect.arrayContaining([
                    {
                        key: ONYXKEYS.ACCOUNT,
                        onyxMethod: Onyx.METHOD.MERGE,
                        value: {
                            isLoading: false,
                            loadingForm: undefined,
                        },
                    },
                ]),
            }),
        );
    });

    it.each([
        {description: 'its name', error: new TypeError('Cannot read pin-4321'), expected: {errorName: 'TypeError', errorCode: undefined}},
        {
            description: 'its name and code',
            error: Object.assign(new Error('Cannot read pin-4321'), {code: 'E_NETWORK'}),
            expected: {errorName: 'Error', errorCode: 'E_NETWORK'},
        },
    ])('logs an unexpected exception by $description, without its text', async ({error, expected}) => {
        // Given a PIN reveal that throws an error quoting the PIN
        const logSpy = jest.spyOn(Log, 'hmmm').mockImplementation(() => {});
        mockMakeRequestWithSideEffects.mockRejectedValue(error);

        // When the reveal fails
        await revealPINForCard({
            cardID: '1',
            signedChallenge: {rawId: 'key', type: CONST.PASSKEY_CREDENTIAL_TYPE, response: {authenticatorData: 'auth', clientDataJSON: 'client', signature: 'signature'}},
            authenticationMethod: MARQETA_VALUES.AUTHENTICATION_METHOD.BIOMETRIC_FACE,
        });

        // Then the line has the prefix and the key that reach Sentry, and the text of the error is left out because it can hold user data
        expect(logSpy.mock.calls).toEqual([['[MFA] Failed to reveal PIN for card', {mfa: expected}]]);
        logSpy.mockRestore();
    });
});
