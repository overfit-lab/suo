/** Generic status fields shared by every external channel runtime. */
export interface ChannelStatusBase {
  enabled: boolean;
  configured: boolean;
  running: boolean;
  connected: boolean;
  lastError?: string;
}

/** Generic lifecycle contract shared by chat and notification channels. */
export interface ChannelRuntime<
  S extends ChannelStatusBase = ChannelStatusBase,
> {
  id: string;
  start(): Promise<void> | void;
  stop(): Promise<void> | void;
  status(): S;
}

/** A channel that accepts owner configuration through the local API. */
export interface ConfigurableChannelRuntime<
  S extends ChannelStatusBase = ChannelStatusBase,
  I = unknown,
> extends ChannelRuntime<S> {
  configure(input: I): Promise<S> | S;
}
