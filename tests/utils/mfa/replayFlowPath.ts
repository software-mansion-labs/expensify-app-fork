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

import type {ActorLogic, ActorOptions, InputFrom, SnapshotFrom, StateValue} from 'xstate';

import {createActor, fromCallback, fromPromise, SimulatedClock} from 'xstate';

type GraphPath = {
    steps: ReadonlyArray<{event: MfaMachineEvent; state: {value: StateValue}}>;
};

type ReplayOptions = {
    /** Observes the live actor the same way production code does. */
    inspect?: ActorOptions<typeof mfaMachine>['inspect'];

    /** Runs when the flow reaches its outcome. By default it never settles, like every other actor. */
    finalizeOutcome?: ReturnType<typeof fromPromise<FinalizeOutcomeOutput, FinalizeOutcomeInput>>;

    /** Replaces an event right before it is sent, e.g. to put recognizable values in it. It must not change the route. */
    mapEvent?: (event: MfaMachineEvent) => MfaMachineEvent;
};

function createPendingPromise() {
    return new Promise<never>(() => {});
}

// The path carries every actor result itself, so an actor that settled on its own would push the flow off the path.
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
 * Replays a graph path on a live actor and returns that actor still running, so a test can observe what the static
 * graph can't show, such as `inspect` events. The clock never advances, so a delayed transition fires only when the
 * path carries it. Throws when the actor leaves the path, since a test would otherwise check a different flow.
 */
function replayFlowPath(path: GraphPath, {inspect, finalizeOutcome = PENDING_ACTORS.finalizeOutcome, mapEvent = (event) => event}: ReplayOptions = {}) {
    const machine = mfaMachine.provide({actors: {...PENDING_ACTORS, finalizeOutcome}, actions: SILENCED_ACTIONS});
    // Widened like `mfaMachineWithLifecycleEvents`, so the path's fabricated actor results and timers can be sent.
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
    const replayedMachine = machine as unknown as ActorLogic<SnapshotFrom<typeof mfaMachine>, MfaMachineEvent, InputFrom<typeof mfaMachine>>;
    const actor = createActor(replayedMachine, {clock: new SimulatedClock(), inspect});
    actor.start();

    // The first step is the initial event, which `start` already raised.
    for (const {event, state} of path.steps.slice(1)) {
        actor.send(mapEvent(event));
        const expectedValue = JSON.stringify(state.value);
        const replayedValue = JSON.stringify(actor.getSnapshot().value);
        if (replayedValue !== expectedValue) {
            throw new Error(`The replayed flow left its path on "${event.type}": expected ${expectedValue}, got ${replayedValue}`);
        }
    }
    return actor;
}

export default replayFlowPath;
