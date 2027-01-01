import type {MfaActorId} from '@components/MultifactorAuthentication/machine/machineEvents';
import mfaMachine from '@components/MultifactorAuthentication/machine/mfaMachine';
import {AWAITED_ACTORS} from '@components/MultifactorAuthentication/observability/flowTransition';

import CONST from '@src/CONST';

import type {AnyStateNode} from 'xstate';

/**
 * Whether the flow waits for an answer from the server while the actor runs. The type makes a new actor fail compilation until
 * someone decides that.
 */
const IS_SERVER_ACTOR: Record<MfaActorId, boolean> = {
    validateDevice: false,
    loadRegistrationState: false,
    requestRegistrationChallenge: true,
    createCredential: false,
    registerCredential: true,
    authorize: true,
    executeScenarioAction: true,
    cancelScenario: true,
    finalizeOutcome: false,
};

function isServerActor(actorId: string): boolean {
    return Object.entries(IS_SERVER_ACTOR).some(([id, isServer]) => isServer && id === actorId);
}

/** Every innermost state with the server actors that run in it, the ones of the states around it first. */
function getServerActorsByStep(node: AnyStateNode, outerActors: string[] = []): Array<[step: string, actorIds: string[]]> {
    const actorIds = [...outerActors, ...node.invoke.map(({id}) => id).filter(isServerActor)];
    const children = Object.values(node.states);
    return children.length > 0 ? children.flatMap((child) => getServerActorsByStep(child, actorIds)) : [[node.key, actorIds]];
}

describe('AWAITED_ACTORS', () => {
    it('names the server actor the machine runs in each step', () => {
        // Given the actors each step of the machine really runs
        const stepsWithActors = getServerActorsByStep(mfaMachine.root).filter(([, actorIds]) => actorIds.length > 0);

        // When the flow waits for two of them at once, which only a cancel in flight does
        const stepsWithTwoActors = stepsWithActors.filter(([, actorIds]) => actorIds.length > 1).map(([step]) => step);
        expect(stepsWithTwoActors).toEqual([CONST.MULTIFACTOR_AUTHENTICATION.MFA_STATE.CANCELLING_IN_FLIGHT]);

        // Then telemetry measures the outer one, the scenario action, and its list matches the machine, because a step missing there
        // would lose its duration and its lost answers without any error
        expect(Object.fromEntries(AWAITED_ACTORS)).toEqual(Object.fromEntries(stepsWithActors.map(([step, actorIds]) => [step, actorIds.at(0)])));
    });
});
