import {act, renderHook} from '@testing-library/react-native';

import useInspectedMachine from '@hooks/useInspectedMachine';

import type {InspectionEvent} from 'xstate';

import {createMachine} from 'xstate';

const mockInspectorNext = jest.fn<void, [InspectionEvent]>();

jest.mock('@libs/XStateInspector', () => ({__esModule: true, default: {inspect: {next: (event: InspectionEvent) => mockInspectorNext(event)}}}));

const toggleMachine = createMachine({initial: 'off', states: {off: {on: {TOGGLE: 'on'}}, on: {}}});

describe('useInspectedMachine', () => {
    it("sends every inspection event to the caller's own inspector and to the dev inspector", () => {
        // Given a machine whose caller observes it too
        const inspect = jest.fn<void, [InspectionEvent]>();
        const {result} = renderHook(() => useInspectedMachine(toggleMachine, {inspect}));

        // When the machine handles an event
        act(() => result.current[1]({type: 'TOGGLE'}));

        // Then both saw it, because the caller's telemetry must work in dev builds too, where the dev inspector is on
        const isToggleSnapshot = ([event]: [InspectionEvent]) => event.type === '@xstate.snapshot' && event.event.type === 'TOGGLE';
        expect(result.current[0].value).toBe('on');
        expect(inspect.mock.calls.filter(isToggleSnapshot)).toHaveLength(1);
        expect(mockInspectorNext.mock.calls).toEqual(inspect.mock.calls);
    });
});
