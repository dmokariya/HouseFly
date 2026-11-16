import { EventEmitter } from 'node:events';

/**
 * Internal event bus. Modules emit facts; the API/SSE layer and notifier subscribe.
 * Keeping this small avoids circular imports between the engine, broker and dashboard.
 */
export const bus = new EventEmitter();
bus.setMaxListeners(50);

export function emitEvent(type, payload = {}) {
  bus.emit('event', { type, ts: Date.now(), ...payload });
  bus.emit(type, payload);
}
