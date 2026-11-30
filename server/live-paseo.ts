// The plugin's Paseo connection outside a request: the plugin process makes one at start and hands the same one to
// every RPC handler and hook, but contribute() itself gets none. `capturing(server)` wraps registration so each call
// records it; `paseo-ensemble` (which is not a Paseo request) then uses it.
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { PaseoApi } from "./common";

let current: PaseoApi | null = null;

export const livePaseo = (): PaseoApi | null => current;

const note = (context: unknown) => {
  const paseo = (context as { paseo?: PaseoApi } | null)?.paseo;
  if (paseo) current = paseo;
};

type AnyHandler = (input: unknown, context: unknown) => unknown;

/** The server, with every RPC handler and hook noting the connection it is called with. */
export function capturing(server: PluginServerContext): PluginServerContext {
  const wrap = (handler: AnyHandler): AnyHandler => (input, context) => {
    note(context);
    return handler(input, context);
  };
  return {
    ...server,
    registerSettings: server.registerSettings.bind(server),
    registerProvider: server.registerProvider.bind(server),
    registerUsageSource: server.registerUsageSource.bind(server),
    handle: ((contract: unknown, handler: AnyHandler) => (server.handle as (contract: unknown, handler: AnyHandler) => void)(contract, wrap(handler))) as PluginServerContext["handle"],
    addHook: ((name: unknown, handler: AnyHandler) => (server.addHook as (name: unknown, handler: AnyHandler) => () => void)(name, wrap(handler))) as PluginServerContext["addHook"],
    on: ((name: unknown, handler: AnyHandler) => (server.on as (name: unknown, handler: AnyHandler) => () => void)(name, wrap(handler))) as PluginServerContext["on"],
    before: ((name: unknown, handler: AnyHandler) => (server.before as (name: unknown, handler: AnyHandler) => () => void)(name, wrap(handler))) as PluginServerContext["before"],
  };
}
