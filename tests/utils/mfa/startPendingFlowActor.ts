import type {MfaMachineEvent} from '@components/MultifactorAuthentication/machine/machineEvents';
import mfaMachine from '@components/MultifactorAuthentication/machine/mfaMachine';
import type {
    AuthorizeInput,
    AuthorizeOutput,
    CancelScenarioInput,
    CancelScenarioOutput,
    CreateCredentialInput,
    CreateCredentialOutput,
    ExecuteScenarioActionInput,
    ExecuteScenarioActionOutput,
    FinalizeOutcomeInput,
    FinalizeOutcomeOutput,
    LoadRegistrationStateInput,
    LoadRegistrationStateOutput,
    RegisterCredentialInput,
    RegisterCredentialOutput,
    RequestRegistrationChallengeInput,
    RequestRegistrationChallengeOutput,
    ValidateDeviceInput,
} from '@components/MultifactorAuthentication/machine/types';

import type {MFAResult} from '@libs/MultifactorAuthentication/shared/MFAResult';

import type {ActorLogic, ActorOptions, InputFrom, SnapshotFrom} from 'xstate';

import {createActor, fromCallback, fromPromise, SimulatedClock} from 'xstate';

type PendingFlowOptions = {
    /** Observes the live actor the same way production code does. */
    inspect?: ActorOptions<typeof mfaMachine>['inspect'];

    /** Runs when the flow reaches its outcome. By default it never settles, like every other actor. */
    finalizeOutcome?: ReturnType<typeof fromPromise<FinalizeOutcomeOutput, FinalizeOutcomeInput>>;

    /** Advances the machine's delayed transitions. By default it stands still. */
    clock?: SimulatedClock;
};

function createPendingPromise() {
    return new Promise<never>(() => {});
}

// The test sends every actor result itself, so an actor that settled on its own would push the flow off its route.
const PENDING_ACTORS = {
    validateDevice: fromPromise<MFAResult, ValidateDeviceInput>(createPendingPromise),
    loadRegistrationState: fromPromise<LoadRegistrationStateOutput, LoadRegistrationStateInput>(createPendingPromise),
    requestRegistrationChallenge: fromPromise<RequestRegistrationChallengeOutput, RequestRegistrationChallengeInput>(createPendingPromise),
    createCredential: fromPromise<CreateCredentialOutput, CreateCredentialInput>(createPendingPromise),
    registerCredential: fromPromise<RegisterCredentialOutput, RegisterCredentialInput>(createPendingPromise),
    authorize: fromPromise<AuthorizeOutput, AuthorizeInput>(createPendingPromise),
    executeScenarioAction: fromPromise<ExecuteScenarioActionOutput, ExecuteScenarioActionInput>(createPendingPromise),
    finalizeOutcome: fromPromise<FinalizeOutcomeOutput, FinalizeOutcomeInput>(createPendingPromise),
    cancelScenario: fromPromise<CancelScenarioOutput, CancelScenarioInput>(createPendingPromise),
    watchNetwork: fromCallback(() => {}),
};

// The actions that reach outside the machine. Everything that only updates the context or reports telemetry stays real.
const SILENCED_ACTIONS = {
    navigateToSuccessOutcome: () => {},
    navigateToFailureOutcome: () => {},
    navigateToPrompt: () => {},
    navigateToValidateCode: () => {},
    requestValidateCode: () => {},
    persistSoftPromptAcceptance: () => {},
    clearServerCredentialList: () => {},
    refreshNetworkState: () => {},
    clearModalOpenNavigationState: () => {},
};

/**
 * Starts a live machine whose steps never settle and never reach outside, so a test drives the whole flow by sending
 * events, including the ones XState raises for finished actors and timers.
 */
function startPendingFlowActor({inspect, finalizeOutcome = PENDING_ACTORS.finalizeOutcome, clock = new SimulatedClock()}: PendingFlowOptions = {}) {
    const machine = mfaMachine.provide({actors: {...PENDING_ACTORS, finalizeOutcome}, actions: SILENCED_ACTIONS});
    // Widened like `mfaMachineWithLifecycleEvents`, so the fabricated actor results and timers can be sent.
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
    const drivenMachine = machine as unknown as ActorLogic<SnapshotFrom<typeof mfaMachine>, MfaMachineEvent, InputFrom<typeof mfaMachine>>;
    const actor = createActor(drivenMachine, {clock, inspect});
    actor.start();
    return actor;
}

export default startPendingFlowActor;
export type {PendingFlowOptions};
