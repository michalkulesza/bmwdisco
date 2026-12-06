import type { ElementId } from '@/data/elements';

import type { DetectedModule, ElementTarget } from '../registry/types';

export const FRM3_XENON_MAPPING = 'frm3-xenon-shutter-pair-v1';
/** Conservative implementation delay; ECU prerequisite timing is unverified. */
export const XENON_PREPARE_DELAY_MS = 1000;
export const XENON_LOW_BEAMS: readonly ElementId[] = ['lowBeamLeft', 'lowBeamRight'];
export const XENON_OBSERVED_OUTPUTS = [
  'lowBeamLeft',
  'lowBeamRight',
  'biXenonShutterBoth',
] as const;

export const xenonTargets = (module: DetectedModule): ElementTarget[] =>
  XENON_OBSERVED_OUTPUTS.every((element) => module.module.elements[element])
    ? XENON_OBSERVED_OUTPUTS.map((element) => ({ module, element }))
    : [];
