import { hex } from '@/protocol/bytes';
import { NegativeResponseError } from '@/protocol/errors';
import { detectOnSim, makeVehicle, settle, wireLog } from '@/test-utils/domain-sim';

import { parsePreset } from '../preset/schema';
import { ControlLedger } from '../runner/ledger';
import { PresetRunner } from '../runner/runner';

import type { RunnableItem } from '../runner/types';

const bytes = (value: Uint8Array): string => hex(value).replaceAll(' ', '').toLowerCase();

const setup = async () => {
  jest.useRealTimers();
  const vehicle = makeVehicle('F10');
  const { link, car } = await detectOnSim(vehicle);
  const frm = car.modules.find((module) => module.sgbd === 'FRM3')!;
  car.actionContext = {
    facts: { headlightType: 'unknown', vehicleBinding: 'sim-fr-mapping', revision: 0 },
    validations: [
      {
        mappingId: 'frm3-indicators-left-candidate-v1',
        mappingVersion: 1,
        vehicleBinding: 'sim-fr-mapping',
        moduleIdentity: `FRM3:${frm.address}:${frm.identity}`,
        equipmentRevision: 0,
        observedOutputs: ['frontLeftIndicator', 'rearLeftIndicator'],
        releaseVerified: true,
        source: 'physicalConfirmation',
      },
    ],
    revision: 0,
  };
  vehicle.clearLog();
  const ledger = new ControlLedger();
  const runner = new PresetRunner({ link, car, ledger });
  jest.useFakeTimers();
  return { vehicle, link, car, frm, ledger, runner };
};

const semanticItem = (states: ('on' | 'off')[] = ['on', 'off']): RunnableItem => ({
  kind: 'preset',
  preset: parsePreset({
    id: 'frm-indicators',
    name: 'FRM indicators',
    color: 'blue',
    icon: 'Car',
    steps: states.map((state, index) => ({
      type: 'action',
      actions: ['indicatorsLeft'],
      state,
      ...(index === 0 ? { durationMs: 50 } : {}),
    })),
  }),
});

const xenonItem = (state: 'on' | 'off' = 'on'): RunnableItem => ({
  kind: 'preset',
  preset: parsePreset({
    id: 'frm-xenon',
    name: 'FRM xenon',
    color: 'blue',
    icon: 'Car',
    steps: [
      { type: 'action', actions: ['bothHighBeams'], state, durationMs: 50 },
      ...(state === 'on'
        ? [{ type: 'action' as const, actions: ['bothHighBeams' as const], state: 'off' as const }]
        : []),
    ],
  }),
});

afterEach(() => jest.useRealTimers());

describe('logical action runner physical expansion', () => {
  it('prepares steady xenon low beams once, cycles shutters, then cleans shutters before low beams', async () => {
    const { vehicle, frm, car, runner } = await setup();
    car.actionContext = {
      facts: { headlightType: 'xenon', vehicleBinding: 'demo-xenon', revision: 0 },
      validations: [],
      revision: 0,
      demo: true,
    };
    const result = await settle(runner.run(xenonItem()));
    const left = frm.module.elements.lowBeamLeft!;
    const right = frm.module.elements.lowBeamRight!;
    const shutter = frm.module.elements.biXenonShutterBoth!;
    expect(result.status).toBe('completed');
    expect(wireLog(vehicle)).toEqual([
      `${frm.address.toString(16)}:1003`,
      `${frm.address.toString(16)}:${bytes(Uint8Array.from(left.on))}`,
      `${frm.address.toString(16)}:${bytes(Uint8Array.from(right.on))}`,
      `${frm.address.toString(16)}:${bytes(Uint8Array.from(shutter.on))}`,
      `${frm.address.toString(16)}:${bytes(Uint8Array.from(shutter.off))}`,
      `${frm.address.toString(16)}:${bytes(Uint8Array.from(shutter.off))}`,
      `${frm.address.toString(16)}:${bytes(Uint8Array.from(left.off))}`,
      `${frm.address.toString(16)}:${bytes(Uint8Array.from(right.off))}`,
      `${frm.address.toString(16)}:1001`,
    ]);
    expect(result.cleanup.restored).toBe(true);
  });

  it('does not turn the steady low beams on for an off-only shutter preset', async () => {
    const { vehicle, frm, car, runner } = await setup();
    car.actionContext = {
      facts: { headlightType: 'xenon', vehicleBinding: 'demo-xenon', revision: 0 },
      validations: [],
      revision: 0,
      demo: false,
    };
    const result = await settle(runner.run(xenonItem('off')));
    const left = frm.module.elements.lowBeamLeft!;
    const right = frm.module.elements.lowBeamRight!;
    expect(result.status).toBe('completed');
    expect(wireLog(vehicle)).not.toContain(
      `${frm.address.toString(16)}:${bytes(Uint8Array.from(left.on))}`,
    );
    expect(wireLog(vehicle)).not.toContain(
      `${frm.address.toString(16)}:${bytes(Uint8Array.from(right.on))}`,
    );
  });

  it('Stop during xenon preparation skips shutter pulses and restores the low beams', async () => {
    const { vehicle, link, frm, car, runner } = await setup();
    car.actionContext = {
      facts: { headlightType: 'xenon', vehicleBinding: 'demo-xenon', revision: 0 },
      validations: [],
      revision: 0,
      demo: true,
    };
    const left = frm.module.elements.lowBeamLeft!;
    const right = frm.module.elements.lowBeamRight!;
    const shutter = frm.module.elements.biXenonShutterBoth!;
    const controller = new AbortController();
    const original = link.request.bind(link);
    jest.spyOn(link, 'request').mockImplementation((ecu, payload, options) =>
      original(ecu, payload, options).then((response) => {
        if (ecu === frm.address && bytes(payload) === bytes(Uint8Array.from(right.on)))
          controller.abort();
        return response;
      }),
    );
    const result = await settle(runner.run(xenonItem(), controller.signal));
    const log = wireLog(vehicle);
    expect(result.status).toBe('aborted');
    expect(log).not.toContain(`${frm.address.toString(16)}:${bytes(Uint8Array.from(shutter.on))}`);
    expect(log).toContain(`${frm.address.toString(16)}:${bytes(Uint8Array.from(left.off))}`);
    expect(log).toContain(`${frm.address.toString(16)}:${bytes(Uint8Array.from(right.off))}`);
    expect(log.at(-1)).toBe(`${frm.address.toString(16)}:1001`);
    expect(result.cleanup.restored).toBe(true);
  });

  it('attempts low-beam OFF and keeps cleanup pending when shutter OFF is refused', async () => {
    const { link, frm, car, ledger, runner } = await setup();
    car.actionContext = {
      facts: { headlightType: 'xenon', vehicleBinding: 'physical-test-car', revision: 0 },
      validations: [],
      revision: 0,
      demo: false,
    };
    const left = frm.module.elements.lowBeamLeft!;
    const right = frm.module.elements.lowBeamRight!;
    const shutter = frm.module.elements.biXenonShutterBoth!;
    const shutterOff = bytes(Uint8Array.from(shutter.off));
    const attempted: string[] = [];
    const original = link.request.bind(link);
    jest.spyOn(link, 'request').mockImplementation((ecu, payload, options) => {
      if (ecu === frm.address) attempted.push(bytes(payload));
      if (ecu === frm.address && bytes(payload) === shutterOff)
        return Promise.reject(new NegativeResponseError(payload[0]!, 0x22));
      return original(ecu, payload, options);
    });
    const result = await settle(runner.run(xenonItem()));
    expect(result.status).toBe('failed');
    expect(attempted).toContain(bytes(Uint8Array.from(left.off)));
    expect(attempted).toContain(bytes(Uint8Array.from(right.off)));
    expect(attempted.indexOf(shutterOff)).toBeLessThan(
      attempted.indexOf(bytes(Uint8Array.from(left.off))),
    );
    expect(attempted.at(-1)).toBe('1001');
    expect(result.cleanup.restored).toBe(false);
    expect(ledger.hasPending).toBe(true);
  });

  it('sends validated FRM3 indicator targets front then rear and restores both before default session', async () => {
    const { vehicle, frm, runner } = await setup();
    const result = await settle(runner.run(semanticItem()));
    const front = frm.module.elements.frontLeftIndicator!;
    const rear = frm.module.elements.rearLeftIndicator!;
    expect(result.status).toBe('completed');
    expect(wireLog(vehicle)).toEqual([
      `${frm.address.toString(16)}:1003`,
      `${frm.address.toString(16)}:${bytes(Uint8Array.from(front.on))}`,
      `${frm.address.toString(16)}:${bytes(Uint8Array.from(rear.on))}`,
      `${frm.address.toString(16)}:${bytes(Uint8Array.from(front.off))}`,
      `${frm.address.toString(16)}:${bytes(Uint8Array.from(rear.off))}`,
      `${frm.address.toString(16)}:${bytes(Uint8Array.from(front.off))}`,
      `${frm.address.toString(16)}:${bytes(Uint8Array.from(rear.off))}`,
      `${frm.address.toString(16)}:1001`,
    ]);
    expect(result.cleanup.restored).toBe(true);
  });

  it('stops after a definitive NRC on the second output and cleans only the first touched output', async () => {
    const { vehicle, link, frm, ledger, runner } = await setup();
    const front = frm.module.elements.frontLeftIndicator!;
    const rear = frm.module.elements.rearLeftIndicator!;
    const original = link.request.bind(link);
    const attempts: string[] = [];
    jest.spyOn(link, 'request').mockImplementation((ecu, payload, options) => {
      attempts.push(bytes(payload));
      if (ecu === frm.address && bytes(payload) === bytes(Uint8Array.from(rear.on))) {
        return Promise.reject(new NegativeResponseError(payload[0]!, 0x22));
      }
      return original(ecu, payload, options);
    });
    const result = await settle(runner.run(semanticItem(['on'])));
    expect(result.status).toBe('failed');
    expect(result.cleanup.restored).toBe(true);
    expect(attempts).toEqual([
      '1003',
      bytes(Uint8Array.from(front.on)),
      bytes(Uint8Array.from(rear.on)),
      bytes(Uint8Array.from(front.off)),
      '1001',
    ]);
    expect(wireLog(vehicle)).not.toContain(
      `${frm.address.toString(16)}:${bytes(Uint8Array.from(rear.off))}`,
    );
    expect(ledger.hasPending).toBe(false);
  });

  it('retains both previously touched targets and cleanup warning when a later OFF is rejected', async () => {
    const { link, frm, ledger, runner } = await setup();
    const rear = frm.module.elements.rearLeftIndicator!;
    const original = link.request.bind(link);
    jest.spyOn(link, 'request').mockImplementation((ecu, payload, options) => {
      if (ecu === frm.address && bytes(payload) === bytes(Uint8Array.from(rear.off))) {
        return Promise.reject(new NegativeResponseError(payload[0]!, 0x22));
      }
      return original(ecu, payload, options);
    });
    const result = await settle(runner.run(semanticItem()));
    expect(result.status).toBe('failed');
    expect(result.cleanup.restored).toBe(false);
    expect(result.cleanup.failures).toContainEqual(
      expect.objectContaining({ step: 'elementOff', element: 'rearLeftIndicator' }),
    );
    expect(ledger.touched.flatMap((entry) => [...entry.elements])).toEqual([
      'frontLeftIndicator',
      'rearLeftIndicator',
    ]);
  });

  it('keeps an uncertain second target armed after a simulator timeout and records the unavailable cleanup link', async () => {
    const { vehicle, link, frm, ledger, runner } = await setup();
    const front = frm.module.elements.frontLeftIndicator!;
    const rear = frm.module.elements.rearLeftIndicator!;
    const original = link.request.bind(link);
    jest.spyOn(link, 'request').mockImplementation((ecu, payload, options) => {
      if (ecu === frm.address && bytes(payload) === bytes(Uint8Array.from(front.on)))
        return original(ecu, payload, options).then((response) => {
          vehicle.faults.configure({ timeouts: { probability: 1 } });
          return response;
        });
      return original(ecu, payload, options);
    });
    const result = await settle(runner.run(semanticItem(['on'])));
    expect(result.status).toBe('failed');
    expect(result.cleanup.restored).toBe(false);
    expect(result.cleanup.failures).toContainEqual(expect.objectContaining({ step: 'link' }));
    expect(ledger.touched.flatMap((entry) => [...entry.elements])).toEqual([
      'frontLeftIndicator',
      'rearLeftIndicator',
    ]);
    expect(wireLog(vehicle)).not.toContain(
      `${frm.address.toString(16)}:${bytes(Uint8Array.from(front.off))}`,
    );
    expect(wireLog(vehicle)).not.toContain(
      `${frm.address.toString(16)}:${bytes(Uint8Array.from(rear.off))}`,
    );
  });

  it('honors Stop between serial targets and restores the target already sent', async () => {
    const { vehicle, link, frm, runner } = await setup();
    const front = frm.module.elements.frontLeftIndicator!;
    const rear = frm.module.elements.rearLeftIndicator!;
    const controller = new AbortController();
    const original = link.request.bind(link);
    jest.spyOn(link, 'request').mockImplementation((ecu, payload, options) =>
      original(ecu, payload, options).then((response) => {
        if (ecu === frm.address && bytes(payload) === bytes(Uint8Array.from(front.on)))
          controller.abort();
        return response;
      }),
    );
    const result = await settle(runner.run(semanticItem(['on']), controller.signal));
    expect(result.status).toBe('aborted');
    expect(wireLog(vehicle)).toContain(
      `${frm.address.toString(16)}:${bytes(Uint8Array.from(front.off))}`,
    );
    expect(wireLog(vehicle)).not.toContain(
      `${frm.address.toString(16)}:${bytes(Uint8Array.from(rear.on))}`,
    );
    expect(wireLog(vehicle).at(-1)).toBe(`${frm.address.toString(16)}:1001`);
    expect(result.cleanup.restored).toBe(true);
  });
});
