import {requestRegistrationChallenge, revealPINForCard} from '@libs/actions/MultifactorAuthentication';
import {makeRequestWithSideEffects} from '@libs/API';
import {SIDE_EFFECT_REQUEST_COMMANDS} from '@libs/API/types';
import Log from '@libs/Log';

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

    it('logs an unexpected exception by its name, without its text', async () => {
        // Given a PIN reveal that throws an error quoting the PIN
        const pinMarker = 'pin-4321';
        const logSpy = jest.spyOn(Log, 'hmmm').mockImplementation(() => {});
        mockMakeRequestWithSideEffects.mockRejectedValue(new TypeError(`Cannot read ${pinMarker}`));

        // When the reveal fails
        await revealPINForCard({
            cardID: '1',
            signedChallenge: {rawId: 'key', type: 'public-key', response: {authenticatorData: 'auth', clientDataJSON: 'client', signature: 'signature'}},
            authenticationMethod: 'BIOMETRIC_FACE',
        });

        // Then the line has the prefix and the key that reach Sentry, and the text of the error is left out because it can hold user data
        expect(logSpy.mock.calls).toEqual([['[MFA] Failed to reveal PIN for card', {mfa: {errorName: 'TypeError', errorCode: undefined}}]]);
        expect(JSON.stringify(logSpy.mock.calls)).not.toContain(pinMarker);
        logSpy.mockRestore();
    });
});
