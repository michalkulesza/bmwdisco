import type { Module } from './types';

/** Tracked overlay for the FRM shutter already present in the ECU command data.
 * Generated files remain immutable. Availability is gated by the action resolver.
 */
const overlays = new WeakMap<Module, Module>();
export const withPhysicalOutputs = (module: Module): Module => {
  if (module.sgbd !== 'FRM3') return module;
  const cached = overlays.get(module);
  if (cached) return cached;
  const on = module.commands.BI_XENON_ON;
  const off = module.commands.BI_XENON_OFF;
  if (!on || !off) return module;
  const result: Module = {
    ...module,
    elements: { ...module.elements, biXenonShutterBoth: { on, off } },
  };
  overlays.set(module, result);
  return result;
};
