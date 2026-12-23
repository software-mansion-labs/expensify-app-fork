import type {MfaMachineEvent} from '@components/MultifactorAuthentication/machine/machineEvents';

import type {StateValue} from 'xstate';

import type {PendingFlowOptions} from './startPendingFlowActor';

import startPendingFlowActor from './startPendingFlowActor';

type GraphPath = {
    steps: ReadonlyArray<{event: MfaMachineEvent; state: {value: StateValue}}>;
};

type ReplayOptions = Omit<PendingFlowOptions, 'clock'> & {
    /** Replaces an event right before it is sent, e.g. to put recognizable values in it. It must not change the route. */
    mapEvent?: (event: MfaMachineEvent) => MfaMachineEvent;
};

/**
 * Replays a graph path on a live actor and returns that actor still running, so a test can observe what the static
 * graph can't show, such as `inspect` events. The clock never advances, so a delayed transition fires only when the
 * path carries it. Throws when the actor leaves the path, since a test would otherwise check a different flow.
 */
function replayFlowPath(path: GraphPath, {mapEvent = (event) => event, ...options}: ReplayOptions = {}) {
    const actor = startPendingFlowActor(options);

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
