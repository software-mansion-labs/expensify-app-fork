import xstateInspector from '@libs/XStateInspector';

import type {ActorOptions, AnyStateMachine, InspectionEvent} from 'xstate';

// This wrapper needs the original hook to attach the inspector to each machine.
// eslint-disable-next-line no-restricted-imports
import {useMachine} from '@xstate/react';
import {toObserver} from 'xstate';

/**
 * A drop-in replacement for `useMachine` that also wires up the dev-only Stately inspector. Use it
 * instead of `useMachine` so that every machine automatically appears in the inspector window
 * (Troubleshoot > XState inspector) with its sensitive fields masked. A caller's own `inspect` keeps
 * running next to it. Like every actor option, `inspect` is read only once, when the actor is created.
 *
 * It is declared as an overload because the options parameter of `useMachine` is a conditional tuple
 * type that TypeScript cannot resolve for a generic machine. The implementation therefore uses
 * `AnyStateMachine`, for which the conditional does resolve, while callers still keep their precise
 * machine types.
 */
function useInspectedMachine<TMachine extends AnyStateMachine>(machine: TMachine, options?: ActorOptions<TMachine>): ReturnType<typeof useMachine<TMachine>>;
function useInspectedMachine(machine: AnyStateMachine, options?: ActorOptions<AnyStateMachine>): ReturnType<typeof useMachine<AnyStateMachine>> {
    const inspectors = [options?.inspect, xstateInspector.inspect].filter((inspector) => inspector !== undefined).map((inspector) => toObserver(inspector));
    const notifyInspectors = (event: InspectionEvent) => {
        for (const inspector of inspectors) {
            inspector.next?.(event);
        }
    };
    // XState builds inspection events only for an actor that has an inspector, so none is passed when there is nobody to notify.
    return useMachine(machine, {...options, inspect: inspectors.length > 0 ? notifyInspectors : undefined});
}

export default useInspectedMachine;
