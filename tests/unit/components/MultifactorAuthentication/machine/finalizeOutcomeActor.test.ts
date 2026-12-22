import createActors from '@components/MultifactorAuthentication/machine/mfaActors';
import type {FinalizeOutcomeInput} from '@components/MultifactorAuthentication/machine/types';

import {createLocalMFAError, createMFAErrorFromApiResponse} from '@libs/MultifactorAuthentication/shared/MFAResult';

import CONST from '@src/CONST';

import {MFA_TEST_SCENARIO_RESPONSE} from 'tests/utils/mfa/flowFixtures';
import {createActor, waitFor} from 'xstate';

const REASON = CONST.MULTIFACTOR_AUTHENTICATION.REASON;
const CALLBACK_RESPONSE = CONST.MULTIFACTOR_AUTHENTICATION.CALLBACK_RESPONSE;

function buildInput(overrides: Partial<FinalizeOutcomeInput> = {}): FinalizeOutcomeInput {
    return {
        callback: jest.fn().mockResolvedValue(CALLBACK_RESPONSE.SHOW_OUTCOME_SCREEN),
        payload: undefined,
        scenarioResponse: MFA_TEST_SCENARIO_RESPONSE,
        error: undefined,
        isCancelConfirmed: false,
        ...overrides,
    };
}

/** Runs the machine's real `finalizeOutcome` actor logic to completion and returns its final snapshot. */
async function runFinalizeOutcomeActor(input: FinalizeOutcomeInput) {
    const {finalizeOutcome} = createActors();
    const actorRef = createActor(finalizeOutcome, {input});
    actorRef.start();
    await waitFor(actorRef, (snapshot) => snapshot.status !== 'active');
    return actorRef.getSnapshot();
}

describe('finalizeOutcome actor', () => {
    it('derives the callback input from the scenario response and forwards the payload unchanged', async () => {
        const callback = jest.fn().mockResolvedValue(CALLBACK_RESPONSE.SHOW_OUTCOME_SCREEN);
        const input = buildInput({
            callback,
            scenarioResponse: {httpStatusCode: 200, reason: REASON.FLOW_OUTCOMES.TRANSACTION_DENIED, message: 'not part of the callback input', body: {pin: '1234'}},
            payload: {transactionID: 'txn-1'},
        });

        const snapshot = await runFinalizeOutcomeActor(input);

        expect(callback).toHaveBeenCalledWith(
            true,
            {httpStatusCode: 200, reason: REASON.FLOW_OUTCOMES.TRANSACTION_DENIED, body: {pin: '1234'}, isCancelConfirmed: false},
            {transactionID: 'txn-1'},
        );
        expect(snapshot.output).toEqual({callbackResponse: CALLBACK_RESPONSE.SHOW_OUTCOME_SCREEN});
    });

    it("carries the error's reason into the callback input but never its httpStatusCode, matching legacy", async () => {
        const callback = jest.fn().mockResolvedValue(CALLBACK_RESPONSE.SHOW_OUTCOME_SCREEN);
        const failureError = createMFAErrorFromApiResponse(404, REASON.LOCAL_ERRORS.HSM.CANCELED, 'Finalize actor spec failure');
        const input = buildInput({callback, scenarioResponse: undefined, error: failureError});

        await runFinalizeOutcomeActor(input);

        // `httpStatusCode` is undefined here (not `failureError.httpStatusCode`) - odd but deliberate
        // parity with legacy, which never fell back to the error's HTTP status for this field.
        expect(callback).toHaveBeenCalledWith(false, {httpStatusCode: undefined, reason: failureError.reason, body: undefined, isCancelConfirmed: false}, undefined);
    });

    it('tells the callback when the flow ended through a confirmed cancel', async () => {
        const callback = jest.fn().mockResolvedValue(CALLBACK_RESPONSE.SHOW_OUTCOME_SCREEN);
        const cancelError = createLocalMFAError(REASON.LOCAL_ERRORS.CANCELED, 'Finalize actor spec cancel');
        const input = buildInput({callback, scenarioResponse: undefined, error: cancelError, isCancelConfirmed: true});

        await runFinalizeOutcomeActor(input);

        expect(callback).toHaveBeenCalledWith(false, expect.objectContaining({reason: REASON.LOCAL_ERRORS.CANCELED, isCancelConfirmed: true}), undefined);
    });

    it('returns SKIP_OUTCOME_SCREEN when the callback returns it', async () => {
        const input = buildInput({callback: jest.fn().mockResolvedValue(CALLBACK_RESPONSE.SKIP_OUTCOME_SCREEN)});

        const snapshot = await runFinalizeOutcomeActor(input);

        expect(snapshot.output).toEqual({callbackResponse: CALLBACK_RESPONSE.SKIP_OUTCOME_SCREEN});
    });

    it('falls back to SHOW_OUTCOME_SCREEN and does not reject when the callback throws', async () => {
        const input = buildInput({callback: jest.fn().mockRejectedValue(new Error('callback exploded'))});

        const snapshot = await runFinalizeOutcomeActor(input);

        expect(snapshot.status).toBe('done');
        expect(snapshot.output).toEqual({callbackResponse: CALLBACK_RESPONSE.SHOW_OUTCOME_SCREEN});
    });
});
