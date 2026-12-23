import createActors from '@components/MultifactorAuthentication/machine/mfaActors';
import type {CancelScenarioInput} from '@components/MultifactorAuthentication/machine/types';

import {createLocalMFAError, createMFAErrorFromApiResponse} from '@libs/MultifactorAuthentication/shared/MFAResult';

import CONST from '@src/CONST';

import {createActor, waitFor} from 'xstate';

const REASON = CONST.MULTIFACTOR_AUTHENTICATION.REASON;
const PAYLOAD = {transactionID: 'txn-cancel'};
const ACCOUNT_ID = 12;

/** Runs the machine's real `cancelScenario` actor logic to completion and returns its final snapshot. */
async function runCancelScenarioActor(input: CancelScenarioInput) {
    const {cancelScenario} = createActors();
    const actorRef = createActor(cancelScenario, {input});
    actorRef.start();
    await waitFor(actorRef, (snapshot) => snapshot.status !== 'active');
    return actorRef.getSnapshot();
}

describe('cancelScenario actor', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    describe('with a scenario onCancel', () => {
        it('awaits it with the unchanged payload and the account of the flow and returns its error', async () => {
            // Given a scenario whose onCancel denies the transaction on the backend
            const deniedError = createMFAErrorFromApiResponse(200, REASON.FLOW_OUTCOMES.TRANSACTION_DENIED, undefined);
            const onCancel = jest.fn().mockResolvedValue(deniedError);

            // When the cancel runs
            const snapshot = await runCancelScenarioActor({onCancel, payload: PAYLOAD, accountID: ACCOUNT_ID});

            // Then onCancel gets the payload and the account untouched, and its error becomes the flow's failure so the outcome path reports the deny
            expect(onCancel).toHaveBeenCalledTimes(1);
            expect(onCancel).toHaveBeenCalledWith(PAYLOAD, ACCOUNT_ID);
            expect(snapshot.output).toBe(deniedError);
        });

        it('rejects when onCancel throws, so the machine routes it as an unhandled exception', async () => {
            // Given a scenario onCancel that throws instead of returning an error
            // When the cancel runs
            // Then the actor rejects, so the machine's error handler fails the flow instead of leaving it stuck
            await expect(runCancelScenarioActor({onCancel: jest.fn().mockRejectedValue(new Error('Deny exploded')), payload: PAYLOAD, accountID: ACCOUNT_ID})).rejects.toThrow(
                'Deny exploded',
            );
        });
    });

    describe('without a scenario onCancel', () => {
        it('returns the CANCELED error', async () => {
            // Given a scenario with no cancel logic of its own
            // When the cancel runs
            const snapshot = await runCancelScenarioActor({onCancel: undefined, payload: undefined, accountID: ACCOUNT_ID});

            // Then the flow fails with the generic CANCELED error, so the outcome path still has a reason to show and report
            expect(snapshot.output).toEqual(createLocalMFAError(REASON.LOCAL_ERRORS.CANCELED, 'User cancelled the MFA flow'));
        });
    });
});
